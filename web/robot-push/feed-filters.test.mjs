import test from 'node:test';
import assert from 'node:assert/strict';
import {filterBotMessage,matchesBotCard} from './feed-filters.js';
import {FeedPolicyState} from './feed-policy.js';
import {visiblePins} from './pin-history.js';

const now=Date.now();
const message=(id,title,body)=>({id,title,body,groupId:'pins',senderType:'bot',sentAt:new Date(now).toISOString()});
const gate={symbol:'其它，币安人生 xyz:ETH',minRank:2,strategies:['FF'],buyExchanges:['GATE'],sellExchanges:['HYPERLIQUID']};
const row=message('ordinary','R2 +0.48%｜币安人生｜FF｜GT→HY','⚠ OKX 暂停充值');

test('ordinary headlines, explicit priced spot legs and card data use the same symbol/rank/strategy/buy/sell filters',()=>{
  const card={asset:'symbol:USDT:币安人生',strategy:'FF',v2Residual:{level:2},details:{legs:[{exchange:'gate.io'},{exchange:'hl'}]}};
  assert.equal(matchesBotCard(card,gate),true);
  assert.equal(filterBotMessage(row,gate),row);
  for(const change of [{symbol:'币安'},{minRank:3},{strategies:['SF']},{buyExchanges:['HY']},{sellExchanges:['OKX']}]){
    assert.equal(filterBotMessage(row,{...gate,...change}),null);
    assert.equal(matchesBotCard(card,{...gate,...change}),false);
  }
  const spot=message('spot','xyz:ETH｜现现 R2｜盘口差 +1.23%','买入 GATE 现货 1.99 → 卖出 BYBIT 现货 2.01');
  assert.equal(filterBotMessage(spot,{...gate,strategies:['SS'],sellExchanges:['BY']}),spot);
  assert.equal(filterBotMessage(spot,{symbol:'ETH'}),null,'namespace matters');
  for(const asset of ['xyz:ETH','name:USDT:xyz:ETH','symbol:USDT:xyz:ETH']){
    assert.ok(matchesBotCard({...card,asset},{symbol:'xyz:ETH'}),asset);
    assert.equal(matchesBotCard({...card,asset},{symbol:'ETH'}),false,asset);
  }
  assert.equal(filterBotMessage(message('unranked','通知','BY: R3 高于阈值'),{minRank:0}),null);
});
test('mixed same-zone pins retain only coherent matches, own route links and notice; historical snapshots are projected identically',()=>{
  const pin=message('both','强信号聚集｜币安人生｜2组','全场最高 99%\nR2｜FF｜买 GATE → 卖 HL\n净均 +2% · ACTIVE 2s\nR4｜FF｜买 BYBIT → 卖 OKX\n净均 +4% · ACTIVE 3m\n⚠ 通道维护');
  pin.actions=['GT.HY','BY.OK'].map(route=>({url:'https://example.com/?combo=FF.币安人生.'+route}));
  const original=structuredClone(pin),out=filterBotMessage(pin,gate);
  assert.equal(out.title,'强信号聚集｜币安人生｜1组');
  assert.deepEqual(out.actions,[pin.actions[0]]);
  assert.match(out.body,/买 GATE → 卖 HL/u);
  assert.match(out.body,/⚠ 通道维护/u);
  assert.doesNotMatch(out.body,/R4|99%|BYBIT/u);
  assert.deepEqual(visiblePins(null,[pin],gate),[out]);
  assert.equal(filterBotMessage(pin,{...gate,sellExchanges:['OKX']}),null,'cross-route conjunction cannot pass');
  assert.deepEqual(pin,original);
});
test('numbered DEX and topic messages narrow measurements and differentiate P from R',()=>{
  const dex=message('dex','DEX 套利','symbol黑名单: ABC\n1. [P9][期期] AAA | 多 Gate / 空 Aster\ntake: 1% / 3%\n2. [P1][期现] BBB | 多 OKX / 借卖 BYBIT | R1\ntake: 4% / 2%');
  assert.equal(filterBotMessage(dex,{symbol:'ABC'}),null);
  assert.equal(filterBotMessage(dex,{minRank:2}),null);
  const filtered=filterBotMessage(dex,{minRank:1,symbol:'xxx BBB',strategies:['FS']});
  assert.match(filtered.body,/BBB[\s\S]*4%/);assert.doesNotMatch(filtered.body,/AAA|1%|黑名单/u);
  const topic=message('topic','[Binance / Aster 专题价差]','1. AAA | 多 Binance / 空 Aster\ntake: 2%\n2. BBB | 多 Aster / 空 Binance\ntake: 5%');
  assert.match(filterBotMessage(topic,{buyExchanges:['AS']}).body,/BBB[\s\S]*5%/u);
  assert.doesNotMatch(filterBotMessage(topic,{buyExchanges:['AS']}).body,/AAA|2%/u);
});
test('same-rank arrivals on hidden routes cannot sound a retained qualifying pin, and filter changes do not replay history',()=>{
  const state=new FeedPolicyState();
  const active=(id,age,others)=>message(id,'强信号聚集｜币安人生｜2组',
    'R2｜FF｜买 GATE → 卖 HL\n净均 +2% · ACTIVE '+age+'\n'+others);
  state.setFilters(gate);
  state.ingest({pinned:active('old','9m','R1｜FF｜买 BYBIT → 卖 OKX\n净均 +1% · ACTIVE 5m')},now);
  state.ingest({pinned:active('new','9m','R2｜FF｜买 BYBIT → 卖 OKX\n净均 +2% · ACTIVE 5m')},now);
  assert.equal(state.project(now).pinned?.id,'new');assert.deepEqual(state.takeAudible(now),[]);
  state.ingest({pinned:active('restarts','1s','R2｜FF｜买 BYBIT → 卖 OKX\n净均 +2% · ACTIVE 5m')},now);
  assert.deepEqual(state.takeAudible(now).map(m=>m.soundRanks),[['R2']]);
  state.setFilters({},false);state.ingest({pinned:active('waiting','1s','R8｜FF｜买 BYBIT → 卖 OKX\n净均 +2% · ACTIVE 1s')},now);
  assert.equal(state.project(now).pinned,null);
  state.setFilters({});assert.equal(state.project(now).pinned?.id,'waiting');assert.deepEqual(state.takeAudible(now),[]);
});

test('a first single-zone cluster only sounds matching activity when a different route is filtered out',()=>{
  const pin=(id,rank,age)=>message(id,'强信号聚集｜ABC｜2组',
    'R2｜FF｜买 GATE → 卖 ASTER\n净均 +2% · ACTIVE '+age+'\n'+
    rank+'｜FF｜买 BYBIT → 卖 OKX\n净均 +1% · ACTIVE 1s');
  for(const filters of [{minRank:2},{buyExchanges:['GATE']},{sellExchanges:['ASTER']}]){
    const state=new FeedPolicyState();
    state.setFilters(filters);state.ingest({messages:[]},now);
    state.ingest({pinned:pin('stale','R0','15m')},now);
    assert.match(state.project(now).pinned.body,/买 GATE/u);
    assert.deepEqual(state.takeAudible(now),[]);
    state.ingest({pinned:pin('restarted','R0','1s')},now);
    assert.deepEqual(state.takeAudible(now).map(m=>m.soundRanks),[['R2']]);
  }
});
