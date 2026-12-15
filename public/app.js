import { loadSelection, saveSelection, orderRepositories, filterRepositories } from './preferences.js';
import { createAutoRefresh, REFRESH_INTERVAL_MS } from './auto-refresh.js';
import { groupPullRequests, hasActiveDiscussionByAuthor, isPossiblyApprovable, isApprovedByUser, isApproved, filterPullRequests, partitionActiveDiscussions } from './pull-requests.js';
import { createNotificationTracker } from './notifications.js';

const $ = selector => document.querySelector(selector);
let storageWarning = '';
const store = {
  get(key, fallback = '') {
    try { return localStorage.getItem(key) ?? fallback; }
    catch { storageWarning = 'Browser storage is unavailable; preferences cannot be saved.'; message(''); return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); }
    catch { storageWarning = 'Browser storage is unavailable; preferences cannot be saved.'; message(''); }
  }
};
const state = {
  repos: [], selected: new Set(), organization: '', project: '', generation: 0,
  renderGeneration: 0, prs: null, identityId: null, identityError: '', authorFilter: 'all',
  sortOrder: 'oldest', prView: 'active', activeDiscussionsOnly: false, hideApproved: true, discussionCache: new Map()
};
const notice = $('#notice');
const notificationTracker = createNotificationTracker();
let notificationsEnabled = store.get('prdesk.notifications') === 'on';
let notificationWarning = '';

function message(text) {
  notice.textContent = [text, storageWarning].filter(Boolean).join(' ');
  notice.hidden = !notice.textContent;
}

function updateNotificationControl() {
  const button = $('#notification-toggle');
  const status = $('#notification-status');
  const supported = 'Notification' in window;
  button.disabled = !supported || Notification.permission === 'denied';
  button.setAttribute('aria-pressed', String(notificationsEnabled && supported && Notification.permission === 'granted'));
  button.textContent = notificationsEnabled && supported && Notification.permission === 'granted'
    ? 'Disable notifications' : 'Enable notifications';
  status.textContent = !supported ? 'Notifications are not supported by this browser.' :
    Notification.permission === 'denied' ? 'Notifications are blocked in browser settings.' : notificationWarning;
  status.hidden = !status.textContent;
}

$('#notification-toggle').addEventListener('click', async () => {
  if (notificationsEnabled && Notification.permission === 'granted') {
    notificationsEnabled = false;
    store.set('prdesk.notifications', 'off');
    notificationTracker.reset();
    notificationWarning = '';
  } else {
    try {
      const permission = await Notification.requestPermission();
      notificationsEnabled = permission === 'granted';
      store.set('prdesk.notifications', notificationsEnabled ? 'on' : 'off');
      if (notificationsEnabled) await loadPullRequests();
      else if (permission === 'default') message('Notification permission was not granted.');
    } catch (error) {
      message(`Could not enable notifications: ${error.message}`);
    }
  }
  updateNotificationControl();
});
updateNotificationControl();

const themeToggle = $('#theme-toggle');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
let savedTheme = store.get('prdesk.theme');
if (savedTheme !== 'dark' && savedTheme !== 'light') savedTheme = '';
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
applyTheme(savedTheme || (systemTheme.matches ? 'dark' : 'light'));
systemTheme.addEventListener('change', event => {
  if (!savedTheme) applyTheme(event.matches ? 'dark' : 'light');
});
themeToggle.addEventListener('click', () => {
  savedTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(savedTheme);
  store.set('prdesk.theme', savedTheme);
});

const autoRefresh = createAutoRefresh(
  async () => {
    updateCountdown();
    try { await loadPullRequests({ automatic: true }); }
    finally { setTimeout(updateCountdown, 0); }
  },
  error => message(`Automatic refresh failed: ${error.message}`)
);

function updateCountdown() {
  const remaining = autoRefresh.remaining();
  const running = autoRefresh.isRunning();
  const seconds = remaining === null ? 0 : Math.ceil(remaining / 1000);
  const label = remaining === null ? 'Automatic refresh paused' :
    running ? 'Automatic refresh in progress' :
      `Next automatic refresh in ${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds`;
  $('#refresh-countdown').setAttribute('aria-label', label);
  $('#refresh-countdown').setAttribute('title', label);
  $('.countdown-remaining').setAttribute('stroke-dashoffset',
    String(100 * (1 - (remaining ?? 0) / REFRESH_INTERVAL_MS)));
  $('#refresh-hint-text').textContent = remaining === null ? 'Auto-refresh: paused' :
    running ? 'Refreshing…' : 'Auto-refresh: 5 min';
}
setInterval(updateCountdown, 1000);

