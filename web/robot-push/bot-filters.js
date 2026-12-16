const endpoint = '/radar/push-test/api/bot-filters';
const localStatus = '仅保存在本机，不同步到其他设备。';
const exchanges = ['BINANCE', 'BYBIT', 'BITGET', 'GATE', 'OKX', 'ASTER', 'HYPERLIQUID'];
const strategies = ['SF', 'FS', 'FF', 'SS'];
const empty = () => ({symbol: '', minRank: null, strategies: [], buyExchanges: [], sellExchanges: []});
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const eventName = 'radar-bot-filters-changed';
let scope, view, watching = false, published = '';


export function botProfileToken() {
  try {
    return localStorage.getItem('radar-settings-signed-out') ? '' :
      localStorage.getItem('radar-settings-token') || localStorage.getItem('radar-test-token') || '';
  } catch { return ''; }
}

// Device-only storage never contains the account credential or the 8-digit code.
export async function botDeviceKey(auth) {
  const app = globalThis.matchMedia?.('(display-mode: standalone)').matches ||
    globalThis.navigator?.standalone || globalThis.location?.pathname.startsWith('/radar/push-test/') ? 'app-' : 'web-';
  if (!auth) return app + 'guest';
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(auth)));
  return app + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function current() {
  const auth = botProfileToken();
  if (scope?.auth !== auth) {
    scope?.controller?.abort();
    const own = scope = {auth, filters:empty(), ready:false, status:'正在读取本机筛选…'};
    published = '';
    queueMicrotask(() => { if (scope === own) { publish(); void restore(own); } });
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

function validated(value) {
  if (!value || typeof value.symbol !== 'string' || [...value.symbol].length > 200 ||
      !(value.minRank === null || (Number.isSafeInteger(value.minRank) && value.minRank >= 0))) return null;
  const clean = {symbol:value.symbol, minRank:value.minRank};
  for (const field of ['strategies', 'buyExchanges', 'sellExchanges']) {
    const list = value[field], allowed = field === 'strategies' ? strategies : exchanges;
    if (!Array.isArray(list) || !list.every(item=>allowed.includes(item))) return null;
    clean[field] = [...new Set(list)];
  }
  return clean;
}

function local(own) {
  try { return own.key && validated(JSON.parse(localStorage.getItem(own.key))); }
  catch { return null; }
}

function persist(own) {
  try {
    if (own.key) {
      localStorage.setItem(own.key, JSON.stringify(own.filters));
      own.status = localStatus;
      return;
    }
  } catch {}
  own.status = '本页生效，浏览器未能保存。';
}

async function restore(own) {
  try { own.key = 'radar-bot-local-filters-v1-' + await botDeviceKey(own.auth); }
  catch { /* Restricted context: memory only. */ }
  if (scope !== own || own.auth !== botProfileToken()) return;
  let snapshot = local(own);
  // One read-only migration for existing users. This client never sends filters.
  if (own.auth && !snapshot) {
    const control = own.controller = new AbortController();
    const timeout = setTimeout(()=>control.abort(), 3500);
    try {
      const response = await fetch(endpoint, {headers:{Authorization:'Bearer '+own.auth},
        signal:control.signal, cache:'no-store', redirect:'error'});
      if (response.ok) snapshot = validated((await response.json()).filters);
    } catch {}
    finally { clearTimeout(timeout); }
    if (scope !== own || own.auth !== botProfileToken() || own.ready) return;
    snapshot = local(own) || snapshot;
    try {
      const key = 'radar-bot-filter-draft-' + own.key.split('-').at(-1);
      const draft = JSON.parse(sessionStorage.getItem(key));
      if (draft) snapshot = validated({...empty(), ...snapshot, ...draft}) || snapshot;
      if (snapshot) sessionStorage.removeItem(key);
    } catch {}
  }
  own.ready = true;
  if (snapshot || !own.auth) {
    own.filters = snapshot || empty();
    persist(own);
  } else own.status = '旧筛选暂未导入。可以直接设置本机筛选。';
  publish();
}

function update(changes) {
  const own = current();
  if (!own.ready || !Object.entries(changes).some(([key,value]) => !same(own.filters[key],value))) return;
  own.filters = {...own.filters, ...changes};
  persist(own);
  publish();
}

function watch() {
  if (watching) return;
  watching = true;
  const check = () => { current(); };
  document.addEventListener('radar-profile-changing', () => { check(); queueMicrotask(check); });
  document.addEventListener('radar-profile-ready', check);
  window.addEventListener('storage', event => {
    const own = current();
    if (event.key !== null && event.key !== own.key) return;
    own.filters = local(own) || empty();
    own.ready = true;
    own.status = localStatus;
    publish();
  });
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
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
  const help = el('p', '筛选仅在本机生效。同一项内可多选，各项条件须同时满足。「不限」只清除等级条件，「重置筛选」清除所有条件。手机系统推送和独立报警使用各自的设置。');
  help.className = 'bot-filter-help';
  panel.append(help, controls, footer);
  view = {paint() {
    const own = current(), filters = own.filters;
    const extras = [filters.symbol.trim(), filters.strategies.length, filters.buyExchanges.length, filters.sellExchanges.length].filter(Boolean).length;
    const rankText = filters.minRank === null ? '等级不限' : '只看 R' + filters.minRank + ' 及以上';
    const description = own.ready
      ? rankText + '。本区消息、卡片和列表同步筛选。开启本页提示音后，只有符合条件的新消息才响。'
      : own.status || '正在读取本机筛选…';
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
    status.textContent = own.status;
  }};
  view.paint();
  function expand(open) {
    panel.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    current();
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
