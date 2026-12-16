import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

let playwright;
try {playwright=createRequire(import.meta.url)('playwright');}
catch(error){if(process.env.RADAR_BROWSER_TESTS==='1')throw error;}
const roots=[process.env.BOT_ZONE_CANDIDATE,process.env.BOT_ZONE_BASELINE,
  fileURLToPath(new URL('..',import.meta.url))].filter(Boolean);

// Exercise real HTML and modules. All pushes, accounts and responses live in
// this isolated context. Nothing may contact an external or production host.
async function staticAsset(route){
  const url=new URL(route.request().url());
  // Production includes absolute module imports. Resolve them only from the
  // local copy, with no fallback to a live account or external requests.
  if(!['https://reader.test','https://leida.shenmiren.work'].includes(url.origin)||!url.pathname.startsWith('/radar/'))return route.abort();
  const rel=url.pathname.slice(7).replace(/\/$/,'/index.html');
  for(const root of roots){
    try {
      const body=await readFile(path.join(root,rel));
      return route.fulfill({headers:{'Access-Control-Allow-Origin':'https://reader.test'},body,contentType:rel.endsWith('.js')?'text/javascript':
        rel.endsWith('.css')?'text/css':rel.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream'});
    }catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}
  }
  return route.fulfill({status:404,body:''});
}

function synthetic({autoplay,auth,count,cold}){
  const ports=[],start=Date.now()-50000;
  window.bad={};
  window.totalCards=18;
  window.allowedCards=18;
  window.deliver=count=>{
    window.rows=Array.from({length:count},(_,i)=>({
      id:'m'+(i+1),senderType:'bot',title:'SAMPLE'+(i+1)+' | FF R1 | 盘口差 +1.12% | GT→BG',
      groupId:'1'.repeat(64),body:'盘口差 +0.54%',sentAt:new Date(start+(i+1)*1000).toISOString(),actions:[]
    }));
    notify('feed');
  };
  function data(name){
    const time=new Date().toISOString();
    if(name==='feed')return {messages:rows.slice(-30),sourceConnected:true,updatedAt:time,pinned:window.livePin||null};
    const active=Array.from({length:totalCards},(_,i)=>({
      id:'c'+i,strategy:'FF',pair:'p'+i,asset:i>=18?'AAA'+i:'ASSET'+String(i).padStart(2,'0'),
      enteredAt:new Date(start).toISOString(),updatedAt:time,validUntil:new Date(Date.now()+120000).toISOString(),
      trigger:'v2_price_window',v2Residual:{level:window.gradeSamples?[0,1,2,3,4,6,10][i%7]:1,bps:15},radarUrl:'https://leida.shenmiren.work/radar/?q=EXAMPLE',
      details:{legs:['GATE','BITGET'].map(exchange=>({exchange,spot:false,symbol:'EXAMPLEUSDT',volume:1e6})),
        netBps:20,marketBps:30,p75Bps:40}
    }));
    return {status:'connected',receivedAt:time,snapshot:{sampledAt:time,complete:true,active}};
  }
  window.notify=filter=>{
    for(const port of ports)for(const name of port.channels)if(!filter||name===filter)
      queueMicrotask(()=>port.onmessage?.({data:{type:'data',name,data:data(name)}}));
  };
  deliver(count);
  window.SharedWorker=class {
    constructor(){
      const port={channels:[],
        start(){queueMicrotask(()=>port.onmessage?.({data:{type:'ready'}}));},
        postMessage({channels=[]}){
          const added=channels.filter(x=>!port.channels.includes(x));
          port.channels=channels;
          for(const name of added)notify(name);
        },
        close(){}
      };
      this.port=port;
      ports.push(port);
    }
  };
  localStorage.setItem('robot-push-ui',JSON.stringify({enabled:autoplay,seconds:5,sound:false}));
  if(auth)localStorage.setItem('radar-settings-token','synthetic');
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  window.fetch=async input=>{
    const api=new URL(typeof input==='string'?input:input.url,location.href).pathname.split('/').at(-1);
    if(bad[api])return json({},bad[api]);
    if(api==='public.json')return json(['boros']);
    if(api==='bot-filters')return json({filters:{symbol:'',minRank:null,strategies:[],buyExchanges:[],sellExchanges:[]}});
    if(api==='bot-tones')return json({protocol:1,revision:0,tones:null,codeSuffix:'1234'});
    if(api==='message-decisions'){
      const decisions={};
      await Promise.all(rows.concat(window.livePin?[window.livePin]:[]).map(async m=>{
        const raw=new TextEncoder().encode(JSON.stringify([m.id,m.title,m.body,m.sentAt]));
        const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
        decisions[m.id]={action:'allow',fingerprint:Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')};
      }));
      return json({revision:1,desktopEnabled:true,decisions});
    }
    if(api==='card-decisions')return json({revision:1,cardsEnabled:true,
      decisions:Object.fromEntries(Array.from({length:allowedCards},(_,i)=>['p'+i,'allow']))});
    if(api==='pinned-history')return json({messages:Array.from({length:5},(_,i)=>({
      id:'pin'+i,title:'强信号聚集｜EXAMPLE｜3组',sentAt:new Date(start+i*1000).toISOString(),
      body:'R1｜FF｜买 ASTER 永续 → 卖 OKX 永续\n净均 +0.32% · ACTIVE 1s\nR0｜FF｜买 BITGET 永续 → 卖 OKX 永续\n净均 +0.17% · ACTIVE 1s\nR0｜FF｜买 BINANCE 永续 → 卖 OKX 永续\n净均 +0.25% · ACTIVE 1s'
    })),currentId:'pin4'});
    if(api==='card-oi')return json({oi:{}});
    if(api==='feed.json'||api==='basispulse.json')return json(data(api.split('.')[0]));
    return json({},404);
  };
  if(cold){
    const normal=window.fetch;
    window.cold=true;
    window.fetch=(url,options)=>window.cold&&/(card|message)-decisions$/.test(url)?
      new Promise(()=>{}):normal(url,options);
    window.WebSocket=class {
      constructor(url){this.url=url;queueMicrotask(()=>this.onopen?.());}
      close(){}
      send(frame){
        const {channel,token}=JSON.parse(frame);
        if(token!=='synthetic')throw Error('Unexpected test identity');
        setTimeout(async()=>{
          const response=await normal(channel==='feed'?'message-decisions':'card-decisions');
          this.onmessage?.({data:JSON.stringify({status:200,data:await response.json()})});
        },80);
      }
    };
  }
}

async function launch(t,{engine,width,height,entry,autoplay=false,auth=true,count=30,cold=false,folding=false}){
  const browser=await playwright[engine].launch({headless:true});
  t.after(()=>browser.close());
  const mobile=width<1000;
  const context=await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const start=new Date('2026-12-15T11:00:00Z');
  if(folding)await context.addInitScript(()=>{window.gradeSamples=true;});
  else{
    await page.clock.install({time:start});
    await page.clock.pauseAt(new Date(+start+60000));
  }
  await context.addInitScript(synthetic,{autoplay,auth,count,cold});
  await context.route('**/*',staticAsset);
  await page.goto('https://reader.test/radar/'+entry+'/');
  const step=async ms=>{
    if(folding)await new Promise(resolve=>setTimeout(resolve,ms));
    else await page.clock.runFor(ms);
    await page.evaluate(()=>Promise.resolve());
  };
  await page.locator('.bp-board').waitFor({state:'attached',timeout:25000});
  assert.deepEqual(errors,[]);
  await step(160);
  if(cold){
    await step(910);
    assert.equal(await page.locator('#feed > article,.bp-board > .bp-card').count(),0);
    await step(680);
  }
  await page.locator('#feed > article').nth(count-1).waitFor({state:'attached',timeout:10000});
  await page.locator('.bp-board > .bp-card').nth(17).waitFor({state:'attached',timeout:10000});
  await step(170);
  const read=()=>page.evaluate(()=>{
    const $=s=>document.querySelector(s),b=$('#board'),f=$('#feed'),pane=$('#basis-pane');
    const box=b.getBoundingClientRect(),data=b.dataset;
    const rows=[...f.querySelectorAll('article')],cards=[...document.querySelectorAll('.bp-board > .bp-card')];
    const first=rows.find(el=>el.getBoundingClientRect().bottom>box.top+1);
    const card=cards.find(el=>el.getBoundingClientRect().bottom>Math.max(0,pane.getBoundingClientRect().top));
    const columns=cards.filter(c=>Math.abs(c.getBoundingClientRect().top-cards[0].getBoundingClientRect().top)<1).length;
    return {count:rows.length,pins:$('#pinned').children.length,cards:cards.length,columns,
      first:first?.dataset.id,offset:first?.getBoundingClientRect().top-box.top,
      card:card?.dataset.id,cardOffset:card?.getBoundingClientRect().top,
      top:b.scrollTop,cardY:pane.scrollTop,pageY:scrollY,active:$('.bp-count').textContent,
      now:data.readerCurrent,pending:+data.pendingCount,paused:data.paused==='true',latest:$('#new-messages').disabled,
      remaining:+(data.idleUntil||data.deadline)-Date.now()};
  });
  return {page,step,read,errors};
}

function compare(a,b,{exact=true}={}){
  assert.equal(b.first,a.first);
  assert.ok(Math.abs(b.offset-a.offset)<=1,JSON.stringify([a,b]));
  assert.equal(b.card,a.card);
  assert.ok(Math.abs(b.cardOffset-a.cardOffset)<=1,JSON.stringify([a,b]));
  if(exact)for(const key of ['top','cardY','pageY'])assert.ok(Math.abs(b[key]-a[key])<=1,key+' '+JSON.stringify([a,b]));
}

async function move(page,step,mobile){
  await page.evaluate(mobile=>{
    const b=document.querySelector('#board'),pane=document.querySelector('#basis-pane');
    window.touch=type=>b.dispatchEvent(Object.assign(new Event(type,{bubbles:true}),{
      touches:type==='touchend'?[]:[{clientY:420}]}));
    if(mobile){
      touch('touchstart');
      b.scrollTop=405;
      b.dispatchEvent(new Event('scroll'));
      touch('touchend');
    }else b.dispatchEvent(new WheelEvent('wheel',{deltaY:-490,cancelable:true,bubbles:true}));
    if(pane.scrollHeight>pane.clientHeight+2&&getComputedStyle(pane).overflowY==='auto')pane.scrollTop=600;
    else window.scrollTo({top:pane.offsetTop+520,behavior:'instant'});
  },mobile);
  await step(420);
}

const options={skip:!playwright&&'Playwright unavailable'};

// Safari's outer display, inner display and two-window split. Resizing is
// delivered on the browser's native compositor clock, including on WebKit.
// https://webkit.org/blog/18486/webkit-features-for-safari-27-1/
const duo=[[382,580],[669,867],[951,585],[385,571],[594,368],[382,580]];
for(const [engine,entry] of [['chromium','robot-push'],['webkit','push-test'],['webkit','robot-push'],['chromium','push-test']])
test('Duo rotation, folding, parallel windows and a short sound dialog '+engine+' '+entry,options,async t=>{
  const {page,step,read,errors}=await launch(t,{engine,width:382,height:580,autoplay:true,entry,folding:true});
  async function resize([width,height]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))));
    await step(110);
  }
  const click=async name=>page.getByRole('button',{name,exact:true}).evaluate(b=>b.click());
  const y=selector=>page.locator(selector).evaluate(n=>n.getBoundingClientRect().top);
  for(const dims of [...duo,[382,618],[669,902],[951,620],[385,609],[594,406],[466,678],[951,669],[382,580]]){
    await resize(dims);
    const info=await page.evaluate(()=>{
      const b=document.querySelector('#board'), last=document.querySelector('#feed > article:last-child');
      const cards=[...document.querySelectorAll('.bp-board > .bp-card')],pane=document.querySelector('#basis-pane');
      const colors=new Set(cards.map(n=>getComputedStyle(n).borderTopColor));
      const footer=[...cards[0].querySelectorAll('.bp-card-foot button,.bp-card-foot a')];
      return {overflow:document.documentElement.scrollWidth-innerWidth,colors:colors.size,
        last:last.getBoundingClientRect().bottom-b.getBoundingClientRect().bottom,
        width:cards[0].scrollWidth-cards[0].clientWidth,scroll:pane.scrollHeight-pane.clientHeight,
        side:pane.getBoundingClientRect().left>b.getBoundingClientRect().right,
        min:Math.min(...footer.map(e=>e.getBoundingClientRect().height)),buttons:footer.length};
    });
    const where=JSON.stringify({dims,info});
    assert.ok(info.overflow<=1&&info.width<=1&&info.last<=2&&info.scroll<=1,where);
    assert.equal(info.side,dims[0]>=720,where);
    assert.ok(info.buttons>=3&&info.min>=43,where);
    assert.equal(info.colors,7,where);
  }
  await page.evaluate(()=>{
    const b=document.querySelector('#board');
    b.scrollIntoView();
    const fire=type=>b.dispatchEvent(Object.assign(new Event(type,{bubbles:true}),{touches:type==='touchend'?[]:[{clientY:420}]}));
    // Use the same reader anchor with and without the site-wide styles.
    const target=document.querySelector('#feed [data-id="m13"]');
    fire('touchstart');
    b.scrollTop+=target.getBoundingClientRect().top-b.getBoundingClientRect().top-14;
    b.dispatchEvent(new Event('scroll'));fire('touchend');
  });
  await step(500);
  const anchor='#feed [data-id="m13"]',initial=await y(anchor);
  const idle=()=>page.locator('#board').getAttribute('data-idle-until');
  const deadline=await idle();
  assert.ok((await read()).paused&&initial>=0&&initial<120);
  for(const dims of duo){
    await resize(dims);
    const pos=await y(anchor);
    assert.ok(Math.abs(pos-initial)<=5,JSON.stringify({dims,initial,pos}));
    assert.equal(await idle(),deadline,'a resize must not restart the manual pause');
  }
  for(const list of [false,true]){
    if(list)await click('列表');
    const target='.bp-board > .bp-card[data-pair="p6"]';
    await step(300);
    await page.locator(target).evaluate(el=>el.scrollIntoView());
    await step(350);
    const start=await y(target);
    // Refresh the tick ID between the saved position and the folding event.
    await page.locator(target).evaluate(el=>{el.dataset.id+='-updated';});
    for(const dims of duo){
      const changing=await page.evaluate(([selector,width])=>{
        if(innerWidth===width)return false;
        window.firstFoldY=null;
        window.addEventListener('resize',()=>requestAnimationFrame(()=>{
          window.firstFoldY=document.querySelector(selector)?.getBoundingClientRect().top;
        }),{once:true});
        return true;
      },[target,dims[0]]);
      await resize(dims);
      if(changing){
        const first=await page.evaluate(()=>window.firstFoldY);
        assert.ok(Number.isFinite(first)&&Math.abs(first-start)<=5,JSON.stringify({dims,list,first,start}));
      }
      const top=await y(target);
      assert.ok(Math.abs(top-start)<=5,JSON.stringify({dims,list,top,start}));
      assert.ok((await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth))<=1);
    }
  }
  await page.evaluate(()=>scrollTo(0,0));
  await click('铃声设置');await step(150);
  const dialog=page.getByRole('dialog',{name:'铃声设置'});
  await click('一键推荐');
  for(const dims of duo){
    await resize(dims);
    const info=await dialog.evaluate(d=>{
      const r=d.getBoundingClientRect();
      return {fits:r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&d.scrollWidth<=d.clientWidth+1,
        values:[...d.querySelectorAll('.rank-tones-row select')].map(n=>n.value)};
    });
    assert.ok(info.fits,JSON.stringify(dims));
    assert.deepEqual(info.values,['tap','desk','drop','triple','steps','swap','long']);
  }
  await click('撤销推荐');await click('关闭');
  assert.deepEqual(errors,[]);
});
for(const [engine,width,entry] of [
  ['chromium',1512,'robot-push'],['chromium',393,'push-test'],['webkit',393,'robot-push'],
  ['chromium',320,'robot-push']
])test('a different number of pinned lines keeps ordinary text in place '+engine+' '+width+' '+entry,options,async t=>{
  const {page,step,read,errors}=await launch(t,{engine,width,height:880,entry});
  await page.evaluate(()=>{
    const normal=window.fetch;
    window.pinLines=3;
    window.fetch=async(url,options)=>{
      const res=await normal(url,options);
      if(!String(url).includes('pinned-history'))return res;
      const data=await res.json(),last=data.messages.at(-1);
      last.body=Array.from({length:pinLines},(_,i)=>'R1｜FF｜买 ASTER 永续 → 卖 OKX 永续\n净均 +0.32% · ACTIVE '+i+'s').join('\n');
      last.title='强信号聚集｜EXAMPLE｜'+pinLines+'组';
      return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
    };
  });
  const sample=()=>page.evaluate(()=>{
    const b=document.querySelector('#board'),top=b.getBoundingClientRect().top;
    const rows=[...document.querySelectorAll('#feed>article')];
    const row=rows.find(el=>el.getBoundingClientRect().top>top+42);
    window.pick??=row.dataset.id;
    const pin=document.querySelector('#pinned');
    return {position:rows.find(el=>el.dataset.id===pick).getBoundingClientRect().top,
      pins:pin.children.length,height:pin.clientHeight,scroll:b.scrollTop,
      page:scrollY,pinBottom:pin.scrollHeight-pin.clientHeight-pin.scrollTop,
      end:b.scrollHeight-b.clientHeight-b.scrollTop};
  });
  async function resize(n,touch=false){
    await step(3200);
    const a=await sample();
    await page.evaluate(({n,touching})=>{
      if(touching)touch('touchstart');
      window.pinLines=n;dispatchEvent(new Event('focus'));
    },{n,touching:touch});
    await step(170);
    if(touch){
      const moving=await sample();
      assert.equal(moving.height,a.height,'defer pin size during contact');
      assert.equal(moving.scroll,a.scroll);
      await page.evaluate(()=>touch('touchend'));
      await step(420);
    }
    return sample();
  }
  const verify=async(tail=false)=>{
    const original=await sample();
    const initial=await read();
    for(const lines of [5,2,4,3]){
      const next=await resize(lines,!tail&&lines===5&&width<900);
      const note=JSON.stringify({original,next,lines});
      assert.equal(next.pins,5);assert.ok(Math.abs(next.pinBottom)<=2,note);
      if(lines===5)assert.ok(next.height>original.height+15,'pin must grow naturally');
      if(lines===2)assert.ok(next.height<original.height-8,'pin must also shrink');
      assert.ok(Math.abs(next.position-original.position)<=1.2,note);
      assert.equal(next.page,original.page);
      if(tail)assert.ok(Math.abs(next.end)<=2,note);
      assert.equal((await read()).now,initial.now,'resizing is not a reading gesture');
    }
  };
  await verify(true);
  await move(page,step,width<900);
  await page.evaluate(()=>{window.pick=null;scrollTo(0,0);});
  await step(350);
  await verify(false);
  // The feed may also retire an ordinary message and append a new one
  // at the exact moment a different-sized current pin is accepted.
  const anchor=await sample();
  for(const [count,lines] of [[31,5],[32,2],[33,4],[34,3]]){
    await page.evaluate(({count,lines})=>{
      window.livePin={...rows[0],groupId:'2'.repeat(64),id:'livepin'+count,
        sentAt:new Date(Date.now()).toISOString(),title:'强信号聚集｜EXAMPLE｜'+lines+'组',
        body:Array.from({length:lines},(_,i)=>'R1｜FF｜买 ASTER 永续 → 卖 OKX 永续\n净均 +0.32% · ACTIVE '+i+'s').join('\n')};
      deliver(count);
    },{count,lines});
    await step(3280);
    const current=await sample();
    assert.equal((await read()).count,30);
    assert.equal(await page.locator('#pinned > :last-child').getAttribute('data-id'),'livepin'+count);
    assert.ok(Math.abs(anchor.position-current.position)<=1.2,JSON.stringify({anchor,current}));
  }
  assert.deepEqual(errors,[]);
});

