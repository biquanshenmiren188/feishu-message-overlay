export function transferCoin(leg) {
  const symbol=String(leg?.symbol || '');
  if (String(leg?.exchange).toLowerCase()==='okx' && symbol.includes('-')) {
    const match=/^([\p{L}\p{N}_$.!-]{1,40})-USDT(-SWAP)?$/iu.exec(symbol);
    return match && (leg.spot ? !match[2] : !!match[2]) ? match[1] : null;
  }
  return /^([\p{L}\p{N}_$.!-]{1,40})(?:\/|_)?USDT$/iu.exec(symbol)?.[1]?.replace(/_$/,'') || null;
}
const walletCodes = {开:'open', 关:'closed', 不支持:'closed', 支持:'supported', 延迟:'delayed', 拥堵:'congested', 受限:'restricted'};
const radarCodes = {可用:'open', 暂停:'closed', 不支持:'closed', 支持:'supported', 延迟:'delayed', 拥堵:'congested', 受限:'restricted'};
function walletChannels(wallet, fresh) {
  const text = String(wallet?.text || '');
  const body = text.match(/【(?:官方|官方名单|Cexorer补充)[｜|][^】]*】：([\s\S]*)/u)?.[1];
  if (!body) return [];
  const channels = [];
  for (const clause of body.split(/[；;\n]/)) {
    const fields = /^\s*充([^/\s]+)\/提([^\s]+)\s+(.+?)\s*$/u.exec(clause);
    if (!fields) continue;
    const pair = fields.slice(1,3).map(code => fresh ? walletCodes[code] ?? 'unknown' : 'unknown');
    for (const name of fields[3].split(/[,，、]/).map(raw => raw.trim()).filter(Boolean)) {
      channels.push({name, pair});
    }
  }
  return channels;
}
export function radarMatrix(legs, lookup, now=Date.now(), wallets=[]) {
  const rows = legs.map(leg => {
    const coin = transferCoin(leg);
    const venue = String(leg.exchange).toLowerCase();
    const items = coin ? lookup(coin)?.items : null;
    const data = items?.find(x => x.exchange.toLowerCase() === venue && x.coin === coin);
    const expectedKey = venue + ':' + coin;
    const candidates = coin ? wallets.filter(w=>typeof w.key === 'string' && w.key.toLowerCase() === expectedKey.toLowerCase()) : [];
    const wallet = candidates.find(w=>w.key === expectedKey) || (candidates.length === 1 ? candidates[0] : null);
    const checked = Date.parse(wallet?.checkedAt), expires = Date.parse(wallet?.expiresAt);
    const valid = wallet?.refreshFailed === false && checked <= now + 30000 && expires > now;
    const snapshot = walletChannels(wallet, valid && now - checked <= 120000);
    const fresh = data && !data.error && Number.isFinite(data.checkedAt) && now-data.checkedAt <= 120000 && data.checkedAt <= now+30000;
    const direct = data?.chains || [];
    const channels = direct.map(c => {
      const name = c.chain;
      const pair = ['deposit','withdraw'].map((side, i) => {
        const evidence = c[side+'Evidence'];
        if (c[side+'Hidden']) return 'unknown';
        if (fresh && (!evidence || Number.isFinite(evidence.at) && now-evidence.at <= 120000 && evidence.at <= now+30000)) {
          const state = radarCodes[c[side]];
          if (state) return state;
        }
        // Supplement only an unambiguous exact channel from the other source.
        const matches = snapshot.filter(x => x.name === name);
        return matches.length === 1 && direct.filter(x => x.chain === name).length === 1 ? matches[0].pair[i] : 'unknown';
      });
      return {name, pair};
    });
    const directNames = new Set(channels.map(channel => channel.name));
    for (const channel of snapshot) if (!directNames.has(channel.name)) channels.push(channel);
    const noSpot = !leg.spot && valid && expires-checked<=7200001 && !channels.length &&
      /[｜|]无现货[｜|】]/.test(wallet.text || '') && /该平台无现货/.test(wallet.text || '');
    return {exchange:String(leg.exchange).toUpperCase(), coin, noSpot, channels};
  });
  return {rows, text:rows.map(row=>row.exchange+' '+row.channels.map(c=>c.name).join('、')).join('\n')};
}
export function createRadarTransfers(onChange, fetcher=fetch, clock=Date.now) {
  const entries=new Map();let running=false;
  return {
    get:coin=>entries.get(coin)?.data,
    async refresh(legs) {
      if(running||document.hidden)return;
      running=true;
      const coins=[...new Set(legs.map(transferCoin).filter(Boolean))];
      for(const coin of entries.keys())if(!coins.includes(coin))entries.delete(coin);
      try {
        // Bound concurrency; repeated cards share a single coin query.
        let index=0;
        await Promise.all([0,1].map(async()=>{while(index<coins.length){
          const coin=coins[index++], old=entries.get(coin);
          if(old&&clock()<old.next)continue;
          const entry=old || {data:null,failures:0,next:0};entries.set(coin,entry);
          try {
            const r=await fetcher('/api/transfers/query?coin='+encodeURIComponent(coin),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
            if(!r.ok)throw Error('transfer');const data=await r.json();
            if(data.coin!==coin||!Array.isArray(data.items)||!Array.isArray(data.pending))throw Error('schema');
            entry.data=data;entry.failures=0;entry.next=clock()+(data.pending.length?1000:5000);
          }catch{entry.failures++;entry.next=clock()+Math.min(30000,5000*2**Math.min(3,entry.failures-1));}
          onChange();
        }}));
      }finally{running=false;}
    }
  };
}
