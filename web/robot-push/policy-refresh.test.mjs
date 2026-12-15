import test from 'node:test';
import assert from 'node:assert/strict';
import {createPolicyRefresh, DECISION_TTL, retryable} from './policy-refresh.js';

async function setup(t,channel='feed',endpoint='fake-endpoint'){
  const original={window:global.window,document:global.document,fetch:global.fetch};
  t.after(()=>Object.assign(global,original));
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  global.window=new EventTarget();
  global.document=Object.assign(new EventTarget(),{documentElement:{dataset:{}},hidden:false});
  const sockets=endpoint==='fake-endpoint'?[]:installRecheck();
  let profile='account-A', state=null;
  const calls=[],loss=[],accepted=[];
  global.fetch=(_url,{signal,headers})=>new Promise((resolve,reject)=>{
    const call={
      signal, headers, finish(status=200,body={ok:true}){
        resolve({status,ok:status===200,json:async()=>body});
      }, fail:()=>reject(new Error('connection lost'))
    };
    signal.addEventListener('abort',()=>{if(!call.ignoreAbort)reject(new Error('cancelled'));});
    calls.push(call);
  });
  const rules=createPolicyRefresh({
    channel,token:()=>profile,endpoint:id=>id?endpoint:null,
    reset(){state=null;},
    accept(data,at,auth){
      if(!data.ok)throw new Error('invalid response');
      state=auth;accepted.push([at,auth]);
    },
    unavailable(status,transient){state=null;loss.push([status,transient]);},
    publish(){}
  });
  const tick=async ms=>{
    t.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  await tick(channel==='cards'?100:0);
  return {calls,loss,accepted,rules,tick,sockets,profile(id){profile=id;},get state(){return state;}};
}

test('retryable errors never grant access or move the ten-second expiry',async t=>{
  const x=await setup(t);
  x.calls[0].finish(503);
  await x.tick(0);
  assert.equal(x.state,null);
  assert.deepEqual(x.loss,[[503,true]]);
  await x.tick(500);
  x.calls[1].finish();
  await x.tick(0);
  assert.equal(x.state,'account-A');
  await x.tick(3000);
  x.calls[2].finish(503);
  await x.tick(0);
  for(const ms of [500,1000,2000,3000]){
    const n=x.calls.length;
    x.rules.wake(); x.rules.changed();
    await x.tick(ms-1);
    assert.equal(x.calls.length,n);
    await x.tick(1);
    assert.equal(x.calls.length,n+1);
    x.calls.at(-1).fail();
    await x.tick(0);
    assert.equal(x.state,'account-A');
  }
  await x.tick(499);
  assert.equal(x.state,'account-A');
  assert.equal(Date.now(),x.accepted[0][0]+DECISION_TTL-1);
  await x.tick(1);
  assert.equal(x.state,null);
  assert.deepEqual(x.loss.at(-1),['expired',true]);
  for(const status of [0,408,429,500,502,503,504])assert.equal(retryable(status),true);
  for(const status of [200,400,401,403,404,'invalid'])assert.equal(retryable(status),false);
});

test('401, 403, invalid data and a rule change immediately revoke the prior decision',async t=>{
  const x=await setup(t,'cards');
  for(const code of [401,403,200]){
    x.calls.at(-1).finish();
    await x.tick(0);
    assert.equal(x.state,'account-A');
    await x.tick(3000);
    x.calls.at(-1).finish(code,{ok:false});
    await x.tick(0);
    assert.equal(x.state,null);
    assert.deepEqual(x.loss.at(-1),[code===200?'invalid':code,false]);
    await x.tick(3000);
  }
  x.calls.at(-1).finish();
  await x.tick(0);
  assert.equal(x.state,'account-A');
  document.dispatchEvent(new Event('radar-rules-saved'));
  assert.equal(x.state,null);
});

test('first load allows 7s, recurring check times out after 4.5s, no concurrent refresh or old-response overwrite',async t=>{
  const x=await setup(t);
  for(let i=0;i<6;i++){x.rules.wake();x.rules.changed();}
  await x.tick(6999);
  assert.equal(x.calls.length,1);
  assert.equal(x.calls[0].signal.aborted,false);
  await x.tick(1);
  assert.equal(x.calls[0].signal.aborted,true);
  await x.tick(500);
  x.calls.at(-1).finish();
  await x.tick(0);
  x.rules.wake();
  await x.tick(3000);
  assert.equal(x.calls.length,3);
  await x.tick(4499);
  assert.equal(x.calls.at(-1).signal.aborted,false);
  await x.tick(1);
  assert.equal(x.calls.at(-1).signal.aborted,true);
  assert.equal(x.state,'account-A');
  await x.tick(500);
  const stale=x.calls.at(-1);
  stale.ignoreAbort=true;
  x.profile('account-B');x.rules.wake();
  assert.equal(x.state,null);
  assert.equal(stale.signal.aborted,true);
  await x.tick(0);
  x.calls.at(-1).finish();
  await x.tick(0);
  stale.finish();
  await x.tick(0);
  assert.equal(x.state,'account-B');
  assert.deepEqual(x.accepted.map(a=>a[1]),['account-A','account-B']);
  const timing=document.documentElement.dataset.messageRuleTiming;
  assert.equal(JSON.parse(timing).timeouts,2);
  assert.doesNotMatch(timing,/account|Bearer|fake-endpoint/);
});

test('background stops polling and expires the proof, resume starts one fresh request',async t=>{
  const x=await setup(t);
  x.calls[0].finish();await x.tick(0);
  document.hidden=true;
  document.dispatchEvent(new Event('visibilitychange'));
  await x.tick(DECISION_TTL+1500);
  assert.equal(x.state,null);
  assert.equal(x.calls.length,1);
  document.hidden=false;
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  assert.equal(x.calls.length,2);
  x.profile('');
  x.rules.wake();
  assert.equal(x.calls.at(-1).signal.aborted,true);
  await x.tick(10000);
  assert.equal(x.calls.length,2);
});

function installRecheck() {
  const sockets=[];
  window.location={protocol:'https:',host:'reader.test'};
  window.WebSocket=class {
    constructor(url){ this.url=url; sockets.push(this); }
    send(raw){this.sent=JSON.parse(raw);}
    open(){this.onopen?.();}
    deliver(status,data={ok:true}){this.onmessage?.({data:JSON.stringify({status,data})});}
    close(){this.closed=true;}
  };
  return sockets;
}

test('slow authenticated reads recover independently before expiry, without overlapping subsequent polls',async t=>{
  const x=await setup(t,'feed','message-decisions'), {sockets}=x;
  x.calls[0].finish();await x.tick(0);
  await x.tick(3000);
  await x.tick(1199);assert.equal(sockets.length,0);
  await x.tick(1);
  const rescue=sockets[0];
  assert.equal(rescue.url,'wss://reader.test/radar/push-test/api/rule-recheck');
  assert.equal(rescue.sent,undefined);
  rescue.open();
  assert.deepEqual(rescue.sent,{channel:'feed',token:'account-A'});
  await x.tick(330);
  rescue.deliver(200);await x.tick(0);
  assert.equal(x.calls[1].signal.aborted,true);
  assert.equal(rescue.closed,true);
  assert.equal(x.accepted.length,2);
  assert.equal(x.loss.length,0);
  await x.tick(1469);assert.equal(x.calls.length,2);
  await x.tick(1);assert.equal(x.calls.length,3);
  x.calls[2].finish();await x.tick(0);await x.tick(2000);
  assert.equal(sockets.length,1);
  const summary=JSON.parse(document.documentElement.dataset.messageRuleTiming);
  assert.equal(summary.recovered,1);assert.equal(summary.rechecks,1);
  assert.equal(summary.failures,0);assert.equal(summary.requests,3);
  assert.doesNotMatch(JSON.stringify(summary),/account|reader|token|recheck.test|Bearer/);
});

test('an early HTTP reset uses the backup immediately and never starts two sockets',async t=>{
  const x=await setup(t,'feed','message-decisions');
  x.calls[0].fail();await x.tick(0);
  assert.equal(x.sockets.length,1);
  await x.tick(1400);assert.equal(x.sockets.length,1);
  x.sockets[0].open();x.sockets[0].deliver(200);await x.tick(0);
  assert.equal(x.state,'account-A');
  await x.tick(1600);
  x.calls[1].fail();await x.tick(0);
  x.sockets[1].onerror();await x.tick(0);
  assert.equal(x.state,'account-A');
  await x.tick(500);assert.equal(x.calls.length,3,'do not wait for the full timeout if both connections fail');
  x.calls[2].finish(401);await x.tick(0);assert.equal(x.state,null);
  assert.equal(x.sockets.length,2);
});

test('a primary denial cancels the backup, a backup denial cancels a stalled primary',async t=>{
  const x=await setup(t,'cards','card-decisions'), {sockets}=x;
  x.calls[0].finish();await x.tick(0);await x.tick(3000);await x.tick(1200);
  sockets[0].open();
  assert.equal(sockets[0].sent.channel,'cards');
  const late=sockets[0].onmessage;
  x.calls[1].finish(403);
  await x.tick(0);assert.equal(x.state,null);
  assert.equal(sockets[0].closed,true);
  late({data:JSON.stringify({status:200,data:{ok:true}})});await x.tick(0);
  assert.equal(x.state,null);
  await x.tick(3000);await x.tick(1200);sockets[1].open();sockets[1].deliver(401);
  await x.tick(0);
  assert.ok(x.calls[2].signal.aborted);
  assert.deepEqual(x.loss,[[403,false],[401,false]]);
  assert.equal(x.accepted.length,1);
});

test('a delayed socket cannot send an old token or publish an old account after a profile or rule change',async t=>{
  const x=await setup(t,'feed','message-decisions'), {sockets}=x;
  await x.tick(1200);
  const open=sockets[0].onopen;
  x.profile('account-B');x.rules.wake();await x.tick(0);
  open();assert.equal(sockets[0].sent,undefined);assert.ok(sockets[0].closed);
  await x.tick(1200);
  sockets[1].open();assert.equal(sockets[1].sent.token,'account-B');
  const late=sockets[1].onmessage;
  document.dispatchEvent(new Event('radar-rules-saved'));
  await x.tick(0);late({data:JSON.stringify({status:200,data:{ok:true}})});
  await x.tick(0);assert.equal(x.state,null);assert.equal(x.accepted.length,0);
  x.calls.at(-1).finish();await x.tick(0);
  assert.equal(x.state,'account-B');
  assert.equal(x.accepted.length,1);
});

test('blocked or broken fallback neither prolongs proof nor masks a working primary',async t=>{
  const x=await setup(t,'cards','card-decisions'), {sockets}=x;
  x.calls[0].finish();await x.tick(0);await x.tick(3000);await x.tick(1200);
  sockets[0].open();sockets[0].onmessage({data:'broken'});sockets[0].deliver(503);
  x.calls[1].finish();await x.tick(0);
  assert.equal(x.accepted.length,2);assert.equal(x.loss.length,0);
  window.WebSocket=class { constructor(){throw Error('blocked');} };
  await x.tick(1800);await x.tick(4500);await x.tick(500);await x.tick(3199);
  assert.equal(x.state,'account-A');
  await x.tick(1);
  assert.equal(x.state,null);assert.deepEqual(x.loss.at(-1),['expired',true]);
});

test('a bad response on the alternate path cannot authorize and hidden pages send no token',async t=>{
  const x=await setup(t,'feed','message-decisions'), {sockets}=x;
  await x.tick(1200);sockets[0].open();sockets[0].deliver(200,{ok:false});await x.tick(0);
  assert.deepEqual(x.loss,[['invalid',false]]);
  await x.tick(3000);document.hidden=true;
  await x.tick(1200);assert.equal(sockets.length,1);
  document.hidden=false;await x.tick(5800);
  window.dispatchEvent(new Event('online'));await x.tick(0);assert.equal(x.calls.length,3);
  x.calls.at(-1).finish();await x.tick(0);assert.equal(x.state,'account-A');
});