async function request(path, options) {
  const response = await fetch(path, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `Request failed (${response.status}).`);
  return value;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const iconPaths = {
  arrowUpRight: ['M7 17 17 7', 'M8 7h9v9'],
  arrowRight: ['M5 12h14', 'm12 5 7 7-7 7'],
  refresh: ['M20 11a8.1 8.1 0 0 0-14.8-4M5 3v4h4', 'M4 13a8.1 8.1 0 0 0 14.8 4M19 21v-4h-4'],
  check: ['m5 12 4 4L19 6'],
  close: ['m18 6-12 12', 'm6 6 12 12']
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const pathData of iconPaths[name]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    svg.append(path);
  }
  return svg;
}

function params() { return new URLSearchParams({ organization: state.organization, project: state.project }); }

function renderRepositories(focusId = null) {
  const list = $('#repo-list');
  list.replaceChildren();
  let focusInput = null;
  $('#repo-count').textContent = String(state.repos.length);
  if (!state.repos.length) {
    list.append(element('p', 'placeholder', 'No repositories found in this project.'));
    return;
  }
  const visible = filterRepositories(orderRepositories(state.repos, state.selected), $('#repo-search').value);
  if (!visible.length) {
    const noMatches = element('p', 'placeholder', 'No repositories match your search.');
    noMatches.setAttribute('role', 'status');
    list.append(noMatches);
    return;
  }
  for (const repo of visible) {
    const label = element('label', 'repo-option');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = state.selected.has(repo.id);
    if (repo.id === focusId) focusInput = input;
    input.addEventListener('change', () => {
      const hadFocus = document.activeElement === input;
      if (input.checked) state.selected.add(repo.id); else state.selected.delete(repo.id);
      saveSelection(store, state.organization, state.project, state.selected);
      renderRepositories(hadFocus ? repo.id : null);
      loadPullRequests();
    });
    label.append(input, element('span', '', repo.name));
    list.append(label);
  }
  if (focusInput) focusInput.focus();
}

$('#repo-search').addEventListener('input', () => renderRepositories());

function empty(title, detail) {
  const wrapper = element('div', 'empty');
  const mark = element('span', 'empty-mark');
  mark.append(icon('arrowUpRight'));
  wrapper.append(mark, element('strong', '', title), element('p', '', detail));
  return wrapper;
}

function renderPullRequests(groups, uncertain = false, closed = false) {
  const list = $('#pr-list');
  list.replaceChildren();
  if (!groups.published.length && !groups.drafts.length) {
    list.append(uncertain
      ? empty('Unable to verify discussions', 'Refresh to retry the unavailable discussion counts.')
      : state.authorFilter === 'all' && !state.activeDiscussionsOnly && !state.hideApproved
        ? closed
          ? empty('No recently closed pull requests', 'Try the 3-day view to see a wider time window.')
          : empty('All clear', 'No active pull requests in the selected repositories.')
        : empty('No matching pull requests', 'Try adjusting the filters.'));
    return { countNodes: [], rows: new Map() };
  }
  const countNodes = [];
  const rows = new Map();
  const sections = closed
    ? [['Recently closed', groups.published]]
    : [['Published', groups.published], ['Drafts', groups.drafts]];
  for (const [heading, prs] of sections) {
    const section = element('section', 'pr-group');
    const groupHeading = element('h3', 'pr-group-heading', `${heading} · ${prs.length}`);
    groupHeading.id = `pr-group-${heading.toLowerCase().replaceAll(' ', '-')}`;
    section.setAttribute('aria-labelledby', groupHeading.id);
    section.append(groupHeading);
    if (!prs.length) section.append(element('p', 'pr-group-empty', `No ${heading === 'Drafts' ? 'draft' : 'published'} pull requests.`));
    for (const pr of prs) {
      const row = element('article', 'pr-row');
      const indicator = element('div', closed
        ? `pr-icon closed-icon ${pr.status === 'abandoned' ? 'abandoned-icon' : ''}`
        : pr.draft ? 'pr-icon draft-icon' : 'pr-icon');
      indicator.append(icon(closed ? pr.status === 'abandoned' ? 'close' : 'check' : 'arrowUpRight'));
      indicator.setAttribute('aria-hidden', 'true');
      const content = element('div', 'pr-content');
      const title = element('a', 'pr-title', pr.title);
      title.href = pr.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      const meta = element('div', 'pr-meta');
      meta.append(element('span', 'repo-name', pr.repository), element('span', '', `#${pr.id}`), element('span', '', `by ${pr.author}`));
      if (closed) meta.append(element('span', `pr-status ${pr.status === 'abandoned' ? 'abandoned' : ''}`, pr.status === 'abandoned' ? 'Abandoned' : 'Completed'));
      const eventDate = closed ? pr.closed : pr.created;
      if (eventDate && !Number.isNaN(Date.parse(eventDate))) {
        meta.append(element('span', '', `${closed ? 'closed' : 'opened'} ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(eventDate))}`));
      }
      const branch = element('div', 'branch');
      branch.append(document.createTextNode(`${pr.source} `), icon('arrowRight'), document.createTextNode(` ${pr.target}`));
      const discussions = element('div', 'discussion-counts', 'Loading discussions…');
      discussions.setAttribute('aria-live', 'polite');
      countNodes.push(discussions);
      rows.set(pr, row);
      content.append(title, meta, branch, discussions);
      row.append(indicator, content);
      if (!closed) {
        const byMe = isApprovedByUser(pr, state.identityId);
        if (byMe || isApproved(pr)) {
          row.classList.add('approved-by-me');
          row.append(element('span', 'approved-badge', byMe ? 'Approved by you' : 'Approved'));
        }
      }
      if (pr.draft) row.append(element('span', 'draft', 'Draft'));
      section.append(row);
    }
    list.append(section);
  }
  return { countNodes, rows };
}

