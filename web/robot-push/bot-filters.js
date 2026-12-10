const endpoint = '/radar/push-test/api/bot-filters';
const revisionKey = 'radar-bot-filters-revision';
const exchanges = ['BINANCE', 'BYBIT', 'BITGET', 'GATE', 'OKX', 'ASTER', 'HYPERLIQUID'];
const strategies = ['SF', 'FS', 'FF', 'SS'];
const empty = () => ({symbol: '', minRank: null, strategies: [], buyExchanges: [], sellExchanges: []});
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const eventName = 'radar-bot-filters-changed';
let scope, view, watching = false, published = '';
const finishing = new Map();

export function botProfileToken() {
  try {
    return localStorage.getItem('radar-settings-signed-out') ? '' :
      localStorage.getItem('radar-settings-token') || localStorage.getItem('radar-test-token') || '';
  } catch { return ''; }
}

function current() {
  const auth = botProfileToken();
  if (scope?.auth !== auth) {
    const previous = scope;
    if (previous) clearTimeout(previous.timer);
    scope = finishing.get(auth) || {auth, filters: empty(), ready: !auth, pending: {}, busy: false, timer: null, status: ''};
    finishing.delete(auth);
    if (previous?.auth && (previous.busy || Object.keys(previous.pending).length)) {
      finishing.set(previous.auth, previous);
      if (Object.keys(previous.pending).length) void sync(previous);
    }
    published = '';
    const initial = scope;
    queueMicrotask(() => { if (scope === initial) { publish(); void sync(initial); } });
  }
  return scope;
}

export function getBotFilters() { return current().filters; }
export function botFiltersReady() { return current().ready; }

function publish() {
  const {filters, ready} = scope;
  const key = JSON.stringify([filters, ready]);
  view?.paint();
  if (published === key) return;
  published = key;
  window.dispatchEvent(new CustomEvent(eventName, {detail: {filters, ready}}));
}

// Keep unacknowledged edits through reloads, isolated by browser tab and by
// profile. The storage key contains a digest, never the bearer credential.
async function restoreDraft(own) {
  if (own.checkedDraft) return;
  own.checkedDraft = true;
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(own.auth)));
    own.draftKey = 'radar-bot-filter-draft-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    const draft = JSON.parse(sessionStorage.getItem(own.draftKey) || '{}');
    const fields = empty();
    for (const key of Object.keys(fields)) {
      if (Object.hasOwn(draft, key)) own.pending[key] = draft[key];
    }
  } catch { /* A restricted storage environment still saves directly to the server. */ }
}

function storeDraft(own) {
  if (!own.draftKey) return;
  try {
    const edits = {...own.sending, ...own.pending};
    if (Object.keys(edits).length) sessionStorage.setItem(own.draftKey, JSON.stringify(edits));
    else sessionStorage.removeItem(own.draftKey);
  } catch { /* Keep the in-memory retry queue. */ }
}

async function sync(own) {
  if (!own.auth || own.busy) return;
  clearTimeout(own.timer);
  own.busy = true;
  await restoreDraft(own);
  const changes = own.ready && Object.keys(own.pending).length ? own.pending : null;
  own.sending = changes;
  if (changes) own.pending = {};
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let ok = false;
  try {
    const response = await fetch(endpoint, {
      method: changes ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + own.auth,
        ...(changes ? {'Content-Type': 'application/json'} : {})},
      body: changes ? JSON.stringify({changes}) : undefined,
      cache: 'no-store', redirect: 'error', signal: controller.signal, keepalive: !!changes
    });
    if (!response.ok) throw Error('sync');
    const {filters} = await response.json();
    if (!filters || typeof filters.symbol !== 'string' ||
        !(filters.minRank === null || Number.isSafeInteger(filters.minRank)) ||
        !['strategies', 'buyExchanges', 'sellExchanges'].every(field => Array.isArray(filters[field]))) throw Error('format');
    own.filters = {...filters, ...own.pending};
    own.ready = true;
    own.status = Object.keys(own.pending).length ? '正在保存…' : '已同步到当前推送码';
    ok = true;
    if (changes) {
      try { localStorage.setItem(revisionKey, String(Date.now()) + Math.random()); } catch { /* Other tabs refresh on focus. */ }
    }
  } catch {
    if (changes) own.pending = {...changes, ...own.pending};
    own.status = own.ready ? (Object.keys(own.pending).length ? '修改尚未同步，将自动重试' : '暂时无法刷新，保留已载入的设置') :
      '暂时无法读取当前推送码的筛选，将自动重试';
  } finally {
    clearTimeout(timeout);
    own.busy = false;
    own.sending = null;
    storeDraft(own);
    if (own === current()) publish();
    if (ok && (Object.keys(own.pending).length || (own === scope && own.refreshAfterSync))) {
      own.refreshAfterSync = false;
      void sync(own);
    }
    else if (!ok && (scope === own || Object.keys(own.pending).length)) own.timer = setTimeout(() => void sync(own), 10000);
    else if (finishing.get(own.auth) === own) finishing.delete(own.auth);
  }
}

