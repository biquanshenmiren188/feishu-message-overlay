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
  function renderColumns(start, chains) {
    const table = el('table', 'bp-transfer-table');
    table.setAttribute('aria-label', '现货充提，每条链左侧为充值，右侧为提现');
    const header = el('tr');
    for (const name of ['交易所', ...chains]) {
      const cell = el('th', '', name);
      cell.scope = 'col';
      header.append(cell);
    }
    const head = el('thead');
    head.append(header);
    const body = el('tbody');
    const labels = {
      open: ['可充', '可提'], closed: ['停充', '停提'], unknown: '未知',
      delayed: '延迟', congested: '拥堵', restricted: '受限'
    };
    for (const row of matrix.rows) {
      const tr = el('tr');
      const venue = el('th', '', exchangeLabel(row.exchange));
      venue.scope = 'row';
      tr.append(venue);
      if (row.noSpot) {
        const cell = el('td', 'bp-transfer-none', '无现货');
        cell.colSpan = chains.length;
        tr.append(cell);
      } else {
        chains.forEach((chain, index) => {
          const states = row.cells[start + index];
          const cell = el('td');
          const pair = el('div', 'bp-transfer-pair');
          states.forEach((state, side) => {
            const label = labels[state] ?? '未知';
            const text = Array.isArray(label) ? label[side] : label;
            const badge = el('span', 'bp-transfer-' + (text === '未知' ? 'unknown' : state), text);
            badge.setAttribute('data-short', ({open:'开', closed:'停', unknown:'?', supported:'?'})[state] ?? text);
            const description = state === 'supported' ? '未知（名单已收录，实时状态未确认）' : text;
            const title = row.exchange + ' ' + chain + ' ' + (side ? '提现' : '充值') + '：' + description;
            badge.setAttribute('aria-label', title);
            badge.title = row.supplements?.get(chain)?.[side] ? title + ' · 源站充提补充 · ' + clock(row.supplementAt) : title;
            pair.append(badge);
          });
          cell.append(pair);
          tr.append(cell);
        });
      }
      body.append(tr);
    }
    table.append(head, body);
    return table;
  }
  const table = renderColumns(0, matrix.chains);
  section.append(table);
  if (matrix.chains.length > 4) {
    table.classList.add('bp-transfer-wide');
    for (let start = 0; start < matrix.chains.length; start += 4) {
      const group = renderColumns(start, matrix.chains.slice(start, start + 4));
      group.classList.add('bp-transfer-group');
      section.append(group);
    }
  }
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
  const warnings=[...new Set(fundingWarnings(legs,detail.newsWarnings))];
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
    const payload=strategyPayload || [...(copy.closest('.bp-card')||card).children].filter(n=>n!==footer&&!n.classList.contains('bp-row')).map(n=>n.innerText).filter(Boolean).join('\n')+`\n更新时间：${clock(d.updatedAt)}`+(safeRadar(d.radarUrl)?`\n${safeRadar(d.radarUrl)}`:'');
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
