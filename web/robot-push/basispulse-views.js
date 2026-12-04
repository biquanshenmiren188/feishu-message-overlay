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
  const fields = ['币种 / 策略','买入 / 卖出','收益与价差','各链充提（充 / 提）'];
  const head = make('div','bp-row-head');
  for (const field of [...fields, '操作']) head.append(make('span','',field));
  board.before(head);
  tools.querySelector('h1').append(buttons);
  const key = 'radar.bot.opportunityView';
  function select(view) {
    board.dataset.view = view;
    tools.dataset.view = view;
    head.hidden = view !== 'list';
    for (const b of buttons.children) b.setAttribute('aria-pressed',String(b.value === view));
  }
  for (const [value,label] of [['cards','卡片'],['list','列表']]) {
    const b = make('button','',label);
    b.type = 'button'; b.value = value;
    b.onclick = () => {select(value); try {localStorage.setItem(key,value);} catch {}};
    buttons.append(b);
  }
  let initial = 'cards';
  try {if (localStorage.getItem(key) === 'list') initial = 'list';} catch {}
  select(initial);
}
