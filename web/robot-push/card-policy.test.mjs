import test from 'node:test';
import assert from 'node:assert/strict';
import {CardPolicyState} from './card-policy.js';
const card={id:'span-2',pair:'PTB:BN>GT'},data={revision:2,cardsEnabled:true,decisions:{'PTB:BN>GT':'hide','IRYS:GT>AS':'allow'}};
test('a transport retry keeps the proven occurrence but does not admit a new span for the same pair',()=>{
  const state=new CardPolicyState(),a={id:'old',pair:'IRYS:GT>AS'},b={...a,id:'new'};
  state.reset('test');state.accept(data,100);
  state.retrying([{data:a}]);
  state.retrying([{data:a},{data:b}]);
  assert.equal(state.outcome(a,110),'allow');
  assert.equal(state.outcome(b,110),'pending');
  assert.equal(state.outcome(card,110),'hide');
  state.accept(data,120);
  assert.equal(state.outcome(b,121),'allow');
});
test('guest is explicit public mode; connected profile waits for first check',()=>{const p=new CardPolicyState();assert.equal(p.outcome(card,1),'public');p.reset('profile-one');assert.equal(p.visible(card,1),false);});
test('shared pair identity blocks new spans, unknown cards wait, allowed cards show',()=>{const p=new CardPolicyState();p.reset('profile-one');p.accept(data,100);assert.equal(p.visible(card,101),false);assert.equal(p.visible({pair:'IRYS:GT>AS'},101),true);assert.equal(p.outcome({id:'unseen'},101),'pending');});
test('unblock reappears without reloading; disabling reception hides all',()=>{const p=new CardPolicyState();p.reset('profile-one');p.accept(data,100);p.accept({...data,revision:3,decisions:{[card.pair]:'allow'}},200);assert.equal(p.visible(card,201),true);p.accept({...data,cardsEnabled:false},300);assert.equal(p.visible({pair:'IRYS:GT>AS'},301),false);});
test('expired decisions and scheme changes never reuse allowed cards',()=>{const p=new CardPolicyState();p.reset('profile-one');p.accept(data,100);assert.equal(p.visible({pair:'IRYS:GT>AS'},10099),true);assert.equal(p.visible({pair:'IRYS:GT>AS'},10100),false);p.reset('other');assert.equal(p.data,null);assert.equal(p.visible(card,200),false);});
test('reject malformed response and unsupported mute action for cards',()=>{const p=new CardPolicyState();for(const d of [null,{}, {...data,decisions:[]},{...data,decisions:{[card.pair]:'mute'}}])assert.throws(()=>p.accept(d,100));});
test('empty source is not misreported as blocked; waiting and reception-off are distinct',()=>{const p=new CardPolicyState();p.reset('profile-one');assert.match(p.emptyMessage([],100),/校验/);p.accept(data,100);assert.equal(p.emptyMessage([],101),'');assert.match(p.emptyMessage([card],101),/均已被规则屏蔽/);assert.equal(p.emptyMessage([card,{pair:'IRYS:GT>AS'}],101),'');p.accept({...data,cardsEnabled:false},100);assert.match(p.emptyMessage([],101),/接收已关闭/);assert.match(p.emptyMessage([],10100),/校验/);});

test('each valid code can manage its own cards; 403 never switches a bound code to public mode',()=>{const p=new CardPolicyState();p.reset('phone');assert.equal(p.canManage(100),false);p.accept(data,100);assert.equal(p.canManage(101),true);assert.equal(p.outcome(card,101),'hide');p.denied(403);assert.equal(p.canManage(102),false);assert.equal(p.outcome(card,102),'pending');assert.match(p.emptyMessage([card],102),/校验/);});
test('unbound is public but no management; identity change, invalid response and expiration pause edits',()=>{const p=new CardPolicyState();assert.equal(p.outcome(card,1),'public');assert.equal(p.canManage(1),false);p.reset('first');p.accept(data,100);assert.equal(p.canManage(101),true);p.reset('second');assert.equal(p.outcome(card,102),'pending');assert.equal(p.canManage(102),false);p.accept({...data,decisions:{[card.pair]:'allow'}},200);assert.equal(p.visible(card,201),true);p.denied(401);assert.equal(p.visible(card,202),false);p.accept(data,300);assert.equal(p.canManage(10300),false);p.reset('');assert.equal(p.visible(card,10301),true);assert.equal(p.canManage(10301),false);});
