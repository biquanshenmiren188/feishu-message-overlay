/* The board keeps its original card nodes, actions and ordering in both views. */
export function createCardViews(board, tools) {
  const make = (tag, cls, value) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (value != null) node.textContent = value;
    return node;
  };
  const buttons = make('div','bp-views');
  buttons.setAttribute('role','group');
  buttons.setAttribute('aria-label','机会显示方式');
  const fields = ['币种 / 策略','买入交易所','卖出交易所','净收益均值','盘口差均值','盘口差 P75','等级','状态'];
  const head = make('div','bp-row-head');
  for (const field of [...fields, '操作']) head.append(make('span','',field));
  board.before(head);
  tools.querySelector('h1').append(buttons);
  const key = 'radar.bot.opportunityView';
  function select(view) {
    board.dataset.view = view;
    head.hidden = view !== 'list';
    for (const b of buttons.children) b.setAttribute('aria-pressed',String(b.value === view));
  }
  for (const [value,label] of [['list','列表'],['cards','卡片']]) {
    const b = make('button','',label);
    b.type = 'button'; b.value = value;
    b.onclick = () => {select(value); try {localStorage.setItem(key,value);} catch {}};
    buttons.append(b);
  }
  let initial = 'list';
  try {if (localStorage.getItem(key) === 'cards') initial = 'cards';} catch {}
  select(initial);
  return function decorate(node, previous) {
    const card = node.card;
    const text = sel => card.querySelector(sel)?.textContent || '—';
    const summary = make('div','bp-row');
    const expander = make('button','bp-row-expand');
    const name = text('.bp-name h2');
    expander.type = 'button';
    expander.dataset.action = 'row-details';
    expander.append(make('span','bp-caret','›'),make('strong','bp-row-asset',name),make('small','bp-row-strategy',text('.bp-strategy')));
    summary.append(expander);
    for (const market of Array.from(card.querySelectorAll('.bp-leg h3')).slice(0,2)) {
      summary.append(make('span','bp-row-leg',market.lastElementChild?.textContent));
    }
    while (summary.children.length < 3) summary.append(make('span','bp-row-leg','—'));
    const metrics = card.querySelectorAll('.bp-metrics strong');
    for (let i=0;i<3;i++) summary.append(make('span','bp-row-value',metrics[i]?.textContent || '—'));
    summary.append(make('span','bp-row-rank',text('.bp-level').split(/\s/)[0]));
    const status = make('span','bp-row-status');
    node.listAge = make('span','bp-row-age');
    status.append(node.listAge);
    const warning = card.querySelector('.bp-period-warning');
    if (warning?.textContent) {
      const mark = make('span','bp-row-warn','⚠');
      mark.title = warning.textContent;
      mark.setAttribute('aria-label',warning.textContent);
      status.append(mark);
      const narrowMark = mark.cloneNode(true);
      narrowMark.classList.add('bp-narrow-warn');
      expander.append(narrowMark);
    }
    summary.append(status);
    const expand = open => {
      card.dataset.expanded = String(open);
      expander.setAttribute('aria-expanded',String(open));
      expander.setAttribute('aria-label',(open?'收起 ':'展开 ')+name+' 详情');
    };
    expand(previous?.card.dataset.expanded === 'true');
    summary.onclick = () => expand(card.dataset.expanded !== 'true');
    card.prepend(summary);
  };
}
