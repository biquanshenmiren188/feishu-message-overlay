import test from 'node:test';
import assert from 'node:assert/strict';
import {ordinarySoundRanks,zoneMessage,zoneHistoricalRecords,PinSoundTracker} from './feed-zone.js';
import {historyRows,visiblePins,historySignals} from './pin-history.js';
import {mobileSummary} from './summary.js';
import {FeedPolicyState,fingerprintMessage,fingerprintText} from './feed-policy.js';

const stamp=Date.now(), row=(id,title,body='正文')=>({id,title,body,senderType:'bot',groupId:'ordinary',sentAt:new Date(stamp).toISOString(),actions:[]});
const mixed={...row('mixed','🚨 强信号聚集｜SS｜2 组同时 ACTIVE',
  '最近180秒净收益均值最高 +90%\nR5｜SS｜买 GATE 现货 → 卖 BITGET 现货\n净均 +3% · ACTIVE 3s\nR2｜FF｜买 BYBIT → 卖 ASTER\n净均 +1% · ACTIVE 5s'),groupId:'pins'};

test('the verified Feishu group owns its own feed, pin, history and alert even with a crypto filter',async()=>{
  const groupId='a'.repeat(64), other='b'.repeat(64);
  const stock=(id,title)=>({...row(id,title),groupId});
  const feed={usStockGroupId:groupId,usStockMessages:[stock('history','盘前提醒')],messages:[row('crypto','QQQ｜SS R8'),stock('history','盘前提醒')],pinned:null};
  const state=new FeedPolicyState(),previous=globalThis.window;
  let section='regular';
  globalThis.window={RadarBotZone:{current:()=>section}};
  try{
    state.setFilters({minRank:7});
    state.ingest(feed,stamp);
    assert.deepEqual(state.project(stamp).messages,[]);
    section='ss';
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),['crypto']);
    section='us-stocks';state.changeZone(stamp);
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),['history']);
    assert.deepEqual(state.takeAudible(stamp),[]);
    const next={...feed,usStockMessages:[...feed.usStockMessages,stock('eligible','QQQ｜SS R8'),stock('mute','盘中快讯'),stock('hidden','公告'),{...stock('forged','群名写在标题里'),groupId:other}],pinned:stock('stock-pin','美股收盘简报')};
    state.reset('bound');state.ingest(next,stamp);
    assert.deepEqual(state.project(stamp).messages,[]);
    const decisions={};
    for(const [id,m] of state.raw){
      const fingerprint=await fingerprintMessage(m);
      state.recordHash(id,fingerprintText(m),fingerprint);
      decisions[id]={fingerprint,action:({mute:'mute',hidden:'hide'})[id]||'allow'};
    }
    state.accept({desktopEnabled:true,revision:1,decisions},stamp);
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),['history','eligible','mute']);
    const pin=state.project(stamp).pinned;
    assert.equal(pin.id,'stock-pin');
    assert.deepEqual(visiblePins(pin,[],{minRank:7}).map(m=>m.id),['stock-pin']);
    assert.deepEqual(state.takeAudible(stamp).map(m=>[m.id,m.soundRanks]),[['eligible',[]],['stock-pin',[]]]);
    assert.deepEqual(state.blockedSnapshot(stamp).blocked.map(m=>m.id),['hidden']);
    const rows=historyRows({usStockGroupId:groupId,messages:[stock('old-pin','历史原文'),mixed]});
    assert.deepEqual(visiblePins(null,rows,{minRank:7}).map(m=>m.id),['old-pin']);
    assert.deepEqual(visiblePins(pin,rows,{minRank:7},other),[]);
    assert.deepEqual(visiblePins(pin,rows,{minRank:7},''),[]);
    const hidden=[{mode:'SS',groupId},{mode:'FF',groupId:other},{mode:'SS'}];
    assert.deepEqual(zoneHistoricalRecords(hidden,section,groupId),[hidden[0]]);
    section='ss';state.changeZone(stamp);
    assert.equal(state.project(stamp).pinned,null);
    assert.deepEqual(visiblePins(null,rows).map(m=>m.id),['mixed']);
    assert.deepEqual(zoneHistoricalRecords(hidden,section,groupId),[hidden[2]]);
    assert.deepEqual(state.blockedSnapshot(stamp).blocked,[]);
    assert.deepEqual(state.takeAudible(stamp),[]);
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('stock and crypto independently retain 30 rows; revoked group and mismatched rows cannot migrate to crypto',()=>{
  const groupId='c'.repeat(64),nextGroup='d'.repeat(64);
  const ordinary=Array.from({length:34},(_,n)=>row('regular-'+n,'普通推送'));
  const stocks=Array.from({length:34},(_,n)=>({...row('stock-'+n,'美股推送'),groupId}));
  const state=new FeedPolicyState(),previous=globalThis.window;
  let section='regular';globalThis.window={RadarBotZone:{current:()=>section}};
  try{
    state.ingest({messages:[...ordinary,stocks[0]],usStockGroupId:groupId,usStockMessages:stocks},stamp);
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),ordinary.slice(-30).map(m=>m.id));
    section='us-stocks';
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),stocks.slice(-30).map(m=>m.id));
    state.ingest({messages:stocks,usStockGroupId:'',usStockMessages:stocks},stamp);
    assert.deepEqual(state.project(stamp).messages,[]);
    assert.equal(state.emptyMessage(stamp),'等待飞书确认美股机会推送群');
    section='regular';
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),ordinary.slice(-30).map(m=>m.id));
    section='us-stocks';
    state.ingest({messages:[],usStockGroupId:nextGroup,usStockMessages:[]},stamp);
    assert.equal(state.emptyMessage(stamp),'等待新的美股消息');
    state.ingest({messages:stocks,pinned:stocks[0],usStockGroupId:nextGroup,usStockMessages:[...stocks,{...stocks[0],id:'verified',groupId:nextGroup}]},stamp);
    assert.deepEqual(state.project(stamp).messages.map(m=>m.id),['verified']);
    assert.equal(state.project(stamp).pinned,null);
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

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
test('per-coin mixed sound follows route arrivals, ranks and ACTIVE restarts',()=>{
  const tracker=new PinSoundTracker();
  const pin=(id,t,coin,fRank,fAge,sRank,sAge)=>({...mixed,id,title:`强信号聚集｜${coin}｜2组`,
    sentAt:new Date(stamp+t*1000).toISOString(),
    body:`R${fRank}｜FF｜买 BITGET → 卖 OKX\nV2收敛 · 60秒 · 净均 +0.50% · ACTIVE ${fAge}\nR${sRank} · 当前盘口差 +2.05%｜SS｜买 BINANCE → 卖 OKX\n现货盘口价差 · 60秒 · 净均 +2.38% · ACTIVE ${sAge}`});
  const changes=message=>new Map([...tracker.observe(message)].map(([zone,rows])=>[zone,new Set(rows.map(r=>r.rank))]));
  const changed=(...entries)=>new Map(entries.map(([zone,rank])=>[zone,new Set([rank])]));
  assert.deepEqual(changes(pin('a',0,'KAT',1,'4m 12s',2,'0s')),changed([true,'R2']));
  assert.deepEqual(changes(pin('b',1,'ZETA',1,'1s',1,'2s')),changed([false,'R1'],[true,'R1']));
  assert.deepEqual(changes(pin('c',60,'KAT',1,'5m 12s',4,'1m 0s')),changed([true,'R4']));
  assert.deepEqual(changes(pin('d',120,'KAT',1,'1s',4,'2m 0s')),changed([false,'R1']));
  assert.deepEqual(changes(pin('e',121,'KAT',2,'2s',5,'2m 1s')),changed([false,'R2'],[true,'R5']));
  assert.deepEqual(changes(pin('f',122,'KAT',2,'3s',5,'2m 2s')),changed());
  const malformed=pin('g',150,'NEW',1,'4m',3,'0s');
  malformed.body=malformed.body.replace('买 BINANCE → 卖 OKX','交易所待核对');
  assert.deepEqual(changes(malformed),changed(),'bad SS legs do not turn a retained FF leg into a new single-zone alert');
  assert.deepEqual(changes({...malformed,body:'等待完整路线'}),changed());
});
test('ordinary sound ranks come from explicit signal fields, not P tiers, coins, notices or percentages',()=>{
  for(const [title,expected] of [
    ['R1 +0.81%｜UMA｜FF｜P75 +0.854%｜HY→OK','R1'], ['R5+0.71% | BTC | FS','R5'],
    ['ｒ００１０＋ +0.50%｜R5｜现期','R10+'], ['ZETA｜SS R2｜盘口差 +2.1%','R2'],
    ['LEX · FF · R123456789123456789+ +0.2%','R123456789123456789+'],
    ['R1｜FF R5','R5'], ['R6｜SS｜上次 R2',null], ['维护公告提到 R2',null], ['ABC｜FF｜R12%',null],
    ['R0 +0.40%｜ABC｜FS','R0'], ['SS 通知','R42']
  ]){
    const body=title==='SS 通知'?'ZETA｜SS R42｜盘口差 2%':'⚠ 公告：R31\n卖 R30';
    assert.deepEqual(ordinarySoundRanks(row('s',title,body)), expected?[expected]:[],title);
  }
  const dex=row('d','DEX 套利','1. [P2][现现] R6 | 买 R5 现货 / 卖 BYBIT 现货\n2. [P10][期期] ETH | 多 GATE / 空 BYBIT | R3+\n风险提示：R40');
  assert.deepEqual(ordinarySoundRanks(zoneMessage(dex,true)),[]);
  assert.deepEqual(ordinarySoundRanks(zoneMessage(dex,false)),['R3+']);
});
test('inline ACTIVE ages stay with their own route in a mixed first snapshot',()=>{
  const observe=body=>new Map([...new PinSoundTracker().observe({...mixed,body})]
    .map(([spot,rows])=>[spot,rows.map(route=>route.rank)]));
  const fresh='R2｜FF｜买 BYBIT → 卖 ASTER 净均 +0.5% · ACTIVE 1s';
  const old='R3｜SS｜买 GATE → 卖 OKX 净均 +0.7% · ACTIVE 15m';
  assert.deepEqual(observe(fresh+'\n'+old),new Map([[false,['R2']]]));
  assert.deepEqual(observe('R3｜SS｜买 GATE → 卖 OKX\n'+fresh),new Map([[false,['R2']]]));
});
test('only ranks of newly audible legs in this section accompany a mixed pin',()=>{
  const state=new FeedPolicyState();
  const oldFF='R8｜FF｜买 BYBIT → 卖 ASTER\n净均 +1% · ACTIVE 3m';
  const newFF='R1｜FF｜买 GATE → 卖 ASTER\n净均 +1% · ACTIVE 1s';
  const newFS='R2+｜FS｜买 GATE → 卖 BITGET\n净均 +1% · ACTIVE 1s';
  const newSS='R99｜SS｜买 OKX → 卖 GATE\n净均 +1% · ACTIVE 2s';
  state.ingest({pinned:{...mixed,id:'first',body:oldFF}},stamp);
  const update={...mixed,id:'update',sentAt:new Date(stamp+1000).toISOString(),body:[oldFF,newFF,newFS,newSS,'⚠ 提到 R100'].join('\n')};
  state.ingest({pinned:update},stamp+1000);
  const [audible]=state.takeAudible(stamp+1000);
  assert.match(audible.body,/R8/);
  assert.doesNotMatch(audible.body,/R99/);
  assert.deepEqual(audible.soundRanks,['R1','R2+']);
  assert.ok(!Object.hasOwn(state.project(stamp+1000).pinned,'soundRanks'));
  assert.ok(!Object.hasOwn(update,'soundRanks'));
});
test('first poll after a section switch does not sound messages sent before the switch',()=>{
  const state=new FeedPolicyState();state.ingest({messages:[]},stamp);state.changeZone(stamp+500);
  const old=row('delayed','A｜FF｜新消息');
  const fresh={...old,id:'fresh',sentAt:new Date(stamp+501).toISOString()};
  state.ingest({messages:[old,fresh]},stamp+1000);
  assert.deepEqual(state.takeAudible(stamp+1000).map(m=>m.id),['fresh']);
  assert.deepEqual(state.project(stamp+1000).messages.map(m=>m.id),['delayed','fresh']);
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
    assert.deepEqual(state.project(stamp).messages.map(r=>r.id),['f']);
    assert.deepEqual(state.takeAudible(stamp).map(r=>[r.id,r.soundRanks]),[['f',['R3']],['mixed',['R2']]]);
    ss=true;assert.deepEqual(state.takeAudible(stamp),[]);assert.deepEqual(state.project(stamp).messages.map(r=>r.id),['s','muted']);
    assert.match(state.project(stamp).pinned.body,/GATE/);assert.deepEqual(state.blockedSnapshot(stamp).blocked.map(r=>r.id),['hidden']);
    assert.ok(state.raw.get('mixed').body.includes('BYBIT'));
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