for(const [entry,width] of [['robot-push',1512],['push-test',390]])
test('cold load needs proof, then freezes same-ID edits without leaking newer values '+entry,options,async t=>{
  const {page,read,step,errors}=await launch(t,{engine:'chromium',width,height:845,entry,cold:true});
  const state=await read();
  assert.equal(state.count,30);assert.equal(state.cards,18);
  const proof=await page.evaluate(()=>['messageRuleTiming','cardRuleTiming'].map(key=>JSON.parse(document.documentElement.dataset[key]).recovered));
  assert.deepEqual(proof,[1,1]);
  await page.evaluate(()=>{
    window.cold=false;
    window.bad={'message-decisions':503,'card-decisions':503};
  });
  await step(10500);
  const row=page.locator('#feed > [data-id="m24"]');
  const saved=await row.textContent();
  await page.evaluate(()=>{
    rows[23]={...rows[23],title:'CHANGED',body:'After proof expired'};
    notify('feed');window.totalCards=23;notify('basispulse');
  });
  await step(500);
  assert.equal(await row.textContent(),saved);
  assert.equal((await read()).cards,18);
  await page.evaluate(()=>document.dispatchEvent(new Event('radar-rules-saved')));
  await step(200);
  assert.equal((await read()).count,0);assert.equal((await read()).cards,0);
  assert.equal(await page.locator('[data-bot-feed-snapshot],[data-expired-snapshot]').count(),0);
  assert.deepEqual(errors,[]);
});
for(const [engine,width,height,entry] of [
  ['chromium',1512,835,'robot-push'],['chromium',393,852,'robot-push'],
  ['webkit',382,812,'push-test'],['chromium',320,690,'push-test']
])test('BOT interrupted checks, touch, rolling and recovery '+[engine,width,entry].join(' '),options,async t=>{
  const {page,step,read,errors}=await launch(t,{engine,width,height,entry});
  await move(page,step,width<1000);
  const before=await read();
  assert.equal(before.count,30);assert.equal(before.pins,5);assert.equal(before.cards,18);
  assert.ok(before.top>0 && (before.pageY>0||before.cardY>0) && before.first && before.card);
  await page.evaluate(()=>{
    window.savedRow=document.querySelector('#feed > [data-id="m12"]');
    window.savedCard=document.querySelector('.bp-board > .bp-card');
    window.bad={'message-decisions':503,'card-decisions':503};
    dispatchEvent(new Event('focus'));
  });
  await step(950);
  const short=await read();
  assert.equal(short.count,30);assert.equal(short.cards,18);
  compare(before,short);
  assert.equal(await page.evaluate(()=>savedRow.isConnected&&savedCard.isConnected),true);
  // New rows lack a fingerprint or pair decision. Do not let the prior
  // proof admit them, even if their surrounding snapshot is familiar.
  await page.evaluate(n=>{window.totalCards=n;notify('basispulse');deliver(31);},18+before.columns);
  await step(160);
  const pending=await read();
  compare(before,pending,{exact:false});
  assert.equal(pending.cards,18);assert.equal(pending.count,29);
  assert.equal(await page.locator('#feed > [data-id="m31"]').count(),0);
  await step(9400);
  const stale=await read();
  assert.equal(stale.pins,5);assert.equal(stale.count,29);assert.equal(stale.cards,18);
  compare(pending,stale);
  assert.equal(await page.locator('#feed > [data-id="m31"]').count(),0);
  assert.equal(await page.locator('.bp-board > .bp-card[data-expired-snapshot]').count(),18);
  assert.equal(await page.evaluate(()=>savedRow.isConnected&&savedCard.isConnected),true);
  assert.match(await page.locator('.bp-policy-status').innerText(),/已过期 · \d\d:\d\d:\d\d 快照/);
  assert.match(await page.locator('#bot-filter-summary').getAttribute('data-bot-feed-snapshot'),/已过期/);
  // The 60-second cap is anchored to the previous confirmation, not a retry.
  await page.clock.fastForward(46500);
  assert.equal((await read()).count,29);
  assert.equal((await read()).cards,18);
  await step(4100);
  const lost=await read();
  assert.equal(lost.pins,5);assert.equal(lost.count,0);assert.equal(lost.cards,0);
  assert.equal(lost.active,'— ACTIVE');
  const notice=await page.locator('.bp-empty').boundingBox();
  assert.ok(notice&&notice.y>=0&&notice.y+notice.height<=height,JSON.stringify(notice));
  assert.equal(await page.evaluate(()=>savedRow.isConnected||savedCard.isConnected),false);
  assert.equal(lost.top,pending.top);
  await page.evaluate(()=>{window.bad={};window.allowedCards=totalCards;});
  await step(3300);
  await page.locator('#feed > [data-id="m31"]').waitFor({state:'attached'});
  await step(180);
  const recovered=await read();
  assert.equal(await page.locator('.bp-empty').evaluate(el=>el.hidden&&!el.style.top),true);
  assert.equal(recovered.count,30);assert.equal(recovered.cards,18+before.columns);assert.equal(recovered.pins,5);
  // The 60s wait now spans a sort, which inserts a whole row above us.
  // Require the original message and card at the same on-screen coordinates.
  compare(pending,recovered,{exact:false});
  assert.equal(pending.top,recovered.top);
  // Re-sort with a new asset at the front. Existing articles, controls and
  // the original reading point should survive the ten-second quote refresh.
  await page.evaluate(()=>{
    window.savedCard=document.querySelector('.bp-board > [data-id="c3"]');
    window.savedRow=document.querySelector('#feed > [data-id="m12"]');
    notify('basispulse');
  });
  await step(1800);
  const sorted=await read();
  compare(recovered,sorted,{exact:false});
  assert.equal(await page.locator('.bp-board > .bp-card').first().getAttribute('data-id'),'c18');
  if(width<1000)await page.evaluate(()=>touch('touchstart'));
  for(const n of [32,33,35]){
    await page.evaluate(n=>deliver(n),n);
    await step(100);
    const moving=await read();
    compare(sorted,moving,{exact:false});
  }
  if(width<1000)await page.evaluate(()=>touch('touchend'));
  await step(500);
  await page.evaluate(()=>dispatchEvent(new Event('focus')));
  await step(1200);
  await page.locator('#feed > [data-id="m35"]').waitFor({state:'attached'});
  await step(3400);
  assert.equal(await page.evaluate(()=>savedCard.isConnected&&savedRow.isConnected),true);
  compare(sorted,await read(),{exact:false});
  assert.equal(await page.locator('#feed > article').count(),30);
  if(before.columns>1){
    // One inserted card can change the column. Track its original neighbour
    // by ID, not the first column of the new row.
    const anchor=await read();
    await page.evaluate(()=>{
      window.allowedCards=++window.totalCards;
      notify('basispulse');dispatchEvent(new Event('focus'));
    });
    await step(10000);
    const after=await page.locator('.bp-board > [data-id="'+anchor.card+'"]').evaluate(n=>n.getBoundingClientRect().top);
    assert.ok(Math.abs(anchor.cardOffset-after)<=1);
    assert.equal((await read()).cards,19+before.columns);
  }
  await step(300);
  await page.evaluate(()=>{
    window.bad={'message-decisions':401,'card-decisions':403};
    dispatchEvent(new Event('focus'));
  });
  await step(450);
  const denied=await read();
  assert.equal(denied.count,0);assert.equal(denied.cards,0);
  assert.deepEqual(errors,[]);
});

