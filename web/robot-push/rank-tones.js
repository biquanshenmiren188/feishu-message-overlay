import {cueNames, synthesizeCue, clipNames, clipExists, deleteClip, saveClip, readClip,
  trimClip, decodeClip, clipSeconds, getVolume, setVolume, withVolume, useProfileVolume, localVolume,
  refreshAudioPreferences, isAudioPreference} from './bot-tone-studio.js';

import {createBotToneSync} from './bot-tone-sync.js';

let sync;
const storageKey = 'radar-bot-rank-tones-v2';
const previousKey = 'radar-bot-rank-tones-v1';
const names = new Map([
  ['default', '普通提示音'], ['tri-tone', '苹果经典三音（合成）'],
  ['glass', '玻璃叮咚'], ['mallet', '木琴短句'], ['echo', '清亮回声'],
  ['chime', '清脆双音'], ['pulse', '短促三音'], ['rise', '上行铃音']
]);
const defaults = {R1: 'tri-tone'};
const recommended = {R0:'tap', R1:'desk', R2:'drop', R3:'triple', band4:'steps', band6:'swap', band10:'long'};
const bands = {band4:'R4–5', band6:'R6–9', band10:'≥ R10'};
function band(rank) {
  const level=Number(rank.replace(/\D/g,''));
  return level>=10?'band10':level>=6?'band6':level>=4?'band4':null;
}
function nameOf(tone){
  return names.get(tone)||cueNames.get(tone)||new Map(clipNames()).get(tone);
}
let sessionSettings = {...defaults};
let sessionOnly = false;

function normalizeRank(text) {
  const match = /^R?(\d+)(\+?)$/i.exec(String(text).normalize('NFKC').trim());
  return match ? 'R' + match[1].replace(/^0+(?=\d)/, '') + match[2] : null;
}

function compareRanks(left, right) {
  const a = left.replace(/\D/g, ''), b = right.replace(/\D/g, '');
  if (a.length !== b.length) return a.length - b.length;
  if (a !== b) return a < b ? -1 : 1;
  return left.length - right.length;
}

function legacySettings() {
  if (sessionOnly) return {...sessionSettings};
  try {
    const settings = {...defaults};
    const saved = localStorage.getItem(storageKey);
    const values = JSON.parse(saved ?? localStorage.getItem(previousKey) ?? '{}');
    for (const [rank, tone] of Object.entries(values || {})) {
      if ((rank === normalizeRank(rank) || Object.hasOwn(bands,rank)) && nameOf(tone)) settings[rank] = tone;
    }
    // The previous writer included its R1 default even if the user only edited R2.
    if (saved === null && settings.R1 === 'chime') settings.R1 = defaults.R1;
    sessionSettings = settings;
  } catch { /* Use the current page's settings when storage is unavailable. */ }
  return {...sessionSettings};
}

function readSettings() {
  const current=sync?.value();
  return current?{...current.picks}:legacySettings();
}

function writeSettings(settings) {
  if(sync?.value())return sync.edit({picks:{...settings},volume:getVolume()});
  sessionSettings = {...settings};
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
    sessionOnly = false;
    return true;
  } catch {
    sessionOnly = true;
    return false;
  }
}

export function chooseRankTone(messages) {
  const settings = readSettings();
  let highest = null, selected='default';
  for (const message of messages) {
    for (const value of message.soundRanks || []) {
      const rank = normalizeRank(value);
      if (!rank) continue;
      const tone=settings[rank]??(sync?.state().confirmed?settings[rank.replace('+','')]:null)??settings[band(rank)];
      if (tone && tone !== 'default' && (highest === null || compareRanks(rank, highest) > 0)) {
        highest=rank;
        selected=tone;
      }
    }
  }
  return selected;
}

