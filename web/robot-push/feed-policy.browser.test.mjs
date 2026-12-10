import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

let engines;
try{const {chromium,webkit}=createRequire(import.meta.url)('playwright');engines={chromium,webkit};}
catch(error){if(process.env.RADAR_BROWSER_TESTS==='1')throw error;}
const digest=message=>createHash('sha256').update(JSON.stringify([message.id,message.title,message.body,message.sentAt])).digest('hex');
const makeMessage=(id,coin='UNITREE',groupId='ordinary',stamp=Date.now()-60000)=>({id,groupId,senderType:'bot',title:`R0 +0.4% | ${coin} | FF`,body:`${coin} 期货套利\n买入：GATE\n卖出：ASTER`,sentAt:new Date(stamp).toISOString(),actions:[]});

test('website feed uses saved per-code decisions for ordinary, pinned, history and sound', {skip:!engines&&'Playwright unavailable'},async t=>{
  for(const [engineName,engine] of Object.entries(engines))for(const width of [1440,393,320])await t.test(`${engineName} ${width}px`,async t=>{
    const browser=await engine.launch({headless:true});t.after(()=>browser.close());
    const context=await browser.newContext({viewport:{width,height:852}}),page=await context.newPage();
    const errors=[],requests=[];page.on('pageerror',error=>errors.push(error.message));
    let source={messages:[makeMessage('unitree'),makeMessage('btc','BTC'),makeMessage('muted','PREDICT')],pinned:{...makeMessage('strong','UNITREE','pinned'),title:'强信号聚集 | UNITREE | FF'},updatedAt:new Date().toISOString(),sourceConnected:true};
    let hidden=true,fail=false,enabled=true,gate=null,apiCount=0;
    const result=token=>({revision:1,desktopEnabled:enabled,decisions:Object.fromEntries([...source.messages,...(source.pinned?[source.pinned]:[])].map(message=>[message.id,{fingerprint:digest(message),action:token==='Bearer second'?'allow':message.title.includes('PREDICT')?'mute':hidden&&message.title.includes('UNITREE')?'hide':'allow'}]))});
    await context.addInitScript(()=>{
      localStorage.setItem('radar-settings-token','first');localStorage.setItem('robot-push-ui',JSON.stringify({enabled:false,sound:true}));
      window.audioStarts=0;
      window.AudioContext=class {state='running';sampleRate=48000;destination={};async resume(){}async suspend(){this.state='suspended';}async decodeAudioData(){return {};}createBuffer(channels,length){return {getChannelData:()=>new Float32Array(length)};}createBufferSource(){return {connect(){},disconnect(){},stop(){},start(){window.audioStarts++;}};}};
    });
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').at(-1);requests.push({path:url.pathname,method:req.method()});
      if(url.origin!=='https://feed-rule.test')return route.abort('blockedbyclient');
      if(url.pathname==='/radar/push-test/api/message-decisions'){
        apiCount++;const response=result(req.headers().authorization),failure=fail,wait=gate;if(wait)await wait;
        try{return await route.fulfill({status:failure?403:200,json:failure?{error:'Synthetic denied'}:response});}catch{return;}
      }
      if(url.pathname.endsWith('/api/pinned-history'))return route.fulfill({json:{messages:[]}});
      if(url.pathname.endsWith('/api/bot-filters'))return route.fulfill({json:{filters:{symbol:'',minRank:null,strategies:[],buyExchanges:[],sellExchanges:[]}}});
      if(name==='push-subscription.js')return route.fulfill({contentType:'text/javascript',body:`export function subscribePush(name,handlers){window.deliverFeed=handlers.data;queueMicrotask(()=>handlers.data(${JSON.stringify(source)}));return ()=>{};}`});
      if(name==='notice.wav')return route.fulfill({contentType:'audio/wav',body:'synthetic'});
      if(url.pathname==='/radar/robot-push/'){
        const html=(await readFile(new URL('index.html',import.meta.url),'utf8')).replace(/<script[\s\S]*?<\/script>/g,'').replace('<main>','<main class="feed-pane">').replace('</body>','<script type="module" src="./page.js"></script></body>');
        return route.fulfill({contentType:'text/html',body:html});
      }
      if(/^[a-z0-9.-]+\.(js|css)$/i.test(name)){
        try{return await route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',body:await readFile(new URL(name,import.meta.url),'utf8')});}catch{}
      }
      return route.fulfill({status:404,body:'No fixture'});
    });
    const ids=()=>page.locator('#feed > article').evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
    const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event('radar-rules-saved')));
    await page.goto('https://feed-rule.test/radar/robot-push/');
    await page.locator('#feed > [data-id="btc"]').waitFor();
    assert.deepEqual(await ids(),['btc','muted']);assert.equal(await page.locator('#pinned > article').count(),0);assert.equal(await page.evaluate(()=>window.audioStarts),0);

    hidden=false;await refresh();await page.locator('#feed > [data-id="unitree"]').waitFor();
    assert.equal(await page.locator('#pinned > [data-id="strong"]').count(),1);assert.equal(await page.evaluate(()=>window.audioStarts),0);
    await page.locator('#feed > [data-id="unitree"]').click();await page.locator('#message-detail[open]').waitFor();
    hidden=true;
    if(width<900)await page.evaluate(()=>{const event=new Event('touchstart',{bubbles:true});Object.defineProperty(event,'touches',{value:[{clientY:100}]});document.querySelector('#board').dispatchEvent(event);});
    const revoked=await page.evaluate(()=>{document.dispatchEvent(new Event('radar-rules-saved'));return {count:document.querySelectorAll('#feed > article,#pinned > article').length,detail:document.querySelector('#message-detail').open};});
    assert.deepEqual(revoked,{count:0,detail:false});
    if(width<900)await page.evaluate(()=>{const event=new Event('touchend',{bubbles:true});Object.defineProperty(event,'touches',{value:[]});document.querySelector('#board').dispatchEvent(event);});
    await page.locator('#feed > [data-id="btc"]').waitFor();
    assert.deepEqual(await ids(),['btc','muted']);

    // New muted arrivals stay visible and silent. Allow arrivals sound once.
    source.messages.push(makeMessage('new-muted','PREDICT','ordinary',Date.now()+10));await page.evaluate(data=>window.deliverFeed(data),source);
    await page.dispatchEvent('body','focus');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.locator('#feed > [data-id="new-muted"]').waitFor();assert.equal(await page.evaluate(()=>window.audioStarts),0);
    source.messages.push(makeMessage('new-allowed','BTC','ordinary',Date.now()+10));await page.evaluate(data=>window.deliverFeed(data),source);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.locator('#feed > [data-id="new-allowed"]').waitFor();assert.equal(await page.evaluate(()=>window.audioStarts),1);
    await refresh();await page.locator('#feed > [data-id="btc"]').waitFor();assert.equal(await page.evaluate(()=>window.audioStarts),1);

    // Same ID is now a blocked coin; old proof must not flash the changed row.
    source.messages=source.messages.map(message=>message.id==='btc'?{...message,title:'R0 +0.4% | UNITREE | FF',body:'UNITREE changed content'}:message);
    await page.evaluate(data=>window.deliverFeed(data),source);
    assert.equal(await page.locator('#feed > [data-id="btc"]').count(),0);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.locator('#feed > [data-id="muted"]').waitFor();

    // The previous request cannot restore a cleared identity, even if it finishes late.
    let release;gate=new Promise(resolve=>{release=resolve;});const before=apiCount;await refresh();await page.waitForFunction(()=>document.querySelectorAll('#feed > article').length===0);
    while(apiCount===before)await new Promise(resolve=>setTimeout(resolve,10));
    const switched=await page.evaluate(()=>{localStorage.setItem('radar-settings-token','second');window.dispatchEvent(new StorageEvent('storage',{key:'radar-settings-token'}));return document.querySelectorAll('#feed > article').length;});assert.equal(switched,0);
    gate=null;release();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.locator('#feed > [data-id="unitree"]').waitFor();
    assert.equal(await page.locator('#pinned > [data-id="strong"]').count(),1);

    fail=true;await refresh();assert.equal(await page.locator('#feed > article').count(),0);await page.locator('#empty').filter({hasText:'校验'}).waitFor();
    await page.evaluate(()=>{localStorage.removeItem('radar-settings-token');window.dispatchEvent(new StorageEvent('storage',{key:'radar-settings-token'}));});
    await page.locator('#feed > [data-id="unitree"]').waitFor();assert.equal(await page.locator('#pinned > [data-id="strong"]').count(),1);
    assert.equal(await page.evaluate(()=>window.audioStarts),1);assert.equal(requests.some(request=>request.method==='POST'),false);assert.deepEqual(errors,[]);

    // Real rendered messages, including an open mixed pin, must change section
    // immediately. A new arrival in the other section is never replayed.
    const spot=id=>({...makeMessage(id,'ZETA','ordinary',Date.now()+10),title:'ZETA | SS R1 | 盘口差 +1.12%'});
    source.pinned={...makeMessage('mixed','ZETA','pinned'),title:'强信号聚集｜ZETA｜2组',
      body:'R1｜SS｜买 BITGET 现货 → 卖 OKX 现货\n净均 +3.00% · ACTIVE 1s\nR2｜FF｜买 GATE → 卖 ASTER\n净均 +1.20% · ACTIVE 2s'};
    source.messages.push(spot('spot-before-switch'));
    await page.evaluate(data=>window.deliverFeed(data),source);
    const pin=page.locator('#pinned > [data-id="mixed"]');
    await pin.waitFor();
    assert.equal(await pin.locator('.summary-signals').textContent(),'R2｜FF｜GT→AS｜+1.20%');
    assert.equal(await page.locator('#feed > [data-id="spot-before-switch"]').count(),0);
    assert.equal(await page.evaluate(()=>window.audioStarts),1);
    await pin.click();await page.locator('#message-detail[open]').waitFor();
    const switchZone=ss=>page.evaluate(ss=>{
      window.RadarBotZone={isSS:()=>ss};window.dispatchEvent(new Event('radar-bot-zone-change'));
    },ss);
    await switchZone(true);
    await page.locator('#feed > [data-id="spot-before-switch"]').waitFor();
    assert.equal(await page.locator('#message-detail[open]').count(),0);
    assert.deepEqual(await ids(),['spot-before-switch']);
    assert.equal(await pin.locator('.summary-signals').textContent(),'R1｜SS｜BG→OK｜+3.00%');
    await pin.click();assert.doesNotMatch(await page.locator('#detail-content').innerText(),/ASTER/);
    await page.locator('#detail-close').click();assert.equal(await page.evaluate(()=>window.audioStarts),1);
    // Reset the existing 2s sound cooldown before measuring both sides.
    await page.waitForTimeout(2050);
    source.messages.push(makeMessage('outside-ff','FUT','ordinary',Date.now()+10));
    await page.evaluate(data=>window.deliverFeed(data),source);assert.equal(await page.evaluate(()=>window.audioStarts),1);
    source.messages.push(spot('inside-ss'));await page.evaluate(data=>window.deliverFeed(data),source);
    await page.locator('#feed > [data-id="inside-ss"]').waitFor();assert.equal(await page.evaluate(()=>window.audioStarts),2);
    if(width<900)await page.evaluate(()=>{
      const start=new Event('touchstart',{bubbles:true});Object.defineProperty(start,'touches',{value:[{clientY:100}]});document.querySelector('#board').dispatchEvent(start);
    });
    await switchZone(false);
    assert.equal(await page.locator('#feed > [data-id="outside-ff"]').count(),1,'explicit zone selection repaints even during native scrolling');
    if(width<900)await page.evaluate(()=>{
      const end=new Event('touchend',{bubbles:true});Object.defineProperty(end,'touches',{value:[]});document.querySelector('#board').dispatchEvent(end);
    });
    assert.equal(await page.locator('#feed > [data-id="inside-ss"]').count(),0);assert.equal(await page.evaluate(()=>window.audioStarts),2);
    assert.deepEqual(errors,[]);
  });
});
