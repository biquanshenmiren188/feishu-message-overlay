// Reuse exactly the browser's existing synthesis for the original seven tones.
// node scripts/export-shared-tones.mjs [--check]
import {toneBuffer} from '../web/robot-push/rank-tones.js';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const ctx={sampleRate:44100,createBuffer(channels,length,rate) {
  assert.equal(channels,1);
  const mono=new Float32Array(length);
  return {sampleRate:rate,length,numberOfChannels:channels,getChannelData(){return mono;}};
}};
for(const id of ['tri-tone','glass','mallet','echo','chime','pulse','rise']){
  const pcm=toneBuffer(ctx,id,null).getChannelData(0);
  const wav=Buffer.alloc(44+pcm.length*2);
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(ctx.sampleRate,24);wav.writeUInt32LE(ctx.sampleRate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  let energy=0;
  pcm.forEach((sample,i)=>{
    assert.ok(Number.isFinite(sample)&&Math.abs(sample)<1);
    wav.writeInt16LE(Math.round(sample*32767),44+i*2);
    energy+=sample*sample;
  });
  assert.ok(Math.sqrt(energy/pcm.length)>.04);
  const dest=new URL('../assets/audio/bot/'+id+'.wav',import.meta.url);
  if(process.argv.includes('--check'))assert.ok(wav.equals(await readFile(dest)),id+' differs from web audio');
  else await writeFile(dest,wav);
  console.log('OK',id,pcm.length);
}
