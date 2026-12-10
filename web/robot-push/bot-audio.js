import {chooseRankTone, mountRankTones, toneBuffer} from './rank-tones.js';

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
    source.buffer = toneBuffer(context, tone, ordinary);
    source.connect(context.destination);
    source.onended = () => { source.disconnect(); if (playing === source) playing = null; };
    playing = source;
    source.start();
  }
  mountRankTones({button, preview});
  document.getElementById('bot-rank-tones')?.addEventListener('close', stopPreview);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPreview(); });
  window.addEventListener('pagehide', () => {
    stopPreview();
    if (previewContext) { void previewContext.close().catch(() => {}); previewContext = null; }
  });
}
