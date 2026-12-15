/* The BOT and desktop share server-side card decisions, including OI/history. */
import {openCardManager} from './card-manager.js?v=20261028-feed1';
import {paintCardOI} from './card-oi.js?v=20261028-2';
import {botProfileToken as token} from './bot-filters.js';
import {createPolicyRefresh,DECISION_TTL,snapshotLabel} from './policy-refresh.js';

// Keep the grid/list article and stable metric nodes mounted. Controls close
// over the exact quote (copy payload, window and links), so always install
// their new handlers even when their labels happen to be identical.
function updateCard(previous,next){
  function reconcile(old,node){
    if(old.nodeName!==node.nodeName||node.nodeName==='FOOTER'||node.nodeName==='BUTTON'){
      old.replaceWith(node);return;
    }
    if(node.nodeType===3){if(old.data!==node.data)old.data=node.data;return;}
    if(node.nodeType!==1)return;
    for(const name of old.getAttributeNames())if(!node.hasAttribute(name))old.removeAttribute(name);
    for(const {name,value} of node.attributes)if(old.getAttribute(name)!==value)old.setAttribute(name,value);
    const children=[...node.childNodes];
    for(const [i,child] of children.entries()){
      if(old.childNodes[i])reconcile(old.childNodes[i],child);
      else old.append(child);
    }
    while(old.childNodes.length>children.length)old.lastChild.remove();
  }
  reconcile(previous.card,next.card);
  next.card=previous.card;
  next.age=next.card.querySelector('.bp-age');
}
export class CardPolicyState {
  constructor(){this.reset('');}
  reset(token){this.token=token;this.error='';this.denied();}
  accept(data,now){
    if(!data||!Number.isInteger(data.revision)||typeof data.cardsEnabled!=='boolean'||!data.decisions||typeof data.decisions!=='object'||Array.isArray(data.decisions)||Object.values(data.decisions).some(v=>!['hide','allow'].includes(v)))throw Error('规则响应无效');
    this.data=data;this.receivedAt=now;this.error='';this.access='profile';this.retained=null;
  }
  denied(){this.data=null;this.receivedAt=0;this.access='unknown';this.retained=null;}
  retrying(rows){
    // Normal decisions are keyed by pair. During a retry limit a prior
    // allow to the same occurrence as well, not a new span of that pair.
    this.retained??=new Map(rows.map(({data})=>[data.id,data.pair||data.id]));
  }
  canManage(now){return !!this.token&&this.access==='profile'&&!!this.data&&now-this.receivedAt<DECISION_TTL;}
  outcome(card,now){
    if(!this.token)return 'public';
    if(!this.data||now-this.receivedAt>=DECISION_TTL)return 'pending';
    if(!this.data.cardsEnabled)return 'hide';
    const key=card.pair||card.id,decision=this.data.decisions[key];
    if(decision==='allow'&&this.retained&&this.retained.get(card.id)!==key)return 'pending';
    return decision||'pending';
  }
  visible(card,now){return ['public','allow'].includes(this.outcome(card,now));}
  emptyMessage(cards,now){
    if(!this.token||cards.some(c=>this.visible(c,now)))return '';
    if(!this.data||now-this.receivedAt>=DECISION_TTL||cards.some(c=>this.outcome(c,now)==='pending'))return '等待卡片规则校验后显示';
    if(!this.data.cardsEnabled)return '行情卡片接收已关闭，可在“卡片规则”恢复';
    return cards.length?'当前卡片均已被规则屏蔽':'';
  }
}

