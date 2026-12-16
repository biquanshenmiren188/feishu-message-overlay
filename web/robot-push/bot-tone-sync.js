import {botDeviceKey, botProfileToken} from './bot-filters.js';

const endpoint = '/radar/push-test/api/bot-tones';
const validKey = /^(?:R(?:0|[1-9][0-9]{0,31})\+?|band4|band6|band10)$/;
const same = (a,b) => a?.volume===b?.volume && Object.keys(a.picks).length===Object.keys(b.picks).length &&
  Object.entries(a.picks).every(([key,value])=>value===b.picks[key]);

// The server is the only authority for adoption. Browser storage holds a
// per-identity pre-adoption draft and local clip overrides, never a credential.
export function createBotToneSync({legacy,builtin,clip,onChange}) {
  let scope;
  function valid(value,local=false) {
    return value && Number.isInteger(value.volume) && value.volume>=0 && value.volume<=100 &&
      value.picks && typeof value.picks==='object' && !Array.isArray(value.picks) &&
      Object.keys(value.picks).length<=64 && Object.entries(value.picks).every(([key,id])=>
        validKey.test(key) && typeof id==='string' && (builtin(id) || (local && clip(id))));
  }
  function overrides(picks) {
    return Object.fromEntries(Object.entries(picks).filter(([key,id])=>validKey.test(key)&&clip(id)));
  }
  function portable(own) {
    const picks={};
    for (const [key,id] of Object.entries(own.value.picks)) {
      const tone=builtin(id)?id:own.shared?.picks[key];
      if (builtin(tone)) picks[key]=tone;
    }
    return {volume:own.value.volume,picks};
  }
  function store(own) {
    if (!own.key) return false;
    // A slow read after switching back must not play a different code's
    // settings, nor temporarily reset a previously muted volume to 100%.
    const item=own.revision>0 ? {overrides:overrides(own.value.picks),
      revision:own.revision,shared:own.shared,...(own.dirty?{pending:portable(own)}:{})} : {draft:own.value};
    try {
      localStorage.setItem(own.key,JSON.stringify(item));
      return true;
    } catch { return false; }
  }
  function cache(own) {
    try {return JSON.parse(localStorage.getItem(own.key))||{};} catch {return {};}
  }
  function live(own) {return own===scope && own.auth===botProfileToken();}
  function notify(own,action='state') {
    if (live(own)) onChange(action);
  }
  function current() {
    const auth=botProfileToken();
    if (scope?.auth===auth) return scope;
    const old=scope;
    if (old) {
      clearTimeout(old.timer);
      old.read?.abort();
      // Any in-flight save keeps its own immutable credential and revision.
      if (old.dirty && !old.saving && old.revision>0) void send(old);
    }
    const own=scope={auth,revision:null,ready:!auth,value:legacy(),suffix:'',serial:0,warning:''};
    queueMicrotask(async ()=>{
      if (!live(own)) return;
      notify(own,'identity');
      if (!auth) return;
      try {own.key='radar-bot-device-tones-v1-'+await botDeviceKey(auth);} catch {}
      if (!live(own)) return;
      const saved=cache(own);
      if (valid(saved.draft,true)) own.value=saved.draft;
      own.overrides=overrides(saved.overrides||saved.draft?.picks||{});
      if (Number.isSafeInteger(saved.revision) && saved.revision>0 && valid(saved.shared)) {
        own.revision=saved.revision;
        own.shared=saved.shared;
        const last=valid(saved.pending)?saved.pending:saved.shared;
        own.dirty=!same(last,saved.shared);
        own.value={volume:last.volume,picks:{...last.picks,...own.overrides}};
        own.checking=true;
      }
      own.ready=true;
      notify(own,'draft');
      void refresh();
    });
    return own;
  }
  async function request(own,body=null) {
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    if (!body) own.read=controller;
    try {
      const response=await fetch(endpoint,{
        method:body?'POST':'GET', cache:'no-store',redirect:'error',
        headers:{Authorization:'Bearer '+own.auth,...(body?{'Content-Type':'application/json'}:{})},
        ...(body?{body:JSON.stringify(body),keepalive:true}:{}),signal:controller.signal
      });
      if (!response.ok) throw Error('request');
      const data=await response.json();
      if (data?.protocol!==1 || !Number.isSafeInteger(data.revision) || data.revision<0 ||
          !(data.revision===0?data.tones===null:valid(data.tones))) throw Error('response');
      return data;
    } finally {
      clearTimeout(timeout);
      if (!body && own.read===controller) own.read=null;
    }
  }
  function receive(own,data,action) {
    if (data.revision<own.revision) {
      own.warning='云端版本较旧，保留上次已同步的设置。';
      notify(own);
      return;
    }
    own.checking=false;
    if (/^\d{4}$/.test(data.codeSuffix)) own.suffix=data.codeSuffix;
    if (own.revision===data.revision && !data.conflict && (!data.tones||same(data.tones,own.shared))) {notify(own);return;}
    own.revision=data.revision;
    own.shared=data.tones;
    if (data.tones) {
      own.value={volume:data.tones.volume,picks:{...data.tones.picks,...overrides(own.overrides)}};
      store(own);
    }
    if (data.conflict) own.warning='其他设备已更新，已载入最新设置，请重新选择。';
    notify(own,data.conflict?'conflict':action);
  }
  async function refresh() {
    const own=current();
    if (!own.auth || !own.ready || own.saving || own.read) return;
    if (own.dirty) {clearTimeout(own.timer);await send(own);return;}
    const serial=own.serial;
    try {
      const data=await request(own);
      if (!live(own)||own.saving||own.dirty||serial!==own.serial) return;
      own.warning='';
      receive(own,data,'remote');
    } catch {
      if (!live(own)||own.saving||own.dirty||serial!==own.serial) return;
      own.warning='暂时无法读取，保留本机铃声。';
      notify(own);
    }
  }
  async function send(own,adopt=false) {
    if (!own.auth || own.saving || (adopt?own.revision!==0:!own.revision||!own.dirty)) return;
    const tones=portable(own);
    if (!valid(tones)) {own.warning='最多同步 64 项有效的分级铃声。';notify(own);return;}
    const body={revision:own.revision,tones,...(adopt?{adopt:true}:{})};
    own.read?.abort();
    own.saving=true;
    own.warning='';
    const serial=++own.serial;
    notify(own);
    let again=false;
    try {
      const data=await request(own,body);
      if (!data.revision || data.revision<body.revision || !data.conflict&&!same(data.tones,tones)) throw Error('receipt');
      own.dirty=false;
      if (!live(own)) {
        // A previous code may finish after a switch. Invalidate a pending
        // draft only if no other tab or newer edit has replaced that draft.
        const saved=cache(own);
        if (saved.revision===body.revision && valid(saved.pending) && same(saved.pending,body.tones)) {
          own.revision=data.revision;own.shared=data.tones;store(own);
        }
        return;
      }
      if (own.serial!==serial && !data.conflict) {
        // Retain a second edit made while the first POST was in flight.
        own.revision=data.revision;
        own.shared=data.tones;
        own.dirty=again=!same(portable(own),data.tones);
        store(own);
      } else {
        receive(own,data,'saved');
      }
    } catch {
      own.warning=adopt?'未确认启用，请重新读取后再试。':'修改尚未同步，联网后自动重试。';
    } finally {
      own.saving=false;
      notify(own);
      if (again) void send(own);
    }
  }
  function edit(value) {
    const own=current();
    if (!own.auth || !own.ready || !valid(value,true)) return false;
    own.value=value;
    own.overrides=overrides(value.picks);
    own.serial++;
    if (own.revision>0) {
      own.warning='';
      own.dirty=own.saving||!same(portable(own),own.shared);
      clearTimeout(own.timer);
      if (own.dirty && !own.saving) own.timer=setTimeout(()=>void send(own),220);
    }
    const ok=store(own);
    if (!ok) own.warning='本机未能保存，刷新后可能丢失本地修改。';
    notify(own);
    return ok;
  }
  function state() {
    const own=current();
    const code=own.suffix?'尾号 '+own.suffix:'当前推送码';
    const label=!own.auth?'未绑定推送码，铃声仅在此浏览器生效。':
      own.warning?code+' · '+own.warning:
      own.saving||own.dirty?code+' · 正在同步…':
      own.revision===null||own.checking?'正在读取推送码的铃声设置…':
      own.revision===0?code+' · 确认后，同码设备将使用这里的分级铃声和音量。':
      code+' · 分级铃声和音量已同步';
    return {label,ready:own.ready,bound:!!own.auth,adopt:own.revision===0&&!own.saving&&!own.warning,
      retry:!!own.warning&&!own.saving,confirmed:own.revision>0,revision:own.revision};
  }
  function flush() {
    const own=current();
    clearTimeout(own.timer);
    if (own.dirty && !own.saving) void send(own);
  }
  document.addEventListener('radar-profile-changing',()=>{current();queueMicrotask(current);});
  document.addEventListener('radar-profile-ready',refresh);
  document.addEventListener('visibilitychange',()=>{if (document.hidden) flush();else void refresh();});
  window.addEventListener('online',refresh);
  window.addEventListener('focus',refresh);
  window.addEventListener('pageshow',refresh);
  window.addEventListener('pagehide',flush);
  window.addEventListener('storage',event=>{
    const own=current();
    if (event.key===null || event.key===own.key) {
      if (own.key && !own.dirty && !own.saving) {
        const saved=cache(own);
        own.overrides=overrides(saved.overrides||saved.draft?.picks||{});
        if (own.shared) own.value={...own.shared,picks:{...own.shared.picks,...own.overrides}};
        else if (valid(saved.draft,true)) own.value=saved.draft;
        notify(own,'draft');
      }
      void refresh();
    }
  });
  setInterval(()=>{if (!document.hidden) void refresh();},12000);
  current();
  return {
    state,edit,refresh,flush,
    adopt(){
      const own=current();
      if (live(own)&&state().adopt) {
        own.overrides=overrides(own.value.picks);
        void send(own,true);
      }
    },
    sharedPick(key){return current().shared?.picks[key];},
    value(){const own=current();return own.auth?own.value:null;}
  };
}
