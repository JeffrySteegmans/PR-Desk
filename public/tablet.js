const $ = selector => document.querySelector(selector);
const REFRESH_MS = 60000;
let lastUpdated = null;
let lastData = null;
let repoOptions = [];
let showMine = localStorage.getItem('prdesk.tabletMine') !== 'false';
let view = localStorage.getItem('prdesk.tabletView') === 'stories' ? 'stories' : 'prs';
let onlyMyStories = localStorage.getItem('prdesk.tabletMyStories') === 'true';
let areaFilter = JSON.parse(localStorage.getItem('prdesk.tabletAreas') || '[]');
let stateFilter = JSON.parse(localStorage.getItem('prdesk.tabletStates') || '[]');
let stateOptions = [];
let areaOptions = [];
let repoFilter = localStorage.getItem('prdesk.tabletRepo') || 'all';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function age(from, now) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(from)) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function badge(text, kind) { return element('span', `badge ${kind}`, text); }

function card(pr, now) {
  const active = pr.counts?.active ?? 0;
  const approved = pr.approvals > 0 && pr.rejections === 0;
  const node = element('article', ['card', active ? 'attention' : approved ? 'approved' : '', pr.draft ? 'draft' : ''].join(' ').trim());
  node.dataset.id = pr.id;
  if (active) {
    const count = element('span', 'count-badge', active > 99 ? '99+' : String(active));
    count.title = `${active} active ${active === 1 ? 'thread' : 'threads'}`;
    node.append(count);
    node.classList.add('has-count');
  }
  node.append(element('div', 'title', `#${pr.id} ${pr.title}`));
  node.append(element('div', 'meta', `${pr.mine ? '' : `${pr.author} · `}${pr.repository} · ${pr.source} → ${pr.target} · open ${age(pr.created, now)}`));
  const badges = element('div', 'badges');
  if (pr.draft) badges.append(badge('Draft', 'draft'));
  if (pr.autoComplete) badges.append(badge('Auto-complete', 'auto'));
  if (pr.conflicts) badges.append(badge('Merge conflicts', 'bad'));
  if (pr.counts) {
    const resolved = pr.counts.resolved + pr.counts.wontFix + pr.counts.closed + pr.counts.byDesign;
    if (resolved) badges.append(badge(`${resolved} resolved`, ''));
  }
  if (approved) badges.append(badge(`Approved ×${pr.approvals}`, 'good'));
  if (pr.rejections) badges.append(badge('Changes requested', 'bad'));
  if (!badges.children.length) badges.append(badge('Waiting for review', ''));
  node.append(badges);
  return node;
}

function storyCard(story) {
  const node = element('article', `card story state-${story.state.toLowerCase().replace(/[^a-z]/g, '')}`);
  node.dataset.id = story.id;
  node.dataset.type = 'story';
  node.append(element('span', 'story-id', `#${story.id}`));
  node.append(element('span', 'story-title', story.title));
  node.append(element('span', story.assignedTo ? 'story-assignee' : 'story-assignee unassigned', story.assignedTo || 'Unassigned'));
  node.append(element('span', 'story-estimate', story.estimate == null ? '–' : `${story.estimate}h`));
  return node;
}

function inSelectedAreas(story) {
  return !areaFilter.length || areaFilter.some(area => story.area === area || story.area.startsWith(`${area}\\`));
}
function updateControls(data) {
  if (repoFilter !== 'all' && !data.repositories.some(repo => repo.id === repoFilter)) repoFilter = 'all';
  repoOptions = [{ id: 'all', name: 'All repositories' }, ...data.repositories];
  $('#repo-button').textContent = repoOptions.find(repo => repo.id === repoFilter).name;
  const stories = view === 'stories';
  $('#view-toggle').textContent = stories ? 'Show PRs' : 'Show user stories';
  $('#author-toggle').hidden = stories;
  $('#repo-button').hidden = stories;
  $('#area-button').hidden = !stories;
  $('#state-button').hidden = !stories;
  $('#state-button').textContent = stateFilter.length ? (stateFilter.length === 1 ? stateFilter[0] : `${stateFilter.length} statuses`) : 'All statuses';
  $('#story-owner-toggle').hidden = !stories;
  $('#story-owner-toggle').textContent = onlyMyStories ? 'Show all stories' : 'Show my stories';
  $('#area-button').textContent = areaFilter.length ? (areaFilter.length === 1 ? areaFilter[0].split('\\').pop() : `${areaFilter.length} areas`) : 'All areas';
  $('#author-toggle').textContent = showMine ? "Show others' PRs" : 'Show my PRs';
  $('#title').textContent = stories ? (data.sprint ? `Sprint ${data.sprint}` : 'Sprint user stories') : showMine ? 'My open PRs' : "Others' open PRs";
}

