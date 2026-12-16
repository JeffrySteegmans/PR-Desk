export function validOrganization(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/i.test(value);
}

export function basicAuthorization(token) {
  return `Basic ${Buffer.from(`:${token}`, 'utf8').toString('base64')}`;
}

export function countDiscussionThreads(threads) {
  const counts = { active: 0, pending: 0, resolved: 0, wontFix: 0, closed: 0, byDesign: 0, unknown: 0 };
  const statuses = {
    '0': 'unknown', '1': 'active', '2': 'resolved', '3': 'wontFix', '4': 'closed', '5': 'byDesign', '6': 'pending',
    unknown: 'unknown', active: 'active', fixed: 'resolved', wontfix: 'wontFix', closed: 'closed', bydesign: 'byDesign', pending: 'pending'
  };
  for (const thread of threads) {
    if (thread.isDeleted) continue;
    if (!Array.isArray(thread.comments)) throw new Error('Azure DevOps returned a discussion without its comments.');
    if (!thread.comments.some(comment => !comment.isDeleted && (comment.commentType === 'text' || comment.commentType === 1))) continue;
    const key = String(thread.status ?? 'unknown').toLowerCase();
    const status = Object.hasOwn(statuses, key) ? statuses[key] : 'unknown';
    counts[status]++;
  }
  return counts;
}

export async function listMyPullRequests(base, creatorId, get) {
  if (typeof creatorId !== 'string' || !/^[0-9a-f-]{36}$/i.test(creatorId)) throw new Error('A valid creator ID is required.');
  const all = [];
  const pageSize = 100;
  for (let skip = 0; ; skip += pageSize) {
    const page = await get(`${base}/_apis/git/pullrequests?searchCriteria.status=active&searchCriteria.creatorId=${creatorId}&$top=${pageSize}&$skip=${skip}&api-version=7.1`);
    all.push(...page);
    if (page.length < pageSize) return all;
  }
}

export async function listPullRequests(base, repository, get, status = 'active', minTime = null) {
  if (!['active', 'completed', 'abandoned'].includes(status)) {
    throw new Error('Unsupported pull request status.');
  }
  if (minTime !== null && (!['completed', 'abandoned'].includes(status) || !Number.isFinite(Date.parse(minTime)))) {
    throw new Error('A valid close-time filter is required.');
  }
  const all = [];
  const pageSize = 100;
  for (let skip = 0; ; skip += pageSize) {
    const timeFilter = minTime === null ? '' :
      `&searchCriteria.queryTimeRangeType=closed&searchCriteria.minTime=${encodeURIComponent(minTime)}`;
    const page = await get(`${base}/_apis/git/repositories/${encodeURIComponent(repository)}/pullrequests?searchCriteria.status=${status}${timeFilter}&$top=${pageSize}&$skip=${skip}&api-version=7.1`);
    all.push(...page);
    if (page.length < pageSize) return all;
  }
}
