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
  const stockGroup='2'.repeat(64);
  const ports = [];
  let serial = 0, pinned = null, stockAvailable = true, stockRows = true;
  const extraMessages = [];
  window.zoneSoundStarts = 0;
  window.playedTones = [];
  if (window.AudioBufferSourceNode) {
    const nativeStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      nativeStart.apply(this,args);window.zoneSoundStarts++;
      // Compare the buffer actually scheduled on the output, including the
      // shape of its waveform (two tones may have the same duration).
      const samples=this.buffer.getChannelData(0);
      let hash=2166136261;
      for (let i=0;i<samples.length;i+=31) hash=Math.imul(hash^Math.round(samples[i]*32767),16777619);
      window.playedTones.push([this.buffer.sampleRate,samples.length,hash].join(':'));
    };
  }
  const message = (id, strategy, time) => ({
    id, groupId:'1'.repeat(64), senderType:'bot', title:`ZETA | ${strategy} R1 | 盘口差 +1.12% | GT→BG`,
    body:'盘口差 +0.54%', sentAt:time, actions:[]
  });
  function data(channel) {
    const time = new Date(Date.now() + serial).toISOString();
    if (channel === 'feed') {
      const messages = [message('ordinary-ff','FF',time),message('ordinary-ss','SS',time)];
      // The receiver publishes an opaque group digest. Identical words in a
      // different group must not change where an opportunity is displayed.
      messages.push({...message('ordinary-same-title','',time),title:'美股机会推送',body:'NVDA 盘前机会'});
      const usStockMessages=[
        {...message('stock-freeform','',time),groupId:stockGroup,title:'美股机会推送',
          body:'NVDA 盘前机会\n成交量放大\n观察开盘价\n完整原文第四行'},
        {...message('stock-ss','SS',time),groupId:stockGroup},
        {...message('stock-user','',time),groupId:stockGroup,senderType:'user',body:'个人聊天'}
      ];
      if (window.denseCardFixture) for (const [i,asset] of ['FET','EDEN','XEC','BLUR','LYN','MOVR'].entries()) {
        messages.push({...message('dense-message-'+asset,'FF',time),
          title:`${asset} | FF R${i%4} | 盘口差 +0.82% | GT→BG`});
      }
      if (serial) messages.push(message('next-ss','SS',time));
      // A recent stock message can occur in both windows. Older stock rows
      // are still available after leaving the shared feed's latest 30.
      const aggregate=messages.concat(usStockMessages[1],extraMessages);
      return {messages:stockAvailable && stockRows?aggregate:aggregate.filter(m=>m.groupId!==stockGroup),pinned,
        usStockGroupId:stockAvailable?stockGroup:'',
        usStockMessages:stockAvailable && stockRows?usStockMessages.concat(extraMessages.filter(m=>m.groupId===stockGroup)):[],
        sourceConnected:true,updatedAt:time};
    }
    const active = ['FF','SF','SS'].map(strategy => ({
      id:'card-'+strategy, strategy, asset:'ZETA', pair:'pair-'+strategy, enteredAt:time, updatedAt:time,
      validUntil:new Date(Date.now()+60000).toISOString(), trigger:'v2_price_window', v2Residual:{level:1,bps:15},
      radarUrl:'https://leida.shenmiren.work/radar/?q=ZETA',details:{
        legs:['GATE','BITGET'].map((exchange,i)=>({exchange,spot:strategy[i]==='S',symbol:'ZETAUSDT',volume:1e6})),
        netBps:20,marketBps:30,p75Bps:40
      }
    }));
    if (window.denseCardFixture) {
      const assets = ['BTW','FET','SKYAI','EDEN','APE','EVAA','XEC','BLUR','LYN','MOVR','ICNT'];
      for (const [i,asset] of assets.entries()) {
        const card = structuredClone(active[i%2]);
        card.id = 'dense-' + asset;
        card.pair = card.id;
        card.asset = asset;
        card.v2Residual.level = i%4;
        card.details.legs.forEach((leg,j) => Object.assign(leg,{
          symbol:asset+'USDT', hours:4, rate:.0001*(1+i+j), openInterest:2e6,
          volume:1.7e6*(1+i+j),
        }));
        if (i%3===0) card.details.newsWarnings=[{exchange:'BITGET',summary:'钱包维护期间暂停提现'}];
        active.push(card);
      }
    }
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
  window.setStockAvailable = (value,hasRows=true) => {stockAvailable=value;stockRows=hasRows;ports.forEach(send);};
  window.nextZonePin = value => {pinned=value;ports.forEach(send);};
  window.nextOrdinaryTone = (id,rank,asset='ZETA',strategy='FF',stock=false) => {
    const item=message(id,strategy,new Date().toISOString());
    if (stock) item.groupId=stockGroup;
    item.title=rank ? rank+' +0.51%｜'+asset+'｜'+strategy+'｜P75 +0.50%｜GT→BG' : '市场公告';
    extraMessages.push(item);
    ports.forEach(send);
  };
  if (!localStorage.getItem('robot-push-ui')) {
    localStorage.setItem('robot-push-ui',JSON.stringify({enabled:false,seconds:5,sound:false}));
  }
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
  const staleIdentityRequests=[];
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (url.hostname!=='leida.shenmiren.work') return route.abort();
    if (url.pathname.startsWith('/radar/push-test/api/') &&
        route.request().headers().authorization==='Bearer old-device-code') {
      staleIdentityRequests.push(url.pathname);
    }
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
    // The deployed notice sound is copied from assets during publication.
    if (['robot-push/notice.wav','push-test/notice.wav'].includes(rel)) {
      return route.fulfill({body:await readFile(path.join(web,'../assets/audio/notice.wav')),contentType:'audio/wav'});
    }
    return route.fulfill({status:404,body:''});
  });
  const base=`https://leida.shenmiren.work/radar/${entry}/`;
  const ss=page.getByRole('link',{name:'SS 现货专区',exact:true}), general=page.getByRole('link',{name:'常规推送',exact:true});
  const stocks=page.getByRole('link',{name:'美股专区',exact:true});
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
    assert.equal(await page.locator('#feed [data-id^="stock-"]').count(),0);
    assert.equal(await page.locator('.bp-count').textContent(),spot?'1 ACTIVE':'2 ACTIVE');
    assert.equal(await (spot?ss:general).getAttribute('aria-current'),'page');
    const box=await ss.boundingBox();
    assert.ok(box&&box.x>=0&&box.x+box.width<=width&&box.height>=(width<1000?44:30));
  }

  await page.goto(base+'?source=check');
  await verifyZone(false);
  const quick=page.getByRole('group',{name:'机器人推送筛选'});
  const summary=page.locator('#bot-filter-summary');
  const more=quick.getByRole('button',{name:/^更多筛选/});
  const panel=page.getByRole('region',{name:'更多筛选条件'});
  assert.equal(await page.locator('.feed-pane-title + .bot-filter-quick').count(),1);
  assert.equal(await page.locator('.bot-zones .bot-filter-quick').count(),0);
  assert.ok(await quick.getByText('最低等级',{exact:true}).isVisible());
  assert.match(await summary.innerText(),/等级不限/);
  const minimumOne=quick.getByRole('button',{name:'R1+',exact:true});
  await minimumOne.focus();
  await minimumOne.press('Enter');
  assert.equal(await minimumOne.getAttribute('aria-pressed'),'true');
  assert.match(await summary.innerText(),/R1 及以上/);
  assert.match(await summary.innerText(),/本区消息、卡片和列表/);
  assert.match(await summary.innerText(),/开启本页提示音后，只有符合条件的新消息才响/);
  async function verifyStocks() {
    assert.equal(new URL(page.url()).searchParams.get('zone'),'us-stocks');
    assert.equal(new URL(page.url()).searchParams.get('source'),'check');
    assert.equal(await stocks.getAttribute('aria-current'),'page');
    for (const id of ['stock-freeform','stock-ss']) {
      const row=page.locator('#feed [data-id="'+id+'"]');
      await row.waitFor();
      assert.equal(await row.count(),1);
    }
    assert.ok((await page.locator('#feed [data-id="stock-freeform"]').innerText()).includes('NVDA 盘前机会'));
    assert.equal(await page.locator('#feed [data-id^="ordinary-"], #feed [data-id="stock-user"], #pinned [data-id]').count(),0);
    assert.ok(await quick.isHidden());
    assert.ok(await page.locator('#basis-pane').isHidden());
    const layout=await page.evaluate(()=>{
      const main=document.querySelector('main'), style=getComputedStyle(main);
      return {width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,
        pane:document.querySelector('.feed-pane').getBoundingClientRect().width,
        available:main.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)};
    });
    assert.ok(Math.abs(layout.pane-layout.available)<2 && layout.scrollWidth<=layout.width+1,JSON.stringify(layout));
    for (const link of [general,ss,stocks]) {
      const box=await link.boundingBox();
      assert.ok(box && box.x>=0 && box.x+box.width<=width+1 && box.height>=(width<1000?44:30),JSON.stringify(box));
    }
  }
  async function pushSource(id,{stock=false,strategy='FF',rank='R2'}={}) {
    await page.evaluate(({id,stock,strategy,rank})=>new Promise(resolve=>{
      document.addEventListener('radar-feed-policy-snapshot',()=>resolve(),{once:true});
      window.nextOrdinaryTone(id,rank,'ZETA',strategy,stock);
    }),{id,stock,strategy,rank});
  }
  const stockAudio=await page.evaluate(()=>Boolean(window.AudioBufferSourceNode && (window.AudioContext || window.webkitAudioContext)));
  if (stockAudio) {
    await page.locator('#sound').click();
    await page.waitForFunction(()=>document.querySelector('#sound').dataset.state==='on');
  }
  await pushSource('stock-while-regular',{stock:true});
  assert.equal(await page.locator('#feed [data-id="stock-while-regular"]').count(),0);
  await ss.click();
  await pushSource('stock-while-spot',{stock:true,strategy:'SS'});
  assert.equal(await page.locator('#feed [data-id="stock-while-spot"]').count(),0);
  await stocks.click();await verifyStocks();
  await page.locator('#feed [data-id="stock-while-spot"]').waitFor();
  await pushSource('regular-inactive');
  await pushSource('spot-inactive',{strategy:'SS'});
  assert.equal(await page.locator('#feed [data-id="regular-inactive"], #feed [data-id="spot-inactive"]').count(),0);
  assert.equal(await page.evaluate(()=>window.zoneSoundStarts),0,'only the active section may sound, switching cannot replay history');
  await pushSource('stock-new',{stock:true,rank:null});
  await page.locator('#feed [data-id="stock-new"]').waitFor();
  if (stockAudio) {
    await page.waitForFunction(()=>window.zoneSoundStarts===1);
    await page.locator('#sound').click();
  }
  if (process.env.BOT_ZONE_SCREENSHOTS) {
    await page.screenshot({path:path.join(process.env.BOT_ZONE_SCREENSHOTS,'us-stocks-'+width+'.png')});
  }
  await page.locator('#feed [data-id="stock-freeform"]').click();
  const stockDetail=page.locator('#message-detail');
  await stockDetail.waitFor();
  assert.ok((await stockDetail.innerText()).includes('完整原文第四行'));
  await page.goBack();await verifyZone(true);
  assert.ok(await stockDetail.isHidden());
  assert.equal(await minimumOne.getAttribute('aria-pressed'),'true');
  await page.goForward();await verifyStocks();
  await page.reload();await verifyStocks();
  await page.evaluate(()=>window.setStockAvailable(false));
  await page.getByText('等待飞书确认美股机会推送群',{exact:true}).waitFor();
  assert.equal(await page.locator('#feed [data-id]').count(),0);
  await page.evaluate(()=>window.setStockAvailable(true,false));
  await page.getByText('等待新的美股消息',{exact:true}).waitFor();
  assert.equal(await page.locator('#feed [data-id]').count(),0);
  await general.click();await verifyZone(false);
  await page.evaluate(()=>window.setStockAvailable(true));
  await minimumOne.click();
  if (process.env.BOT_ZONE_SCREENSHOTS && [393,1512].includes(width)) {
    await quick.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(process.env.BOT_ZONE_SCREENSHOTS,'rank-filter-'+width+'.png')});
  }
  await more.click();
  assert.ok(await panel.getByText(/手机系统推送和独立报警/).isVisible());
  await panel.getByLabel('币种',{exact:true}).fill('ZETA');
  await panel.getByLabel('买入交易所 GATE',{exact:true}).check();
  await panel.getByLabel('卖出交易所 BITGET',{exact:true}).check();
  await panel.getByLabel('策略 SF',{exact:true}).check();
  await panel.getByLabel('币种',{exact:true}).press('Escape');
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  assert.ok(await more.evaluate(el=>el===document.activeElement));
  const listView=page.getByRole('button',{name:'列表',exact:true});
  await listView.click();
  assert.equal(await page.locator('.bp-board').getAttribute('data-view'),'list');
  assert.deepEqual(await page.locator('.bp-board .bp-card').evaluateAll(cards=>cards.map(card=>card.dataset.id)),['card-SF']);
  assert.equal(await page.locator('#feed [data-id="ordinary-ff"]').count(),0);
  await quick.getByRole('button',{name:'R2+',exact:true}).click();
  await page.getByText('暂无符合筛选条件的机会',{exact:true}).waitFor();
  assert.equal(await page.locator('#feed [data-id="ordinary-ff"]').count(),0);
  assert.equal(await page.locator('#pinned [data-id="history-mixed"]').count(),0);
  assert.equal(await quick.getByRole('button',{name:'R2+',exact:true}).getAttribute('aria-pressed'),'true');
  await quick.getByRole('button',{name:'不限',exact:true}).click();
  await more.click();
  assert.equal(await panel.getByLabel('币种',{exact:true}).inputValue(),'ZETA','不限只清除等级门槛');
  assert.ok(await panel.getByLabel('买入交易所 GATE',{exact:true}).isChecked());
  assert.ok(await panel.getByLabel('卖出交易所 BITGET',{exact:true}).isChecked());
  assert.ok(await panel.getByLabel('策略 SF',{exact:true}).isChecked());
  await panel.getByRole('button',{name:'重置筛选'}).click();
  await more.click();
  await page.getByRole('button',{name:'卡片',exact:true}).click();
  await verifyZone(false);
  const checkAudio = [1512, 320, 393, 382].includes(width);
  const canMeasureAudio = await page.evaluate(() => Boolean((window.AudioContext || window.webkitAudioContext) && window.AudioBufferSourceNode));
  if (checkAudio && engine === 'chromium') assert.ok(canMeasureAudio, 'Chromium should expose the actual Web Audio output');
  if (checkAudio && !canMeasureAudio) {
    t.diagnostic('This browser build exposes no Web Audio output. Checking the sound controls and persistence.');
    const open=page.getByRole('button',{name:'铃声设置',exact:true});
    const settings=page.getByRole('dialog',{name:'铃声设置'});
    await open.click();
    assert.equal(await settings.getByLabel('R1 铃声',{exact:true}).inputValue(),'tri-tone');
    const select=settings.getByLabel('R2 铃声',{exact:true});
    for (const id of ['glass','mallet','desk','bright','tap','drop','triple','steps','swap','long','echo']) await select.selectOption(id);
    await settings.getByRole('button',{name:'关闭',exact:true}).click();
    await page.reload();
    await verifyZone(false);
    await open.click();
    assert.equal(await select.inputValue(),'echo');
    await settings.getByRole('button',{name:'关闭',exact:true}).click();
  }
  if (checkAudio && canMeasureAudio) {
    const openTones=page.getByRole('button',{name:'铃声设置',exact:true});
    const dialog=page.getByRole('dialog',{name:'铃声设置'});
    const played=()=>page.evaluate(()=>[...window.playedTones]);
    const awaitSound=async previous=>{
      await page.waitForFunction(n=>window.playedTones.length>n,previous);
      const after=await played();
      assert.equal(after.length,previous+1,'one requested playback');
      return after.at(-1);
    };
    await openTones.click();
    assert.equal(await dialog.getByLabel('R1 铃声',{exact:true}).inputValue(),'tri-tone');
    const r2Select=dialog.getByLabel('R2 铃声',{exact:true});
    assert.equal(await r2Select.inputValue(),'default');
    const available=await r2Select.locator('option').evaluateAll(options=>options.map(option=>option.value));
    for (const id of ['default','chime','pulse','rise','tri-tone','glass','mallet','echo']) {
      assert.ok(available.includes(id),id+' is available');
    }
    assert.deepEqual(await played(),[],'opening the settings must be silent');
    await dialog.getByRole('button',{name:'试听 R1 铃声',exact:true}).click();
    const r1Wave=await awaitSound(0);
    const previews=new Map([['tri-tone',r1Wave]]);
    for (const id of ['default','glass','mallet','desk','bright','tap','drop','triple','steps','swap','long','echo']) {
      await r2Select.selectOption(id);
      assert.equal((await played()).length,previews.size,'selecting a tone must be silent');
      await dialog.getByRole('button',{name:'试听 R2 铃声',exact:true}).click();
      previews.set(id,await awaitSound(previews.size));
    }
    assert.equal(new Set(previews.values()).size,13,'each new sound differs from the others and the ordinary alert');
    const r2Wave=previews.get('echo');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(await page.locator('#sound').getAttribute('aria-pressed'),'false','preview does not enable notifications');
    await page.reload();
    await verifyZone(false);
    await openTones.click();
    assert.equal(await r2Select.inputValue(),'echo','R2 persists after reload');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    assert.deepEqual(await played(),[],'reload should not play existing messages');
    await page.locator('#sound').click();
    await page.waitForFunction(()=>document.querySelector('#sound').dataset.state==='on');
    const pushPin=async (id,regularRank,regularAge,spotRank,spotAge,extraRegular=false)=>{
      const message={id,groupId:'pins',senderType:'bot',title:'🚨 强信号聚集｜ZETA｜'+(extraRegular?3:2)+' 组同时 ACTIVE',
        sentAt:new Date().toISOString(),actions:[],body:
        `R${spotRank} · 当前盘口差 +1.23%｜SS｜买 GATE → 卖 BITGET\n现货盘口价差 · 60秒 · 净均 +0.52% · ACTIVE ${spotAge}\nR${regularRank}｜FF｜买 BYBIT → 卖 ASTER\nV2收敛 · 60秒 · 净均 +0.33% · ACTIVE ${regularAge}`};
      if (extraRegular) message.body+='\nR2｜FF｜买 OKX → 卖 GATE\nV2收敛 · 60秒 · 净均 +0.41% · ACTIVE 9m';
      await page.evaluate(m=>window.nextZonePin(m),message);
      await page.locator(`#pinned [data-id="${id}"]`).waitFor();
    };
    const starts=()=>page.evaluate(()=>window.zoneSoundStarts);
    const ordinary=async (id,rank)=>{
      await page.evaluate(([id,rank])=>window.nextOrdinaryTone(id,rank),[id,rank]);
      await page.locator(`#feed [data-id="${id}"]`).waitFor({state:'attached'});
    };
    await ordinary('ordinary-default-tone',null);
    const normalWave=await awaitSound(0);
    assert.equal(normalWave,previews.get('default'),'ordinary push plays the ordinary previewed sound');
    await page.waitForTimeout(2050);
    await ordinary('ordinary-r1-tone','R1');
    assert.equal(await awaitSound(1),r1Wave,'ordinary R1 uses its own previewed sound');
    await page.waitForTimeout(2050);
    await pushPin('first-ss',1,'4m 12s',2,'0s');
    assert.equal(await starts(),2,'a fresh SS signal with an already-running FF line must stay quiet on regular');
    await pushPin('regular-upgrade',2,'4m 13s',2,'1s');
    assert.equal(await awaitSound(2),r2Wave,'a genuine regular R2 upgrade uses its saved sound');
    await page.waitForTimeout(2050);
    await pushPin('only-ss-upgraded',2,'4m 15s',3,'3s');
    assert.equal(await starts(),3,'a new message ID and an SS upgrade must not replay the old regular route');
    await ss.click();
    await pushPin('only-regular-upgraded',3,'4m 16s',3,'4s');
    assert.equal(await starts(),3,'a regular upgrade stays quiet on SS');
    await pushPin('both-upgraded',4,'4m 17s',4,'5s');
    assert.equal(await awaitSound(3),normalWave,'a fresh R4 in SS uses the ordinary sound');
    await general.click();
    await page.waitForTimeout(2050);
    await pushPin('additional-r2',4,'4m 19s',4,'7s',true);
    assert.equal(await awaitSound(4),r2Wave);
    await page.waitForTimeout(2050);
    await pushPin('fresh-r1-retained-r2',1,'4m 21s',4,'9s',true);
    assert.equal(await awaitSound(5),r1Wave,'the retained R2 in the selected section must not override a fresh R1');
    await page.locator('#sound').click();
    await page.evaluate(()=>window.nextZonePin(null));
    await page.waitForTimeout(2050);
    await ordinary('muted-r1','R1');
    assert.equal(await starts(),6,'manual mute also silences customized R1');

    async function filterSymbol(symbol) {
      await more.click();
      await panel.getByLabel('币种',{exact:true}).fill(symbol);
      await more.click();
    }
    await filterSymbol('BTC');
    await page.getByText('暂无符合筛选条件的机会',{exact:true}).waitFor();
    await page.locator('.bp-card[data-id="card-FF"]').waitFor({state:'detached'});
    await page.locator('#feed [data-id="ordinary-ff"]').waitFor({state:'detached'});
    await page.locator('#pinned [data-id="history-mixed"]').waitFor({state:'detached'});
    await page.locator('#sound').click();
    await page.waitForFunction(()=>document.querySelector('#sound').dataset.state==='on');
    await page.evaluate(()=>new Promise(resolve=>{
      document.addEventListener('radar-feed-policy-snapshot',()=>resolve(),{once:true});
      window.nextOrdinaryTone('filtered-r1','R1','ZETA');
    }));
    assert.equal(await starts(),6,'an arrival excluded by the symbol filter stays silent');
    await page.evaluate(()=>window.nextOrdinaryTone('matching-r1','R1','BTC'));
    await page.locator('#feed [data-id="matching-r1"]').waitFor({state:'attached'});
    assert.equal(await page.locator('#feed [data-id="filtered-r1"]').count(),0);
    assert.equal(await awaitSound(6),r1Wave,'matched BTC uses the configured R1 sound');
    await page.waitForTimeout(2050);
    await page.evaluate(()=>window.nextOrdinaryTone('filtered-again','R1','ZETA'));
    await filterSymbol('');
    await page.locator('#feed [data-id="filtered-again"]').waitFor({state:'attached'});
    assert.equal(await starts(),7,'removing a filter does not replay excluded arrivals');

    // Exercise the quick rank buttons through the actual feed and audio chain.
    // Wait for each incoming snapshot to be consumed even when it renders no row.
    async function sendChecked(id,rank,strategy='FF') {
      await page.evaluate(([id,rank,strategy])=>new Promise(resolve=>{
        document.addEventListener('radar-feed-policy-snapshot',()=>resolve(),{once:true});
        window.nextOrdinaryTone(id,rank,'ZETA',strategy);
      }),[id,rank,strategy]);
    }
    await minimumOne.click();
    await sendChecked('below-r1','R0');
    await sendChecked('unranked-with-filter',null);
    await sendChecked('other-zone-r3','R3','SS');
    for (const id of ['below-r1','unranked-with-filter','other-zone-r3']) {
      assert.equal(await page.locator('#feed [data-id="'+id+'"]').count(),0);
    }
    assert.equal(await starts(),7,'low, unranked and other-zone arrivals are silent');
    await sendChecked('boundary-r1','R1');
    assert.equal(await awaitSound(7),r1Wave,'R1+ includes the exact threshold');
    await ss.click();
    await page.locator('#feed [data-id="other-zone-r3"]').waitFor({state:'attached'});
    assert.equal(await starts(),8,'entering the SS section displays history silently');
    await quick.getByRole('button',{name:'R2+',exact:true}).click();
    await page.waitForTimeout(2050);
    await sendChecked('other-zone-r2','R2');
    await sendChecked('ss-below-r2','R1','SS');
    assert.equal(await starts(),8,'SS uses the same minimum and stays silent for regular pushes');
    await sendChecked('ss-boundary-r2','R2','SS');
    assert.equal(await awaitSound(8),r2Wave,'matching R2 in SS plays the saved R2 sound');
    await general.click();
    await page.waitForTimeout(2050);
    await pushPin('matched-existing-route',2,'4m 25s',2,'3m');
    const beforePin=await starts();
    await page.waitForTimeout(2050);
    const excludedPin={id:'below-rank-pin',groupId:'pins',senderType:'bot',sentAt:new Date().toISOString(),actions:[],
      title:'强信号聚集｜ZETA｜2组',body:'R2｜FF｜买 BYBIT → 卖 ASTER\n净均 +0.33% · ACTIVE 4m 27s\nR1｜FF｜买 OKX → 卖 GATE\n净均 +0.91% · ACTIVE 0s'};
    await page.evaluate(m=>window.nextZonePin(m),excludedPin);
    const activePin=page.locator('#pinned [data-id="below-rank-pin"] .summary-signals');
    await activePin.waitFor();
    assert.doesNotMatch(await activePin.textContent(),/R1|\+0\.91%/);
    assert.equal(await starts(),beforePin,'a new below-threshold route cannot sound via an unchanged qualifying route');
    // A new coin has no previous pin to compare. Its ACTIVE ages distinguish
    // the just-triggered R0 from the qualifying route that was already running.
    const newMarketPin={...excludedPin,id:'new-market-pin',title:'强信号聚集｜FET｜2组',
      body:'R2｜FF｜买 BYBIT → 卖 ASTER\n净均 +0.33% · ACTIVE 5m\nR0｜FF｜买 OKX → 卖 GATE\n净均 +0.11% · ACTIVE 1s'};
    await page.evaluate(m=>window.nextZonePin(m),newMarketPin);
    await page.locator('#pinned [data-id="new-market-pin"]').waitFor();
    assert.equal(await starts(),beforePin,'first observation cannot ring for an old qualifying route and a new filtered route');
    const upgrade={...newMarketPin,id:'new-market-upgrade',body:newMarketPin.body.replace('R0｜','R2｜')};
    await page.evaluate(m=>window.nextZonePin(m),upgrade);
    assert.equal(await awaitSound(beforePin),r2Wave,'a genuine same-zone upgrade through the threshold sounds once');
    await openTones.click();
    await dialog.getByLabel('R3 铃声',{exact:true}).selectOption('desk');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.waitForTimeout(2050);
    assert.equal(await starts(),beforePin+1);
    await sendChecked('desk-regular-r3','R3');
    assert.equal(await awaitSound(beforePin+1),previews.get('desk'),'a new R3 uses the same double chime as its preview');
    await page.locator('#sound').click();
    await page.evaluate(()=>window.nextZonePin(null));
    await quick.getByRole('button',{name:'不限',exact:true}).click();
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
  const scale = page.getByRole('group',{name:'卡片和列表缩放'});
  const smaller = scale.getByRole('button',{name:'缩小卡片和列表'});
  const bigger = scale.getByRole('button',{name:'放大卡片和列表'});
  const readout = scale.getByLabel('当前缩放比例');
  const measure = () => page.evaluate(() => {
    const textWidth = selector => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(selector));
      return range.getBoundingClientRect().width;
    };
    const pane = document.querySelector('#basis-pane'), board = pane.querySelector('.bp-board');
    const cards = Array.from(board.children, el => el.getBoundingClientRect());
    const firstRow = cards.filter(rect => Math.abs(rect.top-cards[0].top)<1);
    const tails = Array.from(board.querySelectorAll('.bp-card-foot')).slice(0,firstRow.length)
      .map(el => el.getBoundingClientRect().bottom);
    const title = board.querySelector('.bp-card h2');
    const card = title.closest('.bp-card'), style = getComputedStyle(card);
    const contentWidth = card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const ruler = document.createElement('span');
    ruler.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:100px;height:1px';
    title.append(ruler);
    const rulerWidth = ruler.getBoundingClientRect().width;
    ruler.remove();
    return {title:textWidth('.bp-board .bp-card h2'), fontSize:parseFloat(getComputedStyle(title).fontSize), contentWidth,
      ruler:rulerWidth, feed:textWidth('#feed time'),
      card:cards[0].width, board:board.getBoundingClientRect().width, fullRow:firstRow.length<cards.length,
      rightGap:board.getBoundingClientRect().right-firstRow.at(-1).right,
      rowHeightRange:Math.max(...firstRow.map(r=>r.height))-Math.min(...firstRow.map(r=>r.height)),
      footerRange:Math.max(...tails)-Math.min(...tails),
      outside: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      paneOverflow: Math.max(0, pane.scrollWidth - pane.clientWidth)};
  });
  assert.equal(await readout.textContent(),'100%');
  assert.equal(await scale.locator('select').count(),0);
  // Wide layouts used to switch from three to four columns at 110%, shrinking
  // the whole card even though the font got larger.
  if (width===1512) await page.setViewportSize({width:2800,height});
  await page.evaluate(()=>{window.denseCardFixture=true;window.nextZoneSnapshot();});
  await page.locator('.bp-board [data-id="dense-BTW"]').waitFor();
  if (width===1512) {
    const [heading,policy,zoom] = await page.locator('.bp-tools').evaluate(el =>
      ['h1','.bp-policy','.bp-scale-control'].map(sel => {
        const r = el.querySelector(sel).getBoundingClientRect();
        return {top:r.top,bottom:r.bottom,left:r.left,right:r.right};
      }));
    assert.ok(Math.min(heading.bottom,policy.bottom,zoom.bottom)>Math.max(heading.top,policy.top,zoom.top),
      JSON.stringify({heading,policy,zoom}));
    assert.ok(policy.right<=zoom.left+1 && zoom.left-policy.right<28,'wide toolbar actions sit together');
  }
  for (const view of ['卡片','列表']) {
    await page.getByRole('button',{name:view,exact:true}).click();
    const before = await measure();
    for (const percent of [90,80,70,60,50]) {
      await smaller.click();
      assert.equal(await readout.textContent(),percent+'%');
    }
    assert.ok(await smaller.isDisabled());
    const minimum = await measure();
    const minHint = JSON.stringify({width,view,minimum,before});
    assert.ok(Math.abs(minimum.ruler - 50)<.2,minHint);
    assert.ok(minimum.outside<=1 && minimum.paneOverflow<=1,minHint);
    // WebKit can retain its 9px minimum for a 15px heading even at 50% zoom.
    // Measure the physical geometry separately and require the observed text
    // size to agree with the font size the engine actually resolved.
    const minimumFont = minimum.fontSize / 2;
    if (Math.abs(minimumFont - before.fontSize / 2)>=.2) {
      assert.ok(engine==='webkit' && before.fontSize / 2<9 && Math.abs(minimumFont-9)<.2,minHint);
    }
    assert.ok(Math.abs(minimum.title - before.title * minimumFont / before.fontSize)<1,minHint);
    const screenshots = process.env.BOT_ZONE_SCREENSHOTS;
    if (view==='卡片' && screenshots && [1512,393].includes(width)) {
      await quick.scrollIntoViewIfNeeded();
      if (width===393) await page.screenshot({path:path.join(screenshots,'phone-filters.png')});
      await page.locator('.bp-tools').evaluate(el=>el.scrollIntoView({block:'start'}));
      await page.screenshot({path:path.join(screenshots,width===1512?'desktop-50.png':'phone-50.png')});
    }
    let previousCard = minimum.card;
    for (const percent of [60,70,80,90,100,110,125,150]) {
      await bigger.click();
      assert.equal(await readout.textContent(),percent+'%');
      const after = await measure(), hint = JSON.stringify({width,view,percent,before,after});
      assert.ok(Math.abs(after.ruler-percent)<.2,hint);
      // compact.css uses a 15px heading inside @container(max-width:270px).
      // At high zoom the narrow card crosses that breakpoint. Its measured
      // text must match both the resolved CSS size and the physical zoom.
      if (Math.abs(after.fontSize - before.fontSize) > .01) {
        assert.ok(Math.abs(before.fontSize - 17) < .01 && Math.abs(after.fontSize - 15) < .01 &&
          before.contentWidth > 270 && after.contentWidth <= 270.5, hint);
      }
      assert.ok(Math.abs(after.title - before.title * after.fontSize / before.fontSize * percent / 100) < 1,hint);
      if (view==='卡片') {
        assert.ok(after.card >= previousCard-2,hint);
        if (after.fullRow) assert.ok(Math.abs(after.rightGap)<2,hint);
        assert.ok(after.rowHeightRange<2 && after.footerRange<2,hint);
        previousCard=after.card;
        if (screenshots && width===1512 && percent===70) {
          await page.evaluate(()=>window.scrollTo(0,0));
          await page.screenshot({path:path.join(screenshots,'desktop-70.png')});
        }
      }
      assert.ok(Math.abs(after.feed - before.feed) < .2,'机器人推送保持原比例');
      assert.ok(after.outside <= before.outside + 1 && after.paneOverflow <= before.paneOverflow + 1,hint);
    }
    assert.ok(await bigger.isDisabled());
    if (view==='卡片') for (const percent of [125,110,100]) {
      await smaller.press('Enter'); assert.equal(await readout.textContent(),percent+'%');
    }
  }
  await page.reload();
  await page.locator('.bp-board .bp-card').first().waitFor();
  assert.equal(await readout.textContent(),'150%');
  assert.ok(await bigger.isDisabled());
  // A local fallback can outlive a profile. Signing out always starts the
  // public feed, including when the PWA boots independently.
  await page.evaluate(()=>{
    localStorage.removeItem('radar-settings-token');
    localStorage.setItem('radar-test-token','old-device-code');
    localStorage.setItem('radar-settings-signed-out','1');
  });
  await page.reload();
  await verifyZone(false);
  assert.deepEqual(staleIdentityRequests,[],'signed-out loading must not request filters, history or rules using the previous code');
  assert.deepEqual(errors,[]);
});
