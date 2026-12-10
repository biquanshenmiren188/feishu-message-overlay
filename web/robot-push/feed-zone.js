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
const pinLegs = /[|·]\s*买\s+(\S+)(?:\s+(?:现货|永续|合约))?\s*→\s*卖\s+(\S+)/iu;
const clusterTitle = /^(?:🚨\s*)*强信号(?:聚集)?\s*[|·]/u;
// ACTIVE is rounded to the last printed unit (e.g. 2h 4m spans 60 seconds).
function activeAge(detail) {
  const value = detail?.match(/\bACTIVE\s+((?:\d+\s*[dhms]\s*)+)$/iu)?.[1];
  if (!value) return null;
  let seconds=0, precision=1;
  for (const [,n,unit] of value.toLowerCase().matchAll(/(\d+)\s*([dhms])/gu)) {
    precision={d:86400,h:3600,m:60,s:1}[unit];seconds+=Number(n)*precision;
  }
  return {seconds,precision};
}

// The cluster producer republishes all active routes under a new message ID.
// Only a new route, changed rank, or new ACTIVE run is a new signal in its zone.
export class PinSoundTracker {
  #coins=new Map();
  observe(message) {
    const title=clean(message.title);
    if (!clusterTitle.test(title)) return null;
    const coin=title.split(/[|·]/u)[1]?.trim();
    const lines=String(message.body??'').split(/\r\n|\r|\n/u).map(clean).filter(Boolean);
    const routes=new Map(), modes=new Set();
    for (let i=0;i<lines.length;i++) {
      const head=lines[i].match(pinRoute);
      if (!head) continue;
      const mode=({现现:'SS',期期:'FF',现期:'SF',期现:'FS'})[head[1]]??head[1].toUpperCase();
      modes.add(isSpot(mode));
      const legs=lines[i].match(pinLegs);
      if (!legs) continue;
      const key=JSON.stringify([mode,legs[1].toUpperCase(),legs[2].toUpperCase()]);
      routes.set(key,{spot:isSpot(mode),rank:head[0].match(/^R\d+\+?/iu)[0].toUpperCase(),age:activeAge(lines[i+1])});
    }
    if (!coin || !routes.size) return new Set();
    const key=JSON.stringify([message.groupId,coin]),previous=this.#coins.get(key);
    const time=Date.parse(message.sentAt), zones=new Set(), mixed=modes.size>1;
    if (previous?.id===message.id) return previous.zones;
    if (previous && previous.time>time) return zones;
    for (const [route,row] of routes) {
      const old=previous?.routes.get(route), age=row.age;
      // Allow one polling interval for publication jitter. For a first mixed
      // snapshot only a just-entered route can be attributed to this arrival.
      const restarted=old && age && old.age && age.seconds+age.precision+5 <
        old.age.seconds+(time-previous.time)/1000;
      if (previous ? !old || old.rank!==row.rank || restarted : !mixed || age && age.seconds<=5) zones.add(row.spot);
    }
    this.#coins.delete(key);this.#coins.set(key,{id:message.id,time,routes,zones});
    if (this.#coins.size>200) this.#coins.delete(this.#coins.keys().next().value);
    return zones;
  }
}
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
  const cluster = clusterTitle.test(title);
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
