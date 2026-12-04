import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';

let chromium;
try { ({chromium} = createRequire(import.meta.url)('playwright')); }
catch (error) { if (process.env.RADAR_BROWSER_TESTS === '1') throw error; }

async function openBoard(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://bot.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({contentType:'text/html', body:'<link rel=stylesheet href=/basispulse.css><section id=basis-pane><header><h1>卡片推送</h1></header><main class=bp-board></main></section>'});
    const source = await readFile(new URL('./' + path, import.meta.url), 'utf8');
    return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript', body:source});
  });
  await page.goto('https://bot.test/');
  return page;
}

test('card defaults and horizontal channel headers retain each venue record', {skip: !chromium}, async t => {
  const page = await openBoard(t);
  const result = await page.evaluate(async () => {
    const {cardNode} = await import('./basispulse-card.js');
    const {createCardViews} = await import('./basispulse-views.js');
    const board = document.querySelector('main');
    createCardViews(board, document.querySelector('header'));
    const initialView = board.dataset.view;
    document.querySelector('.bp-views [value=list]').click();
    const {radarMatrix}=await import('./basispulse-transfers.js');
    const now=Date.now(), legs=[{exchange:'gate',symbol:'APE_USDT',spot:true},{exchange:'binance',symbol:'APEUSDT',spot:true}];
    const wallets=legs.map((leg,i)=>({key:leg.exchange+':APE',text:i?'【官方｜Binance】：充关/提开 Ethereum (ERC20)':'【官方｜Gate】：充开/提关 APE,ETH',checkedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString(),refreshFailed:false}));
    const deposit={exchange:'bitget',summary:'钱包维护暂停充值',deadline:'2026-11-01T00:31:00Z'};
    const newsWarnings=[deposit,{...deposit},{...deposit,summary:'钱包维护暂停提币'},{...deposit,deadline:'2026-11-02T00:31:00Z'}];
    const {card}=cardNode({data:{id:'test',asset:'APE',details:{legs,newsWarnings}}},radarMatrix(legs,()=>null,now,wallets));
    board.append(card);
    return {
      initialView, view:board.dataset.view,
      table:Array.from(card.querySelector('table').rows, tr => Array.from(tr.cells, td => td.textContent))
    };
  });
  assert.deepEqual(result, {initialView:'cards',view:'list',table:[
    ['交易所','APE','ETH'],
    ['GATE','可充停提','可充停提'],
    ['BINANCE','未知未知','停充可提']
  ]});
  const banner=page.locator('.bp-period-warning');
  const notices=await banner.textContent();
  assert.equal(await banner.getAttribute('aria-label'),notices);
  assert.equal(notices.match(/暂停充值/g)?.length,2);
  assert.equal(notices.match(/暂停提币/g)?.length,1);
  for(const width of [1060,880,520,390,320]){
    await page.locator('#basis-pane').evaluate((pane,w)=>{pane.style.width=w+'px';},width);
    const positions=await page.locator('.bp-spot-leg').evaluateAll(legs=>legs.map(leg=>{
      const [side,venue]=Array.from(leg.querySelector('h3').children,el=>el.getBoundingClientRect());
      const volume=leg.querySelector('.bp-leg-stats .bp-metric span').getBoundingClientRect();
      return {sideY:side.y+side.height/2,venueY:venue.y+venue.height/2,venueEnd:venue.right,
        end:leg.getBoundingClientRect().right,volumeX:volume.x,volumeY:volume.y+volume.height/2};
    }));
    for(const p of positions){
      assert.ok(Math.abs(p.sideY-p.venueY)<3 && p.venueEnd<=p.end+1,JSON.stringify({width,p}));
      if(width===1060){
        assert.ok(Math.abs(p.volumeY-p.venueY)<5 && p.volumeX>=p.venueEnd && p.volumeX-p.venueEnd<60,JSON.stringify(p));
      }
    }
  }
});

