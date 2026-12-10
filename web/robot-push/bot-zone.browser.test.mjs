import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web = fileURLToPath(new URL('..', import.meta.url));
let playwright;
try { playwright = createRequire(import.meta.url)('playwright'); }
catch (error) { if (process.env.RADAR_BROWSER_TESTS === '1') throw error; }

function syntheticPush() {
  const ports = [];
  let serial = 0, pinned = null;
  window.zoneSoundStarts = 0;
  if (window.AudioBufferSourceNode) {
    const nativeStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      nativeStart.apply(this,args);window.zoneSoundStarts++;
    };
  }
  const message = (id, strategy, time) => ({
    id, groupId:'ordinary', senderType:'bot', title:`ZETA | ${strategy} R1 | 盘口差 +1.12% | GT→BG`,
    body:'盘口差 +0.54%', sentAt:time, actions:[]
  });
  function data(channel) {
    const time = new Date(Date.now() + serial).toISOString();
    if (channel === 'feed') {
      const messages = [message('ordinary-ff','FF',time),message('ordinary-ss','SS',time)];
      if (serial) messages.push(message('next-ss','SS',time));
      return {messages,pinned,sourceConnected:true,updatedAt:time};
    }
    const active = ['FF','SF','SS'].map(strategy => ({
      id:'card-'+strategy, strategy, asset:'ZETA', pair:'pair-'+strategy, enteredAt:time, updatedAt:time,
      validUntil:new Date(Date.now()+60000).toISOString(), trigger:'v2_price_window', v2Residual:{level:1,bps:15},
      radarUrl:'https://leida.shenmiren.work/radar/?q=ZETA',details:{
        legs:['GATE','BITGET'].map((exchange,i)=>({exchange,spot:strategy[i]==='S',symbol:'ZETAUSDT',volume:1e6})),
        netBps:20,marketBps:30,p75Bps:40
      }
    }));
    return {status:'connected',receivedAt:time,snapshot:{sampledAt:time,complete:true,active}};
  }
  window.SharedWorker = class {
    constructor() {
      const port = {channels:[],start(){queueMicrotask(()=>port.onmessage?.({data:{type:'ready'}}));},
        postMessage({channels=[]}){port.channels=channels;send(port);},close(){}};
      this.port=port;ports.push(port);
    }
  };
  function send(port) {
    for (const name of port.channels) queueMicrotask(()=>port.onmessage?.({data:{type:'data',name,data:data(name)}}));
  }
  window.nextZoneSnapshot = () => {serial++;ports.forEach(send);};
  window.nextZonePin = value => {pinned=value;ports.forEach(send);};
  localStorage.setItem('robot-push-ui',JSON.stringify({enabled:false,seconds:5,sound:false}));
}

