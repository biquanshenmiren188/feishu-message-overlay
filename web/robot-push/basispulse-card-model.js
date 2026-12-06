// Parse only explicit source statements; an absent chain is never inferred open.
// Only exact, verified names are aliases. Keep qualifiers such as USDT0 intact.
const networkAliases = new Map(Object.entries({
  ETH: ['ETH', 'ERC20', 'Ethereum', 'Ethereum (ERC20)'],
  BNB: ['BSC', 'BEP20', 'BNB', 'BNB Smart Chain', 'BNB Smart Chain (BEP20)', 'BNB Chain', 'BSC (BEP20)'],
  TON: ['TON', 'Open Network', 'The Open Network', 'The Open Network (TON)'],
  SOL: ['SOL', 'Solana'], TRX: ['TRX', 'TRC20', 'Tron', 'Tron (TRC20)'],
  BTC: ['BTC', 'Bitcoin', 'BTC-Bitcoin', 'BTC (SegWit)', 'SegWitBTC'],
  BASE: ['Base'],
  'Arbitrum One': ['Arbitrum One'], Optimism: ['Optimism', 'OP Mainnet'],
  'Optimism (USDT0)': ['Optimism (USDT0)', 'OP Mainnet (USDT0)'],
  'Monad (USDT0)': ['Monad (USDT0)'],
  'zkSync Era': ['zkSync Era'],
  'Avalanche C-Chain': ['AVAXC', 'AVAX C-Chain', 'Avalanche C-Chain', 'CAVAX'],
  'Polygon PoS': ['Polygon PoS', 'Polygon', 'MATIC'], Aptos: ['APT', 'Aptos'],
  NEAR: ['NEAR', 'NEAR Protocol'], Tezos: ['XTZ', 'Tezos'],
  'Asset Hub Polkadot': ['Asset Hub Polkadot', 'Statemint'], Plasma: ['Plasma'],
  Kaia: ['Kaia'], Scroll: ['Scroll'], Sui: ['Sui']
}).flatMap(([label, aliases]) => aliases.map(alias => [alias.toUpperCase().replace(/[ ()_-]/g,''), label])));
const networkSpellings = new Map([
  'STABLE', 'Robinhood', 'Starknet', 'Plume', 'Katana', 'Monad', 'Allora',
  'Fogo', 'opBNB', 'Mantra', 'Frax', 'AstrEvm', 'ABCore', 'Nero'
].map(label => [label.toUpperCase(), label]));
const gateNetworks = new Map(Object.entries({
  TON:'TON memo', 'TON MEMO':'TON memo', 'THE OPEN NETWORK (TON MEMO)':'TON memo', GRAM:'GRAM', ARBEVM:'Arbitrum One', OPETH:'Optimism', BASEEVM:'BASE', DOTSM:'Asset Hub Polkadot',
  XPL:'Plasma', MON:'Monad', ZKSERA:'zkSync Era', WLD:'World Chain'
}));
export function chainName(value, exchange='') {
  const name=value.trim();
  if (/^(?:BTC[ _-]*)?LIGHTNING(?:[ _-]*NETWORK)?$/i.test(name)) return null;
  if (exchange==='gate' && gateNetworks.has(name.toUpperCase())) return gateNetworks.get(name.toUpperCase());
  if ((exchange==='aster' || exchange==='binance') && name.toUpperCase()==='ARBITRUM') return 'Arbitrum One';
  return networkSpellings.get(name.toUpperCase()) ?? networkAliases.get(name.toUpperCase().replace(/[ ()_-]/g,'')) ?? name;
}
export function periodWarning(legs) {
  if(legs?.length!==2 || legs.some(l=>l.spot!==false || !Number.isFinite(l.hours) || l.hours<=0))return null;
  return legs[0].hours!==legs[1].hours?`周期 ${legs[0].hours}h/${legs[1].hours}h`:null;
}
export function strategyCopy(data) {
  const legs=data.details?.legs || [], [buy,sell]=legs;
  const allowed=new Set(['binance','bitget','bybit','gate','okx','aster','hyperliquid']);
  if(!buy || !sell || !['SF','FS','FF','SS'].includes(data.strategy) || !allowed.has(buy.exchange) || !allowed.has(sell.exchange)) return null;
  if(data.strategy==='FS' && ['aster','hyperliquid'].includes(sell.exchange))return null;
  if(data.strategy==='SS' && (buy.exchange===sell.exchange || buy.spot!==true || sell.spot!==true))return null;
  if(Boolean(buy.spot)!==(data.strategy==='SF'||data.strategy==='SS') || Boolean(sell.spot)!==(data.strategy==='FS'||data.strategy==='SS'))return null;
  const symbol=leg=>{
    const raw=String(leg.symbol || '').toUpperCase();
    const pair=leg.exchange==='okx' && leg.spot===false && /^[\p{L}\p{Nd}]+-USDT-SWAP$/u.test(raw)?raw.slice(0,-5):raw;
    const normalized=pair.replace(/[_/\-]/g,'');
    return leg.exchange==='hyperliquid' && leg.spot===false && /^[\p{L}\p{Nd}]+$/u.test(normalized) && !normalized.endsWith('USDT')?normalized+'USDT':normalized;
  };
  const a=symbol(buy), b=symbol(sell);
  if(a!==b || !/^[\p{L}\p{Nd}]+USDT$/u.test(a))return null;
  return 'ASTRO-QUICK-COPY:\n'+JSON.stringify({type:data.strategy,name:a.slice(0,-4),buyEx:buy.exchange==='hyperliquid'?'hl':buy.exchange,sellEx:sell.exchange==='hyperliquid'?'hl':sell.exchange,...(data.strategy==='FS'?{spotMarginType:'cross'}:{})},null,2);
}

