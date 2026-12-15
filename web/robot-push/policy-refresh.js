// One request and one fixed proof deadline per feed. A transport outage is
// different from an explicit denial. Neither errors nor retries renew proof.
export const DECISION_TTL = 10_000;
const POLL = 3_000;
const authKeys = new Set(['radar-settings-token','radar-test-token','radar-settings-signed-out']);

export function retryable(status) {
  return status === 0 || status === 408 || status === 429 || status >= 500 && status < 600;
}

// Local counters only. Never persist or transmit profiles, content, URLs or exceptions.
function record(channel, status, elapsed) {
  const root = document.documentElement;
  if (!root?.dataset) return;
  const key = channel === 'feed' ? 'messageRuleTiming' : 'cardRuleTiming';
  let previous;
  try { previous = JSON.parse(root.dataset[key] || '{}'); } catch { previous = {}; }
  const ms = Math.max(0, Math.round(elapsed));
  root.dataset[key] = JSON.stringify({
    status, ms, maxMs: Math.max(previous.maxMs || 0, ms),
    requests: (previous.requests || 0) + 1, failures: (previous.failures || 0) + Number(status !== 200),
    timeouts: (previous.timeouts || 0) + Number(status === 'timeout'),
    lastFailure: status === 200 ? previous.lastFailure : status,
  });
}

export function createPolicyRefresh({channel, token, endpoint, reset, accept, unavailable, retrying, publish}) {
  let identity = token(), request = null, poll, expiration, starts = -Infinity, validUntil = 0;
  let failures = 0, nextTry = 0;
  reset(identity);

  function cancel() {
    clearTimeout(poll);
    clearTimeout(expiration);
    const old = request;
    request = null;
    old?.controller.abort();
    starts = -Infinity;
    validUntil = nextTry = failures = 0;
  }
  function sync() {
    const next = token();
    if (next === identity) return false;
    cancel();
    identity = next;
    reset(next);
    queueMicrotask(refresh);
    return true;
  }
  function revoke() {
    cancel();
    identity = token();
    reset(identity);
    publish();
    // Profile transitions can finish updating storage in the current task.
    queueMicrotask(refresh);
  }
  function plan(delay) {
    clearTimeout(poll);
    if (!document.hidden && endpoint(identity)) poll = setTimeout(refresh, delay);
  }
  function expire() {
    if (!validUntil) return;
    if (Date.now() < validUntil) {
      expiration = setTimeout(expire, validUntil - Date.now());
      return;
    }
    validUntil = 0;
    unavailable('expired', true);
    publish();
    if (!request) plan(Math.max(0, nextTry - Date.now()));
  }
  function wake() {
    const changed = sync();
    if (changed || validUntil && Date.now() >= validUntil) {
      if (changed) publish();
      else expire();
    }
    refresh();
  }
  async function refresh() {
    if (sync()) publish();
    const path = endpoint(identity);
    if (!path || request || document.hidden) return;
    const now = Date.now();
    if (now < nextTry) { plan(nextTry - now); return; }
    // Focus, pageshow and the first snapshot often arrive in the same frame.
    if (now >= starts && now - starts < 250) {
      plan(POLL - (now - starts));
      return;
    }
    clearTimeout(poll);
    const own = {auth: identity, controller: new AbortController()};
    request = own;
    starts = now;
    const current = () => request === own && token() === own.auth;
    // In steady state leave room for a second attempt before the 10s deadline.
    // A cold load without a prior decision still gets the full 7s.
    const timeout = setTimeout(() => own.controller.abort(), validUntil > now ? 4500 : 7000);
    let status = 0, valid = false, receivedAt;
    const t = performance.now();
    try {
      const response = await fetch('/radar/push-test/api/' + path, {
        headers: own.auth ? {Authorization:'Bearer ' + own.auth} : {},
        cache:'no-store', redirect:'error', signal:own.controller.signal
      });
      if (!current()) return;
      status = response.status;
      if (!response.ok) return;
      const body = await response.json();
      if (!current() || own.controller.signal.aborted) return;
      receivedAt = Date.now();
      accept(body, receivedAt, own.auth);
      valid = true;
    } catch {
      // A broken or malformed successful response is never authority to show rows.
      if (status >= 200 && status < 300) status = 'invalid';
    } finally {
      clearTimeout(timeout);
      if (request === own) {
        request = null;
        if (sync()) {
          publish();
        } else {
          const end = Date.now();
          if (own.controller.signal.aborted) status = 'timeout';
          record(channel, valid ? 200 : status, performance.now() - t);
          if (valid) {
            failures = nextTry = 0;
            validUntil = receivedAt + DECISION_TTL;
            clearTimeout(expiration);
            expiration = setTimeout(expire, Math.max(0, validUntil - end));
            plan(Math.max(1000, POLL - (end - now)));
          } else {
            const transient = status === 'timeout' || retryable(status);
            if (!transient || end >= validUntil) {
              clearTimeout(expiration);
              validUntil = 0;
              unavailable(status, transient);
            } else retrying?.();
            const delay = transient ? Math.min(POLL, 500 * 2 ** Math.min(failures++, 3)) : POLL;
            nextTry = end + delay;
            plan(delay);
          }
          publish();
        }
      }
    }
  }
  window.addEventListener('storage', event => {
    if (!event.key || event.key === 'radar-rules-revision') revoke();
    else if (authKeys.has(event.key)) wake();
  });
  document.addEventListener('radar-profile-changing', revoke);
  document.addEventListener('radar-rules-saved', revoke);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(poll);
    else wake();
  });
  // The two reads can share an account lock on the server.
  plan(channel === 'cards' ? 100 : 0);
  return {
    sync, revoke, wake,
    changed() {
      if (Date.now() - starts >= 1000) refresh();
    }
  };
}
