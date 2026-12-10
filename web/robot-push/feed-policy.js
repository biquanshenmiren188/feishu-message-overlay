import {FeedStore} from './feed-color.js?v=20261028-feed1';
import {isSSZone,isStockZone,ordinarySoundRanks,PinSoundTracker,stockGroupMatches,validGroupId,zoneMessage} from './feed-zone.js';
import {filterBotMessage,filterActive,matchesSignal} from './feed-filters.js';
import {getBotFilters,botFiltersReady,botProfileToken} from './bot-filters.js';

export const DECISION_TTL=10000;
export function fingerprintText(message){
  const fields=['id','title','body','sentAt'].map(key=>message?.[key]);
  return fields.every(value=>typeof value==='string')?JSON.stringify(fields):null;
}
export async function fingerprintMessage(message){
  const text=fingerprintText(message);if(text===null)return null;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('');
}

// Keep the public source separately from its visible projection. Removing a row
// from the projection must not mark it permanently consumed by FeedStore.seen.
export class FeedPolicyState {
  constructor(){
    this.raw=new Map();this.source=new FeedStore();this.stocks=new FeedStore();
    this.stockGroupId='';this.formerStockGroups=new Set();
    this.hashes=new Map();this.observed=new Set();this.pendingSound=new Map();
    this.pinSounds=new PinSoundTracker();this.zoneSince=-Infinity;this.started=false;this.reset('');
  }
  changeZone(now){this.zoneSince=now;this.pendingSound.clear();}
  setFilters(filters,ready=true){this.filters=filters;this.filtersReady=ready;if(!isStockZone())this.pendingSound.clear();}
  sectionMessage(message){
    if(stockGroupMatches(message,this.stockGroupId))return isStockZone()?{...message,sourceZone:'us-stocks'}:null;
    return zoneMessage(message);
  }
  sectionMessages(){return isStockZone()?this.stocks.messages:this.source.messages;}
  projectMessage(message){
    const projected=this.sectionMessage(message);
    if(isStockZone())return projected;
    return this.filtersReady===false?null:filterBotMessage(projected,this.filters);
  }
  reset(token){this.token=token;this.invalidate();}
  invalidate(){this.data=null;this.receivedAt=0;this.pendingSound.clear();}
  ingest(batch,now=Date.now()){
    if(Object.hasOwn(batch,'usStockGroupId')){
      const nextGroup=validGroupId(batch.usStockGroupId)?batch.usStockGroupId:'';
      if(nextGroup!==this.stockGroupId){
        if(this.stockGroupId)this.formerStockGroups.add(this.stockGroupId);
        this.formerStockGroups.delete(nextGroup);
        this.stockGroupId=nextGroup;
      }
    }
    const candidates=new Map(this.source.messages.map(message=>[message.id,this.raw.get(message.id)]));
    for(const message of batch.messages||[])if(message&&typeof message.id==='string')candidates.set(message.id,message);
    const stocks=new Map();
    // A migrated row must leave the legacy buffer, including after a rebind or
    // a verification failure. Its old group cannot become a regular source.
    for(const [id,message] of candidates){
      if(stockGroupMatches(message,this.stockGroupId)){stocks.set(id,message);candidates.delete(id);}
      else if(!message||this.formerStockGroups.has(message.groupId))candidates.delete(id);
    }
    for(const message of Array.isArray(batch.usStockMessages)?batch.usStockMessages:[])
      if(stockGroupMatches(message,this.stockGroupId))stocks.set(message.id,message);
    let pinned=batch.pinned===undefined?(this.source.pinned&&this.raw.get(this.source.pinned.id)):batch.pinned;
    if(this.formerStockGroups.has(pinned?.groupId))pinned=null;
    const next=new FeedStore();
    next.ingest({messages:[...candidates.values()],pinned:pinned||null},now);
    this.stocks=new FeedStore();
    // The stock channel is an independent snapshot. A global pin can coexist
    // with older stock rows; suppress only the duplicate of that one message.
    stocks.delete(next.pinned?.id);
    this.stocks.ingest({messages:[...stocks.values()]},now);
    const raw=new Map();
    for(const message of next.messages)raw.set(message.id,candidates.get(message.id));
    for(const message of this.stocks.messages)raw.set(message.id,stocks.get(message.id));
    if(next.pinned)raw.set(next.pinned.id,pinned);
    for(const [id,message] of raw){
      if(!this.observed.has(id)){
        const stock=stockGroupMatches(message,this.stockGroupId);
        const changesByZone=stock?null:this.pinSounds.observe(message,this.filters);
        if(this.started&&stock===isStockZone()&&(stock||this.filtersReady!==false)&&Date.parse(message.sentAt)>=this.zoneSince){
          const changed=changesByZone?.get(isSSZone());
          if(!changesByZone||changed)this.pendingSound.set(id,changed);
        }
      }
      this.observed.add(id);
      if(this.hashes.get(id)?.text!==fingerprintText(message))this.hashes.delete(id);
    }
    if(this.observed.size>100)this.observed=new Set(raw.keys());
    for(const id of this.hashes.keys())if(!raw.has(id))this.hashes.delete(id);
    for(const id of this.pendingSound.keys())if(!raw.has(id))this.pendingSound.delete(id);
    this.started=true;this.raw=raw;this.source=next;
  }
  recordHash(id,text,hash){if(hash&&this.raw.has(id)&&fingerprintText(this.raw.get(id))===text)this.hashes.set(id,{text,hash});}
  accept(data,now){
    if(!data||!Number.isInteger(data.revision)||typeof data.desktopEnabled!=='boolean'||!data.decisions||typeof data.decisions!=='object'||Array.isArray(data.decisions)||Object.values(data.decisions).some(value=>!value||!['allow','mute','hide'].includes(value.action)||!/^([a-f0-9]{64})$/.test(value.fingerprint)))throw Error('消息规则响应无效');
    this.data=data;this.receivedAt=now;
  }
  outcome(message,now){
    if(!this.token)return 'public';
    if(!this.data||now-this.receivedAt>=DECISION_TTL)return 'pending';
    if(!this.data.desktopEnabled)return 'hide';
    const decision=this.data.decisions[message.id],hash=this.hashes.get(message.id)?.hash;
    return decision&&hash===decision.fingerprint?decision.action:'pending';
  }
  project(now){
    const visible=message=>['public','allow','mute'].includes(this.outcome(message,now));
    return {messages:this.sectionMessages().filter(visible).map(message=>this.projectMessage(message)).filter(Boolean),pinned:this.source.pinned&&visible(this.source.pinned)?this.projectMessage(this.source.pinned):null};
  }
  blockedSnapshot(now){
    const ready=!!this.token&&!!this.data&&now-this.receivedAt<DECISION_TTL;
    const blocked=ready?[...this.sectionMessages(),...(this.source.pinned?[this.source.pinned]:[])].filter(message=>this.outcome(message,now)==='hide').map(message=>this.sectionMessage(message)).filter(Boolean).map(({id,title,body,sentAt})=>({id,title,body,sentAt})):[];
    return {bound:!!this.token,ready,blocked,...(this.stockGroupId?{usStockGroupId:this.stockGroupId}:{})};
  }
  takeAudible(now){
    const audible=[];
    for(const message of [...this.sectionMessages(),...(this.source.pinned?[this.source.pinned]:[])]){
      if(!this.pendingSound.has(message.id))continue;
      const action=this.outcome(message,now);if(action==='pending')continue;
      const changed=this.pendingSound.get(message.id);
      this.pendingSound.delete(message.id);
      if(!['public','allow'].includes(action))continue;
      const projected=this.projectMessage(message);
      if(!projected)continue;
      let ranks=[];
      if(!isStockZone())ranks=changed?[...new Set(changed.filter(row=>matchesSignal(row,this.filters)).map(row=>row.rank))]:ordinarySoundRanks(projected);
      if(!changed||ranks.length)audible.push({...projected,soundRanks:ranks});
    }
    return audible;
  }
  emptyMessage(now){
    let waiting=isSSZone()?'等待新的 SS 现货消息':'等待新的机器人消息';
    if(isStockZone())waiting=this.stockGroupId?'等待新的美股消息':'等待飞书确认美股机会推送群';
    if(!isStockZone()&&this.filtersReady===false)return '正在读取当前推送码的筛选设置';
    const empty=!isStockZone()&&filterActive(this.filters)?'暂无符合筛选条件的消息':waiting;
    if(!this.token)return empty;
    if(!this.data||now-this.receivedAt>=DECISION_TTL)return '等待本方案消息规则校验后显示';
    if(!this.data.desktopEnabled)return '本方案电脑推送已关闭，可在消息设置恢复';
    const messages=[...this.sectionMessages(),...(this.source.pinned?[this.source.pinned]:[])].filter(message=>this.projectMessage(message));
    if(messages.some(message=>this.outcome(message,now)==='pending'))return '等待本方案消息规则校验后显示';
    return messages.length?'当前消息均已被本方案规则屏蔽':empty;
  }
}