function discussionCounts(pr, cache) {
  const key = `${pr.repositoryId}:${pr.id}`;
  if (!cache.has(key)) {
    const query = params();
    query.set('repository', pr.repositoryId);
    query.set('pullRequest', String(pr.id));
    const counts = request(`/api/discussion-counts?${query}`).then(value => {
      const keys = ['active', 'pending', 'resolved', 'wontFix', 'closed', 'byDesign', 'unknown'];
      if (!keys.every(key => Number.isInteger(value[key]) && value[key] >= 0)) {
        throw new Error('Azure DevOps returned invalid discussion counts.');
      }
      return value;
    });
    cache.set(key, counts);
  }
  return cache.get(key);
}

async function loadDiscussionCounts(prs, nodes, generation, cache, rows) {
  const statuses = [
    ['active', 'active'], ['pending', 'pending'], ['resolved', 'resolved'],
    ['wontFix', "won't fix"], ['closed', 'closed'], ['byDesign', 'by design'], ['unknown', 'unknown']
  ];
  const countsByIndex = new Array(prs.length);
  let next = 0;
  async function worker() {
    while (generation === state.renderGeneration && next < prs.length) {
      const index = next++;
      const pr = prs[index];
      try {
        const counts = await discussionCounts(pr, cache);
        if (generation !== state.renderGeneration) return;
        countsByIndex[index] = counts;
        const total = statuses.reduce((sum, [key]) => sum + counts[key], 0);
        const details = statuses.filter(([key]) => key === 'active' || counts[key] > 0)
          .map(([key, label]) => `${counts[key]} ${label}`);
        nodes[index].textContent = `${total} ${total === 1 ? 'discussion' : 'discussions'} · ${details.join(' · ')}`;
        if (counts.active > 0) nodes[index].classList.add('has-active');
      } catch (error) {
        if (generation !== state.renderGeneration) return;
        nodes[index].textContent = `Discussions unavailable: ${error.message} Refresh to retry.`;
        nodes[index].classList.add('discussion-error');
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, prs.length) }, () => worker()));
  if (generation !== state.renderGeneration || state.prView !== 'active') return;

  const reviewPriority = new Map();
  prs.forEach((pr, index) => {
    const counts = countsByIndex[index];
    if (!counts || pr.draft) return;
    const row = nodes[index].closest('.pr-row');
    let badge;
    if (isPossiblyApprovable(counts)) {
      reviewPriority.set(pr, 2);
      row.classList.add('possibly-approvable');
      badge = element('span', 'approval-ready', 'Possibly approvable');
    } else if (hasActiveDiscussionByAuthor(pr, counts, state.identityId)) {
      reviewPriority.set(pr, 1);
      row.classList.add('your-active-discussions');
      const discussions = `${counts.active} active ${counts.active === 1 ? 'discussion' : 'discussions'}`;
      badge = element('span', 'your-active-badge', `Your PR · ${discussions}`);
    } else {
      return;
    }
    badge.setAttribute('role', 'status');
    row.append(badge);
  });
  const ordered = groupPullRequests(prs, state.sortOrder, 'created', reviewPriority);
  const publishedSection = $('#pr-group-published')?.closest('.pr-group');
  if (publishedSection) {
    for (const pr of ordered.published) publishedSection.append(rows.get(pr));
  }
  const draftsSection = $('#pr-group-drafts')?.closest('.pr-group');
  if (draftsSection) {
    for (const pr of ordered.drafts) draftsSection.append(rows.get(pr));
  }
}

