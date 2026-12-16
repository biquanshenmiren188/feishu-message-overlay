// Short original cues. Each mode is [frequency ratio, level, decay].
// Each strike is [seconds, instrument, Hz, length, gain, pitch bend, sustain].
const modes = {
  bell: [[1,1,1],[1.0035,0.14,1.22],[2.018,0.29,0.44],[2.738,0.12,0.32],[4.087,0.098,0.22],[5.43,0.055,0.15]],
  metal: [[1,1,1],[0.996,0.14,0.87],[1.996,0.27,0.55],[2.654,0.215,0.55],[3.82,0.15,0.31],[5.46,0.067,0.32],[6.76,0.048,0.2]],
  wood: [[1,1,1],[2,0.16,0.65],[3.93,0.29,0.48],[5.05,0.09,0.27],[7.04,0.13,0.22],[9.25,0.03,0.15]],
  glass: [[1,1,1],[1.0015,0.18,0.74],[2.7,0.3,0.66],[4.495,0.16,0.47],[5.7,0.075,0.27],[6.4,0.037,0.24]],
  key: [[1,1,1],[2,0.3,0.8],[3,0.13,0.38],[4.08,0.075,0.29],[5.01,0.05,0.27]],
  pulse: [[1,1,1],[1.99,0.23,0.81],[3,0.155,0.53],[5,0.045,0.38],[7,0.028,0.28]],
  call: [[1,1,1],[1.005,0.21,0.95],[2,0.18,0.78],[3,0.085,0.45],[4,0.046,0.24],[5,0.03,0.27]],
};
const scores = {
  desk: {name:'办公双叮（钉钉风格）', rms:0.176, room:0.105, notes:[
    [0,"bell",1046.5,0.208,0.89,0.025],
    [0.005,"wood",523.25,0.102,0.23,-0.01],
    [0.146,"bell",1244.51,0.398,1,0.014],
    [0.152,"key",622.25,0.18,0.18,0.018]
  ]},
  bright: {name:'清亮双叮（钉钉风格）', rms:0.166, room:0.158, notes:[
    [0,"metal",1318.51,0.274,0.93,0.025],
    [0.004,"key",659.25,0.163,0.28,0.008],
    [0.223,"metal",1318.51,0.454,1,0.015],
    [0.223,"bell",1975.53,0.321,0.27,0.016],
    [0.23,"key",659.25,0.251,0.35,0.009]
  ]},
  tap: {name:'木琴轻点', rms:0.145, room:0.086, notes:[
    [0,"wood",698.46,0.252,0.85,0.055],
    [0.002,"key",349.23,0.167,0.41,0.046],
    [0.01,"wood",1396.91,0.12,0.17,0.018]
  ]},
  drop: {name:'水晶叮咚', rms:0.173, room:0.34, notes:[
    [0,"glass",1567.98,0.36,0.86,0.01],
    [0,"bell",783.99,0.18,0.24,0.01],
    [0.192,"glass",987.77,0.485,1,0.013],
    [0.198,"key",493.88,0.251,0.27,0.009],
    [0.343,"glass",987.77,0.338,0.135,0]
  ]},
  triple: {name:'快速三连', rms:0.195, room:0.046, notes:[
    [0,"pulse",1046.5,0.099,0.9,-0.12,0.039],
    [0.138,"pulse",1046.5,0.099,0.93,-0.12,0.039],
    [0.276,"pulse",1046.5,0.172,1,-0.12,0.051]
  ]},
  steps: {name:'四音上行', rms:0.182, room:0.125, notes:[
    [0,"key",659.255,0.206,0.88,0.018,0.016],
    [0.095,"key",830.61,0.209,0.89,0.018,0.018],
    [0.19,"key",987.77,0.209,0.93,0.018,0.018],
    [0.298,"metal",1318.51,0.383,0.94,0.013],
    [0.301,"key",659.25,0.199,0.18,0.015]
  ]},
  swap: {name:'高低交替', rms:0.192, room:0.045, notes:[
    [0,"call",1396.91,0.128,0.96,0.045,0.048],
    [0.123,"call",932.33,0.162,0.97,0.033,0.053],
    [0.362,"call",1396.91,0.128,0.96,0.045,0.048],
    [0.485,"call",932.33,0.228,1,0.033,0.069]
  ]},
  long: {name:'两短一长', rms:0.19, room:0.12, notes:[
    [0,"pulse",880,0.103,0.89,-0.064,0.048],
    [0.159,"pulse",880,0.103,0.89,-0.064,0.048],
    [0.338,"call",1318.51,0.5,0.88,-0.03,0.147],
    [0.339,"bell",1975.53,0.467,0.26,0.01],
    [0.34,"bell",659.25,0.39,0.3,0.023]
  ]},
};
export const cueNames = new Map(Object.entries(scores).map(([id,s])=>[id,s.name]));

