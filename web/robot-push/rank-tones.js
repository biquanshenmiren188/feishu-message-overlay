const storageKey = 'radar-bot-rank-tones-v1';
const names = new Map([
  ['default', '普通提示音'], ['chime', '清脆双音'], ['pulse', '短促三音'], ['rise', '上行铃音']
]);
const defaults = {R1: 'chime'};
let sessionSettings = {...defaults};
let sessionOnly = false;

function normalizeRank(text) {
  const match = /^R?(\d+)(\+?)$/i.exec(String(text).normalize('NFKC').trim());
  return match ? 'R' + match[1].replace(/^0+(?=\d)/, '') + match[2] : null;
}

function compareRanks(left, right) {
  const a = left.replace(/\D/g, ''), b = right.replace(/\D/g, '');
  if (a.length !== b.length) return a.length - b.length;
  if (a !== b) return a < b ? -1 : 1;
  return left.length - right.length;
}

function readSettings() {
  if (sessionOnly) return {...sessionSettings};
  try {
    const settings = {...defaults};
    const values = JSON.parse(localStorage.getItem(storageKey) || '{}');
    for (const [rank, tone] of Object.entries(values || {})) {
      if (rank === normalizeRank(rank) && names.has(tone)) settings[rank] = tone;
    }
    sessionSettings = settings;
  } catch { /* Use the current page's settings when storage is unavailable. */ }
  return {...sessionSettings};
}

function writeSettings(settings) {
  sessionSettings = {...settings};
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
    sessionOnly = false;
    return true;
  } catch {
    sessionOnly = true;
    return false;
  }
}

export function chooseRankTone(messages) {
  const settings = readSettings();
  let highest = null;
  for (const message of messages) {
    for (const value of message.soundRanks || []) {
      const rank = normalizeRank(value);
      if (rank && settings[rank] && settings[rank] !== 'default' &&
          (highest === null || compareRanks(rank, highest) > 0)) highest = rank;
    }
  }
  return highest === null ? 'default' : settings[highest];
}

// [start, duration, frequency]. A short attack and an exponential tail keep
// each note audible at low volume without clicks at its boundaries.
const notes = new Map([
  ['chime', [[0, .16, 880], [.17, .31, 1174.66]]],
  ['pulse', [[0, .1, 659.25], [.14, .1, 659.25], [.28, .16, 659.25]]],
  ['rise', [[0, .14, 523.25], [.14, .14, 659.25], [.28, .27, 783.99]]]
]);
const buffers = new WeakMap();
export function toneBuffer(ctx, toneId, defaultBuffer) {
  const sequence = notes.get(toneId);
  if (!sequence) return defaultBuffer;
  let cache = buffers.get(ctx);
  if (!cache) { cache = new Map(); buffers.set(ctx, cache); }
  if (cache.has(toneId)) return cache.get(toneId);
  const last = sequence[sequence.length - 1], rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil((last[0] + last[1]) * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const [start, duration, pitch] of sequence) {
    const offset = Math.round(start * rate), count = Math.min(Math.floor(duration * rate), samples.length - offset);
    for (let i = 0; i < count; i++) {
      const time = i / rate, phase = 2 * Math.PI * pitch * time;
      const envelope = Math.min(1, time / .008, (count - 1 - i) / (.012 * rate)) * Math.exp(-3 * time / duration);
      samples[offset + i] += .32 * envelope * (Math.sin(phase) + .15 * Math.sin(phase * 2));
    }
  }
  cache.set(toneId, buffer);
  return buffer;
}

function make(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (tag === 'button') element.type = 'button';
  return element;
}

export function mountRankTones({button, preview}) {
  if (!button || document.getElementById('bot-rank-tones')) return;
  const open = make('button', '铃声设置');
  open.className = 'rank-tones-open';
  open.setAttribute('aria-haspopup', 'dialog');
  open.setAttribute('aria-controls', 'bot-rank-tones');
  button.after(open);

  const dialog = make('dialog');
  dialog.id = 'bot-rank-tones';
  dialog.className = 'rank-tones-dialog';
  dialog.setAttribute('aria-labelledby', 'bot-rank-tones-title');
  const header = make('div'), title = make('h2', '铃声设置'), close = make('button', '关闭');
  title.id = 'bot-rank-tones-title';
  header.className = 'rank-tones-head';
  header.append(title, close);
  const help = make('p', '未单独设置的等级使用普通提示音。同批消息有多个专属铃声时，播放其中等级最高的一个。');
  const rows = make('div');
  rows.className = 'rank-tones-rows';
  const form = make('form'), input = make('input'), add = make('button', '添加等级');
  form.className = 'rank-tones-add';
  input.setAttribute('aria-label', '其他等级');
  input.autocomplete = 'off';
  input.placeholder = '其他等级，如 R3 或 R6+';
  add.type = 'submit';
  form.append(input, add);
  const status = make('div');
  status.setAttribute('role', 'status');
  status.className = 'rank-tones-status';
  dialog.append(header, help, rows, form, status);
  document.body.append(dialog);

  const selects = new Map();
  function saveRank(rank, tone) {
    const settings = readSettings();
    if (tone === null) delete settings[rank];
    else settings[rank] = tone;
    status.textContent = writeSettings(settings) ? '已保存到此浏览器' : '已在当前页面生效，浏览器未能保存';
  }
  function render() {
    const settings = readSettings();
    const ranks = [...new Set(['R1', 'R2', ...Object.keys(settings)])].sort(compareRanks);
    selects.clear();
    rows.replaceChildren();
    for (const rank of ranks) {
      const row = make('div'), label = make('label', rank), select = make('select'), play = make('button', '试听');
      row.className = 'rank-tones-row';
      select.id = 'bot-tone-' + rank;
      label.htmlFor = select.id;
      select.setAttribute('aria-label', rank + ' 铃声');
      for (const [id, name] of names) select.add(new Option(name, id));
      select.value = settings[rank] || 'default';
      selects.set(rank, select);
      select.addEventListener('change', () => saveRank(rank, select.value));
      play.setAttribute('aria-label', '试听 ' + rank + ' 铃声');
      play.addEventListener('click', async () => {
        try { await preview(select.value); status.textContent = '试听 · ' + names.get(select.value); }
        catch { status.textContent = '未能播放，请检查浏览器声音权限后重试'; }
      });
      row.append(label, select, play);
      if (rank !== 'R1' && rank !== 'R2') {
        const remove = make('button', '×');
        remove.className = 'rank-tones-remove';
        remove.setAttribute('aria-label', '移除 ' + rank + ' 设置');
        remove.addEventListener('click', () => { saveRank(rank, null); render(); input.focus(); });
        row.append(remove);
      }
      rows.append(row);
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const rank = normalizeRank(input.value);
    if (!rank) { status.textContent = '请输入 R 等级，例如 R3 或 R6+'; input.focus(); return; }
    if (!selects.has(rank)) { saveRank(rank, 'default'); render(); }
    input.value = '';
    selects.get(rank).focus();
  });
  open.addEventListener('click', () => {
    if (dialog.open) return;
    render();
    input.value = '';
    status.textContent = '';
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => open.focus({preventScroll:true}));
  window.addEventListener('storage', event => {
    if ((event.key === storageKey || event.key === null) && dialog.open && !sessionOnly) render();
  });
}
