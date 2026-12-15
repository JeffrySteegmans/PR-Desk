function creationTime(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? Infinity : time;
}

export function isPossiblyApprovable(counts) {
  const total = counts.resolved + counts.wontFix + counts.closed + counts.byDesign;
  return total > 0 && counts.active === 0 && counts.pending === 0 && counts.unknown === 0;
}

export function hasActiveDiscussionByAuthor(pr, counts, identityId) {
  return !pr.draft
    && counts.active > 0
    && typeof identityId === 'string'
    && identityId.trim().length > 0
    && typeof pr.authorId === 'string'
    && pr.authorId.toLowerCase() === identityId.toLowerCase();
}

export function groupPullRequests(prs, order = 'oldest', dateField = 'created', reviewPriority = new Map()) {
  const compare = (a, b) => {
    const readiness = (reviewPriority.get(b) ?? 0) - (reviewPriority.get(a) ?? 0);
    if (readiness !== 0) return readiness;
    const first = creationTime(a[dateField]);
    const second = creationTime(b[dateField]);
    if (first === second) return 0;
    if (first === Infinity) return 1;
    if (second === Infinity) return -1;
    return order === 'newest' ? second - first : first - second;
  };
  return {
    published: prs.filter(pr => !pr.draft).sort(compare),
    drafts: prs.filter(pr => pr.draft).sort(compare)
  };
}

export function isApprovedByUser(pr, identityId) {
  if (typeof identityId !== 'string' || !identityId.trim() || !Array.isArray(pr.reviewers)) return false;
  const me = identityId.toLowerCase();
  return pr.reviewers.some(r => typeof r.id === 'string' && r.id.toLowerCase() === me && r.vote >= 5);
}

export function isApproved(pr) {
  if (!Array.isArray(pr.reviewers)) return false;
  return pr.reviewers.some(r => r.vote >= 5) && !pr.reviewers.some(r => r.vote < 0);
}

export function filterPullRequests(prs, filter, identityId) {
  if (filter === 'all') return prs;
  if ((filter !== 'mine' && filter !== 'others') || !identityId) {
    throw new Error('An authenticated user is required for author filters.');
  }

  const currentUser = identityId.toLowerCase();
  return prs.filter(pr => {
    if (typeof pr.authorId !== 'string' || !pr.authorId.trim()) return false;
    const mine = pr.authorId.toLowerCase() === currentUser;
    return filter === 'mine' ? mine : !mine;
  });
}

export function partitionActiveDiscussions(prs, results) {
  const matching = [];
  const failures = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') failures.push(result.reason);
    else if (result.value.active > 0) matching.push(prs[index]);
  });
  return { matching, failures };
}