test('list retains the card fields, actionable copy formats and transfer controls across widths', {skip: !chromium}, async t => {
  const page = await openBoard(t);
  await page.evaluate(async () => {
    const {cardNode}=await import('./basispulse-card.js');
    const {createCardViews}=await import('./basispulse-views.js');
    const board=document.querySelector('main');
    createCardViews(board, document.querySelector('header'));
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
    const legs=['binance','bybit'].map((exchange,i)=>({exchange,symbol:'APEUSDT',spot:false,volume:i?1130000:139710000,oi:i?1210000:108950000,hours:i?8:1,rate:0.01}));
    const data={id:'test',asset:'APE',strategy:'FF',trigger:'v2_price_window',v2Residual:{level:6,bps:30},details:{legs,netBps:26053,marketBps:26107,p75Bps:26489,indexBps:-40}};
    const rows=legs.map(leg=>({exchange:leg.exchange,cells:[['open','closed']]}));
    board.append(cardNode({data},{chains:['ETH'],rows}).card);
  });
  const copy=async action=>{
    await page.locator('[data-action="'+action+'"]').click();
    return JSON.parse(await page.evaluate(()=>window.copied));
  };
  const normal=await copy('copy'), gc=await copy('copy-gc');
  assert.equal(normal.buyEx,'binance');
  assert.equal(gc.buyEx,'gc-binance');
  for(const width of [1440,1060,1040,768,390]){
    await page.setViewportSize({width,height:900});
    await page.getByRole('button',{name:'列表',exact:true}).click();
    for(const item of await page.locator('.bp-name,.bp-level,.bp-leg h3,.bp-leg-stats strong,.bp-period,.bp-rate strong,.bp-metrics strong,.bp-transfer-table,.bp-period-warning').all())assert.ok(await item.isVisible(),await item.textContent());
    assert.equal(await page.locator('.bp-metrics strong').count(),4);
    assert.equal(await page.locator('.bp-age').isVisible(),false);
    assert.equal(await page.locator('.bp-window').isVisible(),false);
    if(width===390){
      const actions=await page.locator('.bp-card-foot :is(button,a)').evaluateAll(nodes=>nodes.map(node=>{
        const {top,width,height}=node.getBoundingClientRect();return {top,width,height};
      }));
      assert.ok(actions.every(b=>b.width>=44 && b.height>=44 && Math.abs(b.top-actions[0].top)<1));
    }
    const widths=await page.locator('#basis-pane').evaluate(pane=>[
      pane.clientWidth,...['main','.bp-card'].map(selector=>pane.querySelector(selector).getBoundingClientRect().width)
    ]);
    assert.ok(widths.every(w=>Math.abs(w-widths[0])<=1),JSON.stringify(widths));
    if(width>=1040){
      const legs=await page.locator('.bp-leg').evaluateAll(rows=>rows.map(row=>
        ['h3','.bp-rate','.bp-leg-stats .bp-metric:first-child span','.bp-leg-stats .bp-metric:nth-child(2) span'].map(selector=>{
          const rect=row.querySelector(selector).getBoundingClientRect();
          return {x:rect.x,centerY:rect.y+rect.height/2};
        })
      ));
      for(const fields of legs)assert.ok(fields.every(field=>Math.abs(field.centerY-fields[0].centerY)<5));
      assert.deepEqual(legs[0].map(field=>field.x),legs[1].map(field=>field.x));
      const metrics=await page.locator('.bp-metrics .bp-metric').evaluateAll(cells=>cells.map(cell=>{
        const [label,value]=Array.from(cell.children,e=>e.getBoundingClientRect());
        return {gap:value.left-label.right,offset:(value.top+value.bottom-label.top-label.bottom)/2,
          overflow:value.right-cell.getBoundingClientRect().right};
      }));
      for(const m of metrics)assert.ok(m.gap>=0 && Math.abs(m.offset)<5 && m.overflow<=1,JSON.stringify({width,m}));
    }
    assert.deepEqual(await copy('copy'),normal);
    assert.deepEqual(await copy('copy-gc'),gc);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.locator('#basis-pane').evaluate(pane=>{pane.style.width='256px';});
  assert.ok(await page.locator('.bp-metrics .bp-metric').evaluateAll(cells=>cells.every(cell=>{
    const [label,value]=Array.from(cell.children,e=>e.getBoundingClientRect());
    return value.top>=label.bottom-1 && value.right<=cell.getBoundingClientRect().right+1;
  })));
  // Desktop split view can have a phone-width pane without a narrow viewport.
  await page.setViewportSize({width:1440,height:900});
  await page.locator('#basis-pane').evaluate(pane=>{pane.style.width='320px';});
  assert.equal(await page.locator('.bp-row-head').isVisible(),false);
  assert.ok(await page.locator('.bp-card').evaluate(card=>{
    const row=card.getBoundingClientRect();
    return [...card.querySelectorAll('.bp-leg,.bp-metrics,.bp-card-foot button')].every(node=>{
      const rect=node.getBoundingClientRect();
      return rect.left>=row.left && rect.right<=row.right+1;
    });
  }));
});

test('long transfer matrices wrap every four chains and retain venue status in each group', {skip: !chromium}, async t => {
  const page=await openBoard(t);
  const chains=['ETH','BNB','Solana','Arbitrum One','Optimism','Base','Polygon','Avalanche','Linea'];
  await page.evaluate(async chains=>{
    const {cardNode}=await import('./basispulse-card.js');
    const {createCardViews}=await import('./basispulse-views.js');
    const board=document.querySelector('main');
    createCardViews(board,document.querySelector('header'));
    const rows=[{exchange:'gate',cells:chains.map(()=>['open','closed'])},{exchange:'bybit',noSpot:true}];
    board.append(cardNode({data:{id:'test',asset:'APE',strategy:'SF',details:{legs:[]}}},{chains,rows}).card);
  },chains);
  const tables=page.locator('.bp-transfer-table:visible');
  assert.equal(await tables.count(),1);
  await page.getByRole('button',{name:'列表',exact:true}).click();
  await page.locator('#basis-pane').evaluate(el=>{el.style.width='258px';});
  assert.deepEqual(await tables.evaluateAll(t=>t.map(x=>x.tBodies[0].rows[1].cells[1].colSpan)),[4,4,1]);
  assert.deepEqual(await tables.evaluateAll(t=>t.flatMap(x=>Array.from(x.tHead.rows[0].cells).slice(1).map(c=>c.textContent))),chains);
  assert.ok(await page.locator('.bp-transfer').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.getByRole('button',{name:'卡片',exact:true}).click();
  assert.equal(await tables.count(),1);
  assert.equal(await tables.locator('thead th').count(),chains.length+1);
});