export function createCardPolicy(toolbar,render,{renderCard,preserveViewport=(_board,commit)=>commit()}={}){
  const readerCss=document.createElement('link');
  readerCss.rel='stylesheet';readerCss.href='/radar/robot-push/bot-reader.css';
  document.head.append(readerCss);
  const css=document.createElement('link');css.rel='stylesheet';css.href='/radar/robot-push/card-policy.css?v=20261206-blocked';document.head.append(css);
  const state=new CardPolicyState(),status=document.createElement('span'),group=document.createElement('div'),link=document.createElement('a');
  group.className='bp-policy';status.className='bp-policy-status';status.setAttribute('role','status');
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  const settings=standalone?'/radar/push-test/settings/':'/radar/robot-push/settings/';
  link.textContent='卡片规则';link.href=settings+'?channel=cards';link.className='bp-policy-link';
  const blockedButton=document.createElement('button');blockedButton.type='button';blockedButton.className='bp-blocked-button';blockedButton.textContent='已屏蔽 0 张';blockedButton.hidden=true;blockedButton.setAttribute('aria-haspopup','dialog');
  link.target='_blank';link.rel='noopener';group.append(status,blockedButton,link);toolbar.append(group);
  let latestRows=[],preview=null,waiting=false,canRetain=false,showing=false;
  function clearSnapshot(){
    if(!showing)return;
    showing=false;
    delete status.dataset.expired;
    group.style.removeProperty('--snapshot-width');
    delete group.dataset.expired;
    status.removeAttribute('title');
    for(const card of document.querySelectorAll('.bp-board > [data-expired-snapshot]')){
      delete card.dataset.expiredSnapshot;
    }
  }
  // Leave existing, already-rendered nodes (and the actions bound to those
  // exact values) in place. Never render a newer quote under expired rules.
  function showSnapshot(zoneChanged=false){
    syncIdentity();
    if(zoneChanged)canRetain=false;
    const at=canRetain?rules.snapshotAt():null;
    if(at===null){
      if(showing)document.querySelector('dialog.bp-dialog[open]')?.close();
      clearSnapshot();return false;
    }
    if(showing)return true;
    const cards=document.querySelectorAll('.bp-board > .bp-card');
    if(!cards.length){canRetain=false;return false;}
    showing=true;
    const label=snapshotLabel(at);
    group.style.setProperty('--snapshot-width',group.getBoundingClientRect().width+'px');
    group.dataset.expired='true';
    status.textContent=label;status.dataset.expired='true';
    status.title='快照时间为 UTC+8，正在重新校验。操作使用快照中的数据。';
    const count=toolbar.querySelector('.bp-count');
    if(count){
      count.textContent='— ACTIVE';count.dataset.connected='false';
      count.title=label;count.setAttribute('aria-label',label);
    }
    blockedButton.disabled=true;blockedButton.textContent='已屏蔽 — 张';
    if(preview)preview.dialog.close();
    blockedButton.title='等待本方案规则校验后查看';
    for(const card of cards){
      card.dataset.expiredSnapshot=label;
      card.classList.add('bp-expired');card.dataset.state='expired';
      const age=card.querySelector('.bp-age');
      if(age)age.textContent='已过期';
    }
    return true;
  }
  const rules=createPolicyRefresh({
    channel:'cards',token,endpoint:auth=>auth?'card-decisions':'card-oi',
    reset(auth){
      canRetain=false;clearSnapshot();
      waiting=false;
      state.reset(auth);
      latestRows=[];
      if(preview){preview.list.replaceChildren();preview.dialog.close();}
      document.querySelector('dialog.bp-dialog[open]')?.close();
    },
    accept(data,now,auth){
      state.accept(auth?data:{revision:0,cardsEnabled:true,decisions:{},oi:data.oi},now);
      clearSnapshot();
      waiting=false;
    },
    retrying(){if(state.token)state.retrying(latestRows);},
    unavailable(status,transient){
      if(!transient){canRetain=false;clearSnapshot();}
      waiting=transient&&!!state.token;
      state.error=status===401?'连接已失效，请重新连接推送码':status===403?'当前推送码无权读取此方案，请重新连接':'规则同步失败，正在重试';
      state.denied();
      if(preview){preview.list.replaceChildren();preview.nodes.clear();}
      if(!transient||!canRetain||rules.snapshotAt()===null)document.querySelector('dialog.bp-dialog[open]')?.close();
    },
    publish:()=>render()
  });
  function syncIdentity(){rules.sync();}
  function updatePreview(now){
    if(!preview)return;
    if(!state.canManage(now)){preview.list.replaceChildren();preview.nodes.clear();preview.message.textContent='规则尚未确认，请关闭后重试。';return;}
    const hidden=latestRows.filter(c=>state.outcome(c.data,now)==='hide');
    preview.title.textContent=`已屏蔽卡片 · ${hidden.length} 张`;
    preview.message.textContent=hidden.length?'仅查看，不改变屏蔽规则。数据为最近快照，非当前可执行报价；失效卡片按原期限移除。':'当前没有被屏蔽的卡片。';
    preserveViewport(preview.list,()=>{
      const keep=new Set();
      for(const c of hidden){
        const id=c.data.id;keep.add(id);
        const reason=state.data.cardsEnabled?'已被本方案规则屏蔽':'本方案行情卡片接收已关闭';
        const stamp=JSON.stringify([c.data,c.expiredAt,reason]);let saved=preview.nodes.get(id);
        if(!saved||saved.stamp!==stamp&&now-preview.valuesAt>=10000){
          const node=renderCard(c),note=document.createElement('p');note.className='bp-blocked-reason';note.textContent=reason;
          node.card.prepend(note);node.card.dataset.pair=c.data.pair||'';decorate(node.card,c.data);
          const action=saved?.card.contains(document.activeElement)?document.activeElement.dataset.action:null;
          if(saved)saved.card.replaceWith(node.card);else preview.list.append(node.card);
          saved={...node,stamp};preview.nodes.set(id,saved);
          if(action)node.card.querySelector(`[data-action="${action}"]`)?.focus({preventScroll:true});
        }
        saved.card.querySelector('.bp-blocked-reason').textContent=reason;
        saved.age.textContent=c.missingAt!=null?'已屏蔽 · 已失效':now>=c.expiredAt?'已屏蔽 · 待确认':'已屏蔽';saved.card.classList.toggle('bp-expired',now>=c.expiredAt);
      }
      for(const [id,node]of preview.nodes)if(!keep.has(id)){node.card.remove();preview.nodes.delete(id);}
    });
    if(now-preview.valuesAt>=10000)preview.valuesAt=now;
  }
  blockedButton.onclick=()=>{
    syncIdentity();if(preview||!renderCard||!state.canManage(Date.now()))return;
    const dialog=document.createElement('dialog'),header=document.createElement('header'),title=document.createElement('h2'),close=document.createElement('button'),message=document.createElement('p'),list=document.createElement('section');
    dialog.className='bp-blocked-dialog';dialog.setAttribute('aria-label','已屏蔽卡片');close.type='button';close.textContent='关闭';close.setAttribute('aria-label','关闭已屏蔽卡片');message.className='bp-blocked-help';list.className='bp-blocked-list';list.setAttribute('aria-label','已屏蔽卡片列表');
    header.append(title,close);dialog.append(header,message,list);document.body.append(dialog);
    preview={dialog,title,message,list,nodes:new Map(),valuesAt:-Infinity};close.onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{preview=null;dialog.remove();if(!blockedButton.hidden)blockedButton.focus({preventScroll:true});});
    updatePreview(Date.now());dialog.showModal();close.focus({preventScroll:true});
  };
  function summary(rows){
    syncIdentity();const now=Date.now(),blocked=rows.filter(c=>state.outcome(c.data,now)==='hide').length,pending=rows.filter(c=>state.outcome(c.data,now)==='pending').length;
    canRetain=state.canManage(now)&&!!document.querySelector('.bp-board > .bp-card');
    const byId=new Map(rows.flatMap(c=>[[c.data.id,c.data],[c.data.pair||c.data.id,c.data]]));
    for(const card of document.querySelectorAll('.bp-card')){const data=byId.get(card.dataset.pair||card.dataset.id);if(data)paintCardOI(card,data,state,now);}
    const unknown=!!state.token&&!state.canManage(now);
    const count=toolbar.querySelector('.bp-count');
    if(count&&unknown)count.textContent='— ACTIVE';
    latestRows=rows;blockedButton.hidden=!state.token||!renderCard;blockedButton.disabled=!state.canManage(now);blockedButton.textContent=`已屏蔽 ${unknown?'—':blocked} 张`;blockedButton.title=blockedButton.disabled?'等待本方案规则校验后查看':'查看被本方案屏蔽的卡片';updatePreview(now);
    for(const b of document.querySelectorAll('.bp-manage-rules')){b.disabled=!state.canManage(now);b.title=b.disabled?'连接自己的推送码并读取规则后可管理本方案':b.getAttribute('aria-label');}
    status.textContent=!state.token?'公共浏览 · 连接自己的推送码后应用本方案规则':!state.data||now-state.receivedAt>=10000?(state.error||'正在同步本方案卡片规则…')+' · 暂停展示':!state.data.cardsEnabled?'本方案行情卡片已暂停':`本方案规则已接入${pending?' · 待校验 '+pending+' 张':''}${state.error?' · 同步重试中':''}`;
    const empty=document.querySelector('.bp-empty');
    // A genuine empty market keeps the original source/connection message.
    const message=state.emptyMessage(rows.map(c=>c.data),now);
    if(empty&&message){empty.hidden=false;empty.textContent=message;}
  }
  function decorate(card,data){
    paintCardOI(card,data,state,Date.now());
    if(card.querySelector('[data-action="manage-rules"]'))return;
    const coin=String(data.asset||'').split(':').at(-1).toUpperCase(),footer=card.querySelector('.bp-card-foot');if(!footer)return;
    const b=document.createElement('button');b.type='button';b.textContent='管理';b.title='管理 '+coin+' 的三端规则';b.setAttribute('aria-label',b.title);b.dataset.action='manage-rules';b.className='bp-manage-rules';b.onclick=()=>openCardManager(coin);footer.insertBefore(b,footer.querySelector('.bp-radar'));
  }
  return {
    visible:data=>{syncIdentity();return state.visible(data,Date.now());},decorate,summary,updateCard,showSnapshot,
    waiting:()=>{syncIdentity();return waiting||!!state.token&&!!state.data&&!state.canManage(Date.now());}
  };
}
