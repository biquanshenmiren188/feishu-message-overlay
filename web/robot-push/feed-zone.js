// All account decisions and fingerprints use the original feed. These helpers
// only select what the current BOT section can display or play.
export const isSSZone = () => globalThis.window?.RadarBotZone?.isSS() === true;

const clean = value => String(value ?? '').normalize('NFKC').replace(/\*\*|`/gu, '').trim();
const isSpot = mode => /^(?:SS|现现)$/iu.test(mode);
const modeField = /^(SS|FF|SF|FS|现现|期期|现期|期现)(?=$|\s)/iu;
const rankField = /^R\d+(?:\+|\s|$)/iu;
function headlineMode(title) {
  const fields = clean(title).split(/\s*[|·]\s*/u);
  // Known source layouts: COIN | SS R1 | … and R1 +0.5% | COIN | SS.
  const index = rankField.test(fields[0]) ? 2 : 1;
  return fields[index]?.match(modeField)?.[1];
}
const pinRoute = /^R\d+\+?(?:\s*·\s*当前盘口差\s*[+−-]?\d+(?:\.\d+)?\s*%)?\s*[|·]\s*(SS|FF|SF|FS|现现|期期|现期|期现)\s*[|·]/iu;
const pinWarning = /^(?:⚠\uFE0F?|(?:警告|警示|注意|风险提示|提醒)\s*[:：])/u;
const numberedRoute = /^\d+[.、)]\s*\[P\d+\+?\]\s*\[([^\]]+)\]/iu;
function zoneActions(actions, ss) {
  return actions?.filter(action => {
    try {
      const params = new URL(action.url).searchParams;
      const mode = params.get('combo')?.split('.')[0] || params.get('mode') || params.get('tab');
      return !mode || !/^(SS|FF|SF|FS)$/iu.test(mode) || isSpot(mode) === ss;
    } catch { return true; }
  });
}
export function zoneMessage(message, ss = isSSZone()) {
  if (!message) return null;
  const title = clean(message.title);
  const cluster = /^(?:🚨\s*)*强信号(?:聚集)?\s*[|·]/u.test(title);
  const namedMode = cluster ? null : headlineMode(title);
  if (namedMode) return isSpot(namedMode) === ss ? message : null;

  const lines = String(message.body ?? '').split(/\r\n|\r|\n/u);
  const pattern = cluster ? pinRoute : numberedRoute;
  const blocks = [];
  for (let index = 0; index < lines.length; index++) {
    const match = clean(lines[index]).match(pattern);
    if (match) blocks.push({start:index, spot:isSpot(match[1])});
  }
  if (!blocks.length) {
    // Some forwarded messages carry the normal structured title as line one.
    const mode = headlineMode(lines[0]);
    return isSpot(mode) === ss ? message : null;
  }
  const matching = blocks.filter(block => block.spot === ss);
  if (!matching.length) return null;
  if (matching.length === blocks.length) return message;

  // Mixed batches have aggregate counts/peaks before the first group. Keep
  // each selected group's original measurements. The strong-signal producer
  // appends shared notices (and their source links) after the final route.
  const footer = cluster ? lines.findIndex((line, i) => i > blocks.at(-1).start && pinWarning.test(clean(line))) : -1;
  const end = footer < 0 ? lines.length : footer;
  const body = [];
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].spot === ss) body.push(...lines.slice(blocks[i].start, blocks[i+1]?.start ?? end));
  }
  if (footer >= 0) body.push(...lines.slice(footer));
  return {...message,
    title: cluster ? message.title.replace(/\d+\s*组/u, matching.length+'组') : 'DEX 套利｜'+matching.length+'组',
    body: body.join('\n').trimEnd(),
    ...(message.actions ? {actions:zoneActions(message.actions, ss)} : {})
  };
}

export const zoneMessages = (rows, ss = isSSZone()) => rows.map(row => zoneMessage(row, ss)).filter(Boolean);
export const zoneHistoricalRecords = (rows, ss = isSSZone()) => rows.filter(row => isSpot(clean(row.mode)) === ss);