async function checkDiscussionCounts(prs, generation, cache) {
  const results = new Array(prs.length);
  let next = 0;
  async function worker() {
    while (generation === state.renderGeneration && next < prs.length) {
      const index = next++;
      try { results[index] = { status: 'fulfilled', value: await discussionCounts(prs[index], cache) }; }
      catch (reason) { results[index] = { status: 'rejected', reason }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, prs.length) }, () => worker()));
  return results;
}

function discussionWarning(text = '') {
  const warning = $('#discussion-warning');
  warning.textContent = text;
  warning.hidden = !text;
}

function updateAuthorWarning() {
  const missing = state.authorFilter !== 'all' && state.prs
    ? state.prs.filter(pr => typeof pr.authorId !== 'string' || !pr.authorId.trim()).length : 0;
  const warning = $('#author-warning');
  warning.textContent = [
    state.identityError,
    missing ? `${missing} ${missing === 1 ? 'pull request has' : 'pull requests have'} no author ID and ${missing === 1 ? 'is' : 'are'} excluded from this filter.` : ''
  ].filter(Boolean).join(' ');
  warning.hidden = !warning.textContent;
}

async function loadIdentity() {
  if (state.identityId) return;
  try {
    const identity = await request('/api/identity');
    if (typeof identity.id !== 'string' || !identity.id.trim()) throw new Error('The authenticated user ID is missing.');
    state.identityId = identity.id;
    state.identityError = '';
    document.querySelectorAll('input[name="author"]:not([value="all"])').forEach(input => { input.disabled = false; });
  } catch (error) {
    state.identityError = `Could not identify your Azure DevOps account: ${error.message} Reload repositories to retry.`;
  }
  updateAuthorWarning();
}

async function renderCurrentPullRequests({ preserveExisting = false } = {}) {
  if (state.prs === null) return;
  const generation = ++state.renderGeneration;
  const cache = state.discussionCache;
  let prs = filterPullRequests(state.prs, state.authorFilter, state.identityId);
  if (state.hideApproved) prs = prs.filter(pr => !isApproved(pr) && !isApprovedByUser(pr, state.identityId));
  const selectedCount = state.repos.filter(repo => state.selected.has(repo.id)).length;
  let failures = [];
  discussionWarning();
  updateAuthorWarning();
  if (state.activeDiscussionsOnly) {
    $('#results-summary').textContent = 'Checking discussion counts…';
    if (!preserveExisting) $('#pr-list').replaceChildren(element('div', 'loading', 'Checking for active discussions…'));
    const results = await checkDiscussionCounts(prs, generation, cache);
    if (generation !== state.renderGeneration) return;
    ({ matching: prs, failures } = partitionActiveDiscussions(prs, results));
    if (failures.length) {
      const reason = failures[0] instanceof Error ? failures[0].message : String(failures[0]);
      discussionWarning(`Could not check discussions for ${failures.length} ${failures.length === 1 ? 'pull request' : 'pull requests'}; excluded from this filter. ${reason} Refresh to retry.`);
    }
  }
  const closed = state.prView !== 'active';
  const count = `${prs.length} ${closed ? 'recently closed' : 'active'} ${prs.length === 1 ? 'pull request' : 'pull requests'}`;
  $('#results-summary').textContent = `${count} across ${selectedCount} ${selectedCount === 1 ? 'repository' : 'repositories'}.`;
  const groups = groupPullRequests(prs, state.sortOrder, closed ? 'closed' : 'created');
  const rendered = renderPullRequests(groups, failures.length > 0, closed);
  return loadDiscussionCounts([...groups.published, ...groups.drafts], rendered.countNodes, generation, cache, rendered.rows);
}

