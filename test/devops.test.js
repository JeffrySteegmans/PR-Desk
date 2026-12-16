import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basicAuthorization, countDiscussionThreads, listPullRequests, validOrganization } from '../src/devops.js';
import { createConnectionStore } from '../src/connection-store.js';
import { loadSelection, saveSelection, orderRepositories, filterRepositories } from '../public/preferences.js';
import { createAutoRefresh } from '../public/auto-refresh.js';
import { createNotificationTracker } from '../public/notifications.js';
import { groupPullRequests, hasActiveDiscussionByAuthor, isPossiblyApprovable, filterPullRequests, partitionActiveDiscussions } from '../public/pull-requests.js';
import { createHandler } from '../server.js';

test('fetches all pages of active pull requests', async () => {
  const requests = [];
  const result = await listPullRequests('https://dev.azure.com/org/project', 'repo', async url => {
    requests.push(url);
    return requests.length === 1 ? Array.from({ length: 100 }, (_, id) => ({ id })) : [{ id: 100 }];
  });
  assert.equal(result.length, 101);
  assert.match(requests[0], /searchCriteria.status=active/);
  assert.match(requests[1], /\$skip=100/);
});

test('fetches completed and abandoned pull requests by status', async () => {
  const requests = [];
  const get = async url => {
    requests.push(url);
    return [];
  };
  await listPullRequests('https://dev.azure.com/org/project', 'repo', get, 'completed');
  await listPullRequests('https://dev.azure.com/org/project', 'repo', get, 'abandoned');
  assert.match(requests[0], /searchCriteria.status=completed/);
  assert.match(requests[1], /searchCriteria.status=abandoned/);
  await assert.rejects(listPullRequests('https://dev.azure.com/org/project', 'repo', get, 'all'), /Unsupported pull request status/);
  await listPullRequests('https://dev.azure.com/org/project', 'repo', get, 'completed', '2026-04-01T10:00:00.000Z');
  assert.match(requests[2], /searchCriteria.queryTimeRangeType=closed/);
  assert.match(requests[2], /searchCriteria.minTime=2026-04-01T10%3A00%3A00.000Z/);
});

test('rejects organization names that could change the request host or path', () => {
  assert.equal(validOrganization('my-org'), true);
  assert.equal(validOrganization('evil.com/path'), false);
  assert.equal(validOrganization('../other'), false);
});

test('encodes a PAT as Azure DevOps Basic authentication with an empty username', () => {
  assert.equal(basicAuthorization('sample-token'), `Basic ${Buffer.from(':sample-token').toString('base64')}`);
});

test('counts discussions once by status and excludes deleted or system-only activity', () => {
  const text = { commentType: 'text' };
  const threads = [
    { status: 'active', comments: [text, text, { commentType: 'system' }] },
    { status: 'pending', comments: [text] },
    { status: 'fixed', comments: [text] },
    { status: 'wontFix', comments: [text] },
    { status: 'closed', comments: [text] },
    { status: 5, comments: [text] },
    { status: 'unrecognized', comments: [text] },
    { status: 'active', isDeleted: true, comments: [text] },
    { status: 'active', comments: [{ commentType: 'system' }] },
    { status: 'active', comments: [{ ...text, isDeleted: true }] }
  ];
  assert.deepEqual(countDiscussionThreads(threads), {
    active: 1, pending: 1, resolved: 1, wontFix: 1, closed: 1, byDesign: 1, unknown: 1
  });
  assert.throws(() => countDiscussionThreads([{ status: 'active' }]), /without its comments/);
});

test('Windows encryption persists, replaces and removes a connection', { skip: process.platform !== 'win32' }, async () => {
  const path = fileURLToPath(new URL(`./connection-${randomBytes(8).toString('hex')}.dat`, import.meta.url));
  const store = createConnectionStore(path);
  const sample = { token: 'synthetic-token', project: 'project', organization: 'org' };
  try {
    await store.save(sample);
    const encrypted = await readFile(path, 'utf8');
    assert.equal(encrypted.includes('synthetic-token'), false);
    assert.deepEqual(await createConnectionStore(path).load(), sample);
    await store.save({ ...sample, project: 'other' });
    assert.deepEqual(await store.load(), { ...sample, project: 'other' });
  } finally { await store.clear(); }
  assert.equal(await store.load(), null);
});

