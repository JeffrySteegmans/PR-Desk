import http from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { listPullRequests, listMyPullRequests, validOrganization, basicAuthorization, countDiscussionThreads } from './src/devops.js';
import { connectionStore } from './src/connection-store.js';
import { settingsStore } from './src/app-settings.js';

const port = 4177;
const origin = `http://localhost:${port}`;
const sessions = new Map();
const random = () => randomBytes(32).toString('base64url');
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/builds', ['builds.html', 'text/html; charset=utf-8']],
  ['/settings', ['settings.html', 'text/html; charset=utf-8']],
  ['/settings.js', ['settings.js', 'text/javascript; charset=utf-8']],
  ['/builds.js', ['builds.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/preferences.js', ['preferences.js', 'text/javascript; charset=utf-8']],
  ['/pull-requests.js', ['pull-requests.js', 'text/javascript; charset=utf-8']],
  ['/notifications.js', ['notifications.js', 'text/javascript; charset=utf-8']],
  ['/auto-refresh.js', ['auto-refresh.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/tablet', ['tablet.html', 'text/html; charset=utf-8']],
  ['/tablet.js', ['tablet.js', 'text/javascript; charset=utf-8']],
  ['/tablet.css', ['tablet.css', 'text/css; charset=utf-8']]
]);
// Optional LAN host (e.g. 192.168.1.20:4177) from which only the read-only tablet page is served.
const tabletHost = (process.env.PRDESK_TABLET_HOST || '').toLowerCase();
const tabletPaths = new Set(['/tablet', '/tablet.js', '/tablet.css', '/api/tablet']);
const TABLET_CACHE_MS = 30000;

function reply(res, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...headers
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function sessionFor(req) {
  const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('session='));
  return cookie ? sessions.get(cookie.slice(8)) : undefined;
}

async function bodyJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new Error('Request is too large.');
  }
  try { return JSON.parse(body); } catch { throw new Error('Invalid request body.'); }
}

async function devopsRequest(path, token, body) {
  const headers = { Authorization: basicAuthorization(token), Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), redirect: 'manual' });
  if (!response.ok) {
    throw new Error(`Azure DevOps returned ${response.status}. Check the organization, project, PAT permissions and expiration.`);
  }
  return response.json();
}

async function devopsGet(path, token) {
  const data = await devopsRequest(path, token);
  if (!Array.isArray(data.value)) throw new Error('Azure DevOps returned an unexpected response.');
  return data.value;
}

function flattenAreas(node, prefix = '') {
  const path = prefix ? `${prefix}\\${node.name}` : node.name;
  return [path, ...(node.children || []).flatMap(child => flattenAreas(child, path))];
}

// All user stories in the default team's current sprint, plus the project's area paths.
async function devopsUserStories(base, token) {
  const iteration = (await devopsRequest(`${base}/_apis/work/teamsettings/iterations?$timeframe=current&api-version=7.1`, token)).value?.[0];
  const areaTree = await devopsRequest(`${base}/_apis/wit/classificationnodes/areas?$depth=6&api-version=7.1`, token);
  const areas = flattenAreas(areaTree).sort((a, b) => a.localeCompare(b));
  if (!iteration) return { stories: [], areas, sprint: '' };
  const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = 'User Story' AND [System.IterationPath] = '${iteration.path.replaceAll("'", "''")}' ORDER BY [System.Id]`;
  const ids = ((await devopsRequest(`${base}/_apis/wit/wiql?$top=200&api-version=7.1`, token, { query })).workItems || []).map(item => item.id);
  const fields = ['System.Id', 'System.Title', 'System.AreaPath', 'System.State', 'System.AssignedTo', 'Microsoft.VSTS.Scheduling.OriginalEstimate'];
  const stories = [];
  for (let i = 0; i < ids.length; i += 100) {
    const data = await devopsRequest(`${base}/_apis/wit/workitems?ids=${ids.slice(i, i + 100).join(',')}&fields=${fields.join(',')}&api-version=7.1`, token);
    stories.push(...(data.value || []).map(item => ({
      id: item.id, title: item.fields['System.Title'] || '', area: item.fields['System.AreaPath'] || '', state: item.fields['System.State'] || '',
      assignedTo: item.fields['System.AssignedTo']?.displayName || '',
      assignedToId: item.fields['System.AssignedTo']?.id || '',
      estimate: item.fields['Microsoft.VSTS.Scheduling.OriginalEstimate'] ?? null,
      url: `${base}/_workitems/edit/${item.id}`
    })));
  }
  return { stories, areas, sprint: iteration.name };
}

