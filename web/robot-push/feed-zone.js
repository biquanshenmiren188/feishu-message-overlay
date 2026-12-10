// All account decisions and fingerprints use the original feed. These helpers
// only select what the current BOT section can display or play.
import {cleanSignal as clean, clusterTitle, matchesSignal, messageRanks, numberedRoute, pinRoute, pinWarning, readPinSignal, readSignalHeadline as headline} from './feed-filters.js';
export const ordinarySoundRanks = messageRanks;
export const currentZone = () => {
  const zones = globalThis.window?.RadarBotZone;
  return zones?.current?.() ?? (zones?.isSS?.() ? 'ss' : 'regular');
};
export const isSSZone = () => currentZone() === 'ss';
export const isStockZone = () => currentZone() === 'us-stocks';
export const validGroupId = id => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id);
export const stockGroupMatches = (message, id) => validGroupId(id) && message?.groupId === id;

const isSpot = mode => /^(?:SS|现现)$/iu.test(mode);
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
  observe(message, filters) {
    const title=clean(message.title);
    if (!clusterTitle.test(title)) return null;
    const coin=title.split(/[|·]/u)[1]?.trim();
    const lines=String(message.body??'').split(/\r\n|\r|\n/u).map(clean).filter(Boolean);
    const routes=new Map(), modes=new Set();
    let hasFilteredRoute=false;
    for (let i=0;i<lines.length;i++) {
      const signal=readPinSignal(lines[i],coin);
      if (!signal) continue;
      const spot=isSpot(signal.mode);
      modes.add(spot);
      if (!matchesSignal(signal,filters)) hasFilteredRoute=true;
      if (!signal.buy || !signal.sell) continue;
      const key=JSON.stringify([signal.mode,signal.buy,signal.sell]);
      const detail=lines[i+1];
      const age=activeAge(lines[i]) ?? (detail && !pinRoute.test(detail) && !pinWarning.test(detail) ? activeAge(detail) : null);
      routes.set(key,{...signal,spot,age});
    }
    if (!coin || !routes.size) return new Map();
    const key=JSON.stringify([message.groupId,coin]),previous=this.#coins.get(key);
    const time=Date.parse(message.sentAt), changesByZone=new Map();
    const needsAttribution=modes.size>1 || hasFilteredRoute;
    if (previous?.id===message.id) return previous.changesByZone;
    if (previous && previous.time>time) return changesByZone;
    for (const [route,row] of routes) {
      const old=previous?.routes.get(route), age=row.age;
      // Allow one polling interval for publication jitter. For a first mixed
      // snapshot only a just-entered route can be attributed to this arrival.
      const restarted=old && age && old.age && age.seconds+age.precision+5 <
        old.age.seconds+(time-previous.time)/1000;
      if (previous ? !old || old.rank!==row.rank || restarted : !needsAttribution || age && age.seconds<=5) {
        if (!changesByZone.has(row.spot)) changesByZone.set(row.spot,[]);
        changesByZone.get(row.spot).push(row);
      }
    }
    this.#coins.delete(key);this.#coins.set(key,{id:message.id,time,routes,changesByZone});
    if (this.#coins.size>200) this.#coins.delete(this.#coins.keys().next().value);
    return changesByZone;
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
export function zoneMessage(message, section = currentZone()) {
  if (!message) return null;
  if (section === 'us-stocks' || message.sourceZone === 'us-stocks') {
    return section === 'us-stocks' && message.sourceZone === 'us-stocks' ? message : null;
  }
  const ss = section === true || section === 'ss';
  const title = clean(message.title);
  const cluster = clusterTitle.test(title);
  const namedMode = cluster ? null : headline(title).mode;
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
    const mode = headline(lines[0]).mode;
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

export const zoneMessages = (rows, section = currentZone()) => rows.map(row => zoneMessage(row, section)).filter(Boolean);
export const zoneHistoricalRecords = (rows, section = currentZone(), stockGroupId = '') =>
  rows.filter(row => {
    if (stockGroupMatches(row, stockGroupId)) return section === 'us-stocks';
    if (section === 'us-stocks') return false;
    return isSpot(clean(row.mode)) === (section === true || section === 'ss');
  });