function update(changes) {
  const own = current();
  if (!own.ready || !Object.entries(changes).some(([key, value]) => !same(own.filters[key], value))) return;
  own.filters = {...own.filters, ...changes};
  if (own.auth) {
    Object.assign(own.pending, changes);
    storeDraft(own);
    own.status = '正在保存…';
    clearTimeout(own.timer);
    own.timer = setTimeout(() => void sync(own), 250);
  }
  publish();
}

function watch() {
  if (watching) return;
  watching = true;
  const refresh = () => void sync(current());
  const check = () => { current(); };
  document.addEventListener('radar-profile-changing', () => { check(); queueMicrotask(check); });
  document.addEventListener('radar-profile-ready', check);
  window.addEventListener('storage', event => {
    if (event.key === revisionKey || event.key === null) {
      const own = current();
      // A request already in flight can return a snapshot from before the other tab's edit.
      if (own.busy) own.refreshAfterSync = true;
      else void sync(own);
    }
    else if (['radar-settings-signed-out', 'radar-test-token', 'radar-settings-token'].includes(event.key)) check();
  });
  window.addEventListener('online', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('pagehide', () => { if (scope && Object.keys(scope.pending).length) void sync(scope); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  check();
}

function el(tag, text) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (tag === 'button') item.type = 'button';
  return item;
}

export function mountBotFilters(heading, {onChange} = {}) {
  watch();
  if (onChange) {
    window.addEventListener(eventName, event => onChange(event.detail.filters, event.detail.ready));
    onChange(getBotFilters(), botFiltersReady());
  }
  if (!heading || document.getElementById('bot-more-filters')) return;
  const bar = el('div'), quick = el('div'), panel = el('section');
  bar.className = 'bot-filter-heading';
  quick.className = 'bot-filter-quick';
  quick.setAttribute('role', 'group');
  quick.setAttribute('aria-label', '机器人推送筛选');
  const summary = el('p');
  summary.id = 'bot-filter-summary';
  summary.setAttribute('role', 'status');
  quick.setAttribute('aria-describedby', summary.id);
  panel.id = 'bot-more-filters';
  panel.setAttribute('aria-label', '更多筛选条件');
  panel.hidden = true;
  const presetRanks = [null, 1, 2, 3];
  const rankButtons = presetRanks.map(rank => {
    const name = rank === null ? '不限' : 'R' + rank + '+';
    const button = el('button', name);
    button.title = rank === null ? '不限 R 等级' : '显示 R' + rank + ' 及以上';
    button.addEventListener('click', () => update({minRank: rank}));
    return button;
  });
  const custom = el('button');
  custom.setAttribute('aria-pressed', 'true');
  custom.title = '调整当前最低等级';
  const more = el('button', '更多筛选');
  more.className = 'bot-filter-more';
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-controls', panel.id);
  const rankLabel = el('span', '最低等级');
  rankLabel.className = 'bot-filter-rank-label';
  quick.append(rankLabel, ...rankButtons, custom, more);
  heading.before(bar);
  bar.append(heading, quick, summary);
  bar.after(panel);
  const controls = el('fieldset'), status = el('div'), reset = el('button', '重置筛选');
  controls.className = 'bot-filter-controls';
  controls.setAttribute('aria-label','自定义筛选条件');
  status.setAttribute('role', 'status');
  const fields = [];
  for (const [key, labelText] of [['symbol', '币种'], ['minRank', '最低 R 等级']]) {
    const label = el('label', labelText), input = el('input');
    input.id = 'bot-filter-' + key;
    input.autocomplete = 'off';
    label.htmlFor = input.id;
    if (key === 'symbol') { input.placeholder = '多个币种用空格或逗号隔开'; input.maxLength = 200; }
    else { input.type = 'number'; input.min = '0'; input.step = '1'; input.inputMode = 'numeric'; input.placeholder = '不限'; }
    input.addEventListener('input', () => {
      if (!input.validity.valid) return;
      const value = key === 'symbol' ? input.value : input.value === '' ? null : Number(input.value);
      if (key === 'minRank' && value !== null && !Number.isSafeInteger(value)) return;
      update({[key]: value});
    });
    const field = el('div');
    field.className = 'bot-filter-field';
    field.append(label, input);
    controls.append(field);
    fields.push(f => { const text = String(f[key] ?? ''); if (input.value !== text) input.value = text; });
  }
  for (const [key, label, values] of [['strategies','策略',strategies], ['buyExchanges','买入交易所',exchanges], ['sellExchanges','卖出交易所',exchanges]]) {
    const group = el('fieldset'), legend = el('legend', label);
    group.className = 'bot-filter-options';
    group.append(legend);
    for (const value of values) {
      const option = el('label'), checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.value = value;
      checkbox.setAttribute('aria-label', label + ' ' + value);
      option.append(checkbox, el('span', value === 'HYPERLIQUID' ? 'HL' : value));
      group.append(option);
      checkbox.addEventListener('change', () => {
        const checked = [...group.querySelectorAll('input:checked')].map(input => input.value);
        update({[key]: checked});
      });
      fields.push(f => { checkbox.checked = f[key].includes(value); });
    }
    controls.append(group);
  }
  const footer = el('div');
  footer.className = 'bot-filter-footer';
  footer.append(reset, status);
  const help = el('p', '同一项内可多选，各项条件须同时满足。「不限」只清除等级条件，「重置筛选」清除所有条件。手机系统推送和独立报警使用各自的设置。');
  help.className = 'bot-filter-help';
  panel.append(help, controls, footer);
  view = {paint() {
    const own = current(), filters = own.filters;
    const extras = [filters.symbol.trim(), filters.strategies.length, filters.buyExchanges.length, filters.sellExchanges.length].filter(Boolean).length;
    const rankText = filters.minRank === null ? '等级不限' : '只看 R' + filters.minRank + ' 及以上';
    const description = own.ready
      ? rankText + '。本区消息、卡片和列表同步筛选。开启本页提示音后，只有符合条件的新消息才响。'
      : own.status || '正在读取当前推送码的筛选…';
    if (summary.textContent !== description) summary.textContent = description;
    more.textContent = extras ? '更多筛选 · ' + extras : '更多筛选';
    rankButtons.forEach((button, i) => {
      button.setAttribute('aria-pressed', String(own.ready && filters.minRank === presetRanks[i]));
      button.disabled = !own.ready;
    });
    custom.hidden = !own.ready || presetRanks.includes(filters.minRank);
    if (!custom.hidden) custom.textContent = 'R' + filters.minRank + '+';
    controls.disabled = !own.ready;
    reset.disabled = !own.ready || (!extras && filters.minRank === null);
    fields.forEach(paint => paint(filters));
    status.textContent = own.auth ? (own.status || '正在读取当前推送码的筛选…') : '当前页生效。连接推送码后可跨设备保存。';
  }};
  view.paint();
  function expand(open) {
    panel.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    if (open || Object.keys(current().pending).length) void sync(current());
  }
  more.addEventListener('click', () => expand(panel.hidden));
  custom.addEventListener('click', () => {
    expand(true);
    panel.querySelector('#bot-filter-minRank').focus();
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { expand(false); more.focus({preventScroll:true}); }
  });
  reset.addEventListener('click', () => update(empty()));
}