function strike(mix,rate,offset,instrument,hz,duration,level,bend=.014,sustain=0) {
  const start=Math.round(offset*rate), count=Math.round(duration*rate);
  const attack=['pulse','key','call'].includes(instrument)?.0036:instrument==='wood'?.0011:.0018;
  const harmonics=modes[instrument].filter(([k])=>hz*k<Math.min(13500,rate*.48));
  for(let i=0;i<count;i++){
    const t=i/rate;
    const phase=2*Math.PI*hz*(t+bend*.021*(1-Math.exp(-t/.021)));
    const front=Math.sin(Math.min(1,t/attack)*Math.PI/2)**1.4;
    const tail=Math.sin(Math.min(1,(count-1-i)/rate/Math.min(.036,duration*.22))*Math.PI/2)**2;
    let sample=0;
    for(let j=0;j<harmonics.length;j++){
      const [ratio,strength,decay]=harmonics[j];
      const fade=Math.exp(-3.62*Math.max(0,t-sustain*decay)/((duration-sustain)*decay));
      sample+=strength*fade*Math.sin(phase*ratio+.47*j);
    }
    mix[start+i]+=sample*level*front*tail;
  }
}
export function synthesizeCue(ctx,id) {
  const score=scores[id],rate=ctx.sampleRate;
  const length=Math.max(...score.notes.map(note=>Math.round(note[0]*rate)+Math.round(note[3]*rate)))+Math.round(.056*rate);
  const buffer=ctx.createBuffer(1,length,rate);
  const dry=new Float32Array(length),out=buffer.getChannelData(0);
  for(const note of score.notes)strike(dry,rate,...note);
  out.set(dry);
  for(const [delay,level] of [[.0177,.48],[.032,.34],[.0513,.29],[.0727,.18],[.1026,.11]]){
    const lag=Math.round(rate*delay);
    for(let i=lag;i<length;i++)out[i]+=dry[i-lag]*level*score.room;
  }
  let peak=0,energy=0;
  for(let i=0;i<length;i++){
    out[i]*=Math.min(1,(length-1-i)/(.035*rate))**2;
    peak=Math.max(peak,Math.abs(out[i]));
  }
  const crest=Math.tanh(1.42);
  for(let i=0;i<length;i++){
    out[i]=Math.tanh(out[i]*1.42/peak)/crest;
    energy+=out[i]*out[i];
  }
  const gain=Math.min(.829,score.rms/Math.sqrt(energy/length));
  for(let i=0;i<length;i++)out[i]*=gain;
  return buffer;
}

