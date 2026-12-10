const scaleKey = 'radar.bot.cardScale';
const percentages = [70, 80, 90, 100, 110, 125, 150];

export function mountCardScale(board, tools) {
  if (tools.querySelector('.bp-scale-control')) return;
  const content = document.createElement('div');
  content.className = 'bp-scaled-content';
  const head = board.previousElementSibling;
  board.before(content);
  if (head?.matches('.bp-row-head')) content.append(head);
  content.append(board);

  const control = document.createElement('div');
  control.className = 'bp-scale-control';
  control.setAttribute('role', 'group');
  control.setAttribute('aria-label', '卡片和列表缩放');
  function button(label, glyph, step) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = glyph;
    element.setAttribute('aria-label', label);
    element.title = label;
    element.addEventListener('click', () => {
      const next = percentages[percentages.indexOf(percent) + step];
      if (next === undefined) return;
      apply(next);
      try { localStorage.setItem(scaleKey, String(next)); } catch {}
    });
    return element;
  }
  const less = button('缩小卡片和列表', '−', -1);
  const more = button('放大卡片和列表', '+', 1);
  const readout = document.createElement('output');
  readout.setAttribute('aria-label', '当前缩放比例');
  control.append(less, readout, more);
  tools.append(control);

  let percent = 100;
  function layout() {
    // Read the active entry's native grid at 100%. A fixed minimum track size
    // can otherwise add columns at 110% and make wide-screen cards smaller.
    content.removeAttribute('data-scaled');
    content.style.zoom = '';
    if (percent === 100) return;
    if (board.dataset.view === 'cards') {
      const nativeWidth = parseFloat(getComputedStyle(board).gridTemplateColumns);
      if (nativeWidth > 0) content.style.setProperty('--bp-native-card-width', nativeWidth + 'px');
    }
    content.setAttribute('data-scaled', '');
    content.style.zoom = String(percent / 100);
  }
  function apply(value) {
    percent = percentages.includes(Number(value)) ? Number(value) : 100;
    readout.value = percent + '%';
    less.disabled = percent === percentages[0];
    more.disabled = percent === percentages.at(-1);
    layout();
  }
  let initial;
  try { initial = localStorage.getItem(scaleKey); } catch {}
  apply(initial);
  new MutationObserver(layout).observe(board, {attributes: true, attributeFilter: ['data-view']});
  let lastWidth;
  const resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === lastWidth) return;
    lastWidth = entry.contentRect.width;
    layout();
  });
  resize.observe(content.parentElement);
  window.addEventListener('storage', event => {
    if (event.key === scaleKey || event.key === null) apply(event.newValue);
  });
}
