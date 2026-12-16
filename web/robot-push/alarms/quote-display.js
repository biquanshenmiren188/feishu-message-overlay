// Display only. The router, thresholds and delivery clock are independent.
export function createQuoteDisplay(interval=5000){
 const values=new Map();
 return {
  clear(){values.clear();},
  prune(ids){const keep=new Set(ids);for(const id of values.keys())if(!keep.has(id))values.delete(id);},
  read(rule,{fresh,confirmedTrigger=false},now){
   const state=rule.state||{};
   const identity=JSON.stringify([rule.exchange,rule.market,rule.symbol,rule.priceType,state.asset?.pair]);
   let saved=values.get(rule.id);
   if(saved?.identity!==identity){values.delete(rule.id);saved=null;}
   const valid=state.price!=null&&Number.isFinite(Number(state.price))&&Number(state.price)>0;
   const live=fresh&&valid;
   // A one-shot rule stops receiving live samples. Show its final server price
   // as a last quote, never as a continuing feed or an unverified cache hit.
   const final=confirmedTrigger&&state.status==='triggered'&&
    Number.isFinite(state.sampleAt)&&state.sampleAt>0&&Number.isFinite(state.observedAt)&&state.observedAt>0;
   // Keep routine price/source ticks together. Never pair a new decision with
   // a quote from before the crossing, or wait a whole interval on recovery.
   if(valid&&(!saved||final||live&&(!saved.live||state.status!==saved.status||now-saved.at>=interval))){
    saved={identity,at:now,live,status:state.status,value:state.price,source:{...state.source}};
    values.set(rule.id,saved);
   }else if(saved&&!live){
    saved.live=false;
   }
   return {value:saved?.value??null,source:saved?.source??null,last:!live};
  }
 };
}
