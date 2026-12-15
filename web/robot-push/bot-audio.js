import {chooseRankTone, mountRankTones, toneBuffer} from './rank-tones.js';
import {withVolume} from './bot-tone-studio.js';

export function audibleBuffer(context, freshMessages, ordinaryBuffer) {
  return toneBuffer(context, chooseRankTone(freshMessages), ordinaryBuffer);
}

export function mountBotSoundSettings(button, getContext, getOrdinaryBuffer, noticeUrl) {
  let previewContext, downloaded, playing, request = 0;
  function stopPreview() {
    request++;
    if (playing) { playing.stop(); playing = null; }
  }
  async function preview(tone) {
    stopPreview();
    const current = request;
    let context = getContext();
    if (context?.state !== 'running') {
      previewContext ??= new (window.AudioContext || window.webkitAudioContext)();
      context = previewContext;
    }
    if (context.state !== 'running') await context.resume();
    let ordinary = getOrdinaryBuffer();
    if (tone === 'default' && !ordinary) {
      downloaded ??= fetch(noticeUrl, {signal: AbortSignal.timeout(8000)})
        .then(response => {
          if (!response.ok) throw Error('无法读取普通提示音');
          return response.arrayBuffer();
        }).then(bytes => context.decodeAudioData(bytes))
        .catch(error => { downloaded = null; throw error; });
      ordinary = await downloaded;
    }
    if (current !== request || document.hidden) return;
    const source = context.createBufferSource();
    if(typeof tone==='object'&&tone?.samples){
      const clipped=context.createBuffer(1,tone.samples.length,tone.rate);
      clipped.getChannelData(0).set(tone.samples);
      source.buffer=withVolume(context,clipped);
    }else source.buffer = toneBuffer(context, tone, ordinary);
    if(!source.buffer)throw Error('铃声暂不可用');
    source.connect(context.destination);
    source.onended = () => { source.disconnect(); if (playing === source) playing = null; };
    playing = source;
    source.start();
    return source.buffer.duration;
  }
  mountRankTones({button, preview, stopPreview});
  document.getElementById('bot-rank-tones')?.addEventListener('close', stopPreview);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPreview(); });
  window.addEventListener('pagehide', () => {
    stopPreview();
    if (previewContext) { void previewContext.close().catch(() => {}); previewContext = null; }
  });
}