async function monitorPullRequests(selected, results, generation, automatic, cache) {
  notificationTracker.retain(new Set(selected.map(repo => repo.id)));
  if (!notificationsEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
  const countsByRepository = new Map();
  const prs = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  let next = 0;
  let failedCounts = 0;
  async function worker() {
    while (generation === state.generation && next < prs.length) {
      const pr = prs[next++];
      try {
        const counts = await discussionCounts(pr, cache);
        if (!countsByRepository.has(pr.repositoryId)) countsByRepository.set(pr.repositoryId, new Map());
        countsByRepository.get(pr.repositoryId).set(pr.id, counts);
      } catch {
        failedCounts++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, prs.length) }, () => worker()));
  if (generation !== state.generation || !notificationsEnabled || Notification.permission !== 'granted') return;
  const failedRepos = results.filter(result => result.status === 'rejected').length;
  notificationWarning = failedRepos || failedCounts
    ? 'Some notification checks failed; the next refresh will retry.' : '';
  updateNotificationControl();
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const repo = selected[index];
    const events = notificationTracker.update(repo.id, result.value, countsByRepository.get(repo.id) ?? new Map(), state.identityId, automatic);
    for (const { pr, reason } of events) {
      try {
        const notification = new Notification(reason, { body: `${pr.repository} #${pr.id}: ${pr.title}` });
        notification.onclick = () => { window.focus(); notification.close(); };
      } catch (error) {
        notificationWarning = `Could not show a notification: ${error.message}`;
        updateNotificationControl();
      }
    }
  });
}

document.querySelectorAll('input[name="author"]').forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    state.authorFilter = input.value;
    renderCurrentPullRequests();
  });
});

$('#active-discussions-only').addEventListener('change', event => {
  state.activeDiscussionsOnly = event.currentTarget.checked;
  renderCurrentPullRequests();
});

$('#hide-approved').addEventListener('change', event => {
  state.hideApproved = event.currentTarget.checked;
  renderCurrentPullRequests();
});

state.sortOrder = store.get('prdesk.prSort', 'oldest') === 'newest' ? 'newest' : 'oldest';
$('#pr-sort').value = state.sortOrder;
$('#pr-sort').addEventListener('change', event => {
  state.sortOrder = event.currentTarget.value;
  store.set('prdesk.prSort', state.sortOrder);
  renderCurrentPullRequests();
});

const savedView = store.get('prdesk.prView', 'active');
state.prView = ['active', 'closed-24h', 'closed-3d'].includes(savedView) ? savedView : 'active';
$('#pr-view').value = state.prView;
$('#pr-view').addEventListener('change', event => {
  state.prView = event.currentTarget.value;
  store.set('prdesk.prView', state.prView);
  $('#results-title').textContent = state.prView === 'active' ? 'Active pull requests' : 'Recently closed pull requests';
  loadPullRequests();
});
$('#results-title').textContent = state.prView === 'active' ? 'Active pull requests' : 'Recently closed pull requests';

async function loadPullRequests({ automatic = false } = {}) {
  const generation = ++state.generation;
  const selected = state.repos.filter(repo => state.selected.has(repo.id));
  notificationTracker.retain(new Set(selected.map(repo => repo.id)));
  $('#refresh').disabled = !selected.length;
  if (!selected.length) {
    state.prs = null;
    ++state.renderGeneration;
    discussionWarning();
    updateAuthorWarning();
    autoRefresh.stop();
    updateCountdown();
    $('#results-summary').textContent = `Select repositories to see ${state.prView === 'active' ? 'their open' : 'recently closed'} pull requests.`;
    $('#pr-list').replaceChildren(empty('Nothing to review yet', 'Choose repositories on the left to build your view.'));
    return;
  }
  autoRefresh.start();
  updateCountdown();
  message('');
  if (!automatic) {
    state.prs = null;
    ++state.renderGeneration;
    discussionWarning();
    updateAuthorWarning();
  }
  $('#results-summary').textContent = `${automatic ? 'Refreshing' : 'Loading'} ${selected.length} ${selected.length === 1 ? 'repository' : 'repositories'}…`;
  if (!automatic) $('#pr-list').replaceChildren(element('div', 'loading', 'Loading pull requests…'));
  const results = await Promise.allSettled(selected.map(repo => {
    const query = params();
    query.set('repository', repo.id);
    query.set('view', state.prView);
    return request(`/api/pull-requests?${query}`);
  }));
  if (generation !== state.generation) return;
  const view = state.prView;
  const failed = results.flatMap((result, index) => result.status === 'rejected' ? [`${selected[index].name}: ${result.reason.message}`] : []);
  const prs = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  if (failed.length) message(`Could not load ${failed.join('; ')}`);
  if (failed.length === selected.length) {
    if (automatic) $('#results-summary').textContent = 'Automatic refresh failed; showing previous results.';
    else {
      $('#results-summary').textContent = 'Unable to load pull requests.';
      $('#pr-list').replaceChildren(empty('Unable to load pull requests', 'Check the error above and try again.'));
    }
  }
  else {
    state.prs = prs;
    state.discussionCache = new Map();
    await renderCurrentPullRequests({ preserveExisting: automatic });
  }
  if (generation !== state.generation) return;
  if (notificationsEnabled && 'Notification' in window && Notification.permission === 'granted') {
    const activeResults = view === 'active' ? results : await Promise.allSettled(selected.map(repo => {
      const query = params();
      query.set('repository', repo.id);
      query.set('view', 'active');
      return request(`/api/pull-requests?${query}`);
    }));
    if (generation !== state.generation) return;
    await monitorPullRequests(selected, activeResults, generation, automatic,
      view === 'active' ? state.discussionCache : new Map());
  }
}