for(const [engine,width,height,entry] of [
  ['chromium',1512,875,'robot-push'],['chromium',360,800,'push-test'],
  ['webkit',393,852,'robot-push'],['webkit',320,740,'push-test']
])test('rank borders, local clips and recommended tones '+engine+' '+width+' '+entry,options,async t=>{
  const {page,step,errors}=await launch(t,{engine,width,height,entry});
  await page.evaluate(()=>{window.gradeSamples=true;notify('basispulse');});
  await step(10600);
  const click=async (name,scope=page)=>scope.getByRole('button',{name,exact:true}).evaluate(b=>b.click());
  for(const layout of ['cards','list']){
    if(layout==='list'){await click('列表');await step(150);}
    const info=await page.evaluate(()=>{
      const board=document.querySelector('.bp-board');
      const finishBorders=()=>board.getAnimations({subtree:true})
        .filter(a=>a.transitionProperty?.startsWith('border')||a.transitionProperty==='box-shadow').forEach(a=>a.finish());
      finishBorders();
      const geometry=()=>[...board.children].map(node=>[node.offsetWidth,node.offsetHeight,node.offsetLeft,node.offsetTop]);
      const withStyles=geometry();
      const style=[...document.styleSheets].find(s=>s.href?.includes('bot-reader'));
      if(!style)throw new Error('missing rank stylesheet');
      style.disabled=true;
      const baseline=geometry();
      style.disabled=false;
      finishBorders();
      return {same:JSON.stringify(baseline)===JSON.stringify(withStyles),mode:board.dataset.view||'cards',
        overflow:document.documentElement.scrollWidth-innerWidth,
        styles:[...board.querySelectorAll(':scope > .bp-card')].map(c=>{
          const css=getComputedStyle(c);
          return [c.dataset.rank,css.borderTopColor,css.boxShadow,getComputedStyle(c.querySelector('.bp-level')).borderTopColor];
        })};
    });
    assert.equal(info.mode,layout);assert.equal(info.same,true,'accent cannot resize or move a card');
    assert.ok(info.overflow<=1,'page width +'+info.overflow);
    const colors=new Map(info.styles.map(([r,c])=>[r,c]));
    assert.equal(colors.size,7);
    assert.equal(new Set(colors.values()).size,7,JSON.stringify([...colors]));
    for(const [rank,color,stroke,badge] of info.styles){
      assert.equal(badge,color,'rank badge '+rank);assert.ok(stroke.includes(color)&&stroke.includes('inset'),stroke);
    }
  }
  await click('铃声设置');await step(100);
  const settings=page.getByRole('dialog',{name:'铃声设置'});
  const selected=()=>settings.locator('.rank-tones-row select').evaluateAll(items=>items.map(i=>i.value));
  const old=await selected();
  assert.equal(old.length,7);assert.equal(old[1],'tri-tone');
  assert.equal(await settings.locator('#bot-tone-R2 option').count(),16);
  assert.ok(await settings.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().left>=0));
  await click('一键推荐',settings);
  const picked=['tap','desk','drop','triple','steps','swap','long'];
  assert.deepEqual(await selected(),picked);
  await click('撤销推荐',settings);
  assert.deepEqual(await selected(),old);
  await click('一键推荐',settings);
  await settings.getByLabel('提示音量').evaluate(el=>{el.value='65';el.dispatchEvent(new Event('input'));});
  let imported;
  if(engine==='chromium'){
    await settings.locator('input[type=file]').setInputFiles({name:'测试片段.wav',mimeType:'audio/wav',
      buffer:await readFile(new URL('../../assets/audio/notice.wav',import.meta.url))});
    await settings.locator('.tone-clip-edit').waitFor({state:'visible',timeout:5000});
    await click('加入铃声库',settings);
    imported=await settings.locator('#bot-tone-R2').evaluate(el=>{
      el.value=[...el.options].find(o=>o.textContent==='测试片段').value;
      el.dispatchEvent(new Event('change'));return el.value;
    });
    assert.ok(imported);picked[2]=imported;
  }
  await click('关闭',settings);
  await page.reload();await page.locator('.bp-board').waitFor({state:'attached',timeout:25000});
  await step(350);await click('铃声设置');await step(100);
  assert.deepEqual(await selected(),picked);
  assert.equal(await settings.getByLabel('提示音量').inputValue(),'65');
  if(imported){
    page.once('dialog',d=>d.accept());
    await click('删除铃声',settings);
    assert.equal((await selected())[2],'default');
    assert.equal(await settings.locator('#bot-tone-R2 option').count(),16);
  }
  assert.deepEqual(errors,[]);
});

