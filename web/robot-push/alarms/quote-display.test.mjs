import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuoteDisplay} from './quote-display.js';
const rule=(price,source='binance',extra={})=>({id:'r',exchange:'binance',market:'future',symbol:'BTCUSDT',priceType:'last',state:{price,source:{exchange:source,fallback:source!=='binance'}},...extra});
const live={fresh:true},offline={fresh:false};
test('price and selected source move together no more than once per five seconds',()=>{
 const d=createQuoteDisplay();d.read(rule('68000'),live,0);
 for(const t of [1000,2000,4000])assert.deepEqual(d.read(rule('67999','okx'),live,t),{value:'68000',source:{exchange:'binance',fallback:false},last:false});
 assert.deepEqual(d.read(rule('67999','okx'),live,5000),{value:'67999',source:{exchange:'okx',fallback:true},last:false});
});
test('outage retains explicitly marked last quote, never a zero or blank flash',()=>{
 const d=createQuoteDisplay();d.read(rule('68000'),live,0);
 assert.equal(d.read(rule(null),offline,2000).value,'68000');
 assert.equal(d.read(rule(null),offline,2000).last,true);
 assert.equal(d.read(rule('67000','okx'),live,6000).value,'67000');
 assert.equal(d.read(rule('67000','okx'),live,6000).last,false);
});
test('cold cache stays labelled last and disconnected empty state does not invent price',()=>{
 const d=createQuoteDisplay();assert.equal(d.read(rule(null),offline,0).value,null);
 assert.deepEqual(d.read(rule('68000'),offline,1000).last,true);
 assert.equal(d.read(rule('67000'),live,1100).value,'67000');
});
test('asset edit, removed rule, and profile changes discard old display values',()=>{
 const d=createQuoteDisplay();d.read(rule('68000'),live,0);
 assert.equal(d.read(rule('.0039','bybit',{symbol:'1000PEPEUSDT'}),live,100).value,'.0039');
 d.prune([]);assert.equal(d.read(rule('67000'),live,200).value,'67000');
 d.clear();assert.equal(d.read(rule('66000'),live,300).value,'66000');
});
test('display throttle preserves exact multiplier precision and never mutates server state',()=>{
 const d=createQuoteDisplay(),r=rule('0.0000039123456789');const before=JSON.stringify(r);
 assert.equal(d.read(r,live,0).value,'0.0000039123456789');
 assert.equal(JSON.stringify(r),before);
});
const sample=(price,status,exchange='binance')=>{
 const r=rule(price,exchange);
 Object.assign(r.state,{status,sampleAt:117,observedAt:117});
 return r;
};
test('status changes take the same verified sample, ordinary ticks still coalesce',()=>{
 const d=createQuoteDisplay();
 const read=(price,status,t,exchange)=>d.read(sample(price,status,exchange),live,t);
 assert.equal(read('99','watching',0).value,'99');
 assert.equal(read('99.5','watching',500).value,'99');
 const fired=read('101','alarming',1000,'okx');
 assert.equal(fired.value,'101');
 assert.deepEqual(fired.source,{exchange:'okx',fallback:true});
 assert.equal(read('102','alarming',2000).value,'101');
 assert.equal(read('99','watching',2500).value,'99');
 assert.equal(read('100.5','confirming',2600).value,'100.5');
 assert.equal(read('101','waiting',2700).value,'101');
 assert.equal(read('102','waiting',7699).value,'101');
 assert.equal(read('102','waiting',7700).value,'102');
});
test('outages and missing prices are marked last until a fresh sample arrives',()=>{
 const d=createQuoteDisplay();
 d.read(sample('99','watching'),live,0);
 const stale=d.read(sample('98','stale'),offline,500);
 assert.equal(stale.value,'99');assert.equal(stale.last,true);
 assert.equal(d.read(sample('98.5','watching'),live,600).value,'98.5');
 for(const p of [null,'',0,'NaN','-1']){
  const invalid=d.read(sample(p,'alarming'),live,700);
  assert.equal(invalid.value,'98.5');assert.equal(invalid.last,true);
 }
 assert.equal(d.read(sample('101','alarming'),live,800).value,'101');
 assert.equal(d.read(sample('102','alarming'),live,900).value,'101');
});
test('only a confirmed terminal sample can supersede a recent live price',()=>{
 const d=createQuoteDisplay();
 d.read(sample('99','watching'),live,0);
 const fired=sample('100.019','triggered','okx');
 assert.equal(d.read(fired,offline,200).value,'99');
 const done=d.read(fired,{fresh:false,confirmedTrigger:true},300);
 assert.equal(done.last,true);
 assert.equal(done.value,'100.019');assert.equal(done.source.exchange,'okx');
 assert.equal(d.read(sample('98','watching'),live,400).value,'98');
});