// Custom sounds are short mono PCM fragments. Only the selected fragment
// stays in this browser. No server, device binding or push code is involved.
const clipKey='radar-bot-clips-v1',volumeKey='radar-bot-tone-volume-v1';
let clips=new Map(),volatileClips=false;
let volume=100;
export const clipSeconds=1.8;
export function refreshAudioPreferences(){
  try{
    const stored=localStorage.getItem(volumeKey);
    if(stored!==null&&/^\d{1,3}$/.test(stored))volume=Math.min(100,Number(stored));
    else volume=100;
  }catch{}
  if(volatileClips)return;
  try{
    const fresh=new Map();
    const list=JSON.parse(localStorage.getItem(clipKey)||'[]');
    if(Array.isArray(list))for(const item of list.slice(0,12)){
      if(item&&/^clip-[0-9a-f]{16}$/.test(item.id)&&typeof item.name==='string'&&item.name.length<=36&&
        typeof item.pcm==='string'&&item.pcm.length>4&&item.pcm.length<=120000&&/^[A-Za-z0-9+/]+=*$/.test(item.pcm)){
        fresh.set(item.id,item);
      }
    }
    clips=fresh;
  }catch{}
}
refreshAudioPreferences();
export function isAudioPreference(key){return key===clipKey||key===volumeKey;}
export function clipNames(){return [...clips.values()].map(({id,name})=>[id,name]);}
export function clipExists(id){return clips.has(id);}
function storeClips(){
  try{localStorage.setItem(clipKey,JSON.stringify([...clips.values()]));volatileClips=false;return true;}
  catch{volatileClips=true;return false;}
}
export function deleteClip(id){
  clips.delete(id);return storeClips();
}
let profileVolume;
export function useProfileVolume(read){profileVolume=read;}
export function localVolume(){return volume;}
export function getVolume(){return profileVolume?.()??volume;}
export function setVolume(v){
  volume=Math.max(0,Math.min(100,Math.round(v)));
  try{localStorage.setItem(volumeKey,String(volume));return true;}catch{return false;}
}
const adjusted=new WeakMap();
export function withVolume(ctx,original){
  const volume=getVolume();
  if(volume===100||!original)return original;
  const old=adjusted.get(original);
  if(old&&old.volume===volume&&old.ctx===ctx)return old.buffer;
  const buffer=ctx.createBuffer(original.numberOfChannels,original.length,original.sampleRate);
  for(let c=0;c<original.numberOfChannels;c++){
    const raw=original.getChannelData(c),out=buffer.getChannelData(c);
    for(let i=0;i<out.length;i++)out[i]=raw[i]*volume/100;
  }
  adjusted.set(original,{ctx,volume,buffer});
  return buffer;
}
const clipRate=24000;
export function readClip(ctx,id){
  const clip=clips.get(id);
  if(!clip)return null;
  const raw=atob(clip.pcm);
  if(raw.length%2!==0||raw.length>2*clipSeconds*clipRate)return null;
  const buffer=ctx.createBuffer(1,raw.length/2,clipRate);
  const out=buffer.getChannelData(0);
  for(let i=0;i<out.length;i++){
    const pcm=raw.charCodeAt(i*2)+raw.charCodeAt(i*2+1)*256;
    out[i]=(pcm>32767?pcm-65536:pcm)/32768;
  }
  return buffer;
}
export async function decodeClip(file){
  if(!file.size||file.size>12*1024*1024)throw Error('请选择 12 MB 以内的音频');
  const Decoder=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  if(!Decoder)throw Error('当前浏览器无法导入音频，可使用内置铃声');
  let decoded;
  try{decoded=await new Decoder(1,1,clipRate).decodeAudioData(await file.arrayBuffer());}
  catch{throw Error('无法解码，请换一个 MP3 或 WAV 文件');}
  if(!Number.isFinite(decoded.duration)||decoded.duration<.06||decoded.duration>180)
    throw Error('音频须在 0.06 秒到 3 分钟之间');
  return decoded;
}
export function trimClip(source,start){
  const offset=Math.min(source.length-1,Math.max(0,Math.round(start*source.sampleRate)));
  const length=Math.min(Math.floor((source.length-offset)*clipRate/source.sampleRate),Math.round(clipSeconds*clipRate));
  if(length<.05*clipRate)throw Error('请选择更长的片段');
  const samples=new Float32Array(length);
  for(let c=0;c<source.numberOfChannels;c++){
    const raw=source.getChannelData(c);
    for(let i=0;i<length;i++)samples[i]+=raw[offset+Math.floor(i*source.sampleRate/clipRate)]/source.numberOfChannels;
  }
  let peak=0;
  for(let i=0;i<length;i++){
    samples[i]*=Math.min(1,i/(.004*clipRate),(length-1-i)/(.016*clipRate));
    peak=Math.max(peak,Math.abs(samples[i]));
  }
  if(!Number.isFinite(peak)||peak<.0004)throw Error('片段太安静，请更换起点');
  const level=Math.min(2,.8/peak);
  for(let i=0;i<length;i++)samples[i]*=level;
  return {samples,rate:clipRate};
}
export function saveClip(label,clip){
  if(clips.size>=12)throw Error('已保存 12 款，请先移除不用的铃声');
  const name=label.trim().slice(0,28)||'我的提示音';
  const used=new Set([...clips.values()].map(x=>x.name));
  let unique=name;
  for(let i=2;used.has(unique);i++)unique=name+' ('+i+')';
  const id='clip-'+[...crypto.getRandomValues(new Uint8Array(8))].map(b=>b.toString(16).padStart(2,'0')).join('');
  let raw='';
  for(const value of clip.samples){
    const v=Math.round(value*32767);raw+=String.fromCharCode(v&255,v>>8&255);
  }
  clips.set(id,{id,name:unique,pcm:btoa(raw)});
  return {id,name:unique,saved:storeClips()};
}