// Confirmed against the source trader GC button and its actual clipboard sample.
// Mixed pairs convert only supported legs; unsupported ordinary venues stay ordinary.
export function gcStrategyCopy(data) {
  const legs=data.details?.legs;
  const supported=new Set(['binance','bybit','gate','okx','hyperliquid','aster']);
  if(!['SF','FS','FF'].includes(data.strategy) || legs?.length!==2 || legs.some(l=>typeof l.spot!=='boolean') || data.strategy==='SF'&&legs[0].exchange==='hyperliquid')return null;
  // FS keeps its borrowing spot leg ordinary; only the futures buy leg can use GC.
  // Aster GC supports futures only, never the SF spot buy leg.
  const buyGc=supported.has(legs[0].exchange)&&!(data.strategy==='SF'&&legs[0].exchange==='aster'),sellGc=data.strategy!=='FS'&&supported.has(legs[1].exchange);
  if(!buyGc&&!sellGc)return null;
  const normal=strategyCopy(data);if(!normal)return null;
  const payload=JSON.parse(normal.slice(normal.indexOf('\n')+1));
  if(buyGc)payload.buyEx='gc-'+payload.buyEx;
  if(sellGc)payload.sellEx='gc-'+payload.sellEx;
  return 'ASTRO-QUICK-COPY:\n'+JSON.stringify(payload,null,2);
}

export function fundingWarnings(legs, news=[]) {
 const warnings=(Array.isArray(news)?news:[]).filter(w=>w && typeof w.summary==='string' && w.summary.trim()).map(w=>{
  const exchange=typeof w.exchange==='string'?w.exchange.toUpperCase():'';
  const status=w.status==='postponed'?'（已延期，时间未定）':w.status==='uncertain'?'（待确认）':'';
  const date=Date.parse(w.deadline);
  const deadline=Number.isFinite(date)?' · '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(date))+' UTC+8':'';
  return `${exchange} ${w.summary}${status}${deadline}`.trim();
 });
 const period=periodWarning(legs); if(period)warnings.push(period);
 if(legs?.some(l=>l.spot===false && String(l.exchange).toLowerCase()==='bybit' && l.hours===1)) warnings.push('Bybit 1h 计算不同');
 return warnings;
}

// Same residual-level thresholds as the source trader cards.
export function residualTone(level) {
 if(!Number.isFinite(level)||level<2)return 'grey';
 if(level<4)return 'blue';
 if(level<6)return 'yellow';
 if(level<10)return 'orange';
 return 'red';
}

export function gcBothLegs(data){const text=gcStrategyCopy(data);if(!text)return false;const p=JSON.parse(text.slice(text.indexOf('\n')+1));return p.buyEx.startsWith('gc-')&&p.sellEx.startsWith('gc-');}