function render(data) {
  lastData = data;
  updateControls(data);
  const now = Date.now();
  const list = $('#list');
  if (view === 'stories') {
    areaOptions = data.areas || [];
    stateOptions = [...new Set((data.userStories || []).map(story => story.state))].sort((a, b) => a.localeCompare(b));
    const stories = (data.userStories || []).filter(story => inSelectedAreas(story) && (!onlyMyStories || story.mine) && (!stateFilter.length || stateFilter.includes(story.state)));
    $('#project').textContent = data.project;
    $('#count').textContent = String(stories.length);
    list.replaceChildren();
    if (!stories.length) list.append(element('div', 'empty', 'No user stories in this sprint'));
    for (const story of stories) list.append(storyCard(story));
    lastUpdated = Date.parse(data.updated);
    showUpdated();
    return;
  }
  const prs = data.pullRequests
    .filter(pr => pr.mine === showMine && (repoFilter === 'all' || pr.repositoryId === repoFilter))
    .sort((a, b) =>
    (a.draft - b.draft) || ((b.counts?.active ?? 0) > 0) - ((a.counts?.active ?? 0) > 0) || Date.parse(a.created) - Date.parse(b.created));
  $('#project').textContent = data.project;
  $('#count').textContent = String(prs.length);
  list.replaceChildren();
  if (!prs.length) list.append(element('div', 'empty', 'No open pull requests 🎉'));
  for (const pr of prs) list.append(card(pr, now));
  lastUpdated = Date.parse(data.updated);
  showUpdated();
}

function showUpdated() {
  if (lastUpdated) $('#updated').textContent = `Updated ${new Date(lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

async function load() {
  try {
    const response = await fetch('/api/tablet', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    render(data);
    $('#notice').hidden = true;
  } catch (error) {
    $('#notice').classList.remove('ok');
    $('#notice').textContent = `Could not refresh: ${error.message} Showing the last data.`;
    $('#notice').hidden = false;
  }
}

let toastTimer;
function toast(text, error) {
  const notice = $('#notice');
  notice.textContent = text;
  notice.classList.toggle('ok', !error);
  notice.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.hidden = true; }, 4000);
}

$('#list').addEventListener('click', async event => {
  const card = event.target.closest('.card');
  if (!card) return;
  try {
    const response = await fetch(`/api/tablet/open?id=${encodeURIComponent(card.dataset.id)}${card.dataset.type ? `&type=${card.dataset.type}` : ''}`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    toast(`Opened #${card.dataset.id} on the PC.`);
  } catch (error) {
    toast(`Could not open on the PC: ${error.message}`, true);
  }
});

$('#view-toggle').addEventListener('click', () => {
  view = view === 'stories' ? 'prs' : 'stories';
  localStorage.setItem('prdesk.tabletView', view);
  if (lastData) render(lastData);
});

$('#story-owner-toggle').addEventListener('click', () => {
  onlyMyStories = !onlyMyStories;
  localStorage.setItem('prdesk.tabletMyStories', String(onlyMyStories));
  if (lastData) render(lastData);
});

$('#author-toggle').addEventListener('click', () => {
  showMine = !showMine;
  localStorage.setItem('prdesk.tabletMine', String(showMine));
  if (lastData) render(lastData);
});

$('#repo-button').addEventListener('click', () => {
  const cards = $('#repo-cards');
  cards.replaceChildren(...repoOptions.map(repo => {
    const card = element('button', repo.id === repoFilter ? 'repo-card selected' : 'repo-card', repo.name);
    card.type = 'button';
    card.dataset.id = repo.id;
    return card;
  }));
  $('#repo-dialog').showModal();
});