async function updateSession() {
  let session = await request('/api/session');
  if (!session.signedIn) session = await request('/api/restore', { method: 'POST' });
  if (session.signedIn) {
    if (!session.organization || !session.project) throw new Error('The saved connection is missing its organization or project.');
    state.organization = session.organization;
    state.project = session.project;
    store.set('prdesk.organization', state.organization);
    store.set('prdesk.project', state.project);
  }
  $('#login-section').hidden = session.signedIn;
  $('#workspace').hidden = !session.signedIn;
  $('#logout').hidden = !session.signedIn;
  $('#notification-toggle').hidden = !session.signedIn;
  $('#reload-repositories').hidden = !session.signedIn;
  if (session.signedIn) await loadRepositories();
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const organization = form.elements.organization.value.trim();
  const project = form.elements.project.value.trim();
  button.disabled = true;
  message('');
  try {
    await request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ organization, project, token: form.elements.token.value }) });
    store.set('prdesk.organization', organization); store.set('prdesk.project', project);
    await updateSession();
  } catch (error) { message(error.message); }
  finally { form.elements.token.value = ''; button.disabled = false; }
});

async function loadRepositories() {
  const button = $('#reload-repositories');
  const previousPrs = state.prs;
  const previousDiscussionWarning = $('#discussion-warning').textContent;
  autoRefresh.stop();
  updateCountdown();
  ++state.generation;
  ++state.renderGeneration;
  state.prs = null;
  discussionWarning();
  updateAuthorWarning();
  const selected = state.repos.length
    ? new Set(state.selected)
    : loadSelection(store, state.organization, state.project);
  const hasRepositories = state.repos.length > 0;
  if (!hasRepositories) {
    $('#repo-list').replaceChildren(element('p', 'placeholder', 'Loading repositories…'));
    $('#pr-list').replaceChildren(element('div', 'loading', 'Loading repositories…'));
    $('#results-summary').textContent = 'Loading repositories…';
  }
  button.disabled = true;
  message('');
  try {
    state.repos = await request(`/api/repositories?${params()}`, { method: 'POST' });
    state.repos.sort((a, b) => a.name.localeCompare(b.name));
    state.selected = selected;
    $('#repo-search').disabled = false;
    renderRepositories();
    await loadIdentity();
    await loadPullRequests();
  } catch (error) {
    message(error.message);
    if (hasRepositories) {
      state.prs = previousPrs;
      discussionWarning(previousDiscussionWarning);
    }
    updateAuthorWarning();
    if (hasRepositories && state.repos.some(repo => state.selected.has(repo.id))) { autoRefresh.start(); updateCountdown(); }
    if (!hasRepositories) {
      $('#repo-list').replaceChildren(element('p', 'placeholder', 'Repositories could not be loaded.'));
      $('#results-summary').textContent = 'Reload repositories to continue.';
      $('#pr-list').replaceChildren(empty('Unable to load repositories', 'Check the error above and try again.'));
    }
  } finally { button.disabled = false; }
}

$('#reload-repositories').addEventListener('click', loadRepositories);
$('#refresh').addEventListener('click', () => loadPullRequests());
$('#logout').addEventListener('click', async () => {
  try { await request('/api/logout', { method: 'POST' }); autoRefresh.stop(); location.reload(); } catch (error) { message(error.message); }
});

async function initialize() {
  $('#login-form').elements.organization.value = store.get('prdesk.organization');
  $('#login-form').elements.project.value = store.get('prdesk.project');
  try {
    await updateSession();
  } catch (error) { $('#login-section').hidden = false; message(`Could not restore the saved connection: ${error.message} Connect again.`); }
}
initialize();