export function createFeedPolicy(onChange,{publicOnly=false}={}){
  const state=new FeedPolicyState();let identity='',epoch=0,request=null,expiration=null,lastFetch=0,lastProjection='';
  state.setFilters(getBotFilters(),botFiltersReady());
  const token=()=>publicOnly?'':botProfileToken();
  function publish(zoneChanged=false){
    const now=Date.now(),projection=state.project(now),text=JSON.stringify(projection),audible=state.takeAudible(now);
    if(zoneChanged||text!==lastProjection||audible.length){lastProjection=text;onChange(projection,{audible,emptyMessage:state.emptyMessage(now),zoneChanged});}
    else onChange(null,{audible:[],emptyMessage:state.emptyMessage(now)});
    document.dispatchEvent(new CustomEvent('radar-feed-policy-snapshot',{detail:state.blockedSnapshot(now)}));
  }
  function syncIdentity(){
    const next=token();if(next!==identity){identity=next;epoch++;request?.controller.abort();request=null;clearTimeout(expiration);state.reset(next);state.setFilters(getBotFilters(),botFiltersReady());publish();}
    return next;
  }
  function invalidate(){epoch++;request?.controller.abort();request=null;clearTimeout(expiration);state.invalidate();publish();}
  async function refresh(){
    const auth=syncIdentity();if(!auth||request||document.hidden)return;
    const own={auth,epoch,controller:new AbortController()};request=own;lastFetch=Date.now();
    const timeout=setTimeout(()=>own.controller.abort(),7000);
    try{
      const response=await fetch('/radar/push-test/api/message-decisions',{headers:{Authorization:'Bearer '+auth},cache:'no-store',redirect:'error',signal:own.controller.signal});
      if(request!==own||auth!==token()||epoch!==own.epoch)return;
      if(!response.ok)throw Error('消息规则同步失败');
      const data=await response.json();if(request!==own||auth!==token()||epoch!==own.epoch)return;
      state.accept(data,Date.now());clearTimeout(expiration);
      expiration=setTimeout(()=>{if(epoch===own.epoch){state.invalidate();publish();void refresh();}},DECISION_TTL);
    }catch{if(request===own&&auth===token()&&epoch===own.epoch){state.invalidate();clearTimeout(expiration);}}
    finally{clearTimeout(timeout);if(request===own){request=null;syncIdentity();publish();}}
  }
  async function receive(batch){
    syncIdentity();state.ingest(batch);publish();
    const missing=[...state.raw].filter(([id])=>!state.hashes.has(id));
    await Promise.all(missing.map(async([id,message])=>{const text=fingerprintText(message);try{state.recordHash(id,text,await fingerprintMessage(message));}catch{/* Bound rows remain pending without proof. */}}));
    syncIdentity();publish();if(Date.now()-lastFetch>=1000)void refresh();
  }
  const wake=()=>{syncIdentity();publish();void refresh();};
  window.addEventListener('radar-bot-filters-changed',()=>{
    state.setFilters(getBotFilters(),botFiltersReady());
    if(isStockZone())return;
    state.changeZone(Date.now());
    syncIdentity();publish(true);
  });
  window.addEventListener('radar-bot-zone-change',()=>{
    // A pending decision belongs to an earlier view, even when it arrives
    // after the user switches back. Existing messages are always quiet.
    state.changeZone(Date.now());
    syncIdentity();publish(true);
  });
  window.addEventListener('storage',event=>{if(!event.key||['radar-settings-token','radar-test-token','radar-settings-signed-out','radar-rules-revision'].includes(event.key)){if(event.key==='radar-rules-revision')invalidate();wake();}});
  document.addEventListener('radar-profile-changing',()=>{invalidate();syncIdentity();queueMicrotask(wake);});
  document.addEventListener('radar-rules-saved',()=>{invalidate();wake();});
  document.addEventListener('radar-feed-policy-request',()=>{syncIdentity();document.dispatchEvent(new CustomEvent('radar-feed-policy-snapshot',{detail:state.blockedSnapshot(Date.now())}));});
  window.addEventListener('focus',wake);document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake();});
  syncIdentity();setTimeout(refresh,0);setInterval(()=>{syncIdentity();publish();if(Date.now()-lastFetch>=3000)void refresh();},1000);
  return {receive};
}
