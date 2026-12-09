export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export function createAutoRefresh(refresh, onError, clock = globalThis) {
  let timeout = null;
  let nextRefresh = null;
  let running = false;
  const now = () => clock.performance?.now() ?? Date.now();
  function schedule() {
    nextRefresh = now() + REFRESH_INTERVAL_MS;
    timeout = clock.setTimeout(async () => {
      schedule();
      if (running) return;
      running = true;
      try { await refresh(); }
      catch (error) { onError(error); }
      finally { running = false; }
    }, REFRESH_INTERVAL_MS);
  }
  return {
    start() {
      if (timeout !== null) return;
      schedule();
    },
    stop() {
      if (timeout !== null) clock.clearTimeout(timeout);
      timeout = null;
      nextRefresh = null;
    },
    remaining() {
      return nextRefresh === null ? null : Math.max(0, nextRefresh - now());
    },
    isRunning() { return running; }
  };
}