test('unchanged entry, two at a time every 5s, 10s idle restart and latest on return',options,async t=>{
  const {page,step,read,errors}=await launch(t,{engine:'chromium',width:1512,height:835,
    entry:'robot-push',autoplay:true,auth:false,count:22});
  const first=await read();
  assert.equal(first.now,'m22');assert.equal(first.latest,true);
  await page.evaluate(()=>deliver(27));
  await step(100);
  assert.equal((await read()).pending,5);
  for(const [id,pending] of [['m23',3],['m25',1],['m27',0]]){
    const a=await read();
    await step(a.remaining-25);
    assert.equal((await read()).now,a.now);
    await step(50);
    const b=await read();
    assert.equal(b.now,id);assert.equal(b.pending,pending);
    assert.equal(b.remaining,4975);
  }
  const wheel=()=>page.evaluate(()=>document.querySelector('#board').dispatchEvent(
    new WheelEvent('wheel',{deltaY:-230,cancelable:true,bubbles:true})));
  await wheel();await step(4400);await wheel();
  const idle=await read();
  assert.equal(idle.remaining,10000);
  await step(9975);
  const waiting=await read();
  assert.equal(waiting.paused,true);assert.equal(waiting.top,idle.top);
  await step(50);
  const resumed=await read();
  assert.equal(resumed.paused,false);assert.equal(resumed.pending,idle.pending-2);
  for(const hidden of [true,false]){
    await page.evaluate(value=>{
      Object.defineProperty(document,'hidden',{configurable:true,value});
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
    await step(350);
  }
  assert.equal((await read()).latest,true);
  assert.deepEqual(errors,[]);
});

test('independent failures and an intervening gesture never pull the reader back',options,async t=>{
  const {page,step,read,errors}=await launch(t,{engine:'chromium',width:393,height:852,entry:'robot-push'});
  await move(page,step,true);
  const base=await read();
  await page.evaluate(()=>{
    window.bad={'card-decisions':503};
    dispatchEvent(new Event('focus'));
  });
  await step(10800);
  let s=await read();
  assert.equal(s.count,30);assert.equal(s.cards,18);
  assert.equal(await page.locator('[data-expired-snapshot]').count(),18);
  assert.equal(await page.locator('[data-bot-feed-snapshot]').count(),0);
  assert.equal(s.first,base.first);assert.equal(s.pageY,base.pageY);
  await page.evaluate(()=>{
    const pane=document.querySelector('#basis-pane');
    pane.dispatchEvent(Object.assign(new Event('touchstart',{bubbles:true}),{touches:[{clientY:320}]}));
    scrollBy(0,220);
    pane.dispatchEvent(Object.assign(new Event('touchend',{bubbles:true}),{touches:[]}));
    window.bad={'message-decisions':502};
  });
  await step(3900);
  s=await read();
  assert.equal(s.cards,18);assert.equal(s.count,30);
  assert.ok(Math.abs(s.pageY-base.pageY-220)<=1);
  await step(7000);
  const gap=await read();
  assert.equal(gap.count,30);assert.equal(gap.cards,18);
  assert.equal(await page.locator('[data-expired-snapshot]').count(),0);
  assert.equal(await page.locator('[data-bot-feed-snapshot]').count(),1);
  assert.equal(gap.card,s.card);assert.equal(gap.cardOffset,s.cardOffset);
  await page.evaluate(()=>{window.bad={};});
  await step(3400);
  await page.locator('#feed > article').nth(29).waitFor({state:'attached'});
  await step(125);
  const back=await read();
  compare(s,back);
  assert.deepEqual(errors,[]);
});

for(const [engine,width,height,entry] of [
  ['chromium',1512,835,'robot-push'],['chromium',393,852,'robot-push'],
  ['webkit',393,852,'push-test'],['chromium',320,690,'push-test']
])test('stalled HTTP checks: independent rechecks keep the same rows and scroll '+[engine,width,entry].join(' '),options,async t=>{
  const {page,read,step,errors}=await launch(t,{engine,width,height,entry});
  await move(page,step,width<1000);
  const before=await read();
  await page.evaluate(()=>{
    const usual=window.fetch;
    const urlOf=x=>new URL(typeof x==='string'?x:x.url,location.href);
    window.hold=true;
    window.alternateEnabled=true;
    window.alternateStatus={};
    window.rechecks=[];
    window.waitFrames=0;
    window.lateProofs=[];
    window.watch=new MutationObserver(()=>{
      if(!document.querySelector('#feed > article')||!document.querySelector('.bp-board > .bp-card'))
        window.waitFrames++;
    });
    watch.observe(document.body,{childList:true,subtree:true});
    window.savedRow=document.querySelector('#feed > [data-id="m12"]');
    window.savedCard=document.querySelector('.bp-board > .bp-card');
    window.fetch=(url,options)=>{
      if(!window.hold||!/(?:message|card)-decisions$/.test(urlOf(url).pathname))return usual(url,options);
      // The browser may deliver the old response even after cancellation.
      return new Promise(resolve=>window.lateProofs.push(()=>resolve(usual(url,options))));
    };
    window.WebSocket=class {
      constructor(url){
        this.url=url;
        if(url!=='wss://reader.test/radar/push-test/api/rule-recheck')throw Error('wrong URL');
        setTimeout(()=>this.onopen?.(),160);
      }
      close(){this.closed=true;}
      send(raw){
        if(this.closed)throw Error('closed');
        const {channel,token}=JSON.parse(raw);
        if(token!=='synthetic')throw Error('unrecognized test account');
        window.rechecks.push(channel);
        if(!window.alternateEnabled)return;
        setTimeout(async()=>{
          const action=channel==='cards'?'card-decisions':'message-decisions';
          const res=await usual('/radar/push-test/api/'+action);
          this.onmessage?.({data:JSON.stringify({status:window.alternateStatus[channel]||res.status,data:await res.json()})});
        },165);
      }
    };
    window.dispatchEvent(new Event('focus'));
  });
  for(let i=0;i<12;i++){
    await step(2460);
    const current=await read();
    assert.equal(current.count,30);assert.equal(current.cards,18);
    compare(before,current);
  }
  const stats=await page.evaluate(()=>({
    feed:JSON.parse(document.documentElement.dataset.messageRuleTiming),
    cards:JSON.parse(document.documentElement.dataset.cardRuleTiming),
    waitFrames,late:lateProofs.length,stable:savedRow.isConnected&&savedCard.isConnected
  }));
  assert.ok(stats.feed.recovered>=8&&stats.cards.recovered>=8,JSON.stringify(stats));
  assert.equal(stats.waitFrames,0);
  assert.ok(stats.stable&&stats.late>=16);
  // If both transports fail, no auth extension. Revalidate on network return.
  await page.evaluate(()=>{watch.disconnect();window.alternateEnabled=false;});
  await step(12800);
  const gap=await read();assert.equal(gap.count,30);assert.equal(gap.cards,18);
  compare(before,gap);
  assert.equal(await page.locator('.bp-board .bp-age').first().innerText(),'已过期');
  assert.equal(await page.locator('.bp-board button[data-action="copy"]').first().isEnabled(),true);
  assert.equal(await page.locator('.bp-board button[data-action="manage-rules"]').first().isEnabled(),true);
  assert.equal(await page.locator('.bp-board .bp-radar').first().getAttribute('href')!==null,true);
  assert.ok(await page.evaluate(async()=>{
    let copied='';
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{copied=text;}}});
    document.querySelector('.bp-board button[data-action="copy"]').click();
    await Promise.resolve();
    return Boolean(copied);
  }),'copy uses the frozen card in an isolated clipboard');
  assert.equal(gap.active,'— ACTIVE');
  await page.evaluate(()=>{window.hold=false;window.dispatchEvent(new Event('online'));});
  await step(8200);
  const after=await read();compare(before,after);
  assert.equal(await page.locator('[data-bot-feed-snapshot],[data-expired-snapshot]').count(),0);
  assert.equal(after.count,30);assert.equal(after.cards,18);
  await page.evaluate(()=>{
    window.hold=true;window.alternateEnabled=true;
    window.alternateStatus={feed:401,cards:403};
    window.dispatchEvent(new Event('focus'));
  });
  await step(2300);
  await page.evaluate(()=>lateProofs.splice(0).forEach(f=>f()));
  await step(180);
  const denied=await read();
  assert.equal(denied.count,0);assert.equal(denied.cards,0);
  assert.deepEqual(errors,[]);
});

