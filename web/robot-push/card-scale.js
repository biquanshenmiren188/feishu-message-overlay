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

  const label = document.createElement('label'), select = document.createElement('select');
  label.className = 'bp-scale-control';
  select.setAttribute('aria-label', '卡片和列表缩放');
  for (const percent of percentages) select.add(new Option(percent + '%', String(percent)));
  label.append('缩放', select);
  tools.append(label);

  function apply(value) {
    const percent = percentages.includes(Number(value)) ? Number(value) : 100;
    select.value = String(percent);
    content.toggleAttribute('data-scaled', percent !== 100);
    content.style.zoom = percent === 100 ? '' : String(percent / 100);
  }
  let initial;
  try { initial = localStorage.getItem(scaleKey); } catch {}
  apply(initial);
  select.addEventListener('change', () => {
    apply(select.value);
    try { localStorage.setItem(scaleKey, select.value); } catch {}
  });
  window.addEventListener('storage', event => {
    if (event.key === scaleKey || event.key === null) apply(event.newValue);
  });
}
