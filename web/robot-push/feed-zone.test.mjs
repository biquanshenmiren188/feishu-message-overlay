import test from 'node:test';
import assert from 'node:assert/strict';
import {zoneMessage,zoneHistoricalRecords} from './feed-zone.js';
import {visiblePins,historySignals} from './pin-history.js';
import {mobileSummary} from './summary.js';
import {FeedPolicyState,fingerprintMessage,fingerprintText} from './feed-policy.js';

const stamp=Date.now(), row=(id,title,body='正文')=>({id,title,body,senderType:'bot',groupId:'ordinary',sentAt:new Date(stamp).toISOString(),actions:[]});
const mixed={...row('mixed','🚨 强信号聚集｜SS｜2 组同时 ACTIVE',
  '最近180秒净收益均值最高 +90%\nR5｜SS｜买 GATE 现货 → 卖 BITGET 现货\n净均 +3% · ACTIVE 3s\nR2｜FF｜买 BYBIT → 卖 ASTER\n净均 +1% · ACTIVE 5s'),groupId:'pins'};

test('explicit strategy fields separate spot/spot from futures, even for coins named SS',()=>{
  for(const title of ['ZETA | SS R0 | 盘口差 +1.12%','R0 +0.24%｜ZETA｜SS','ZETA · 现现 R1']){
    const message=row('s',title);assert.equal(zoneMessage(message,true),message);assert.equal(zoneMessage(message,false),null);
  }
  for(const title of ['SS | FS R6','R2 +0.5% | SS | FF','SSV | SF R2','系统通知']){
    const message=row('f',title,'暂不支持 SS');assert.equal(zoneMessage(message,true),null);assert.equal(zoneMessage(message,false),message);
  }
  assert.deepEqual(zoneHistoricalRecords([{mode:'SS'},{mode:'FF'},{}],false),[{mode:'FF'},{}]);
});
test('mixed pins retain only matching groups, counts, route links and matching values',()=>{
  const message={...mixed,actions:['FF','SS'].map(mode=>({label:'详情',url:'https://example.com/?combo='+mode+'.X.A.B'}))};
  for(const ss of [false,true]){
    const part=zoneMessage(message,ss),mode=ss?'SS':'FF';
    assert.match(part.title,/1组/);assert.match(part.body,ss?/GATE/:/BYBIT/);assert.doesNotMatch(part.body,ss?/BYBIT|90%/:/GATE|90%/);
    assert.equal(part.actions.length,1);assert.match(part.actions[0].url,new RegExp(mode));
    assert.match(mobileSummary(part).signals,new RegExp(mode));assert.equal(zoneMessage(part,ss),part);
  }
  assert.equal(visiblePins(null,[mixed]).length,1);assert.doesNotMatch(visiblePins(null,[mixed])[0].body,/GATE/);
});
test('a mixed pin keeps its shared notice and source link in both sections',()=>{
  const footer='⚠ 警告：交易所钱包维护暂停充值\n官方原文：https://example.invalid/maintenance';
  const message={...mixed,body:mixed.body+'\n'+footer};
  for(const ss of [true,false]){
    const part=zoneMessage(message,ss);
    assert.ok(part.body.endsWith(footer));
    assert.equal(part.body.split(footer).length,2);
    assert.match(mobileSummary(part).risk,/暂停充值/);
    assert.doesNotMatch(part.body,ss?/\bFF\b|\+1%/:/\bSS\b|\+3%/);
  }
});
test('a normal SS symbol containing 强信号 stays in the SS section',()=>{
  const message=row('ordinary','强信号币｜SS R1｜盘口差 +1.12%');
  assert.equal(zoneMessage(message,true),message);
  assert.equal(zoneMessage(message,false),null);
});
test('priced SS pin rows stay in their section and compact/history show their own net average',()=>{
  const message={...mixed,body:'R3 · 当前盘口差 +1.23%｜SS｜买 GATE → 卖 BYBIT\n现货盘口价差 · 60秒 · 净均 +1.10% · ACTIVE 2h 4m\nR2｜FF｜买 BYBIT → 卖 ASTER\n短窗强价差 · 60秒 · 净均 +0.65% · ACTIVE 1s'};
  for(const ss of [true,false]){
    const part=zoneMessage(message,ss),expected=ss?'R3｜SS｜GT→BY｜+1.10%':'R2｜FF｜BY→AS｜+0.65%';
    assert.match(part.title,/1组/);assert.equal(mobileSummary(part).signals,expected);
    assert.equal(historySignals(part),expected);assert.doesNotMatch(part.body,ss?/\bFF\b/:/\bSS\b/);
  }
});
test('numbered DEX mixed groups retain only their associated results and links',()=>{
  const message=row('dex','DEX 套利','本轮发现 2 个机会\n1. [P1][现现] SPOT | 买 GATE 现货 / 卖 BYBIT 现货\ntake: 1.2% / 1.1%\n2. [P2][期现] FUT | 多 GATE 永续 / 借卖 OKX 现货\ntake: 2.4% / 2.3%');
  const ss=zoneMessage(message,true);assert.match(ss.title,/1组/);assert.doesNotMatch(ss.body,/2\.4%|FUT/);assert.match(mobileSummary(ss).title,/SPOT｜SS/);
  assert.doesNotMatch(zoneMessage(message,false).body,/1\.2%|SPOT/);
});
test('raw rule proof precedes section selection; invisible arrivals are never replayed on switch',async()=>{
  let ss=false;
  const previous=globalThis.window;
  globalThis.window={RadarBotZone:{isSS:()=>ss}};
  try{
    const state=new FeedPolicyState();state.reset('bound');state.ingest({messages:[],pinned:null},stamp);
    const messages=[row('f','F | FF R3'),row('s','A | SS R2'),row('muted','B | SS R1'),row('hidden','C | SS R0')];
    state.ingest({messages,pinned:mixed},stamp);
    const decisions={};
    for(const [id,raw] of state.raw){const fingerprint=await fingerprintMessage(raw);state.recordHash(id,fingerprintText(raw),fingerprint);decisions[id]={fingerprint,action:({muted:'mute',hidden:'hide'})[id]||'allow'};}
    state.accept({revision:1,desktopEnabled:true,decisions},stamp);
    assert.deepEqual(state.project(stamp).messages.map(r=>r.id),['f']);assert.deepEqual(state.takeAudible(stamp).map(r=>r.id),['f','mixed']);
    ss=true;assert.deepEqual(state.takeAudible(stamp),[]);assert.deepEqual(state.project(stamp).messages.map(r=>r.id),['s','muted']);
    assert.match(state.project(stamp).pinned.body,/GATE/);assert.deepEqual(state.blockedSnapshot(stamp).blocked.map(r=>r.id),['hidden']);
    assert.ok(state.raw.get('mixed').body.includes('BYBIT'));
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
