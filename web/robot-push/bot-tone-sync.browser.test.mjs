import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

let engines;
try {engines=createRequire(import.meta.url)('playwright');}
catch(error){if(process.env.RADAR_BROWSER_TESTS==='1')throw error;}

const clip='clip-0022556699aabbcc';
const wait=async predicate=>{
  const end=Date.now()+15000;
  while(!predicate()&&Date.now()<end)await new Promise(done=>setTimeout(done,25));
  assert.ok(predicate(),'expected API state');
};
const load=file=>readFile(new URL('./'+file,import.meta.url),'utf8');
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<link rel="stylesheet" href="/bot-zone.css"><link rel="stylesheet" href="/bot-reader.css">'+
  '<button id="sound" aria-pressed="false">声音</button><script type="module">'+
  'import {mountRankTones,chooseRankTone} from "/rank-tones.js";'+
  'import {getVolume} from "/bot-tone-studio.js";'+
  'window.played=0;window.proof=rank=>[chooseRankTone([{soundRanks:[rank]}]),getVolume()];'+
  'mountRankTones({button:document.getElementById("sound"),preview:()=>{window.played++;return .3}});</script>';

for (const engine of ['chromium','webkit']) test(engine+' per-code adoption, two devices, offline retry, stale replies and local files',{
  timeout:180000,skip:!engines&&'Playwright unavailable'
},async t=>{
  const browser=await engines[engine].launch();
  t.after(()=>browser.close());
  const profiles={
    first:{protocol:1,revision:0,tones:null,codeSuffix:'1111'},
    second:{protocol:1,revision:6,tones:{volume:28,picks:{R1:'glass',R2:'swap'}},codeSuffix:'2222'}
  };
  const writes=[],errors=[];
  let offline=false,holdWrite,releaseWrite,delayRead,releaseRead;
  async function route(request){
    const req=request.request(),url=new URL(req.url()),file=url.pathname.slice(1);
    if(url.hostname!=='tone.example')return request.abort();
    if(file==='radar/push-test/api/bot-tones'){
      const auth=req.headers().authorization?.slice(7);
      if(!Object.hasOwn(profiles,auth))return request.fulfill({status:401,json:{}});
      if(offline)return request.fulfill({status:503,json:{}});
      const profile=profiles[auth];
      let conflict=false;
      if(req.method()==='POST'){
        const body=req.postDataJSON();
        writes.push({auth,body});
        if(body.revision!==profile.revision)conflict=true;
        else{
          profile.revision++;
          profile.tones=body.tones;
        }
        if(holdWrite===auth){
          holdWrite=null;
          await new Promise(done=>{releaseWrite=done;});
        }
      }
      const copy=structuredClone({...profile,conflict});
      if(delayRead===auth&&req.method()==='GET'){
        delayRead=null;
        await new Promise(done=>{releaseRead=done;});
      }
      return request.fulfill({json:copy});
    }
    if(/^[a-z-]+\.(css|js)$/.test(file))
      return request.fulfill({contentType:file.endsWith('.js')?'text/javascript':'text/css',body:await load(file)});
    return request.fulfill({contentType:'text/html;charset=utf-8',body:html});
  }
  const create=async width=>{
    const page=await browser.newPage({viewport:{width,height:780},hasTouch:width<500,isMobile:width<500});
    page.setDefaultTimeout(18000);
    page.on('pageerror',error=>errors.push(String(error)));
    await page.route('**/*',route);
    await page.addInitScript(id=>{
      localStorage.setItem('radar-settings-token','first');
      localStorage.setItem('radar-bot-rank-tones-v2',JSON.stringify({R1:'tap',R2:'chime',R3:id}));
      localStorage.setItem('radar-bot-tone-volume-v1','49');
      localStorage.setItem('radar-bot-clips-v1',JSON.stringify([{id,name:'private-local.mp3',pcm:'AAAABBBB'}]));
    },clip);
    await page.goto('https://tone.example/');
    await page.getByRole('button',{name:'铃声设置',exact:true}).click();
    return page;
  };
  const switchCode=(page,auth)=>page.evaluate(code=>{
    localStorage.setItem('radar-settings-token',code);
    document.dispatchEvent(new Event('radar-profile-changing'));
    document.dispatchEvent(new Event('radar-profile-ready'));
  },auth);
  const focus=page=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const setVolume=(page,n)=>page.getByLabel('提示音量').evaluate((el,n)=>{
    el.value=n;el.dispatchEvent(new Event('input'));
  },n);
  const active=async(page,text)=>page.locator('.tone-sync').getByText(text).waitFor();
  const check=async(page,rank,tone,volume)=>{
    try {
      await page.waitForFunction(([r,t,v])=>window.proof(r)[0]===t&&window.proof(r)[1]===v,[rank,tone,volume],{polling:80,timeout:12500});
    } catch (error) {
      const actual=await page.evaluate(r=>[window.proof(r),document.querySelector('.tone-sync span').textContent],rank);
      assert.deepEqual(actual[0],[tone,volume],JSON.stringify({actual,rank,writes,errors}));
      throw error;
    }
    assert.equal(await page.locator('#sound').getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>window.played),0);
  };
  const phone=await create(engine==='webkit'?393:320);
  const desk=await create(1080);
  await active(desk,/尾号 1111/);
  await active(phone,/确认后/);
  await check(phone,'R1','tap',49);
  await check(desk,'R3',clip,49);
  for(const view of [phone,desk]){
    const fits=await view.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().left>=0);
    assert.ok(fits,'no horizontal scrolling');
  }
  if(process.env.BOT_TONE_SHOTS)
    await phone.screenshot({timeout:30000,path:path.join(process.env.BOT_TONE_SHOTS,engine+'-consent.png')});
  await setVolume(desk,36);
  await desk.locator('#bot-tone-R2').selectOption('desk');
  await desk.waitForTimeout(320);
  assert.equal(writes.length,0,'no implicit adoption');
  await desk.getByRole('button',{name:'沿用当前铃声并同步'}).click();
  await active(desk,/分级铃声和音量已同步/);
  assert.deepEqual(writes[0],{auth:'first',body:{adopt:true,revision:0,tones:{volume:36,picks:{R1:'tap',R2:'desk'}}}});
  await focus(phone);
  await active(phone,/分级铃声和音量已同步/);
  await check(phone,'R2','desk',36);
  await check(desk,'R3',clip,36);
  await check(phone,'R3','default',36);
  await phone.locator('#bot-tone-R2').selectOption(clip);
  await setVolume(phone,0);
  await wait(()=>profiles.first.tones.volume===0);
  assert.equal(profiles.first.tones.picks.R2,'desk');
  await focus(desk);await check(desk,'R2','desk',0);
  await check(phone,'R2',clip,0);
  await active(phone,/分级铃声和音量已同步/);
  delayRead='first';
  await phone.reload();
  await wait(()=>releaseRead);
  await check(phone,'R2',clip,0);
  releaseRead();releaseRead=null;
  await phone.getByRole('button',{name:'铃声设置',exact:true}).click();
  await active(phone,/分级铃声和音量已同步/);
  const beforeDelete=writes.length;
  phone.once('dialog',dialog=>dialog.accept());
  await phone.getByRole('button',{name:'删除铃声'}).click();
  await check(phone,'R2','desk',0);
  await phone.waitForTimeout(300);
  assert.equal(writes.length,beforeDelete,'deleting the local clip restores the shared sound');
  await phone.locator('#bot-tone-R2').selectOption('long');
  await wait(()=>profiles.first.tones.picks.R2==='long');
  await focus(desk);await check(desk,'R2+','long',0);
  holdWrite='first';
  await setVolume(desk,22);
  await wait(()=>releaseWrite);
  await setVolume(desk,67);
  releaseWrite();
  await wait(()=>profiles.first.tones.volume===67);
  await active(desk,/分级铃声和音量已同步/);
  // Mutate the signed desktop fixture between a web GET and a web POST.
  profiles.first.tones={volume:52,picks:{R2:'pulse'}};
  profiles.first.revision++;
  await setVolume(desk,40);
  await active(desk,/其他设备已更新/);
  await check(desk,'R2','pulse',52);
  offline=true;
  await setVolume(desk,31);
  await active(desk,/修改尚未同步/);
  offline=false;
  await desk.evaluate(()=>window.dispatchEvent(new Event('online')));
  await wait(()=>profiles.first.tones.volume===31);
  await active(desk,/分级铃声和音量已同步/);

  releaseWrite=null;holdWrite='first';
  await desk.locator('#bot-tone-R2').selectOption('echo');
  await wait(()=>releaseWrite);
  await switchCode(desk,'second');
  await desk.locator('dialog').waitFor({state:'hidden'});
  await desk.getByRole('button',{name:'铃声设置',exact:true}).click();
  await active(desk,/尾号 2222 · 分级铃声和音量已同步/);
  releaseWrite();
  await check(desk,'R2','swap',28);
  delayRead='second';
  for(let n=0;!releaseRead&&n<10;n++) {await focus(desk);await desk.waitForTimeout(50);}
  assert.ok(releaseRead,'read started for second profile');
  assert.equal(profiles.first.tones.picks.R2,'echo');
  await switchCode(desk,'first');
  releaseRead();
  await check(desk,'R2','echo',31);
  assert.equal(profiles.second.revision,6);
  assert.ok(writes.slice(1).every(x=>x.auth==='first'&&!('adopt' in x.body)&&x.body.revision>0));
  assert.doesNotMatch(JSON.stringify(writes),/clip-|private|local\.mp3|Enable|device|speaker|filter|^data:/i);
  assert.deepEqual(await desk.evaluate(()=>[
    localStorage.getItem('radar-bot-tone-volume-v1'),
    JSON.parse(localStorage.getItem('radar-bot-rank-tones-v2')).R2
  ]),['49','chime']);
  assert.deepEqual(errors,[]);
});