// [onset, duration, pitch, optional relative strength]. The mallet motif
// follows the root, fifth and octave of the classic iPhone message alert.
const notes = new Map([
  ['tri-tone', [[0, .20, 523.25], [.12, .23, 783.99], [.26, .39, 1046.5]]],
  ['glass', [[0, .32, 1318.51], [.22, .46, 987.77]]],
  ['mallet', [[0, .18, 587.33], [.13, .15, 493.88], [.24, .18, 392], [.41, .31, 587.33]]],
  ['echo', [[0, .2, 932.33], [.23, .22, 932.33, .65], [.48, .25, 932.33, .4]]],
  ['chime', [[0, .16, 880], [.17, .31, 1174.66]]],
  ['pulse', [[0, .1, 659.25], [.14, .1, 659.25], [.28, .16, 659.25]]],
  ['rise', [[0, .14, 523.25], [.14, .14, 659.25], [.28, .27, 783.99]]]
]);
const buffers = new WeakMap();
const malletPartials = [[4, .32], [7.2, .12]];
const glassPartials = [[2.7, .24], [4.2, .16]];
const bellPartials = [[2, .15]];
export function toneBuffer(ctx, toneId, defaultBuffer) {
  return withVolume(ctx, rawBuffer(ctx,toneId,defaultBuffer));
}
function rawBuffer(ctx, toneId, defaultBuffer) {
  const sequence = notes.get(toneId);
  if (!sequence && !cueNames.has(toneId) && !clipExists(toneId)) return defaultBuffer;
  let cache = buffers.get(ctx);
  if (!cache) { cache = new Map(); buffers.set(ctx, cache); }
  if (cache.has(toneId)) return cache.get(toneId);
  if(!sequence){
    const buffer=cueNames.has(toneId)?synthesizeCue(ctx,toneId):readClip(ctx,toneId);
    if(!buffer)return defaultBuffer;
    cache.set(toneId,buffer);
    return buffer;
  }
  const last = sequence[sequence.length - 1], rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil((last[0] + last[1]) * rate), rate);
  const samples = buffer.getChannelData(0);
  const partials = (toneId === 'tri-tone' || toneId === 'mallet') ? malletPartials :
    toneId === 'glass' ? glassPartials : bellPartials;
  for (const [start, duration, pitch, strength = 1] of sequence) {
    const offset = Math.round(start * rate), count = Math.min(Math.floor(duration * rate), samples.length - offset);
    const harmonics = partials.filter(([multiple]) => pitch * multiple < rate / 2);
    for (let i = 0; i < count; i++) {
      const time = i / rate, phase = 2 * Math.PI * pitch * time;
      const envelope = Math.min(1, time / .006, (count - 1 - i) / (.015 * rate)) * Math.exp(-2.6 * time / duration);
      let overtones = 0;
      for (const [multiple, amplitude] of harmonics) overtones += amplitude * Math.sin(phase * multiple);
      samples[offset + i] += strength * envelope * (Math.sin(phase) + Math.exp(-10 * time) * overtones);
    }
  }
  // Match the ordinary alert's RMS where possible. Keep headroom even when
  // notes overlap. Gain is applied once to the mix rather than to each note.
  let peak = 0, energy = 0;
  for (const sample of samples) { peak = Math.max(peak, Math.abs(sample)); energy += sample * sample; }
  if (peak > 0) {
    const gain = Math.min(.88 / peak, .25 / Math.sqrt(energy / samples.length));
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  cache.set(toneId, buffer);
  return buffer;
}

function make(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (tag === 'button') element.type = 'button';
  return element;
}