// Check each field independently with the real toolbars from both entries.
for(const [engine,entry] of [['chromium','robot-push'],['webkit','push-test']])
test('reader toolbars hold their height across count changes '+engine+' '+entry,options,async t=>{
  const {page,step,errors}=await launch(t,{engine,width:393,height:852,entry});
  await step(3200);
  for(const width of [320,360,375,382,385,390,393,414,430,466,594,669]){
    await page.setViewportSize({width,height:800});
    await step(190);
    const checks=await page.evaluate(()=>{
      const rows=[];
      for(const [selector,labels] of [
        ['.feed-tools .rp-blocked-entry',['已屏蔽 0 条','已屏蔽推送','已屏蔽 101 条']],
        ['.bp-tools .bp-count',['18 ACTIVE','0 ACTIVE','— ACTIVE','100 ACTIVE']]
      ]){
        const el=document.querySelector(selector),before=el.textContent;
        const bar=el.closest('.feed-tools,.bp-tools');
        try{
          const states=labels.map(label=>{
            el.textContent=label;
            return {height:bar.offsetHeight,top:el.getBoundingClientRect().top-bar.getBoundingClientRect().top,
              overflow:Math.max(el.scrollWidth-el.clientWidth,bar.scrollWidth-bar.clientWidth)};
          });
          rows.push({selector,states});
        }finally{el.textContent=before;}
      }
      return rows;
    });
    for(const {selector,states} of checks){
      const detail=JSON.stringify({width,selector,states});
      assert.ok(states[0].height>0&&states.every(s=>s.height===states[0].height&&Math.abs(s.top-states[0].top)<1&&s.overflow<=1),detail);
    }
  }
  assert.deepEqual(errors,[]);
});
