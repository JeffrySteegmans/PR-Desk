import { hasActiveDiscussionByAuthor, isPossiblyApprovable } from './pull-requests.js';

export function createNotificationTracker() {
  const repositories = new Map();
  return {
    retain(repositoryIds) {
      for (const id of repositories.keys()) {
        if (!repositoryIds.has(id)) repositories.delete(id);
      }
    },
    reset() { repositories.clear(); },
    update(repositoryId, prs, countsById, identityId, notify) {
      const previous = repositories.get(repositoryId);
      const current = new Map();
      const events = [];
      for (const pr of prs) {
        const old = previous?.get(pr.id);
        const counts = countsById.get(pr.id);
        let highlight = old?.highlight;
        if (counts) {
          if (!pr.draft && isPossiblyApprovable(counts)) highlight = 'possibly approvable';
          else if (hasActiveDiscussionByAuthor(pr, counts, identityId)) highlight = 'active discussions';
          else if (identityId || pr.draft || counts.active === 0) highlight = null;
        }
        current.set(pr.id, { highlight });
        if (!notify || !previous) continue;
        if (!old) events.push({ pr, reason: 'New pull request' });
        else if (highlight && old.highlight !== undefined && highlight !== old.highlight) {
          events.push({ pr, reason: highlight === 'possibly approvable' ? 'Possibly approvable' : 'Your PR has active discussions' });
        }
      }
      repositories.set(repositoryId, current);
      return events;
    }
  };
}