$('#repo-cards').addEventListener('click', event => {
  const card = event.target.closest('.repo-card');
  if (!card) return;
  repoFilter = card.dataset.id;
  localStorage.setItem('prdesk.tabletRepo', repoFilter);
  $('#repo-dialog').close();
  if (lastData) render(lastData);
});

$('#repo-close').addEventListener('click', () => $('#repo-dialog').close());

const ring = $('#refresh-countdown');
const remainingArc = ring.querySelector('.countdown-remaining');
let nextAt = Date.now() + REFRESH_MS;
let loading = false;

function drawRing() {
  const remaining = Math.max(0, nextAt - Date.now());
  remainingArc.setAttribute('stroke-dashoffset', String(100 * (1 - remaining / REFRESH_MS)));
  const seconds = Math.ceil(remaining / 1000);
  ring.setAttribute('aria-label', loading ? 'Refreshing' : `Next refresh in ${seconds} seconds`);
}

async function refresh() {
  if (loading) return;
  loading = true;
  ring.classList.add('loading');
  remainingArc.setAttribute('stroke-dashoffset', '75');
  await load();
  loading = false;
  ring.classList.remove('loading');
  nextAt = Date.now() + REFRESH_MS;
  drawRing();
}

ring.addEventListener('click', refresh);

setInterval(() => {
  if (loading) return;
  if (Date.now() >= nextAt) refresh();
  else drawRing();
}, 1000);
setInterval(() => { if (lastUpdated && Date.now() - lastUpdated > 3 * REFRESH_MS) $('#updated').textContent = 'Data is stale'; }, 30000);
refresh();

$('#state-button').addEventListener('click', () => {
  $('#state-cards').replaceChildren(...[...new Set([...stateOptions, ...stateFilter])].map(state => {
    const card = element('button', stateFilter.includes(state) ? 'repo-card selected' : 'repo-card', state);
    card.type = 'button';
    card.dataset.state = state;
    return card;
  }));
  $('#state-dialog').showModal();
});

$('#state-cards').addEventListener('click', event => {
  const card = event.target.closest('.repo-card');
  if (!card) return;
  const state = card.dataset.state;
  stateFilter = stateFilter.includes(state) ? stateFilter.filter(item => item !== state) : [...stateFilter, state];
  card.classList.toggle('selected', stateFilter.includes(state));
  localStorage.setItem('prdesk.tabletStates', JSON.stringify(stateFilter));
});

$('#state-clear').addEventListener('click', () => {
  stateFilter = [];
  localStorage.setItem('prdesk.tabletStates', '[]');
  $('#state-cards').querySelectorAll('.selected').forEach(card => card.classList.remove('selected'));
});

$('#state-close').addEventListener('click', () => $('#state-dialog').close());
$('#state-dialog').addEventListener('close', () => { if (lastData) render(lastData); });

$('#area-button').addEventListener('click', () => {
  const cards = $('#area-cards');
  cards.replaceChildren(...areaOptions.map(area => {
    const card = element('button', areaFilter.includes(area) ? 'repo-card selected' : 'repo-card', area.split('\\').slice(1).join(' › ') || area);
    card.type = 'button';
    card.dataset.path = area;
    return card;
  }));
  $('#area-search').value = '';
  $('#area-dialog').showModal();
});

$('#area-cards').addEventListener('click', event => {
  const card = event.target.closest('.repo-card');
  if (!card) return;
  const path = card.dataset.path;
  areaFilter = areaFilter.includes(path) ? areaFilter.filter(area => area !== path) : [...areaFilter, path];
  card.classList.toggle('selected', areaFilter.includes(path));
  localStorage.setItem('prdesk.tabletAreas', JSON.stringify(areaFilter));
});

$('#area-clear').addEventListener('click', () => {
  areaFilter = [];
  localStorage.setItem('prdesk.tabletAreas', '[]');
  $('#area-cards').querySelectorAll('.selected').forEach(card => card.classList.remove('selected'));
});

$('#area-close').addEventListener('click', () => {
  $('#area-dialog').close();
  if (lastData) render(lastData);
});
$('#area-dialog').addEventListener('cancel', () => setTimeout(() => lastData && render(lastData)));
$('#area-search').addEventListener('input', event => {
  const term = event.target.value.trim().toLowerCase();
  for (const card of $('#area-cards').children) card.hidden = !!term && !card.textContent.toLowerCase().includes(term);
});