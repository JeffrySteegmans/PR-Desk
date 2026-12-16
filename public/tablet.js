const $ = selector => document.querySelector(selector);
const REFRESH_MS = 60000;
let lastUpdated = null;
let lastData = null;
let repoOptions = [];
let showMine = localStorage.getItem('prdesk.tabletMine') !== 'false';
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
  node.append(element('div', 'title', `#${pr.id} ${pr.title}`));
  node.append(element('div', 'meta', `${pr.mine ? '' : `${pr.author} · `}${pr.repository} · ${pr.source} → ${pr.target} · open ${age(pr.created, now)}`));
  const badges = element('div', 'badges');
  if (pr.draft) badges.append(badge('Draft', 'draft'));
  if (pr.autoComplete) badges.append(badge('Auto-complete', 'auto'));
  if (active) badges.append(badge(`${active} active ${active === 1 ? 'thread' : 'threads'}`, 'active'));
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

function updateControls(data) {
  if (repoFilter !== 'all' && !data.repositories.some(repo => repo.id === repoFilter)) repoFilter = 'all';
  repoOptions = [{ id: 'all', name: 'All repositories' }, ...data.repositories];
  $('#repo-button').textContent = repoOptions.find(repo => repo.id === repoFilter).name;
  $('#author-toggle').textContent = showMine ? "Show others' PRs" : 'Show my PRs';
  $('#title').textContent = showMine ? 'My open pull requests' : "Others' open pull requests";
}

function render(data) {
  lastData = data;
  updateControls(data);
  const now = Date.now();
  const prs = data.pullRequests
    .filter(pr => pr.mine === showMine && (repoFilter === 'all' || pr.repositoryId === repoFilter))
    .sort((a, b) =>
    (a.draft - b.draft) || ((b.counts?.active ?? 0) > 0) - ((a.counts?.active ?? 0) > 0) || Date.parse(a.created) - Date.parse(b.created));
  $('#project').textContent = data.project;
  $('#count').textContent = String(prs.length);
  const list = $('#list');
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
    const response = await fetch(`/api/tablet/open?id=${encodeURIComponent(card.dataset.id)}`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    toast(`Opened #${card.dataset.id} on the PC.`);
  } catch (error) {
    toast(`Could not open on the PC: ${error.message}`, true);
  }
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

setInterval(() => {
  if (loading) return;
  if (Date.now() >= nextAt) refresh();
  else drawRing();
}, 1000);
setInterval(() => { if (lastUpdated && Date.now() - lastUpdated > 3 * REFRESH_MS) $('#updated').textContent = 'Data is stale'; }, 30000);
refresh();