test('repository selections persist independently for each project', () => {
  const values = new Map();
  const store = { get: (key, fallback) => values.get(key) ?? fallback, set: (key, value) => values.set(key, value) };
  saveSelection(store, 'org', 'first', new Set(['one', 'two']));
  saveSelection(store, 'org', 'second', new Set(['three']));
  assert.deepEqual([...loadSelection(store, 'org', 'first')], ['one', 'two']);
  assert.deepEqual([...loadSelection(store, 'org', 'second')], ['three']);
  assert.deepEqual([...loadSelection(store, 'org', 'missing')], []);
});

test('selected repositories appear first and retain their alphabetical order', () => {
  const repos = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Charlie' }, { id: 'd', name: 'Delta' }];
  const ids = selection => orderRepositories(repos, new Set(selection)).map(repo => repo.id);
  assert.deepEqual(ids(['b', 'd']), ['b', 'd', 'a', 'c']);
  assert.deepEqual(ids(['c']), ['c', 'a', 'b', 'd']);
  assert.deepEqual(ids([]), ['a', 'b', 'c', 'd']);
  assert.deepEqual(repos.map(repo => repo.id), ['a', 'b', 'c', 'd']);
});

test('repository search filters names case-insensitively without changing selection order', () => {
  const repos = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Alphabet' }];
  const selected = new Set(['c']);
  const ordered = orderRepositories(repos, selected);
  assert.deepEqual(filterRepositories(ordered, '  ALP  ').map(repo => repo.id), ['c', 'a']);
  assert.deepEqual(filterRepositories(ordered, 'missing'), []);
  assert.deepEqual(filterRepositories(ordered, '').map(repo => repo.id), ['c', 'a', 'b']);
  assert.deepEqual([...selected], ['c']);
});