async function devopsIdentity(path, token) {
  const data = await devopsRequest(path, token);
  if (typeof data.authenticatedUser?.id !== 'string' || !data.authenticatedUser.id.trim()) {
    throw new Error('Azure DevOps did not return the authenticated user ID.');
  }
  return data.authenticatedUser.id;
}

function projectBase(org, project) {
  if (!validOrganization(org) || typeof project !== 'string' || !project.trim() || project.length > 200) {
    throw new Error('Enter a valid organization and project.');
  }
  return `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project.trim())}`;
}

const chromePath = ['ProgramFiles', 'ProgramFiles(x86)', 'LocalAppData']
  .map(name => process.env[name] && `${process.env[name]}\\Google\\Chrome\\Application\\chrome.exe`)
  .find(path => path && existsSync(path));
const chromeProfile = process.env.PRDESK_CHROME_PROFILE || 'Default';
const run = (file, args) => new Promise((resolve, reject) => execFile(file, args, error => error ? reject(error) : resolve()));
// Opens in the installed Chrome web app when an app ID is saved in settings, otherwise in the default browser.
const openOnPc = (url, chromeAppId) => chromeAppId && chromePath
  ? run(chromePath, [`--profile-directory=${chromeProfile}`, `--app-id=${chromeAppId}`, `--app-launch-url-for-shortcuts-menu-item=${url}`])
  : run('rundll32', ['url.dll,FileProtocolHandler', url]);

