import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseRankTone, toneBuffer} from './rank-tones.js';

function withSettings(value, run) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable:true,
    value:{getItem:() => JSON.stringify(value)}
  });
  try { run(); }
  finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
}

test('R1 has a different default; R0, R2 and unranked ordinary messages use the normal notice', () => {
  withSettings(null, () => {
    assert.equal(chooseRankTone([{soundRanks:['R1']}]), 'chime');
    assert.equal(chooseRankTone([{soundRanks:['R0', 'R2', 'R1+']}, {}]), 'default');
    assert.equal(chooseRankTone([{title:'R1', body:'R1'}]), 'default');
  });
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
  function context() {
    return {sampleRate:8000, createBuffer:(_channels, length) => {
      const pcm = new Float32Array(length);
      return {getChannelData:() => pcm};
    }};
  }
  const first = context(), second = context();
  for (const id of ['default','unsupported']) assert.equal(toneBuffer(first, id, original), original);
  const signatures = new Set();
  for (const id of ['chime','pulse','rise']) {
    const buffer = toneBuffer(first, id, original);
    const pcm = buffer.getChannelData(0);
    assert.equal(toneBuffer(first, id, original), buffer);
    assert.notEqual(toneBuffer(second, id, original), buffer);
    assert.equal(pcm[0], 0);
    assert.equal(pcm.at(-1), 0);
    assert.ok(Math.max(...pcm) > .15);
    assert.ok(pcm.every(value => Math.abs(value) < .5));
    signatures.add(pcm.join(','));
  }
  assert.equal(signatures.size, 3);
});