test('pull requests are grouped and sorted by creation time in either direction', () => {
  const prs = [
    { id: 1, draft: true, created: '2026-03-01T10:00:00Z' },
    { id: 2, draft: false, created: '2026-04-01T10:00:00Z' },
    { id: 3, draft: true, created: '2026-01-01T10:00:00Z' },
    { id: 4, draft: false, created: '2026-02-01T10:00:00Z' },
    { id: 5, draft: false, created: null },
    { id: 6, draft: true, created: 'invalid' }
  ];
  const groups = groupPullRequests(prs);
  assert.deepEqual(groups.published.map(pr => pr.id), [4, 2, 5]);
  assert.deepEqual(groups.drafts.map(pr => pr.id), [3, 1, 6]);
  const newest = groupPullRequests(prs, 'newest');
  assert.deepEqual(newest.published.map(pr => pr.id), [2, 4, 5]);
  assert.deepEqual(newest.drafts.map(pr => pr.id), [1, 3, 6]);
  assert.deepEqual(prs.map(pr => pr.id), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(groupPullRequests([]), { published: [], drafts: [] });
  const closed = [
    { id: 7, draft: false, closed: '2026-04-03T10:00:00Z' },
    { id: 8, draft: false, closed: '2026-04-01T10:00:00Z' }
  ];
  assert.deepEqual(groupPullRequests(closed, 'newest', 'closed').published.map(pr => pr.id), [7, 8]);
});

test('discussed pull requests with only resolved threads stay above the regular date sort', () => {
  const older = { id: 1, draft: false, created: '2026-01-01T10:00:00Z' };
  const newer = { id: 2, draft: false, created: '2026-04-01T10:00:00Z' };
  const draft = { id: 3, draft: true, created: '2026-03-01T10:00:00Z' };
  const ownActive = { id: 4, draft: false, created: '2026-02-01T10:00:00Z' };
  const reviewPriority = new Map([[older, 2], [ownActive, 1]]);
  assert.deepEqual(groupPullRequests([newer, draft, ownActive, older], 'newest', 'created', reviewPriority), {
    published: [older, ownActive, newer],
    drafts: [draft]
  });
  assert.equal(isPossiblyApprovable({ active: 0, pending: 0, resolved: 1, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 }), true);
  assert.equal(isPossiblyApprovable({ active: 0, pending: 0, resolved: 0, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 }), false);
  assert.equal(isPossiblyApprovable({ active: 0, pending: 1, resolved: 1, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 }), false);
  assert.equal(isPossiblyApprovable({ active: 0, pending: 0, resolved: 1, wontFix: 0, closed: 0, byDesign: 0, unknown: 1 }), false);
});

test('active discussions are highlighted only on published PRs owned by the current user', () => {
  const counts = { active: 2 };
  assert.equal(hasActiveDiscussionByAuthor({ authorId: 'USER-1', draft: false }, counts, 'user-1'), true);
  assert.equal(hasActiveDiscussionByAuthor({ authorId: 'USER-2', draft: false }, counts, 'user-1'), false);
  assert.equal(hasActiveDiscussionByAuthor({ authorId: 'USER-1', draft: true }, counts, 'user-1'), false);
  assert.equal(hasActiveDiscussionByAuthor({ authorId: 'USER-1', draft: false }, { active: 0 }, 'user-1'), false);
  assert.equal(hasActiveDiscussionByAuthor({ authorId: 'USER-1', draft: false }, counts, null), false);
});

test('notification tracker reports new PRs and newly highlighted PRs only after the baseline', () => {
  const tracker = createNotificationTracker();
  const own = { id: 1, authorId: 'me', draft: false };
  const other = { id: 2, authorId: 'other', draft: false };
  const draft = { id: 3, authorId: 'me', draft: true };
  const clear = { active: 0, pending: 0, resolved: 0, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 };
  const active = { ...clear, active: 1 };
  const resolved = { ...clear, resolved: 1 };
  const update = (prs, counts, notify = true) => tracker.update('repo', prs, new Map(counts), 'me', notify);
  assert.deepEqual(update([own, other], [[1, clear], [2, clear]]), []);
  assert.deepEqual(update([own, other, draft], [[1, active], [2, resolved], [3, active]]).map(event => [event.pr.id, event.reason]), [
    [1, 'Your PR has active discussions'], [2, 'Possibly approvable'], [3, 'New pull request']
  ]);
  assert.deepEqual(update([own, other, draft], [[1, active], [2, resolved], [3, active]]), []);
  assert.deepEqual(update([own, other], [[1, resolved], [2, clear]], false), []);
  assert.deepEqual(update([own, other], [[1, resolved], [2, clear]]), []);
  assert.deepEqual(update([own, other], [[1, active], [2, clear]]).map(event => event.pr.id), [1]);
});

test('notification tracker preserves known state on failed counts and baselines newly selected repositories', () => {
  const tracker = createNotificationTracker();
  const pr = { id: 1, authorId: 'me', draft: false };
  const clear = { active: 0, pending: 0, resolved: 0, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 };
  const active = { ...clear, active: 1 };
  const update = (repo, counts) => tracker.update(repo, [pr], counts, 'me', true);
  assert.deepEqual(update('a', new Map([[1, clear]])), []);
  assert.deepEqual(update('a', new Map()), []);
  assert.equal(update('a', new Map([[1, active]])).length, 1);
  assert.deepEqual(update('b', new Map()), []);
  assert.deepEqual(update('b', new Map([[1, active]])), []);
  tracker.retain(new Set(['b']));
  assert.deepEqual(update('a', new Map([[1, active]])), []);
  tracker.reset();
  assert.deepEqual(update('b', new Map([[1, active]])), []);
});

test('author filters use identity IDs and exclude unknown authors', () => {
  const prs = [
    { id: 1, authorId: 'ABC', author: 'Same name' },
    { id: 2, authorId: 'different', author: 'Same name' },
    { id: 3, authorId: null }
  ];
  assert.deepEqual(filterPullRequests(prs, 'all', null).map(pr => pr.id), [1, 2, 3]);
  assert.deepEqual(filterPullRequests(prs, 'mine', 'abc').map(pr => pr.id), [1]);
  assert.deepEqual(filterPullRequests(prs, 'others', 'abc').map(pr => pr.id), [2]);
  assert.throws(() => filterPullRequests(prs, 'mine', null), /authenticated user/);
});

test('active discussion filtering keeps matches and reports unavailable counts', () => {
  const prs = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const failure = new Error('offline');
  const result = partitionActiveDiscussions(prs, [
    { status: 'fulfilled', value: { active: 2 } },
    { status: 'fulfilled', value: { active: 0 } },
    { status: 'rejected', reason: failure }
  ]);
  assert.deepEqual(result.matching, [prs[0]]);
  assert.deepEqual(result.failures, [failure]);
});

test('auto-refresh runs every five minutes without overlapping and stops when disabled', async () => {
  const jobs = new Map();
  let next = 0;
  let time = 0;
  const clock = {
    performance: { now: () => time },
    setTimeout(callback, delay) { const id = ++next; jobs.set(id, { callback, delay }); return id; },
    clearTimeout(id) { jobs.delete(id); }
  };
  let calls = 0;
  let finish;
  const errors = [];
  const timer = createAutoRefresh(() => { calls++; return new Promise(resolve => { finish = resolve; }); }, error => errors.push(error), clock);
  timer.start();
  timer.start();
  assert.equal(jobs.size, 1);
  const job = [...jobs.values()][0];
  assert.equal(job.delay, 300000);
  assert.equal(timer.remaining(), 300000);
  time += 150000;
  assert.equal(timer.remaining(), 150000);
  time += 160000;
  assert.equal(timer.remaining(), 0);
  jobs.clear();
  const running = job.callback();
  assert.equal(timer.remaining(), 300000);
  assert.equal(timer.isRunning(), true);
  const overlapping = [...jobs.values()][0];
  time += 300000;
  jobs.clear();
  await overlapping.callback();
  assert.equal(calls, 1);
  finish();
  await running;
  assert.equal(timer.isRunning(), false);
  const nextJob = [...jobs.values()][0];
  time += 300000;
  jobs.clear();
  const second = nextJob.callback();
  assert.equal(calls, 2);
  finish();
  await second;
  timer.stop();
  assert.equal(jobs.size, 0);
  assert.equal(timer.remaining(), null);
  assert.deepEqual(errors, []);
});

test('auto-refresh reports failures and continues running', async () => {
  let callback;
  const clock = { setTimeout(fn) { callback = fn; return 1; }, clearTimeout() {} };
  const errors = [];
  let attempts = 0;
  const timer = createAutoRefresh(async () => { attempts++; throw new Error('offline'); }, error => errors.push(error.message), clock);
  timer.start();
  await callback();
  await callback();
  assert.equal(attempts, 2);
  assert.deepEqual(errors, ['offline', 'offline']);
});

test('saves, restores and removes a validated connection', async () => {
  const calls = [];
  const closedWithin24Hours = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
  const closedWithinThreeDays = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const closedEarlier = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  let saved = null;
  let identityAvailable = true;
  const store = {
    async save(connection) { saved = { ...connection }; },
    async load() { return saved; },
    async clear() { saved = null; }
  };
  const server = http.createServer(createHandler(async (url, token) => {
    calls.push({ url, token });
    if (token !== 'valid-test-token') throw new Error('Azure DevOps returned 401.');
    if (url.includes('/threads?')) return [{ status: 'fixed', comments: [{ commentType: 'text' }, { commentType: 'text' }] }];
    if (url.includes('/pullrequests?searchCriteria.status=completed')) return [
      { pullRequestId: 3, title: 'Completed recently', status: 'completed', closedDate: closedWithin24Hours },
      { pullRequestId: 4, title: 'Completed earlier', status: 'completed', closedDate: closedEarlier }
    ];
    if (url.includes('/pullrequests?searchCriteria.status=abandoned')) return [
      { pullRequestId: 5, title: 'Abandoned recently', status: 'abandoned', closedDate: closedWithinThreeDays }
    ];
    if (url.includes('/pullrequests?')) return [
      { pullRequestId: 1, title: 'Mine', createdBy: { id: 'test-identity-id', displayName: 'Me' } },
      { pullRequestId: 2, title: 'Unknown' }
    ];
    return [{ id: 'repository-id', name: 'Repository' }];
  }, store, async (url, token) => {
    calls.push({ url, token });
    if (!identityAvailable) throw new Error('Identity unavailable.');
    return 'test-identity-id';
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const call = (path, method, data, cookie) => new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path, method,
      headers: { Host: 'localhost:4177', Origin: 'http://localhost:4177', ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' }
    }, response => {
      let body = '';
      response.on('data', chunk => body += chunk);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(body) }));
    });
    request.on('error', reject);
    request.end(data === undefined ? undefined : JSON.stringify(data));
  });
  try {
    const invalid = await call('/api/login', 'POST', { organization: 'org', project: 'project', token: 'wrong' });
    assert.equal(invalid.status, 500);
    assert.equal(invalid.headers['set-cookie'], undefined);
    const login = await call('/api/login', 'POST', { organization: 'org', project: 'project', token: 'valid-test-token' });
    assert.equal(login.status, 200);
    assert.deepEqual(login.body, { signedIn: true });
    assert.equal(JSON.stringify(login.body).includes('valid-test-token'), false);
    assert.deepEqual(saved, { organization: 'org', project: 'project', token: 'valid-test-token' });
    assert.match(calls[1].url, /^https:\/\/dev\.azure\.com\/org\/project\/_apis\/git\/repositories/);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    assert.deepEqual((await call('/api/session', 'GET', undefined, cookie)).body, { signedIn: true, organization: 'org', project: 'project' });
    assert.equal((await call('/api/identity', 'GET')).status, 401);
    assert.deepEqual((await call('/api/identity', 'GET', undefined, cookie)).body, { id: 'test-identity-id' });
    assert.match(calls.at(-1).url, /^https:\/\/dev\.azure\.com\/org\/_apis\/connectionData\?/);
    identityAvailable = false;
    assert.equal((await call('/api/identity', 'GET', undefined, cookie)).status, 500);
    identityAvailable = true;
    const validSaved = saved;
    saved = { ...saved, token: 'expired-test-token' };
    const failedRestore = await call('/api/restore', 'POST');
    assert.equal(failedRestore.status, 500);
    assert.equal(failedRestore.headers['set-cookie'], undefined);
    saved = validSaved;
    const restored = await call('/api/restore', 'POST');
    assert.deepEqual(restored.body, { signedIn: true, organization: 'org', project: 'project' });
    assert.equal(JSON.stringify(restored.body).includes('valid-test-token'), false);
    const restoredCookie = restored.headers['set-cookie'][0].split(';')[0];
    const otherProject = await call('/api/repositories?organization=org&project=other', 'POST', undefined, restoredCookie);
    assert.equal(otherProject.status, 200);
    assert.equal(saved.project, 'other');
    const repo = '12345678-1234-1234-1234-123456789abc';
    const pullRequests = await call(`/api/pull-requests?organization=org&project=project&repository=${repo}`, 'GET', undefined, cookie);
    assert.equal(pullRequests.status, 200);
    assert.deepEqual(pullRequests.body.map(pr => pr.authorId), ['test-identity-id', null]);
    const closedToday = await call(`/api/pull-requests?organization=org&project=project&repository=${repo}&view=closed-24h`, 'GET', undefined, cookie);
    assert.deepEqual(closedToday.body.map(pr => pr.id), [3]);
    assert.equal(closedToday.body[0].status, 'completed');
    assert.equal(closedToday.body[0].closed, closedWithin24Hours);
    assert.ok(calls.some(({ url }) => url.includes('searchCriteria.queryTimeRangeType=closed') && url.includes('searchCriteria.status=completed')));
    const closedThreeDays = await call(`/api/pull-requests?organization=org&project=project&repository=${repo}&view=closed-3d`, 'GET', undefined, cookie);
    assert.deepEqual(closedThreeDays.body.map(pr => pr.id), [3, 5]);
    assert.equal(closedThreeDays.body[1].status, 'abandoned');
    assert.equal((await call(`/api/pull-requests?organization=org&project=project&repository=${repo}&view=unknown`, 'GET', undefined, cookie)).status, 400);
    const counts = await call(`/api/discussion-counts?organization=org&project=project&repository=${repo}&pullRequest=42`, 'GET', undefined, cookie);
    assert.equal(counts.status, 200);
    assert.equal(counts.body.resolved, 1);
    assert.match(calls.at(-1).url, /\/pullRequests\/42\/threads\?api-version=7\.1$/);
    assert.equal((await call(`/api/discussion-counts?organization=org&project=project&repository=${repo}&pullRequest=abc`, 'GET', undefined, cookie)).status, 400);
    await call('/api/logout', 'POST', undefined, cookie);
    assert.equal(saved, null);
    assert.equal((await call('/api/session', 'GET', undefined, cookie)).body.signedIn, false);
    assert.equal((await call('/api/repositories?organization=org&project=project', 'POST', undefined, cookie)).status, 401);
    assert.deepEqual((await call('/api/restore', 'POST')).body, { signedIn: false });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('tablet endpoint lists my active PRs using the saved connection', async () => {
  const me = '11111111-2222-3333-4444-555555555555';
  const urls = [];
  const opened = [];
  const appIds = [];
  const store = { async load() { return { organization: 'org', project: 'proj', token: 'tok' }; } };
  const server = http.createServer(createHandler(async url => {
    urls.push(url);
    if (url.includes('/threads?')) return [{ status: 'active', comments: [{ commentType: 'text' }] }];
    return [{ pullRequestId: 7, title: 'Mine', repository: { id: 'r1', name: 'Repo' }, reviewers: [{ vote: 10 }], creationDate: '2026-01-01T00:00:00Z', sourceRefName: 'refs/heads/a', targetRefName: 'refs/heads/main' }];
  }, store, async () => me, async (url, appId) => { opened.push(url); appIds.push(appId); }, { async load() { return { chromeAppId: 'a'.repeat(32), repositoryIds: [] }; } }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const body = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/tablet', headers: { Host: 'localhost:4177' } }, response => {
        let data = '';
        response.on('data', chunk => data += chunk);
        response.on('end', () => resolve(JSON.parse(data)));
      }).on('error', reject);
    });
    assert.equal(body.pullRequests[0].counts.active, 1);
    assert.equal(body.pullRequests[0].approvals, 1);
    assert.equal(body.pullRequests[0].mine, true);
    assert.deepEqual(body.repositories, []);
    assert.ok(urls[0].includes(`searchCriteria.creatorId=${me}`));
    const post = (path, origin) => new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port: server.address().port, path, method: 'POST', headers: { Host: 'localhost:4177', Origin: origin } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject).end();
    });
    assert.equal(await post('/api/tablet/open?id=999', 'http://localhost:4177'), 404);
    assert.equal(await post('/api/tablet/open?id=7', 'http://evil.example'), 403);
    assert.equal(await post('/api/tablet/open?id=7', 'http://localhost:4177'), 200);
    assert.deepEqual(opened, ['https://dev.azure.com/org/proj/_git/r1/pullrequest/7']);
    assert.deepEqual(appIds, ['a'.repeat(32)]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
