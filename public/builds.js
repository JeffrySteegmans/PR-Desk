const $ = selector => document.querySelector(selector);
const REFRESH_MS = 60000;
let session = null;
let currentUserId = '';

const themeToggle = $('#theme-toggle');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
function read(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
let savedTheme = read('prdesk.theme');
if (savedTheme !== 'dark' && savedTheme !== 'light') savedTheme = '';
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
applyTheme(savedTheme || (systemTheme.matches ? 'dark' : 'light'));
themeToggle.addEventListener('click', () => {
  savedTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(savedTheme);
  try { localStorage.setItem('prdesk.theme', savedTheme); } catch { /* preference not saved */ }
});

function message(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
}

async function request(path, options) {
  const response = await fetch(path, { ...options, headers: { Origin: location.origin, ...options?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function duration(from, now) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

let runningOpen = false;

function buildRow(build, now, mine, position, total) {
  const row = element('div', mine ? 'pr-row mine' : 'pr-row');
  const content = element('div', 'pr-content');
  const title = element('a', 'pr-title', `${build.pipeline} · ${build.number}`);
  title.href = build.url;
  title.target = '_blank';
  title.rel = 'noopener noreferrer';
  const meta = element('div', 'pr-meta');
  meta.append(
    element('span', 'repo-name', build.repository || 'No repository'),
    element('span', '', mine ? `Requested by ${build.requestedBy} (you)` : `Requested by ${build.requestedBy}`),
    element('span', '', build.status === 'inprogress'
      ? `Running for ${duration(build.started || build.queued, now)}`
      : `Waiting ${duration(build.queued, now)}`)
  );
  if (build.queue) meta.append(element('span', '', `Pool: ${build.queue}`));
  content.append(title, meta);
  if (build.branch) content.append(element('div', 'branch', build.branch));
  row.append(content);
  if (position) {
    const marker = element('span', 'timeline-marker', String(position));
    marker.title = `Position ${position} of ${total} in the queue`;
    marker.setAttribute('aria-label', marker.title);
    row.prepend(marker);
    row.classList.add('timeline-row');
  } else {
    row.append(element('span', 'pr-status running', 'Running'));
  }
  return row;
}

function render(builds) {
  const list = $('#build-list');
  list.replaceChildren();
  const now = Date.now();
  const running = builds.filter(b => b.status === 'inprogress');
  const queued = builds.filter(b => b.status !== 'inprogress');
  $('#results-summary').textContent = `${builds.length} ${builds.length === 1 ? 'build' : 'builds'}: ${running.length} running, ${queued.length} queued.`;
  if (!builds.length) {
    const empty = element('div', 'empty');
    empty.append(element('strong', '', 'The build queue is empty'), element('p', '', 'No builds are queued or running.'));
    list.append(empty);
    return;
  }
  const isMine = build => !!currentUserId && build.requestedById === currentUserId;

  const details = element('details', 'build-section running-section');
  details.open = runningOpen;
  details.addEventListener('toggle', () => { runningOpen = details.open; });
  const summary = element('summary', 'section-title', `Running (${running.length})`);
  details.append(summary);
  if (!running.length) details.append(element('p', 'section-empty', 'No builds are running.'));
  for (const build of running) details.append(buildRow(build, now, isMine(build)));
  list.append(details);

  const section = element('section', 'build-section queue-section');
  section.append(element('h3', 'section-title', `Queue (${queued.length})`));
  if (!queued.length) section.append(element('p', 'section-empty', 'No builds are waiting.'));
  const timeline = element('div', 'timeline');
  queued.forEach((build, index) => timeline.append(buildRow(build, now, isMine(build), build.queuePosition ?? index + 1, build.queueTotal ?? queued.length)));
  section.append(timeline);
  list.append(section);
}
async function load(automatic = false) {
  try {
    if (!session) {
      session = await request('/api/session');
      if (!session.signedIn) session = await request('/api/restore', { method: 'POST' });
      if (!session.signedIn) {
        $('#results-summary').textContent = 'Not connected.';
        message('Connect on the pull requests page first.');
        return;
      }
      if (!session.organization) session = await request('/api/session');
      $('#project-name').textContent = `${session.organization} / ${session.project}`;
    }
    const query = new URLSearchParams({ organization: session.organization, project: session.project });
    if (!currentUserId) {
      try { currentUserId = (await request('/api/identity')).id; } catch { /* highlight is optional */ }
    }
    render(await request(`/api/builds?${query}`));
    message('');
  } catch (error) {
    message(`Could not load builds: ${error.message} The token needs Build (read) permission.`);
    if (!automatic) $('#results-summary').textContent = 'Unable to load builds.';
  }
}

$('#refresh').addEventListener('click', () => load());
setInterval(() => { if (!document.hidden) load(true); }, REFRESH_MS);
load();
