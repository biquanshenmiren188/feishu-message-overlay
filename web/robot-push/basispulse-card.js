import {copyText} from './clipboard.js?v=20261017-copy2';
import {percent, money, assetName, safeRadar, number} from './basispulse-model.js?v=20261005fill1';
import {strategyCopy,gcStrategyCopy,gcBothLegs,fundingWarnings,residualTone} from './basispulse-card-model.js?v=20261010gc1';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const clock=value=>{const d=new Date(value);return Number.isFinite(+d)?d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';};
const numeric=v=>money(v).toLowerCase();
const exchangeLabel=v=>String(v).toUpperCase()==='HYPERLIQUID'?'HL':String(v).toUpperCase();
const metric=(label,value)=>{const n=el('div','bp-metric');n.append(el('span','',label),el('strong','',value));return n;};
function showDetails(title,text,opener) {
  const dialog=el('dialog','bp-dialog'), head=el('header'), close=el('button','','关闭');
  close.type='button';head.append(el('h2','',title),close);dialog.append(head,el('pre','',text));
  dialog.setAttribute('aria-label',title);document.body.append(dialog);
  close.onclick=()=>dialog.close();dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}});
  dialog.addEventListener('close',()=>{dialog.remove();opener?.focus({preventScroll:true});});dialog.showModal();
}
function transferTable(matrix, el, exchangeLabel, clock) {
  const section = el('section', 'bp-transfer bp-transfer-labels');
  const table = el('table', 'bp-transfer-table');
  table.setAttribute('aria-label', '现货充提，每条链左侧为充值，右侧为提现');
  const header = el('tr');
  // Match exact network aliases only. Qualified token variants and separate venue records keep their own slots.
  const aliases = {
    ETH:'ETH', ERC20:'ETH', ETHEREUM:'ETH', 'ETHEREUM (ERC20)':'ETH',
    BSC:'BSC', BEP20:'BSC', 'BNB SMART CHAIN':'BSC', 'BNB SMART CHAIN (BEP20)':'BSC',
    'BSC (BEP20)':'BSC', 'BNB BEACON CHAIN (BEP2)':'BEP2',
    SOLANA:'SOL', BITCOIN:'BTC', TRC20:'TRX', TRON:'TRX', 'TRON (TRC20)':'TRX',
    ARBITRUMONE:'Arbitrum One', 'ARBITRUM ONE':'Arbitrum One', 'OP MAINNET':'Optimism',
    'AVALANCHE C-CHAIN':'Avalanche C-Chain', AVAXC:'Avalanche C-Chain'
  };
  const rawNames = [];
  const columns = [];
  const columnSlots = new Map();
  const venues = new Map();
  for (const row of matrix.rows) {
    // Both trading legs can refer to the same spot wallet snapshot.
    const key = JSON.stringify([row.exchange, row.coin]);
    if (!venues.has(key) || row.channels.length > venues.get(key).channels.length) venues.set(key, row);
  }
  const rows = Array.from(venues.values(), row => {
    const cells = new Map();
    const occurrences = new Map();
    for (const channel of row.channels) {
      const raw = channel.name;
      const key = raw.toUpperCase();
      let name = Object.hasOwn(aliases,key) ? aliases[key] : raw;
      if (row.exchange === 'GATE' && row.coin === 'EVAA' && raw === 'TON') name = 'TON（memo）';
      const occurrence = occurrences.get(name) || 0;
      occurrences.set(name, occurrence + 1);
      if (!columnSlots.has(name)) columnSlots.set(name, []);
      const slots = columnSlots.get(name);
      if (occurrence === slots.length) {
        slots.push(columns.length);
        columns.push(name);
        rawNames.push(new Set());
      }
      rawNames[slots[occurrence]].add(row.exchange + ' · ' + raw);
      cells.set(slots[occurrence], channel);
    }
    return {row, cells};
  });
  for (const name of ['交易所', ...(columns.length ? columns : ['通道'])]) {
    const cell = el('th', '', name);
    cell.scope = 'col';
    const sources = rawNames[header.children.length - 1];
    if (sources) cell.title = Array.from(sources).join('\n');
    header.append(cell);
  }
  const head = el('thead');
  head.append(header);
  const body = el('tbody');
  const labels = {
    open: ['可充', '可提'], closed: ['停充', '停提'], unknown: '未知',
    delayed: '延迟', congested: '拥堵', restricted: '受限'
  };
  for (const {row, cells} of rows) {
    const tr = el('tr');
    const venue = el('th', '', exchangeLabel(row.exchange));
    venue.scope = 'row';
    tr.append(venue);
    if (row.noSpot) {
      const cell = el('td', 'bp-transfer-none', '无现货');
      cell.colSpan = Math.max(1, columns.length);
      tr.append(cell);
    } else {
      (columns.length ? columns : ['通道']).forEach((routeName, index) => {
        const cell = el('td');
        tr.append(cell);
        const channel = cells.get(index);
        if (channel) cell.dataset.rawChannel = channel.name;
        const pair = el('span', 'bp-transfer-pair');
        const states = channel?.pair ?? ['unknown','unknown'];
        states.forEach((state, side) => {
          const label = labels[state] ?? '未知';
          const text = Array.isArray(label) ? label[side] : label;
          const badge = el('span','bp-transfer-' + (text === '未知' ? 'unknown' : state),text);
          const description = state === 'supported' ? '未知（名单已收录，实时状态未确认）' : channel ? text : '未知（未取得该通道状态）';
          badge.title = row.exchange + ' ' + (channel?.name ?? routeName) + ' ' + (side ? '提现' : '充值') + '：' + description;
          badge.setAttribute('aria-label',badge.title);
          pair.append(badge);
        });
        cell.append(pair);
      });
    }
    body.append(tr);
  }
  table.append(head, body);
  section.append(table);
  return section;
}
export function cardNode(c, matrix) {
  const d=c.data, detail=d.details || {}, legs=detail.legs || [], card=el('article','bp-card');card.dataset.id=d.id;card.classList.toggle('bp-gc-both',gcBothLegs(d));
  const rank=d.v2Residual?.level;card.dataset.rank=number(rank)?String(rank):'unknown';card.dataset.tone=residualTone(rank);
  const title=el('header','bp-card-head'), name=el('div','bp-name');name.append(el('h2','',assetName(d)),el('span','bp-strategy',d.strategy || '—'));
  const status=el('div','bp-live'),age=el('span','bp-age'), window=el('button','bp-window',`· ${d.trigger==='v2_price_window'?'V2收敛':d.trigger || '窗口'} ⓘ`);
  window.type='button';window.title='查看时间与窗口';window.dataset.action='window';
  window.onclick=()=>showDetails('时间与窗口',`进入时间：${clock(d.enteredAt)}\n更新时间：${clock(d.updatedAt)}\n有效至：${clock(d.validUntil)}\n窗口：${detail.windowSeconds ?? '—'} 秒\n有效秒数：${detail.validSeconds ?? '—'}\n达标秒数：${detail.okSeconds ?? '—'}${detail.early?'\n提前信号':''}`,window);
  status.append(age,window);
  title.append(name,status,el('div','bp-level',`R${number(rank)?rank:'—'} ${percent(d.v2Residual?.bps)}`));card.append(title);
  const legGrid=el('div','bp-legs');
  for(const [i,leg]of legs.entries()) {
    const row=el('section','bp-leg'), primary=el('div','bp-leg-main'), exchange=el('h3');
    exchange.append(el('span','bp-side',i===0?'买':'卖'),el('span','',`${exchangeLabel(leg.exchange || '')} ${leg.spot?'现货':'永续'}`));
    exchange.title=leg.symbol || '';primary.append(exchange);
    if(!leg.spot){const rate=el('div','bp-rate');rate.append(el('strong','',percent(leg.rate,.01)),el('span',`bp-period bp-period-${!number(leg.hours)||leg.hours<=0?'unknown':leg.hours===1?'hourly':leg.hours===8?'eight':'other'}`,number(leg.hours)&&leg.hours>0?`${leg.hours}h`:'—'));primary.append(rate);}
    const stats=el('div','bp-leg-stats');stats.append(metric('24H',numeric(leg.volume)));
    if(!leg.spot)stats.append(metric('OI',numeric(leg.oi)));
    row.classList.toggle('bp-spot-leg',leg.spot===true);
    row.append(primary,stats);legGrid.append(row);
  }card.append(legGrid);
  const metrics=el('div','bp-metrics');
  for(const [label,key]of [['净收益均值','netBps'],['盘口差均值','marketBps'],['盘口差 P75','p75Bps'],['指数差均值','indexBps']]) {
    const v=percent(detail[key]), m=metric(label,key==='netBps'?v.replace(/^\+/,''):v);
    metrics.append(m);
  }card.append(metrics);
  const warnings=fundingWarnings(legs,detail.newsWarnings);
  const notice=el('div',warnings.length?'bp-period-warning':'bp-warning-space',warnings.join(' · '));
  if(warnings.length)notice.setAttribute('aria-label',warnings.join(' · '));else notice.setAttribute('aria-hidden','true');
  card.append(notice);
  card.append(transferTable(matrix, el, exchangeLabel, clock));
  const footer=el('footer','bp-card-foot'), copy=el('button','','复制');copy.type='button';copy.dataset.action='copy';copy.title='复制 ASTRO-QUICK-COPY 代码';
  const strategyPayload=strategyCopy(d);
  const copyKind=strategyPayload?'策略代码':'卡片文字';
  if(!strategyPayload)copy.title='复制卡片文字（当前组合不支持策略代码）';
  copy.setAttribute('aria-live','polite');
  copy.onclick=async()=>{
    // Read the displayed status at click time: retained cards can expire without rebuilding.
    const payload=strategyPayload || [...card.children].filter(n=>n!==footer&&!n.classList.contains('bp-row')).map(n=>n.innerText).filter(Boolean).join('\n')+`\n更新时间：${clock(d.updatedAt)}`+(safeRadar(d.radarUrl)?`\n${safeRadar(d.radarUrl)}`:'');
    try{if(!await copyText(payload))return;copy.textContent='已复制';copy.setAttribute('aria-label',`${copyKind}已复制`);copy.title='复制成功';}
    catch{copy.textContent='重试复制';copy.setAttribute('aria-label',`${copyKind}复制失败，请重试`);copy.title='复制未成功，请再点一次';}
  };
  footer.append(copy);
  const gcPayload=gcStrategyCopy(d);
  if(gcPayload){const gc=el('button','','复制 GC');gc.type='button';gc.dataset.action='copy-gc';gc.title='复制 Gate Crossex 代码';gc.setAttribute('aria-live','polite');gc.onclick=async()=>{try{if(!await copyText(gcPayload))return;gc.textContent='GC 已复制';gc.title='复制成功';}catch{gc.textContent='重试 GC';gc.title='复制未成功，请再点一次';}};footer.append(gc);}
  const radar=safeRadar(d.radarUrl);if(radar){const link=el('a','bp-radar','雷达 ↗');link.href=radar;link.target='_blank';link.rel='noopener noreferrer';link.dataset.action='radar';footer.append(link);}
  card.append(footer);
  return {card,age,stamp:JSON.stringify([d,matrix])};
}
