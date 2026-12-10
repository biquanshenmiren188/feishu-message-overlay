// Parse only the source's signal fields. Shared notices, aggregate maxima and
// the DEX producer's P priority cannot supply another route's R or venues.
export const cleanSignal = value => String(value ?? '').normalize('NFKC').replace(/\*\*|`/gu,'').trim();
const modes={现现:'SS',期期:'FF',现期:'SF',期现:'FS'};
const normalizeMode=value=>modes[value] ?? value?.toUpperCase();
const modeField=/^(SS|FF|SF|FS|现现|期期|现期|期现)(?=$|\s)/iu;
const rankField=/^R(\d+)(\+(?=\s|$))?(?:(?:\s+[+−-]?|[+−-])\d+(?:\.\d+)?\s*%)?$/iu;
export const clusterTitle=/^(?:🚨\s*)*强信号(?:聚集)?\s*[|·]/u;
export const pinRoute=/^R\d+\+?(?:\s*·\s*当前盘口差\s*[+−-]?\d+(?:\.\d+)?\s*%)?\s*[|·]\s*(SS|FF|SF|FS|现现|期期|现期|期现)\s*[|·]/iu;
export const pinWarning=/^(?:⚠\uFE0F?|(?:警告|警示|注意|风险提示|提醒)\s*[:：])/u;
export const numberedRoute=/^\d+[.、)]\s*\[P\d+\+?\]\s*\[([^\]]+)\]/iu;
const topicTitle=/^\[Binance\s*\/\s*Aster\s+专题价差\]/iu;
const namedDirection=/^(?:买入|买|做多)\s+([\w.:-]+)(?:\s+(?:现货|合约|永续))?(?:\s+[\d.,Ee+-]+)?\s*(?:→|->|⇒|➡️?)\s*(?:卖出|卖|做空)\s+([\w.:-]+)(?=\s|$)/iu;
const slashDirection=/^(?:多|买)\s+([\w.:-]+)(?:\s+(?:现货|合约|永续))?\s*\/\s*(?:空|借卖|卖)\s+([\w.:-]+)(?=\s|$)/iu;
const fieldsOf=value=>cleanSignal(value).split(/\s*[|·]\s*/u);
export function readRank(value){
  const match=value?.match(rankField);
  return match?'R'+match[1].replace(/^0+(?=\d)/u,'')+(match[2]||''):null;
}
const venues={GT:'GATE','GATE.IO':'GATE',BY:'BYBIT',BG:'BITGET',BN:'BINANCE',AS:'ASTER',OK:'OKX',OKEX:'OKX',HY:'HYPERLIQUID',HL:'HYPERLIQUID',HYPER:'HYPERLIQUID'};
const venue=name=>{const upper=cleanSignal(name).toUpperCase();return venues[upper]??upper;};
function legs(match){return match?{buy:venue(match[1]),sell:venue(match[2])}:{};}
export function readSignalHeadline(title){
  const fields=fieldsOf(title), firstRank=readRank(fields[0]);
  // The shown symbols can themselves be R1 or SS. Identify the strategy
  // field before interpreting surrounding text as a symbol or rank.
  const index=(firstRank||fields[0]==='专题')&&modeField.test(fields[2]||'')?2:1;
  const name=fields[index]?.match(modeField)?.[1];
  if(!name)return {};
  const after=fields.slice(index+1);
  const rank=readRank(fields[index].slice(name.length).trim()) ?? (index===2?firstRank:null) ?? after.map(readRank).find(Boolean);
  const short=after.map(field=>field.match(/^([\w.:-]+)\s*(?:→|->|⇒)\s*([\w.:-]+)$/u)).find(Boolean);
  return {symbol:fields[index-1],mode:normalizeMode(name),rank,...legs(short)};
}
export function readPinSignal(line,symbol){
  const head=line.match(pinRoute);
  if(!head)return null;
  return {symbol,mode:normalizeMode(head[1]),rank:readRank(head[0].match(/^R\d+\+?/iu)[0]),...legs(line.slice(head[0].length).trim().match(namedDirection))};
}
function readNumberedSignal(line,topic){
  const fields=fieldsOf(line),head=fields[0].match(numberedRoute);
  if(head)return {symbol:fields[0].slice(head[0].length).trim(),mode:normalizeMode(head[1]),rank:readRank(fields[2]),...legs(fields[1]?.match(slashDirection))};
  if(topic){
    const symbol=fields[0].match(/^\d+[.、)]\s*(\S+)$/u)?.[1];
    if(symbol)return {symbol,mode:'FF',...legs(fields[1]?.match(slashDirection))};
  }
  return null;
}
function ordinarySignal(message,lines){
  const fromTitle=readSignalHeadline(message.title);
  const signal=fromTitle.mode?fromTitle:readSignalHeadline(lines[0]);
  if(!signal.mode)return null;
  const route=lines.map(s=>s.match(namedDirection)).find(Boolean);
  return {...signal,...legs(route)};
}
export function filterActive(f){
  return !!f && !!(f.symbol?.trim() || f.minRank!=null || f.strategies?.length || f.buyExchanges?.length || f.sellExchanges?.length);
}
export function matchesSignal(signal,f){
  if(!filterActive(f))return true;
  if(!signal)return false;
  const wanted=cleanSignal(f.symbol).toUpperCase().split(/[\s,，、;；]+/u).filter(Boolean);
  if(wanted.length&&!wanted.includes(cleanSignal(signal.symbol).toUpperCase()))return false;
  const level=typeof signal.rank==='number'?signal.rank:Number(signal.rank?.match(/^R(\d+)\+?$/iu)?.[1]);
  if(f.minRank!=null && !(level>=f.minRank))return false;
  if(f.strategies?.length && !f.strategies.includes(signal.mode))return false;
  if(f.buyExchanges?.length && !f.buyExchanges.some(ex=>venue(ex)===venue(signal.buy)))return false;
  return !f.sellExchanges?.length || f.sellExchanges.some(ex=>venue(ex)===venue(signal.sell));
}
export function matchesBotCard(data,filters){
  if(!filterActive(filters))return true;
  const [buy,sell]=data?.details?.legs??[];
  const symbol=String(data?.asset??'').replace(/^(?:name|symbol):[^:]+:/iu,'');
  return matchesSignal({symbol,mode:normalizeMode(data?.strategy),rank:data?.v2Residual?.level,buy:buy?.exchange,sell:sell?.exchange},filters);
}
function parseBlocks(message){
  const title=cleanSignal(message.title),lines=String(message.body??'').split(/\r\n|\r|\n/u),normalized=lines.map(cleanSignal);
  const cluster=clusterTitle.test(title),symbol=cluster?fieldsOf(title)[1]:null,topic=topicTitle.test(title)||normalized.some(s=>topicTitle.test(s));
  const blocks=[];
  normalized.forEach((line,index)=>{
    const signal=cluster?readPinSignal(line,symbol):readNumberedSignal(line,topic);
    if(signal)blocks.push({start:index,signal});
  });
  return {lines,normalized,blocks,cluster,topic};
}
export function messageRanks(message){
  const {blocks,normalized}=parseBlocks(message);
  if(blocks.length)return [...new Set(blocks.map(b=>b.signal.rank).filter(Boolean))];
  const rank=ordinarySignal(message,normalized)?.rank;
  return rank?[rank]:[];
}
function visibleAction(action,signals){
  try{
    const url=new URL(action.url),combo=url.searchParams.get('combo');
    if(!combo)return true;
    const [mode,symbol,buy,sell]=combo.split('.');
    if(!mode||!symbol||!buy||!sell)return true;
    return signals.some(s=>s.mode===normalizeMode(mode)&&s.symbol?.toUpperCase()===symbol.toUpperCase()&&venue(s.buy)===venue(buy)&&venue(s.sell)===venue(sell));
  }catch{return true;}
}
export function filterBotMessage(message,f){
  if(!message||!filterActive(f))return message;
  const {blocks,normalized,lines,cluster,topic}=parseBlocks(message);
  if(!blocks.length)return matchesSignal(ordinarySignal(message,normalized),f)?message:null;
  const kept=blocks.filter(b=>matchesSignal(b.signal,f));
  if(!kept.length)return null;
  if(kept.length===blocks.length)return message;
  const footer=cluster?normalized.findIndex((s,i)=>i>blocks.at(-1).start&&pinWarning.test(s)):-1;
  const out=[];
  for(let i=0;i<blocks.length;i++)if(kept.includes(blocks[i]))out.push(...lines.slice(blocks[i].start,blocks[i+1]?.start??(footer<0?lines.length:footer)));
  if(footer>=0)out.push(...lines.slice(footer));
  const title=cluster?message.title.replace(/\d+\s*组/u,kept.length+'组'):(topic?'[Binance / Aster 专题价差]':'DEX 套利')+'｜'+kept.length+'组';
  return {...message,title,body:out.join('\n').trimEnd(),...(message.actions?{actions:message.actions.filter(a=>visibleAction(a,kept.map(b=>b.signal)))}:{})};
}