export function mountRankTones({button, preview, stopPreview=()=>{}}) {
  if (!button || document.getElementById('bot-rank-tones')) return;
  const open = make('button','铃声设置');
  open.className='rank-tones-open';
  open.setAttribute('aria-haspopup','dialog');
  open.setAttribute('aria-controls','bot-rank-tones');
  button.after(open);

  const dialog=make('dialog');
  dialog.id='bot-rank-tones';
  dialog.className='rank-tones-dialog';
  dialog.setAttribute('aria-labelledby','bot-rank-tones-title');
  const header=make('div'), title=make('h2','铃声设置'), close=make('button','关闭');
  title.id='bot-rank-tones-title';
  header.className='rank-tones-head';
  header.append(title,close);
  const syncRow=make('section'),syncText=make('span'),adopt=make('button','沿用当前铃声并同步'),retry=make('button','重新同步');
  syncRow.className='tone-sync';syncText.setAttribute('role','status');
  adopt.hidden=true;retry.hidden=true;syncRow.append(syncText,adopt,retry);
  const help=make('p','喇叭开关、筛选和导入的音频仅本机有效。单独设置的等级优先，同批只响一次。');
  const controls=make('div'), volumeRow=make('label','提示音量'), volume=make('input'), percent=make('output');
  volumeRow.className='tone-volume';
  volume.type='range';volume.min='0';volume.max='100';volume.step='1';
  volume.setAttribute('aria-label','提示音量');
  volumeRow.append(volume,percent);
  controls.className='tone-actions';
  const listen=make('button','连播 15 款'),suggest=make('button','一键推荐'),importFile=make('button','导入铃声');
  listen.title='依次试听 15 款内置铃声';
  suggest.title='应用七档推荐搭配，保留另加的等级';
  controls.append(listen,suggest,importFile);
  const status=make('div');
  status.setAttribute('role','status');status.className='rank-tones-status';
  const rows=make('div');rows.className='rank-tones-rows';
  const form=make('form'),input=make('input'),add=make('button','添加等级');
  form.className='rank-tones-add';
  input.setAttribute('aria-label','其他等级');
  input.autocomplete='off';input.placeholder='单独设置，如 R5 或 R3+';
  add.type='submit';form.append(input,add);
  const upload=make('input'),edit=make('section'),clipName=make('input'),offset=make('input');
  const clipLabel=make('div'),previewClip=make('button','试听片段');
  const save=make('button','加入铃声库'),cancel=make('button','取消');
  const devices=make('div'),local=make('select'),removeClip=make('button','删除铃声');
  const foot=make('p','MP3、WAV 可截取最多 1.8 秒，片段不上传。');
  upload.type='file';upload.accept='.mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4';upload.hidden=true;
  edit.hidden=true;edit.className='tone-clip-edit';
  clipName.type='text';clipName.maxLength=28;clipName.setAttribute('aria-label','片段名称');
  offset.type='range';offset.min='0';offset.step='0.01';offset.setAttribute('aria-label','片段起点');
  const clipActions=make('div');clipActions.className='tone-actions';clipActions.append(previewClip,save,cancel);
  edit.append(clipName,clipLabel,offset,clipActions);
  devices.className='tone-custom';local.setAttribute('aria-label','我的铃声');
  devices.append(local,removeClip);
  dialog.append(header,syncRow,help,volumeRow,controls,upload,edit,status,rows,form,devices,foot);
  document.body.append(dialog);

  const selects=new Map();
  let playlist=0,timer=null,undo=null,decoded=null,request=0;
  const saved=(ok,text=sync.state().confirmed?'已应用修改':'已保存到此浏览器')=>{status.textContent=ok?text:'本页生效，浏览器未能保存';};
  const endPlaylist=()=>{
    playlist++;clearTimeout(timer);timer=null;stopPreview();
    listen.textContent='连播 15 款';listen.setAttribute('aria-pressed','false');
  };
  function cancelUndo(){undo=null;suggest.textContent='一键推荐';}
  function adjust(){volume.value=getVolume();percent.textContent=getVolume()+'%';}
  volume.addEventListener('input',()=>{
    const next=Number(volume.value);
    const ok=sync.value()?sync.edit({picks:readSettings(),volume:next}):setVolume(next);adjust();saved(ok,'提示音量 '+percent.textContent);
  });
  function saveRank(rank,tone) {
    cancelUndo();
    const settings=readSettings();
    if(tone===null)delete settings[rank];
    else settings[rank]=tone;
    saved(writeSettings(settings));
  }
  async function hear(tone,label){
    endPlaylist();const own=playlist;
    try{
      await preview(tone);
      if(own===playlist)status.textContent=getVolume()?'试听 · '+label:'提示音量为 0%';
    }catch{if(own===playlist)status.textContent='未能播放，请检查浏览器声音权限后重试';}
  }
  listen.onclick=()=>{
    const stopping=listen.getAttribute('aria-pressed')==='true';
    endPlaylist();
    if(stopping){status.textContent='已停止试听';return;}
    listen.setAttribute('aria-pressed','true');listen.textContent='停止连播';
    const own=playlist,ids=[...cueNames.keys(),...names.keys()].filter(id=>id!=='default');
    async function next(i){
      if(own!==playlist||!dialog.open||document.hidden)return;
      if(i>=ids.length){endPlaylist();status.textContent='试听结束';return;}
      const id=ids[i];
      try{
        const seconds=await preview(id);
        if(own!==playlist||!dialog.open||document.hidden)return;
        status.textContent=(i+1)+' / '+ids.length+' · '+nameOf(id);
        timer=setTimeout(()=>void next(i+1),(seconds||.8)*1000+520);
      }catch{if(own===playlist){endPlaylist();status.textContent='未能播放，请检查浏览器声音权限后重试';}}
    }
    void next(0);
  };
  function render(){
    const settings=readSettings(),clips=clipNames();
    const extra=Object.keys(settings).filter(rank=>!Object.hasOwn(recommended,rank)).sort(compareRanks);
    selects.clear();rows.replaceChildren();
    const sources=[['新增铃声',cueNames],['原有铃声',names],['我的铃声',clips]];
    for(const rank of [...Object.keys(recommended),...extra]){
      const text=bands[rank]||rank;
      const row=make('div'),label=make('label',text),select=make('select'),play=make('button','试听');
      row.className='rank-tones-row';
      row.dataset.band=Object.hasOwn(recommended,rank)?rank:band(rank)||rank.replace('+','');
      select.id='bot-tone-'+rank;label.htmlFor=select.id;select.setAttribute('aria-label',text+' 铃声');
      for(const [caption,items] of sources){
        if(!items.size&&!items.length)continue;
        const group=make('optgroup');group.label=caption;
        for(const [id,name] of items)group.append(new Option(name,id));
        select.append(group);
      }
      select.value=settings[rank]||'default';
      selects.set(rank,select);
      select.addEventListener('change',()=>{endPlaylist();saveRank(rank,select.value);});
      play.setAttribute('aria-label','试听 '+text+' 铃声');
      play.addEventListener('click',()=>void hear(select.value,nameOf(select.value)));
      row.append(label,select,play);
      if(!Object.hasOwn(recommended,rank)){
        const remove=make('button','×');
        remove.className='rank-tones-remove';remove.setAttribute('aria-label','移除 '+rank+' 设置');
        remove.onclick=()=>{endPlaylist();saveRank(rank,null);render();input.focus();};
        row.append(remove);
      }
      rows.append(row);
    }
    local.replaceChildren(...clips.map(([id,name])=>new Option(name,id)));
    devices.hidden=!clips.length;
    adjust();
  }

  suggest.onclick=()=>{
    endPlaylist();
    if(undo){
      saved(writeSettings(undo),'已恢复上次搭配');cancelUndo();
    }else{
      undo=readSettings();saved(writeSettings({...undo,...recommended}),'已应用七档推荐搭配');
      suggest.textContent='撤销推荐';
    }
    render();
  };
  form.onsubmit=event=>{
    event.preventDefault();const rank=normalizeRank(input.value);
    if(!rank){status.textContent='请输入 R 等级，例如 R3 或 R6+';input.focus();return;}
    if(rank.replace(/\D/g,'').length>32||!selects.has(rank)&&selects.size>=64){status.textContent='最多 64 项，等级最多 32 位数字。';return;}
    if(!selects.has(rank)){saveRank(rank,readSettings()[rank.replace('+','')]||readSettings()[band(rank)]||'default');render();}
    input.value='';selects.get(rank).focus();
  };
  function closeEdit(){
    request++;decoded=null;edit.hidden=true;upload.value='';clipName.value='';importFile.disabled=false;
  }
  function updateClipLabel(){
    const t=Number(offset.value);
    clipLabel.textContent=(offset.hidden?'完整片段':'调整起点')+' · '+t.toFixed(2)+' 至 '+Math.min(decoded.duration,t+clipSeconds).toFixed(2)+' 秒';
  }
  importFile.onclick=()=>upload.click();
  upload.onchange=async()=>{
    const file=upload.files?.[0];if(!file)return;
    endPlaylist();closeEdit();const own=request;importFile.disabled=true;status.textContent='正在读取本机音频…';
    try{
      const audio=await decodeClip(file);if(own!==request||!dialog.open)return;
      decoded=audio;clipName.value=file.name.replace(/\.[^.]*$/u,'').slice(0,28);
      offset.max=String(Math.max(0,Math.floor((audio.duration-clipSeconds)*100)/100));
      offset.value='0';offset.hidden=Number(offset.max)===0;
      edit.hidden=false;updateClipLabel();status.textContent='试听后加入铃声库，再按等级选择。';
    }catch(error){if(own===request)status.textContent=error.message;}
    finally{if(own===request){importFile.disabled=false;upload.value='';}}
  };
  offset.oninput=()=>{endPlaylist();updateClipLabel();};
  previewClip.onclick=()=>{
    try{void hear(trimClip(decoded,Number(offset.value)),clipName.value||'我的提示音');}
    catch(e){status.textContent=e.message;}
  };
  save.onclick=()=>{
    try{
      endPlaylist();
      const clip=saveClip(clipName.value,trimClip(decoded,Number(offset.value)));
      closeEdit();render();local.value=clip.id;
      saved(clip.saved,'已添加「'+clip.name+'」，可在各等级的“我的铃声”中选择。');
    }catch(e){status.textContent=e.message;}
  };
  cancel.onclick=()=>{endPlaylist();closeEdit();status.textContent='';};
  removeClip.onclick=()=>{
    const id=local.value;
    if(!id||!confirm('从本机删除「'+nameOf(id)+'」？使用它的等级将恢复同步铃声或普通提示音。'))return;
    endPlaylist();cancelUndo();const settings=readSettings();
    for(const key of Object.keys(settings))if(settings[key]===id){
      if(sync.state().confirmed&&!sync.sharedPick(key))delete settings[key];
      else settings[key]=sync.sharedPick(key)||'default';
    }
    const wrote=writeSettings(settings),removed=deleteClip(id);
    render();saved(wrote&&removed,'已移除这段本机铃声');
  };
  function paintSync(action) {
    const state=sync.state();
    if(action==='identity'){
      endPlaylist();cancelUndo();closeEdit();input.value='';status.textContent='';
      if(dialog.open)dialog.close();
    }
    if(action==='remote'||action==='conflict'||action==='draft'){
      cancelUndo();status.textContent='';
      if(dialog.open)render();
    }
    if(syncText.textContent!==state.label)syncText.textContent=state.label;
    adopt.hidden=!state.adopt;retry.hidden=!state.retry;
    syncRow.dataset.mode=state.retry?'retry':state.adopt?'adopt':state.confirmed?'on':'local';
    const waiting=!state.ready||state.bound&&state.revision===null&&!state.retry;
    for(const control of [volume,controls,rows,form,devices])control.inert=waiting;
  }
  sync=createBotToneSync({
    legacy:()=>({picks:legacySettings(),volume:localVolume()}),
    builtin:id=>names.has(id)||cueNames.has(id),clip:clipExists,onChange:paintSync
  });
  useProfileVolume(()=>sync.value()?.volume);
  adopt.onclick=()=>sync.adopt();
  retry.onclick=()=>void sync.refresh();
  open.onclick=()=>{
    if(dialog.open)return;
    paintSync();void sync.refresh();render();input.value='';status.textContent='';dialog.showModal();dialog.scrollTop=0;
  };
  close.onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{sync.flush();endPlaylist();closeEdit();open.focus({preventScroll:true});});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)endPlaylist();});
  window.addEventListener('pagehide',endPlaylist);
  window.addEventListener('storage',event=>{
    if(isAudioPreference(event.key)||event.key===null)refreshAudioPreferences();
    if(event.key===storageKey||event.key===previousKey||event.key===null||isAudioPreference(event.key)){
      cancelUndo();if(dialog.open)render();
    }
  });
}