for (const [engine,width,height,entry] of [
  ['chromium',1512,982,'robot-push'], ['webkit',393,852,'robot-push'],
  ['chromium',320,690,'push-test'], ['webkit',382,580,'push-test'],
  ['chromium',594,368,'robot-push'], ['webkit',951,585,'robot-push']
]) test(`BOT zones on ${entry}, ${engine}, ${width}px`,{skip:!playwright&&'Playwright unavailable'},async t=>{
  const browser=await playwright[engine].launch({headless:true});t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<1000,isMobile:width<1000,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await context.addInitScript(syntheticPush);
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (url.hostname!=='leida.shenmiren.work') return route.abort();
    const pathname=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
    if (url.pathname.endsWith('/api/pinned-history')) return route.fulfill({json:{messages:[{
      id:'history-mixed',title:'强信号聚集｜ZETA｜2组',sentAt:'2026-12-09T00:00:00Z',
      body:'R2 · 当前盘口差 +1.23%｜SS｜买 GATE → 卖 BITGET\n现货盘口价差 · 60秒 · 净均 +0.52% · ACTIVE 3s\nR1｜FF｜买 BYBIT 永续 → 卖 ASTER 永续\n净均 +0.33% · ACTIVE 1s'
    }],currentId:null}});
    const rel=pathname.replace(/^\/radar\//,'');
    const roots=[process.env.BOT_ZONE_CANDIDATE,process.env.BOT_ZONE_BASELINE,web].filter(Boolean);
    for (const root of roots) {
      try { const body=await readFile(path.join(root,rel));return route.fulfill({body,
        contentType:pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':pathname.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream'}); }
      catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;}
    }
    return route.fulfill({status:404,body:''});
  });
  const base=`https://leida.shenmiren.work/radar/${entry}/`;
  const ss=page.getByRole('link',{name:'SS 现货专区',exact:true}), general=page.getByRole('link',{name:'常规推送',exact:true});
  async function verifyZone(spot){
    const expected=spot?'SS':'FF';
    await page.locator(`.bp-card[data-id="card-${expected}"]`).waitFor();
    await page.locator(`#feed [data-id="ordinary-${expected.toLowerCase()}"]`).waitFor();
    const pin=page.locator('#pinned [data-id="history-mixed"]');
    await pin.waitFor();
    const signals=await pin.locator('.summary-signals').textContent();
    assert.ok(signals.includes(expected) && !signals.includes(spot?'FF':'SS'),signals);
    assert.ok(signals.includes(spot?'+0.52%':'+0.33%'),signals);
    assert.ok(!signals.includes('+1.23%'),signals);
    const cardIds=await page.locator('.bp-board .bp-card').evaluateAll(nodes=>nodes.map(el=>el.dataset.id).sort());
    assert.deepEqual(cardIds,spot?['card-SS']:['card-FF','card-SF']);
    assert.equal(await page.locator('#feed [data-id="ordinary-'+(spot?'ff':'ss')+'"]').count(),0);
    assert.equal(await page.locator('.bp-count').textContent(),spot?'1 ACTIVE':'2 ACTIVE');
    assert.equal(await (spot?ss:general).getAttribute('aria-current'),'page');
    const box=await ss.boundingBox();
    assert.ok(box&&box.x>=0&&box.x+box.width<=width&&box.height>=(width<1000?44:30));
  }

  await page.goto(base+'?source=check');
  await verifyZone(false);
  if (engine==='chromium' && (width===1512 || width===320)) {
    await page.locator('#sound').click();
    await page.waitForFunction(()=>document.querySelector('#sound').dataset.state==='on');
    const pushPin=async (id,regularRank,regularAge,spotRank,spotAge)=>{
      const message={id,groupId:'pins',senderType:'bot',title:'🚨 强信号聚集｜ZETA｜2 组同时 ACTIVE',
        sentAt:new Date().toISOString(),actions:[],body:
        `R${spotRank} · 当前盘口差 +1.23%｜SS｜买 GATE → 卖 BITGET\n现货盘口价差 · 60秒 · 净均 +0.52% · ACTIVE ${spotAge}\nR${regularRank}｜FF｜买 BYBIT → 卖 ASTER\nV2收敛 · 60秒 · 净均 +0.33% · ACTIVE ${regularAge}`};
      await page.evaluate(m=>window.nextZonePin(m),message);
      await page.locator(`#pinned [data-id="${id}"]`).waitFor();
    };
    const starts=()=>page.evaluate(()=>window.zoneSoundStarts);
    await pushPin('first-ss',1,'4m 12s',2,'0s');
    assert.equal(await starts(),0,'a fresh SS signal with an already-running FF line must stay quiet on regular');
    await pushPin('regular-upgrade',2,'4m 13s',2,'1s');
    assert.equal(await starts(),1,'a genuine rank upgrade on the visible route plays');
    await page.waitForTimeout(2050);
    await pushPin('only-ss-upgraded',2,'4m 15s',3,'3s');
    assert.equal(await starts(),1,'a new message ID and an SS upgrade must not replay the old regular route');
    await ss.click();
    await pushPin('only-regular-upgraded',3,'4m 16s',3,'4s');
    assert.equal(await starts(),1,'a regular upgrade stays quiet on SS');
    await pushPin('both-upgraded',4,'4m 17s',4,'5s');
    assert.equal(await starts(),2,'both routes upgraded, so the visible SS route plays once');
    await page.locator('#sound').click();
    await page.evaluate(()=>window.nextZonePin(null));
    await general.click();
  }
  await ss.click();await verifyZone(true);
  const layout=await page.evaluate(()=>({
    screen:document.documentElement.clientWidth,
    toolbar:document.querySelector('.bot-zones').getBoundingClientRect().bottom,
    main:document.querySelector('main').getBoundingClientRect().top,
    fullWidth:document.documentElement.scrollWidth
  }));
  assert.ok(layout.toolbar<=layout.main+1,JSON.stringify(layout));
  assert.ok(layout.fullWidth<=layout.screen+1,JSON.stringify(layout));
  if(process.env.BOT_ZONE_SCREENSHOTS) await page.screenshot({path:path.join(process.env.BOT_ZONE_SCREENSHOTS,`${entry}-${width}.png`)});
  assert.equal(new URL(page.url()).searchParams.get('source'),'check');
  const list=page.getByRole('button',{name:'列表',exact:true});
  await list.click();
  assert.equal(await page.locator('.bp-board').getAttribute('data-view'),'list');
  assert.equal(await page.locator('.bp-board [data-action="copy"]').count(),1);
  await page.evaluate(()=>window.nextZoneSnapshot());
  await page.locator('#feed [data-id="next-ss"]').waitFor();
  await general.click();await verifyZone(false);
  assert.equal(await page.locator('.bp-board').getAttribute('data-view'),'list');
  await page.goBack();await verifyZone(true);
  await page.reload();await verifyZone(true);
  assert.equal(await page.locator('.bp-board').getAttribute('data-view'),'list');
  await page.getByRole('button',{name:'卡片',exact:true}).click();
  assert.equal(await page.locator('.bp-board').getAttribute('data-view'),'cards');
  if (width<720) {
    const [historyBottom,cardPaneTop]=await page.evaluate(()=>[
      document.querySelector('#board').getBoundingClientRect().bottom,
      document.querySelector('#basis-pane').getBoundingClientRect().top
    ]);
    assert.ok(historyBottom<=cardPaneTop+1,'robot history must not overlap card controls');
  }
  await page.locator('.bp-board [data-id="card-SS"] [data-action="window"]').click();
  const detail=page.getByRole('dialog',{name:'时间与窗口'});
  await detail.waitFor();
  await page.goBack();await verifyZone(false);
  assert.equal(await detail.count(),0,'returning to regular must close the previous SS card detail');
  assert.deepEqual(errors,[]);
});
