import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseRankTone, toneBuffer} from './rank-tones.js';
import {cueNames, deleteClip, getVolume, refreshAudioPreferences, saveClip, setVolume, trimClip} from './bot-tone-studio.js';

function context(sampleRate){
  return {sampleRate,createBuffer:(channels,length,rate)=>{
    const data=Array.from({length:channels},()=>new Float32Array(length));
    return {getChannelData:i=>data[i],numberOfChannels:channels,length,sampleRate:rate,duration:length/rate};
  }};
}

test('8 distinct short cues, no clipped samples or clicks, same buffers for playback and replay',()=>{
  assert.equal(cueNames.size,8);
  for(const rate of [24000,44100,48000]){
    const ids=new Set(),ctx=context(rate);
    for(const [id] of cueNames){
      const buf=toneBuffer(ctx,id,null),raw=buf.getChannelData(0);
      assert.ok(buf.duration>.25&&buf.duration<1);
      assert.equal(Math.abs(raw[0]),0);assert.equal(Math.abs(raw.at(-1)),0);
      let energy=0,peak=0;
      for(const x of raw){energy+=x*x;peak=Math.max(peak,Math.abs(x));}
      const rms=Math.sqrt(energy/raw.length);
      assert.ok(peak>.4&&peak<.831&&rms>.11&&rms<.21,id);
      assert.equal(toneBuffer(ctx,id,null),buf);
      ids.add(raw.length+':'+raw[200]);
    }
    assert.equal(ids.size,8);
  }
});

test('explicit ranks override bands, with the highest configured rank chosen only once',t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage;});
  const value={R1:'echo',band4:'steps',band6:'swap',band10:'long',R5:'bright','R6+':'desk',R15:'default',R3:'triple'};
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>key==='radar-bot-rank-tones-v2'?JSON.stringify(value):null
  }});
  const pick=(...soundRanks)=>chooseRankTone([{soundRanks}]);
  assert.equal(pick('R1'),'echo');
  assert.equal(pick('R4'),'steps');
  assert.equal(pick('R4','R5'),'bright');
  assert.equal(pick('R6','R6+'),'desk');
  assert.equal(pick('R9+'),'swap');
  assert.equal(pick('R10','R6+'),'long');
  assert.equal(pick('R300000000000000000000+'),'long');
  assert.equal(pick('R15'),'default');
  assert.equal(pick('R15','R3'),'triple');
  assert.equal(pick('R2'),'default');
});

test('custom clips are trimmed, silent audio rejected, volume does not change the source',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage'),store=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>store.get(key)??null,setItem:(key,v)=>store.set(key,v)
  }});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage;refreshAudioPreferences();});
  const ctx=context(44100),audio=ctx.createBuffer(2,44100*4,44100);
  assert.throws(()=>trimClip(audio,.25),/安静/);
  const v=audio.getChannelData(0);
  for(let i=44100;i<v.length;i++)v[i]=Math.sin(i*.159);
  const clip=trimClip(audio,1.2);
  assert.equal(clip.samples.length,43200);
  const item=saveClip('我的铃声',clip);assert.equal(item.saved,true);
  store.set('radar-bot-rank-tones-v2',JSON.stringify({R0:item.id}));
  refreshAudioPreferences();
  assert.equal(chooseRankTone([{soundRanks:['R0']}]),item.id);
  const sample=toneBuffer(ctx,item.id,null);
  assert.equal(sample.duration,1.8);
  const before=sample.getChannelData(0)[900];assert.ok(Math.abs(before)>.01);
  assert.equal(setVolume(50),true);assert.equal(getVolume(),50);
  assert.equal(toneBuffer(ctx,item.id,null).getChannelData(0)[900],before/2);
  assert.equal(toneBuffer(ctx,'default',sample).getChannelData(0)[900],before/2);
  assert.equal(sample.getChannelData(0)[900],before);
  setVolume(100);deleteClip(item.id);refreshAudioPreferences();
  assert.equal(toneBuffer(ctx,item.id,null),null);
  assert.equal(chooseRankTone([{soundRanks:['R0']}]),'default');
});
