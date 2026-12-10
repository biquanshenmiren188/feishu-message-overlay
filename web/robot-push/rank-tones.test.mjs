import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseRankTone, toneBuffer} from './rank-tones.js';

function withSettings(value, run, version = 'v2') {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable:true,
    value:{getItem:key => key.endsWith(version) && value !== null ? JSON.stringify(value) : null}
  });
  try { run(); }
  finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
}

test('R1 has a different default; R0, R2 and unranked ordinary messages use the normal notice', () => {
  withSettings(null, () => {
    assert.equal(chooseRankTone([{soundRanks:['R1']}]), 'tri-tone');
    assert.equal(chooseRankTone([{soundRanks:['R0', 'R2', 'R1+']}, {}]), 'default');
    assert.equal(chooseRankTone([{title:'R1', body:'R1'}]), 'default');
  });
});

test('upgrade carries over rank choices and switches the former R1 default once', () => {
  withSettings({R1:'chime', R2:'pulse'}, () => {
    assert.equal(chooseRankTone([{soundRanks:['R1']}]), 'tri-tone');
    assert.equal(chooseRankTone([{soundRanks:['R2']}]), 'pulse');
  }, 'v1');
  for (const tone of ['pulse','rise','default']) {
    withSettings({R1:tone}, () => assert.equal(chooseRankTone([{soundRanks:['R1']}]),tone), 'v1');
  }
  withSettings({R1:'chime'}, () => assert.equal(chooseRankTone([{soundRanks:['R1']}]),'chime'));
});

test('exact rank settings include R0, plus suffixes, high ranks, and explicit ordinary sound for R1', () => {
  withSettings({R0:'pulse', R1:'default', R2:'rise', 'R2+':'chime', R15:'pulse', R41:'unknown'}, () => {
    assert.equal(chooseRankTone([{soundRanks:['R1','R41']}]), 'default');
    assert.equal(chooseRankTone([{soundRanks:['R0']}]), 'pulse');
    assert.equal(chooseRankTone([{soundRanks:['R2','R2+']}]), 'chime');
    assert.equal(chooseRankTone([{soundRanks:['R15']}, {soundRanks:['R2+']}]), 'pulse');
    assert.equal(chooseRankTone([{soundRanks:['R2+']}, {soundRanks:['R15','R41']}]), 'pulse');
  });
});

test('tone buffers are distinct, cached per audio context, and use the original sample for normal notices', () => {
  const original = {};
  function context(sampleRate) {
    return {sampleRate, createBuffer:(_channels, length) => {
      const pcm = new Float32Array(length);
      return {getChannelData:() => pcm};
    }};
  }
  const first = context(48000), second = context(44100);
  for (const id of ['default','unsupported']) assert.equal(toneBuffer(first, id, original), original);
  const signatures = new Set();
  for (const id of ['tri-tone','glass','mallet','echo','chime','pulse','rise']) {
    const buffer = toneBuffer(first, id, original);
    const pcm = buffer.getChannelData(0);
    assert.equal(toneBuffer(first, id, original), buffer);
    assert.notEqual(toneBuffer(second, id, original), buffer);
    assert.equal(pcm[0], 0);
    assert.equal(pcm.at(-1), 0);
    const peak = pcm.reduce((max,v) => Math.max(max, Math.abs(v)), 0);
    const rms = Math.sqrt(pcm.reduce((sum,v) => sum + v*v, 0) / pcm.length);
    assert.ok(peak <= .881 && peak > .78, id + ' peak ' + peak);
    assert.ok(rms >= .175 && rms <= .251, id + ' RMS ' + rms);
    signatures.add(pcm.join(','));
  }
  assert.equal(signatures.size, 7);
});