export function createHandler(get = devopsGet, store = connectionStore, getIdentity = devopsIdentity, open = openOnPc, settings = settingsStore, getUserStories = devopsUserStories) {
let tabletCache = null;
return async function handler(req, res) {
  try {
    const host = String(req.headers.host || '').toLowerCase();
    const fromTablet = !!tabletHost && host === tabletHost;
    if (host !== `localhost:${port}` && !fromTablet) return reply(res, 403, { error: 'Invalid host.' });
    const url = new URL(req.url, origin);
    const tabletOpen = req.method === 'POST' && url.pathname === '/api/tablet/open';
    if (fromTablet && !tabletOpen && (req.method !== 'GET' || !tabletPaths.has(url.pathname))) return reply(res, 403, { error: 'Not available on this address.' });
    if (tabletOpen) {
      if (req.headers.origin !== `http://${host}`) return reply(res, 403, { error: 'Invalid request origin.' });
      const id = Number(url.searchParams.get('id'));
      const story = url.searchParams.get('type') === 'story';
      const pr = (story ? tabletCache?.body.userStories : tabletCache?.body.pullRequests)?.find(p => p.id === id);
      if (!pr) return reply(res, 404, { error: `${story ? 'User story' : 'Pull request'} not found. Wait for the next refresh.` });
      await open(pr.url, (await settings.load()).chromeAppId);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/tablet') {
      if (!tabletCache || Date.now() - tabletCache.time > TABLET_CACHE_MS) {
        const saved = await store.load();
        if (!saved) return reply(res, 503, { error: 'Connect PR Desk on the host computer first.' });
        const base = projectBase(saved.organization, saved.project);
        const call = path => get(path, saved.token);
        const identity = await getIdentity(`https://dev.azure.com/${encodeURIComponent(saved.organization)}/_apis/connectionData?connectOptions=0&lastChangeId=-1&lastChangeId64=-1`, saved.token);
        const prs = await listMyPullRequests(base, identity, call);
        const { repositoryIds } = await settings.load();
        const repositories = (await call(`${base}/_apis/git/repositories?api-version=7.1`))
          .filter(repo => !repo.isDisabled && repositoryIds.includes(repo.id))
          .map(repo => ({ id: repo.id, name: repo.name }))
          .sort((a, b) => a.name.localeCompare(b.name));
        const others = (await Promise.all(repositories.map(repo => listPullRequests(base, repo.id, call))))
          .flat().filter(pr => pr.createdBy?.id !== identity);
        let sprintData = { stories: [], areas: [], sprint: '' };
        try { sprintData = await getUserStories(base, saved.token); } catch (error) { console.error('User stories failed:', error.message); }
        const mineIds = new Set(prs.map(pr => pr.pullRequestId));
        const items = await Promise.all([...prs, ...others.filter(pr => !mineIds.has(pr.pullRequestId))].map(async pr => {
          let counts = null;
          try {
            counts = countDiscussionThreads(await call(`${base}/_apis/git/repositories/${encodeURIComponent(pr.repository?.id)}/pullRequests/${pr.pullRequestId}/threads?api-version=7.1`));
          } catch { /* show the PR without discussion counts */ }
          return {
            id: pr.pullRequestId, title: pr.title, repository: pr.repository?.name || '', repositoryId: pr.repository?.id || '',
            mine: mineIds.has(pr.pullRequestId), author: pr.createdBy?.displayName || '',
            source: pr.sourceRefName?.replace(/^refs\/heads\//, '') || '',
            target: pr.targetRefName?.replace(/^refs\/heads\//, '') || '',
            url: `${base}/_git/${encodeURIComponent(pr.repository?.id)}/pullrequest/${pr.pullRequestId}`,
            created: pr.creationDate, draft: !!pr.isDraft, autoComplete: !!pr.autoCompleteSetBy,
                        conflicts: pr.mergeStatus === 'conflicts',
            approvals: (pr.reviewers || []).filter(r => r.vote >= 5).length,
            rejections: (pr.reviewers || []).filter(r => r.vote < 0).length,
            counts
          };
        }));
        tabletCache = { time: Date.now(), body: { updated: new Date().toISOString(), project: `${saved.organization} / ${saved.project}`, pullRequests: items, userStories: sprintData.stories.map(({ assignedToId, ...story }) => ({ ...story, mine: !!assignedToId && assignedToId === identity })), areas: sprintData.areas, sprint: sprintData.sprint, repositories } };
      }
      return reply(res, 200, tabletCache.body);
    }
    if (tabletCache && url.pathname === '/api/logout') tabletCache = null;
    if (files.has(url.pathname) && req.method === 'GET') {
      const [name, type] = files.get(url.pathname);
      return reply(res, 200, await readFile(new URL(`./public/${name}`, import.meta.url)), type);
    }
    if (req.method === 'POST' && req.headers.origin !== origin) return reply(res, 403, { error: 'Invalid request origin.' });
    if (url.pathname === '/api/settings' && req.method === 'GET') return reply(res, 200, await settings.load());
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const { chromeAppId } = await bodyJson(req);
      const value = typeof chromeAppId === 'string' ? chromeAppId.trim() : chromeAppId;
      await settings.save({ chromeAppId: value });
      return reply(res, 200, { chromeAppId: value });
    }
    if (url.pathname === '/api/selection' && req.method === 'POST') {
      const { repositoryIds } = await bodyJson(req);
      await settings.save({ repositoryIds });
      tabletCache = null;
      return reply(res, 200, { repositoryIds });
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const { organization, project, token } = await bodyJson(req);
      if (typeof token !== 'string' || !token || token.length > 1024 || /\s/.test(token)) {
        return reply(res, 400, { error: 'Enter a valid personal access token.' });
      }
      const base = projectBase(organization, project);
      await get(`${base}/_apis/git/repositories?api-version=7.1`, token);
      await store.save({ organization, project, token });
      const id = random();
      sessions.set(id, { token, organization, project });
      return reply(res, 200, { signedIn: true }, undefined, {
        'Set-Cookie': `session=${id}; HttpOnly; SameSite=Lax; Path=/`
      });
    }
    const session = sessionFor(req);
    if (url.pathname === '/api/session' && req.method === 'GET') {
      return reply(res, 200, session
        ? { signedIn: true, organization: session.organization, project: session.project }
        : { signedIn: false });
    }
    if (url.pathname === '/api/restore' && req.method === 'POST') {
      if (session) return reply(res, 200, { signedIn: true });
      const saved = await store.load();
      if (!saved) return reply(res, 200, { signedIn: false });
      const base = projectBase(saved.organization, saved.project);
      await get(`${base}/_apis/git/repositories?api-version=7.1`, saved.token);
      const id = random();
      sessions.set(id, { token: saved.token, organization: saved.organization, project: saved.project });
      return reply(res, 200, { signedIn: true, organization: saved.organization, project: saved.project }, undefined, {
        'Set-Cookie': `session=${id}; HttpOnly; SameSite=Lax; Path=/`
      });
    }
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      await store.clear();
      sessions.clear();
      return reply(res, 200, { ok: true }, undefined, { 'Set-Cookie': 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }
    if (!session) return reply(res, 401, { error: 'Connect to load repositories.' });
    if (req.method === 'GET' && url.pathname === '/api/identity') {
      projectBase(session.organization, session.project);
      const base = `https://dev.azure.com/${encodeURIComponent(session.organization)}`;
      const identity = await getIdentity(`${base}/_apis/connectionData?connectOptions=0&lastChangeId=-1&lastChangeId64=-1`, session.token);
      if (typeof identity !== 'string' || !identity.trim()) throw new Error('Azure DevOps did not return the authenticated user ID.');
      return reply(res, 200, { id: identity });
    }
    if (req.method === 'POST' && url.pathname === '/api/repositories') {
      const organization = url.searchParams.get('organization');
      const project = url.searchParams.get('project');
      const base = projectBase(organization, project);
      const repos = await get(`${base}/_apis/git/repositories?api-version=7.1`, session.token);
      if (organization !== session.organization || project !== session.project) {
        await store.save({ organization, project, token: session.token });
        session.organization = organization;
        session.project = project;
      }
      return reply(res, 200, repos.filter(repo => !repo.isDisabled).map(repo => ({ id: repo.id, name: repo.name })));
    }
    if (req.method === 'GET' && url.pathname === '/api/pull-requests') {
      const base = projectBase(url.searchParams.get('organization'), url.searchParams.get('project'));
      const repository = url.searchParams.get('repository');
      if (!repository || !/^[0-9a-f-]{36}$/i.test(repository)) return reply(res, 400, { error: 'Invalid repository ID.' });
      const view = url.searchParams.get('view') || 'active';
      const windows = { 'closed-24h': 24 * 60 * 60 * 1000, 'closed-3d': 3 * 24 * 60 * 60 * 1000 };
      if (view !== 'active' && !Object.hasOwn(windows, view)) return reply(res, 400, { error: 'Invalid pull request view.' });
      const cutoff = view === 'active' ? null : Date.now() - windows[view];
      const minTime = cutoff === null ? null : new Date(cutoff).toISOString();
      const statuses = view === 'active' ? ['active'] : ['completed', 'abandoned'];
      const prs = (await Promise.all(statuses.map(status =>
        listPullRequests(base, repository, path => get(path, session.token), status, minTime)
      ))).flat();
      const recent = cutoff === null ? prs : prs.filter(pr => {
        const closed = Date.parse(pr.closedDate);
        return Number.isFinite(closed) && closed >= cutoff;
      });
      return reply(res, 200, recent.map(pr => ({
        id: pr.pullRequestId, title: pr.title, author: pr.createdBy?.displayName || 'Unknown author',
        authorId: typeof pr.createdBy?.id === 'string' && pr.createdBy.id.trim() ? pr.createdBy.id : null,
        created: pr.creationDate, closed: pr.closedDate, status: String(pr.status || '').toLowerCase(), draft: !!pr.isDraft, autoComplete: !!pr.autoCompleteSetBy,
        reviewers: (Array.isArray(pr.reviewers) ? pr.reviewers : []).map(r => ({ id: typeof r.id === 'string' ? r.id : null, vote: Number(r.vote) || 0 })),
        source: pr.sourceRefName?.replace(/^refs\/heads\//, '') || '',
        target: pr.targetRefName?.replace(/^refs\/heads\//, '') || '',
        repository: pr.repository?.name || '',
        repositoryId: repository,
        url: `${base}/_git/${encodeURIComponent(pr.repository?.id || repository)}/pullrequest/${pr.pullRequestId}`
      })));
    }
    if (req.method === 'GET' && url.pathname === '/api/builds') {
      const base = projectBase(url.searchParams.get('organization'), url.searchParams.get('project'));
      const builds = await get(`${base}/_apis/build/builds?statusFilter=notStarted,inProgress&queryOrder=queueTimeAscending&$top=200&api-version=7.1`, session.token);
      const orgBase = `https://dev.azure.com/${encodeURIComponent(session.organization)}`;
      const pending = new Map();
      const poolIds = [...new Set(builds.filter(b => b.status === 'notStarted').map(b => b.queue?.pool?.id).filter(Number.isInteger))];
      await Promise.all(poolIds.map(async poolId => {
        try {
          const requests = await get(`${orgBase}/_apis/distributedtask/pools/${poolId}/jobrequests?completedRequestCount=0&api-version=7.1`, session.token);
          pending.set(poolId, requests.filter(r => !r.result && !r.assignTime && !r.receiveTime)
            .sort((a, b) => Date.parse(a.queueTime) - Date.parse(b.queueTime)));
        } catch { /* fall back to the order within this project */ }
      }));
      const position = build => {
        const requests = pending.get(build.queue?.pool?.id);
        if (!requests) return null;
        const index = requests.findIndex(r => String(r.owner?.id) === String(build.id));
        return index < 0 ? null : { position: index + 1, total: requests.length };
      };
      return reply(res, 200, builds.map(build => ({
        queuePosition: position(build)?.position ?? null,
        queueTotal: position(build)?.total ?? null,
        id: build.id, number: build.buildNumber || String(build.id),
        status: String(build.status || '').toLowerCase(),
        pipeline: build.definition?.name || 'Unknown pipeline',
        repository: build.repository?.name || '',
        branch: String(build.sourceBranch || '').replace(/^refs\/heads\//, ''),
        reason: build.reason || '',
        requestedBy: build.requestedFor?.displayName || 'Unknown',
        requestedById: typeof build.requestedFor?.id === 'string' && build.requestedFor.id.trim() ? build.requestedFor.id : null,
        queued: build.queueTime, started: build.startTime || null,
        queue: build.queue?.name || build.queue?.pool?.name || '',
        url: `${base}/_build/results?buildId=${encodeURIComponent(build.id)}`
      })));
    }
    if (req.method === 'GET' && url.pathname === '/api/discussion-counts') {
      const base = projectBase(url.searchParams.get('organization'), url.searchParams.get('project'));
      const repository = url.searchParams.get('repository');
      const pullRequest = url.searchParams.get('pullRequest');
      if (!repository || !/^[0-9a-f-]{36}$/i.test(repository) || !pullRequest || !/^[1-9]\d{0,14}$/.test(pullRequest)) {
        return reply(res, 400, { error: 'Invalid repository or pull request ID.' });
      }
      const threads = await get(`${base}/_apis/git/repositories/${repository}/pullRequests/${pullRequest}/threads?api-version=7.1`, session.token);
      return reply(res, 200, countDiscussionThreads(threads));
    }
    return reply(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error(error);
    return reply(res, 500, { error: error.message || 'An unexpected error occurred.' });
  }
};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bindAddress = tabletHost ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(port, bindAddress, () => {
    console.log(`PR viewer running at ${origin}`);
    if (tabletHost) console.log(`Tablet page available at http://${tabletHost}/tablet`);
  });
}
