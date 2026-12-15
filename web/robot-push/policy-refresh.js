// One request and one fixed proof deadline per feed. A transport outage is
// different from an explicit denial. Neither errors nor retries renew proof.
export const DECISION_TTL = 10_000;
// A longer display-only window is allowed for what is already on screen.
// It is never a decision for new data, a new identity or a rule edit.
export const SNAPSHOT_TTL = 60_000;
export function snapshotLabel(at) {
  return '已过期 · ' + new Date(at + 8 * 3600000).toISOString().slice(11, 19) + ' 快照';
}
const POLL = 3_000;
const authKeys = new Set(['radar-settings-token','radar-test-token','radar-settings-signed-out']);

export function retryable(status) {
  return status === 0 || status === 408 || status === 429 || status >= 500 && status < 600;
}

// A stalled browser connection can also stall both subsequent HTTP reads.
// Race just the slow checks against an independent, one-shot same-origin
// connection. Only the existing per-account decision service can grant access.
// Both transports belong to the same request and the same absolute deadline.
const RECHECK_AFTER = 1200;
const CHECKS = {feed: 'message-decisions', cards: 'card-decisions'};

async function readDecision(own, channel, path, current) {
  const {signal} = own.controller;
  const primary = new AbortController();
  let socket, timer, closed = false, httpFinished = false;
  const active = () => !closed && !signal.aborted && current();
  function clean() {
    closed = true;
    clearTimeout(timer);
    if (socket) {
      socket.onmessage = socket.onopen = socket.onerror = socket.onclose = null;
      try { socket.close(); } catch { /* Already closed. */ }
    }
    if (!httpFinished && !primary.signal.aborted) primary.abort();
  }
  const http = async () => {
    const response = await fetch('/radar/push-test/api/' + path, {
      headers: own.auth ? {Authorization: 'Bearer ' + own.auth} : {},
      cache: 'no-store', redirect: 'error', signal: primary.signal
    });
    if (!response.ok || !active()) return {status: response.status};
    try { return {status: response.status, body: await response.json()}; }
    catch { return {status: 'invalid'}; }
  };
  let onAbort, startBackup, httpFailed = false, backupFailed = false;
  const alternative = new Promise(resolve => {
    onAbort = () => { clean(); resolve({status: 'timeout'}); };
    signal.addEventListener('abort', onAbort, {once:true});
    if (!own.auth || CHECKS[channel] !== path || typeof window.WebSocket !== 'function' ||
        window.location?.protocol !== 'https:') return;
    // Do not send a token through a redirect, in a URL or in a subprotocol.
    const failed = () => {
      backupFailed = true;
      if (httpFailed) resolve({status:0});
    };
    startBackup = () => {
      clearTimeout(timer);
      if (socket || backupFailed) return;
      if (!active() || document.hidden || window.navigator?.onLine === false) return failed();
      try {
        const host = window.location.host;
        const url = 'wss://' + host + '/radar/push-test/api/rule-recheck';
        own.recheck = true;
        socket = new window.WebSocket(url);
        socket.onerror = socket.onclose = failed;
        socket.onopen = () => {
          if (!active() || document.hidden || socket.url !== url) {
            socket.close();
            return;
          }
          try { socket.send(JSON.stringify({channel, token: own.auth})); }
          catch { socket.close(); }
        };
        socket.onmessage = event => {
          if (!active() || typeof event.data !== 'string') return;
          let packet;
          try { packet = JSON.parse(event.data); } catch { return; }
          // A transient fallback failure must not cancel a healthy primary.
          if (![200,401,403].includes(packet?.status)) return;
          resolve({status:packet.status, body:packet.data, rechecked:true});
        };
      } catch { failed(); }
    };
    timer = setTimeout(startBackup, RECHECK_AFTER);
  });
  try {
    const first = http().finally(() => { httpFinished = true; }).catch(() => {
      // A connection reset can precede the slow-request timer. Try the
      // alternative immediately, but never retry explicit HTTP refusals here.
      if (!active() || !startBackup || backupFailed) return {status:0};
      httpFailed = true;
      startBackup();
      return alternative;
    });
    return await Promise.race([first, alternative]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    clean();
  }
}

// Local counters only. Never persist or transmit profiles, content, URLs or exceptions.
function record(channel, status, elapsed, own) {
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
    rechecks: (previous.rechecks || 0) + Number(!!own.recheck),
    recovered: (previous.recovered || 0) + Number(!!own.rechecked && status === 200),
    lastFailureAt: status === 200 ? previous.lastFailureAt : Date.now(),
    lastFailure: status === 200 ? previous.lastFailure : status,
  });
}

export function createPolicyRefresh({channel, token, endpoint, reset, accept, unavailable, retrying, publish}) {
  let identity = token(), request = null, poll, expiration, starts = -Infinity, validUntil = 0;
  let failures = 0, nextTry = 0;
  let lastConfirmed = null, displayDeadline;
  reset(identity);

  function forget() {
    clearTimeout(displayDeadline);
    lastConfirmed = null;
  }
  function snapshotAt(now=Date.now()) {
    if (lastConfirmed === null || !identity || token() !== identity) return null;
    const age = now - lastConfirmed;
    return age >= DECISION_TTL && age < SNAPSHOT_TTL ? lastConfirmed : null;
  }
  function retire() {
    if (lastConfirmed === null) return;
    const remaining = lastConfirmed + SNAPSHOT_TTL - Date.now();
    if (remaining > 0) {
      displayDeadline = setTimeout(retire, remaining);
      return;
    }
    forget();
    publish();
  }
  function cancel() {
    forget();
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
    if (lastConfirmed !== null && Date.now() - lastConfirmed >= SNAPSHOT_TTL) retire();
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
      const result = await readDecision(own, channel, path, current);
      if (!current() || own.controller.signal.aborted) return;
      status = result.status;
      own.rechecked = result.rechecked;
      if (status !== 200) return;
      receivedAt = Date.now();
      accept(result.body, receivedAt, own.auth);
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
          record(channel, valid ? 200 : status, performance.now() - t, own);
          if (valid) {
            failures = nextTry = 0;
            forget();
            if (own.auth) {
              lastConfirmed = receivedAt;
              displayDeadline = setTimeout(retire, Math.max(0, receivedAt + SNAPSHOT_TTL - end));
            }
            validUntil = receivedAt + DECISION_TTL;
            clearTimeout(expiration);
            expiration = setTimeout(expire, Math.max(0, validUntil - end));
            plan(Math.max(1000, POLL - (end - now)));
          } else {
            const transient = status === 'timeout' || retryable(status);
            if (!transient) forget();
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
  window.addEventListener('online', () => {
    nextTry = 0;
    wake();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(poll);
    else wake();
  });
  // The two reads can share an account lock on the server.
  plan(channel === 'cards' ? 100 : 0);
  return {
    sync, revoke, wake, snapshotAt,
    changed() {
      if (Date.now() - starts >= 1000) refresh();
    }
  };
}
