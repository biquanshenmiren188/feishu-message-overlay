"""Per-push-code tBTC alerts using the existing authenticated Bark outbox."""
import json
import math
import re
import sqlite3
import time
from contextlib import closing
from decimal import Decimal
from functools import lru_cache
import site_tasks
from pathlib import Path
from store import Conflict

SNAPSHOT = Path('/var/lib/radar-tbtc/public/quotes.json')
ROUND_HISTORY = SNAPSHOT.parent.parent / 'quote-rounds.sqlite'
FILTER_RULES = SNAPSHOT.parent.parent / 'quote-pool-rules.json'
RULE = 'tbtc-price'
WB_RULE = 'wbtc-tbtc-price'
MINT_RULE = 'tbtc-mint'
LARGE_RULE = 'tbtc-backed-mint'
DEPOSIT_RULE = 'tbtc-btc-deposit'
SALE_RULE = 'tbtc-large-sale'
SELLERS = SNAPSHOT.with_name('sellers.json')
DEPOSITS = SNAPSHOT.with_name('deposits.json')
SUPPLY = SNAPSHOT.with_name('supply.json')
BEST_POLICIES = ('prefilter-usdt-usdc-wbtc-best-v4', 'prefilter-usd-symbol-multihop-v5',
                 'prefilter-usd-weth-multihop-v6')
SECOND_POLICIES = (None,'exclude-usdt-usdc-v1','prefilter-usdt-usdc-v2','prefilter-usdt-usdc-wbtc-check-v3')
BEST_MODE = 'best_verified'
DISTINCT_ROUTES = 'distinct-clean-pools-v1'
MARKET_SOURCES = frozenset(('kyber','sushi','curve','clean_split'))
PRICE_LABELS = {'second': '次优报价', BEST_MODE: '两条路线报价'}


def filter_version():
    try:
        rules = json.loads(FILTER_RULES.read_bytes())
        revision, changed = rules['revision'], rules['changedAt']
        if (type(revision) is not int or revision <= 0 or type(changed) not in (int, float)
                or not math.isfinite(changed) or changed <= 0 or type(rules['blockUsd']) is not bool
                or not isinstance(rules['tokens'],list)):
            return None
        if any(not re.fullmatch(r'0x[0-9a-f]{40}',token['address'])
               or not isinstance(token['symbol'],str) or not token['symbol'].strip() for token in rules['tokens']):
            return None
        return revision, changed
    except FileNotFoundError:
        return 0, 0
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def initialize(store):
    with store.lock, store.db:
        store.db.execute("BEGIN IMMEDIATE")
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_sale_webhooks(
            batch TEXT PRIMARY KEY, received REAL NOT NULL)""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_page_history(
            profile TEXT NOT NULL, at REAL NOT NULL, venue TEXT NOT NULL, target TEXT NOT NULL,
            price TEXT NOT NULL, PRIMARY KEY(profile,at,venue,target))""")
        # Keep the original five-column history writable by the previous server on rollback.
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_page_quote_modes(
            profile TEXT NOT NULL, at REAL NOT NULL, venue TEXT NOT NULL, target TEXT NOT NULL,
            mode TEXT NOT NULL, PRIMARY KEY(profile,at,venue,target))""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_price_alerts(
            profile TEXT PRIMARY KEY,target TEXT,revision INTEGER NOT NULL,last_sample TEXT,
            hits INTEGER NOT NULL DEFAULT 0, fired INTEGER NOT NULL DEFAULT 0)""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_quote_health(
            profile TEXT PRIMARY KEY,since REAL NOT NULL,warned REAL NOT NULL DEFAULT 0)""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS wbtc_tbtc_alerts(
            profile TEXT PRIMARY KEY, target TEXT, page INTEGER, bark INTEGER,
            changed REAL, last REAL DEFAULT 0, fired INTEGER DEFAULT 0, revision INTEGER DEFAULT 0)""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS wbtc_tbtc_page(
            profile TEXT, at REAL, venue TEXT, target TEXT, price TEXT, PRIMARY KEY(profile,at,target))""")
        columns={r['name'] for r in store.db.execute('PRAGMA table_info(tbtc_price_alerts)')}
        if 'master_enabled' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN master_enabled INTEGER NOT NULL DEFAULT 1')
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN master_since REAL NOT NULL DEFAULT 0')
        if 'sale_since' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN sale_since REAL')
        if 'sale_threshold' not in columns:
            store.db.execute("ALTER TABLE tbtc_price_alerts ADD COLUMN sale_threshold TEXT NOT NULL DEFAULT '5'")
        if 'round_cursor' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN round_cursor REAL NOT NULL DEFAULT 0')
            store.db.execute('UPDATE tbtc_price_alerts SET round_cursor=?',(time.time(),))
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_price_settings_history(
            profile TEXT NOT NULL, at REAL NOT NULL, target TEXT, bark INTEGER NOT NULL)""")
        for column in ('page_enabled','bark_enabled'):
            if column not in columns:
                store.db.execute(f'ALTER TABLE tbtc_price_alerts ADD COLUMN {column} INTEGER NOT NULL DEFAULT 1')
        if 'mint_since' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN mint_since REAL')
        if 'mint_threshold' not in columns:
            store.db.execute("ALTER TABLE tbtc_price_alerts ADD COLUMN mint_threshold TEXT NOT NULL DEFAULT '10'")
        if 'large_mint_since' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN large_mint_since REAL')
            store.db.execute("ALTER TABLE tbtc_price_alerts ADD COLUMN large_mint_threshold TEXT NOT NULL DEFAULT '30'")
        if 'quote_rank' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN quote_rank INTEGER DEFAULT 2')
            for row in store.db.execute('SELECT profile FROM tbtc_price_alerts').fetchall():
                store.cancel(row['profile'],RULE)
            store.db.execute('UPDATE tbtc_price_alerts SET hits=0,fired=0,last_sample=NULL')
        if 'deposit_since' not in columns:
            store.db.execute('ALTER TABLE tbtc_price_alerts ADD COLUMN deposit_since REAL')
            store.db.execute("ALTER TABLE tbtc_price_alerts ADD COLUMN deposit_threshold TEXT NOT NULL DEFAULT '30'")
        store.db.execute("""CREATE TABLE IF NOT EXISTS tbtc_mint_sent(
            profile TEXT NOT NULL, chain TEXT NOT NULL, tx TEXT NOT NULL,
            PRIMARY KEY(profile,chain,tx))""")
        if 'round_cursor' not in columns:
            store.db.execute("""INSERT INTO tbtc_price_settings_history
                SELECT profile,round_cursor,target,bark_enabled FROM tbtc_price_alerts""")


def sample(now, book=None, version=None):
    try:
        version = version if version is not None else filter_version()
        if version is None:
            return None
        revision, changed = version
        if book is None:
            book = json.loads(SNAPSHOT.read_bytes())
        if book.get('filterRevision',0) != revision or book['time'] < changed:
            return None
        row = next(r for r in book['quotes'] if r['currency']=='cbBTC' and r['size']==1 and not r['reverse'])
        policy = book.get('routePolicy')
        best = policy in BEST_POLICIES
        if best:
            if row.get('alertSample') is not True or row.get('venueCount',0)<1:
                return None
        elif policy not in SECOND_POLICIES or row.get('venueCount',2)<2 or row.get('alertSample') is False:
            return None
        quote = row['confirmed' if best else 'second']
        at, raw = quote['at'], int(quote['rawOut'])
        if best and book.get('confirmationPolicy') is not None:
            leaders = row.get('leaders')
            if (book['confirmationPolicy'] != DISTINCT_ROUTES or row['venueCount'] < 2
                    or not isinstance(leaders,list) or len(leaders) != 2 or len(set(leaders)) != 2
                    or not set(leaders) <= MARKET_SOURCES or quote.get('route') != leaders[1]):
                return None
            first, second = (row[name] for name in leaders)
            if (not first['venue'] or first['venue'] == second['venue'] or second['venue'] != quote['venue']
                    or min(int(first['rawOut']),int(second['rawOut'])) != raw or int(second['rawOut']) != raw
                    or min(first['at'],second['at']) != at):
                return None
        if at < changed or (revision and (not best or quote.get('filterRevision') != revision
                                         or row.get('filterRevision') != revision)):
            return None
        if raw > 0 and 0 <= now-at and now<quote['validUntil'] and 0 <= now-book['time'] < 12:
            return Decimal(raw).scaleb(-18),quote['venue'],at,BEST_MODE if best else 'second'
    except (OSError, ValueError, KeyError, StopIteration, TypeError):
        pass
    return None


def state(store, profile):
    with store.lock:
        row = store.db.execute('SELECT * FROM tbtc_price_alerts WHERE profile=?',(profile,)).fetchone()
        w=store.db.execute('SELECT * FROM wbtc_tbtc_alerts WHERE profile=?',(profile,)).fetchone()
        return dict(wbtcTarget=w['target'] if w else None, wbtcPage=bool(w and w['page']),
                    wbtcBark=bool(w and w['bark']),wbtcSince=w['changed'] if w else 0,
                    target=row['target'] if row else None, revision=row['revision'] if row else 0,
                    masterEnabled=bool(row['master_enabled']) if row else True,
                    masterSince=row['master_since'] if row else 0,
                    saleEnabled=bool(row and row['sale_since'] is not None),
                    saleThreshold=row['sale_threshold'] if row else '5',
                    pageEnabled=bool(row['page_enabled']) if row else True,
                    barkEnabled=bool(row['bark_enabled']) if row else True, mintEnabled=bool(row and row['mint_since'] is not None),
                    mintThreshold=row['mint_threshold'] if row else '10',devices=len(store.device_list(profile)),
                    largeMintEnabled=bool(row and row['large_mint_since'] is not None),
                    largeMintThreshold=row['large_mint_threshold'] if row else '30',
                    depositEnabled=bool(row and row['deposit_since'] is not None),
                    depositThreshold=row['deposit_threshold'] if row else '30')


def page_quote_mode(data,now):
    requested=data.get('quoteMode')
    version=filter_version()
    if version is None:return None
    revision,changed=version
    if requested not in (None, 'second', BEST_MODE):
        return None
    try:
        book=json.loads(SNAPSHOT.read_bytes())
    except (OSError,ValueError):
        return None
    if not isinstance(book,dict) or not book.get('quotes'):
        return None
    if book.get('filterRevision',0)!=revision or data.get('filterRevision',0)!=revision or data['at']<changed:
        return None
    if book.get('routePolicy') in SECOND_POLICIES:
        return 'second' if not revision and requested!=BEST_MODE else None
    if book.get('routePolicy') not in BEST_POLICIES or requested!=BEST_MODE:
        return None
    at=data['at']
    if not 0<=now-at<12:
        return None
    if ROUND_HISTORY.is_file():
        try:
            with closing(sqlite3.connect(ROUND_HISTORY.as_uri()+'?mode=ro',uri=True,timeout=.15)) as db:
                constraint,params=selection_filter(db,version)
                match=db.execute("""SELECT 1 FROM quote_selection WHERE captured BETWEEN ? AND ?
                        AND mode=? AND quoted_at=? AND venue=? AND raw=? AND """+constraint+" LIMIT 1",
                        (max(now-12,changed),now,BEST_MODE,at,data['venue'],data['rawOut'],*params)).fetchone()
                return BEST_MODE if match else None
        except sqlite3.Error:
            return None
    quote=sample(now,book,version)
    if quote==(Decimal(data['rawOut']).scaleb(-18),data['venue'],at,BEST_MODE):
        return BEST_MODE


def record_page(store,profile,data):
    if data.get("asset")=="WBTC":
        return record_wbtc(store,profile,data)
    at,venue,raw=data.get('at'),data.get('venue'),data.get('rawOut')
    if (type(at) not in (float,int) or not math.isfinite(at) or not -10<=time.time()-at<=120
            or not isinstance(venue,str) or not 1<=len(venue)<=64 or not venue.isprintable()
            or not isinstance(raw,str) or not re.fullmatch(r'[0-9]{1,30}',raw)):
        raise ValueError('页面报警数据无效')
    price=Decimal(raw).scaleb(-18)
    with store.lock,store.db:
        config=state(store,profile)
        allowed=bool(at >= site_tasks.since(RULE) and config['masterEnabled'] and at>=config['masterSince'] and config['pageEnabled']
                     and config['target'] and config['target']==data.get('target') and price>=Decimal(config['target']))
        mode=page_quote_mode(data,time.time()) if allowed else None
        allowed=bool(mode)
        if mode:
            store.db.execute('INSERT OR IGNORE INTO tbtc_page_history VALUES (?,?,?,?,?)',
                             (profile,at,venue,config['target'],format(price,'.4f')))
            if mode==BEST_MODE:
                store.db.execute('INSERT OR IGNORE INTO tbtc_page_quote_modes VALUES (?,?,?,?,?)',
                                 (profile,at,venue,config['target'],mode))
                store.db.execute('DELETE FROM tbtc_page_quote_modes WHERE profile=? AND at<?',(profile,time.time()-30*86400))
            store.db.execute('DELETE FROM tbtc_page_history WHERE profile=? AND at<?',(profile,time.time()-30*86400))
    return {'ok':True,'allowed':allowed}


def history(store,profile,query):
    page=int(query.get('page',['1'])[0])
    before=float(query.get('before',[time.time()])[0])
    if not 1<=page<=100000 or not 0<before<=time.time()+60:
        raise ValueError('页码或查询时间无效')
    bounds=(profile,before-30*86400,before)
    sql="""WITH deliveries AS (
        SELECT at,rule_id,json_extract(payload,'$.title') title,json_extract(payload,'$.body') body,
               coalesce(json_extract(payload,'$.tx'),json_extract(payload,'$.outpoint'),'') ref,status,id
        FROM events WHERE profile=? AND at BETWEEN ? AND ? AND rule_id IN (?,?,?,?,?,?)
    ), alerts AS (
        SELECT at,rule_id,title,body,ref,json_group_array(status) statuses,json_group_array(id) ids FROM deliveries
        GROUP BY at,rule_id,title,body,ref
        UNION ALL SELECT at,'page',CASE WHEN mode='best_verified' THEN '页面两条路线报价达标 · '
            ELSE '页面报价达标 · ' END||venue,'1 cbBTC ≈ '||price||' tBTC · 目标 '||target,'','[]','[]'
        FROM tbtc_page_history LEFT JOIN tbtc_page_quote_modes USING(profile,at,venue,target)
        WHERE profile=? AND at BETWEEN ? AND ?
        UNION ALL SELECT at,'page','WBTC 页面两条路线达标 · '||venue,
          '1 WBTC ≈ '||price||' tBTC · 目标 '||target,'','[]','[]' FROM wbtc_tbtc_page
          WHERE profile=? AND at BETWEEN ? AND ?
    ) SELECT at,rule_id,title,body,statuses,ids,COUNT(*) OVER () total FROM alerts
    ORDER BY at DESC,rule_id,title,body,ref LIMIT 6 OFFSET ?"""
    with store.lock:
        rows=store.db.execute(sql,(*bounds,RULE,MINT_RULE,LARGE_RULE,DEPOSIT_RULE,SALE_RULE,WB_RULE,*bounds,*bounds,(page-1)*6)).fetchall()
        items=[]
        for r in rows:
            item=dict(at=r['at'],kind=r['rule_id'],title=r['title'],body=r['body'],statuses=json.loads(r['statuses']))
            if r['rule_id']==SALE_RULE:
                item['sale']=sale_history(store,profile,r['ids'])
            items.append(item)
    return dict(before=before,total=rows[0]['total'] if rows else 0,pageSize=6,items=items)


def sale_history(store,profile,ids):
    devices=[]
    rows=store.db.execute("""SELECT e.payload,e.status,e.error,w.received FROM events e
        LEFT JOIN tbtc_sale_webhooks w ON w.batch=json_extract(e.payload,'$.scanBatch')
        WHERE e.profile=? AND e.id IN (SELECT value FROM json_each(?))
        ORDER BY json_extract(e.payload,'$.deviceLabel'),e.id""",(profile,ids))
    for row in rows:
        payload=json.loads(row['payload'])
        devices.append(dict(label=payload.get('deviceLabel'),status=row['status'],error=row['error'],
                            attempts=payload.get('barkAttempts',[])))
    return dict(tx=payload['tx'],seller=payload['seller'],amount=payload.get('sold'),
                tradedAt=payload.get('tradedAt'),scannedAt=payload.get('scannedAt'),
                trigger=payload.get('trigger'),webhookAt=row['received'],devices=devices)


def mint_threshold(value,label):
    if not isinstance(value,str) or not re.fullmatch(r'[0-9]{1,12}(?:\.[0-9]{1,8})?',value) or Decimal(value)<=0:
        raise ValueError(label+'须大于零，最多 8 位小数')
    return format(Decimal(value).normalize(),'f')

def set_master(store, profile, data):
    enabled=data.get('masterEnabled')
    if set(data)!={'revision','masterEnabled'} or type(enabled) is not bool:
        raise ValueError('总开关参数无效')
    with store.lock,store.db:
        old=state(store,profile)
        if type(data['revision']) is not int or data['revision']!=old['revision']:
            raise Conflict('设置已更新，请重新打开铃铛')
        if old['masterEnabled']==enabled:return old
        now=time.time()
        store.db.execute("""INSERT INTO tbtc_price_alerts(profile,revision,master_enabled,master_since,round_cursor)
            VALUES(?,1,?,?,?) ON CONFLICT(profile) DO UPDATE SET revision=revision+1,
            master_enabled=excluded.master_enabled,master_since=excluded.master_since,
            round_cursor=excluded.round_cursor,hits=0,fired=0,last_sample=NULL""",(profile,enabled,now,now))
        store.db.execute('UPDATE wbtc_tbtc_alerts SET last=0,fired=0,changed=? WHERE profile=?',(now,profile))
        for rule in (RULE,WB_RULE,SALE_RULE,MINT_RULE,LARGE_RULE,DEPOSIT_RULE):
            store.cancel(profile,rule)
        if enabled:
            for col in ('sale_since','mint_since','large_mint_since','deposit_since'):
                store.db.execute(f'UPDATE tbtc_price_alerts SET {col}=? WHERE profile=? AND {col} IS NOT NULL',(now,profile))
        store.db.execute('INSERT INTO tbtc_price_settings_history VALUES(?,?,?,?)',
                         (profile,now,old['target'],enabled and old['barkEnabled']))
        return state(store,profile)


def configure(store, profile, data):
    if 'masterEnabled' in data:return set_master(store,profile,data)
    target = data.get('target')
    if 'target' not in data or (target is not None and
            (not isinstance(target,str) or not re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,4})?',target) or Decimal(target)<=0)):
        raise ValueError('请输入大于零的目标兑换价，最多四位小数')
    with store.lock, store.db:
        old = state(store,profile)
        if type(data.get('revision')) is not int or data['revision'] != old['revision']:
            raise Conflict('设置已更新，请重新打开铃铛')
        page = data.get('pageEnabled',old['pageEnabled'])
        bark = data.get('barkEnabled',old['barkEnabled'])
        mint = data.get('mintEnabled',old['mintEnabled'])
        sale = data.get('saleEnabled',old['saleEnabled'])
        sale_min=mint_threshold(data.get('saleThreshold',old['saleThreshold']),'单笔卖出阈值')
        sale_changed=(sale,sale_min)!=(old['saleEnabled'],old['saleThreshold'])
        minimum=mint_threshold(data.get('mintThreshold',old['mintThreshold']),'铸币缺口阈值')
        large=data.get('largeMintEnabled',old['largeMintEnabled'])
        large_min=mint_threshold(data.get('largeMintThreshold',old['largeMintThreshold']),'单笔正常铸币阈值')
        deposit=data.get('depositEnabled',old['depositEnabled'])
        deposit_min=mint_threshold(data.get('depositThreshold',old['depositThreshold']),'单笔 BTC 入金阈值')
        deposit_changed=(deposit,deposit_min)!=(old['depositEnabled'],old['depositThreshold'])
        if not all(type(x) is bool for x in (page,bark,mint,large,deposit,sale)):
            raise ValueError('提醒方式无效')
        large_changed=(large,large_min)!=(old['largeMintEnabled'],old['largeMintThreshold'])
        wb = data.get('wbtcTarget',old['wbtcTarget'])
        wp,wbark = data.get('wbtcPage',old['wbtcPage']),data.get('wbtcBark',old['wbtcBark'])
        if type(wp) is not bool or type(wbark) is not bool or (wb is None and (wp or wbark)) or (wb is not None and
                (not isinstance(wb,str) or not re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,4})?',wb) or Decimal(wb)<=0)):
            raise ValueError('请先填写 WBTC 目标价，大于零且最多四位小数')
        wb_changed = (wb,wp,wbark)!=(old['wbtcTarget'],old['wbtcPage'],old['wbtcBark'])
        if not wb_changed and not sale_changed and not deposit_changed and not large_changed and (target,page,bark,mint,minimum)==(old['target'],old['pageEnabled'],old['barkEnabled'],old['mintEnabled'],old['mintThreshold']):
            return old
        store.db.execute("""INSERT INTO tbtc_price_alerts(profile,target,revision,page_enabled,bark_enabled)
                            VALUES(?,?,?,?,?) ON CONFLICT(profile) DO UPDATE SET target=excluded.target,
                            revision=excluded.revision,page_enabled=excluded.page_enabled,bark_enabled=excluded.bark_enabled""",
                         (profile,target,old['revision']+1,page,bark))
        if wb_changed:
            if (wb,wbark) != (old['wbtcTarget'],old['wbtcBark']):
                store.cancel(profile,WB_RULE)
                store.db.execute("""INSERT OR REPLACE INTO wbtc_tbtc_alerts(profile,target,page,bark,changed)
                                    VALUES(?,?,?,?,?)""",(profile,wb,wp,wbark,time.time()))
            else:
                store.db.execute('UPDATE wbtc_tbtc_alerts SET page=? WHERE profile=?',(wp,profile))
        if sale_changed:
            store.db.execute('UPDATE tbtc_price_alerts SET sale_threshold=?,sale_since=? WHERE profile=?',
                             (sale_min,time.time() if sale else None,profile))
            store.cancel(profile,SALE_RULE)
        if target != old['target'] or bark != old['barkEnabled']:
            store.cancel(profile,RULE)
            changed=time.time()
            store.db.execute('UPDATE tbtc_price_alerts SET hits=0,fired=0,last_sample=NULL,round_cursor=? WHERE profile=?',(changed,profile))
            store.db.execute('INSERT INTO tbtc_price_settings_history VALUES(?,?,?,?)',(profile,changed,target,bark and old['masterEnabled']))
        if mint!=old['mintEnabled'] or minimum!=old['mintThreshold']:
            store.db.execute('UPDATE tbtc_price_alerts SET mint_threshold=? WHERE profile=?',(minimum,profile))
            store.db.execute('UPDATE tbtc_price_alerts SET mint_since=? WHERE profile=?',(time.time() if mint else None,profile))
            if not mint:store.cancel(profile,MINT_RULE)
        if large_changed:
            store.db.execute('UPDATE tbtc_price_alerts SET large_mint_threshold=?,large_mint_since=? WHERE profile=?',
                             (large_min,time.time() if large else None,profile))
            store.cancel(profile,LARGE_RULE)
        if deposit_changed:
            store.db.execute('UPDATE tbtc_price_alerts SET deposit_threshold=?,deposit_since=? WHERE profile=?',
                             (deposit_min,time.time() if deposit else None,profile))
            store.cancel(profile,DEPOSIT_RULE)
        return state(store,profile)


@lru_cache(maxsize=1)
def read_mints(path, inode, mtime):
    book=json.loads(path.read_bytes())
    ready={}
    flagged={}
    for chain in book['chains']:
        name=chain['name']
        if not chain['ok'] or chain.get('asset','tBTC')!='tBTC':continue
        ready[name]=chain['stamp']
        for r in chain.get('history',[]):
            key=r.get('tx') or r.get('eventId')
            eligible=r.get('kind')=='review' or (r.get('kind')=='matched' and r.get('tx'))
            if eligible and key and int(r['raw'])>0:
                flagged[name,key]=(r,chain['decimals'])
    return book['time'],ready,flagged


def mint_data(now):
    try:
        stat=SUPPLY.stat()
        stamp,ready,flagged=read_mints(SUPPLY,stat.st_ino,stat.st_mtime_ns)
        if 0<=now-stamp<180:return ready,flagged
    except (OSError,TypeError,ValueError,KeyError):
        pass
    return {},{}


def enqueue_mints(store,now):
    start = site_tasks.since(MINT_RULE)
    if now < start: return
    rules=store.db.execute('SELECT * FROM tbtc_price_alerts WHERE master_enabled=1 AND (mint_since IS NOT NULL OR large_mint_since IS NOT NULL)').fetchall()
    if not rules:return
    ready,flagged=mint_data(now)
    for (chain,tx),(record,decimals) in flagged.items():
        if not 0<=now-ready[chain]<180:continue
        detected=record.get('flaggedAt',record['time'])
        if detected < start: continue
        for rule in rules:
            profile=rule['profile']
            large=record['kind']=='matched'
            since=rule['large_mint_since'] if large else rule['mint_since']
            if since is None or detected<since or not eligible_amount(record,decimals,rule):continue
            key='backed:'+tx if large else tx
            inserted=store.db.execute('INSERT OR IGNORE INTO tbtc_mint_sent VALUES(?,?,?)',(profile,chain,key))
            if not inserted.rowcount:continue
            digits=str(int(record['raw'])).zfill(decimals+1)
            amount=(digits[:-decimals]+'.'+digits[-decimals:]).rstrip('0').rstrip('.') if decimals else digits
            clock=time.strftime('%m/%d %H:%M:%S',time.gmtime(record['time']+8*3600))
            detail=f"本笔铸币 {amount} tBTC" if record.get('tx') else f"链上总供应 {amount} tBTC"
            if str(record.get('eventId','')).startswith('unlogged-mint:'):detail=f"未匹配铸币日志的供应增量 {amount} tBTC"
            if not large and 'unbackedRaw' in record and record.get('tx') and not record.get('supplyLimit'):
                missing=Decimal(record['unbackedRaw']).scaleb(-decimals)
                detail+=f" · 入金缺口 {format(missing.normalize(),'f')} tBTC"
            reference="\n"+record['tx'] if record.get('tx') else ""
            label='单笔大额铸币' if large else '疑似异常铸币'
            payload=dict(title=chain+' '+label,body=f"{detail} · {clock}（北京）\n{record['reason']}{reference}",
                         group=('tBTC 大额铸币' if large else 'tBTC 异常铸币'),level='critical',url='https://leida.shenmiren.work/radar/tbtc/',
                         chain=chain,tx=tx)
            devices=store.db.execute('SELECT * FROM devices WHERE profile=?',(profile,)).fetchall()
            if not large:payload['url']+='#issuance'
            for device in devices or [None]:store.event(profile,LARGE_RULE if large else MINT_RULE,payload,device,now)


def meets_mint_threshold(record,decimals,minimum):
    raw=int(record.get('unbackedRaw',record['raw']))
    return raw>=int(Decimal(minimum)*10**decimals)

def eligible_amount(record,decimals,rule):
    if record['kind']=='matched':
        return int(record['raw'])>int(Decimal(rule['large_mint_threshold'])*10**decimals)
    return meets_mint_threshold(record,decimals,rule['mint_threshold'])

def mint_delivery(store,profile,payload,now,rule_id=MINT_RULE):
    subscribed=store.db.execute('SELECT * FROM tbtc_price_alerts WHERE master_enabled=1 AND profile=?',(profile,)).fetchone()
    large=rule_id==LARGE_RULE
    if not subscribed or subscribed['large_mint_since' if large else 'mint_since'] is None:return False
    ready,flagged=mint_data(now)
    if payload['chain'] not in ready or not 0<=now-ready[payload['chain']]<180:return None
    item=flagged.get((payload['chain'],payload['tx']))
    return bool(item and (item[0]['kind']=='matched')==large and eligible_amount(*item,subscribed))


@lru_cache(maxsize=1)
def read_deposits(path, inode, mtime):
    data=json.loads(path.read_bytes())
    return data['time'],{f"{r['txid']}:{r['vout']}":r for r in data['deposits']}


def deposit_data(now):
    try:
        stat=DEPOSITS.stat()
        stamp,rows=read_deposits(DEPOSITS,stat.st_ino,stat.st_mtime_ns)
        if 0<=now-stamp<180:return rows
    except (OSError,ValueError,TypeError,KeyError):
        pass
    return None


def qualifies_deposit(row,rule):
    return (row['status'] in ('confirmed','mempool') and row.get('verifiedAt',0)>=rule['deposit_since']
            and row['sats']>int(Decimal(rule['deposit_threshold'])*10**8))


def enqueue_deposits(store,now):
    start = site_tasks.since(DEPOSIT_RULE)
    if now < start: return
    rules=store.db.execute('SELECT profile,deposit_since,deposit_threshold FROM tbtc_price_alerts WHERE master_enabled=1 AND deposit_since IS NOT NULL').fetchall()
    if not rules:return
    for key,row in (deposit_data(now) or {}).items():
        if row.get('verifiedAt', 0) < start: continue
        for rule in rules:
            if not qualifies_deposit(row,rule):continue
            profile=rule['profile']
            inserted=store.db.execute("INSERT OR IGNORE INTO tbtc_mint_sent VALUES(?,'Bitcoin',?)",(profile,key))
            if not inserted.rowcount:continue
            amount=format(Decimal(row['sats']).scaleb(-8).normalize(),'f')
            status='BTC 已确认' if row['status']=='confirmed' else 'BTC 已广播，待打包'
            payload=dict(title=f'tBTC 入金 {amount} BTC',body=f"{status} · 单笔超过 {rule['deposit_threshold']} BTC\n存款人 {row['depositor']}",
                         group='tBTC 大额入金',level='critical',outpoint=key,
                         url=f"https://mempool.space/tx/{row['txid']}#vout={row['vout']}")
            devices=store.db.execute('SELECT * FROM devices WHERE profile=?',(profile,)).fetchall()
            for device in devices or [None]:store.event(profile,DEPOSIT_RULE,payload,device,now)


def deposit_delivery(store,profile,payload,now):
    rule=store.db.execute('SELECT deposit_since,deposit_threshold FROM tbtc_price_alerts WHERE profile=? AND master_enabled=1 AND deposit_since IS NOT NULL',(profile,)).fetchone()
    if not rule:return False
    rows=deposit_data(now)
    if rows is None:return None
    row=rows.get(payload['outpoint'])
    if row and row['status']=='unverified':return None
    return bool(row and qualifies_deposit(row,rule))


@lru_cache(maxsize=1)
def read_sales(path,inode,mtime):
    data=json.loads(path.read_bytes())
    return data['time'],{(r['tx'],r['address']):r for r in data['largeSales']}

def sale_data(now):
    try:
        stat=SELLERS.stat()
        stamp,rows=read_sales(SELLERS,stat.st_ino,stat.st_mtime_ns)
        if 0<=now-stamp<180:return rows
    except (OSError,ValueError,KeyError,TypeError):
        pass

def qualifies_sale(rule,row):
    return bool(rule and rule['sale_since'] is not None and row['time']>=rule['sale_since']
                and int(row['soldRaw'])>int(Decimal(rule['sale_threshold']).scaleb(18)))

def enqueue_sales(store,now,batch=None):
    start = site_tasks.since(SALE_RULE)
    if now < start: return
    rows=sale_data(now) or {}
    if batch and any(r.get('scanBatch')==batch for r in rows.values()):
        store.db.execute('INSERT OR IGNORE INTO tbtc_sale_webhooks VALUES(?,?)',(batch,now))
        store.db.execute('DELETE FROM tbtc_sale_webhooks WHERE received<?',(now-31*86400,))
    rules=store.db.execute('SELECT * FROM tbtc_price_alerts WHERE master_enabled=1 AND sale_since IS NOT NULL').fetchall()
    if not rules:return
    for (tx,seller),row in rows.items():
        if row['time'] < start: continue
        for rule in rules:
            if not qualifies_sale(rule,row):continue
            profile=rule['profile']
            exists=store.db.execute("INSERT OR IGNORE INTO tbtc_mint_sent VALUES(?,?,?)",(profile,SALE_RULE,tx+seller))
            if not exists.rowcount:continue
            sold=format(Decimal(row['soldRaw']).scaleb(-18).normalize(),'f')
            clock=time.strftime('%H:%M:%S',time.gmtime(row['time']+28800))
            position='Aave 仓位' if row.get('source')=='aave' else '卖家'
            payload=dict(title=f'ETH 链上卖出 {sold} tBTC',body=f'{position} {seller} · {clock}（北京）',
                         tx=tx,seller=seller,sold=sold,tradedAt=row['time'],scannedAt=row.get('scannedAt'),
                         scanBatch=row.get('scanBatch'),trigger='webhook' if batch and row.get('scanBatch')==batch else 'poll',
                         group='tBTC 大额卖出',level='critical',url='https://etherscan.io/tx/'+tx)
            devices=store.db.execute('SELECT * FROM devices WHERE profile=?',(profile,)).fetchall()
            for device in devices or [None]:store.event(profile,SALE_RULE,payload,device,now)

def sale_delivery(store,profile,payload,now):
    rule=store.db.execute('SELECT sale_since,sale_threshold FROM tbtc_price_alerts WHERE profile=? AND master_enabled=1',(profile,)).fetchone()
    if not rule or rule['sale_since'] is None:return False
    rows=sale_data(now)
    if rows is None:return None
    row=rows.get((payload['tx'],payload['seller']))
    return bool(row and qualifies_sale(rule,row))

def tick_chain(store):
    now = time.time()
    with store.lock, store.db:
        enqueue_sales(store,now)
        enqueue_deposits(store,now)
        enqueue_mints(store,now)


def selection_filter(reader, version):
    revision, changed = version
    columns = {row[1] for row in reader.execute('PRAGMA table_info(quote_selection)')}
    if 'filter_revision' not in columns:
        return ('0' if revision else '1'), ()
    if not revision:
        return 'coalesce(filter_revision,0)=0', ()
    return "filter_revision=? AND quoted_at>=? AND mode='best_verified'", (revision, changed)


def price_rounds(reader, after, through, version=(0,0)):
    # Old rounds keep the policy in effect when they were collected. An empty
    # selection in a new round means the collector had no valid quote.
    legacy="""SELECT captured,CASE WHEN venues=1 THEN best_raw ELSE second_raw END AS raw,
              venue,quoted_at,CASE WHEN venues=1 THEN 'single' ELSE 'second' END AS mode
              FROM quote_rounds WHERE captured>? AND captured<=?"""
    bounds=(max(after,version[1]),through)
    if version[0]:legacy+=" AND 0"
    if reader.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quote_selection'").fetchone():
        legacy+=" AND NOT EXISTS (SELECT 1 FROM quote_selection s WHERE s.captured=quote_rounds.captured)"
        condition,params=selection_filter(reader,version)
        query="SELECT captured,raw,venue,quoted_at,mode FROM quote_selection WHERE captured>? AND captured<=? AND "+condition+" UNION ALL "+legacy
        bounds=(*bounds,*params,*bounds)
    else:
        query=legacy
    return reader.execute(query+" ORDER BY captured LIMIT 256",bounds).fetchall()


def latest_confirmed_round(reader, since, now, version=(0,0)):
    bounds=(max(since,version[1]),now)
    legacy="""SELECT captured FROM quote_rounds WHERE captured BETWEEN ? AND ?
              AND venues>=2 AND second_raw IS NOT NULL"""
    if version[0]:legacy+=" AND 0"
    if reader.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quote_selection'").fetchone():
        legacy+=" AND NOT EXISTS (SELECT 1 FROM quote_selection s WHERE s.captured=quote_rounds.captured)"
        condition,params=selection_filter(reader,version)
        query="""SELECT captured FROM quote_selection WHERE captured BETWEEN ? AND ?
                 AND mode IN ('best_verified','second') AND raw IS NOT NULL AND """+condition+" UNION ALL "+legacy
        bounds=(*bounds,*params,*bounds)
    else:
        query=legacy
    row=reader.execute(query+' ORDER BY captured DESC LIMIT 1',bounds).fetchone()
    return row[0] if row else 0


class QuoteMonitor:
    def __init__(self, target_file):
        self.target_file = target_file
        self.targets = None
        self.exported = 0

    def export(self, targets, now):
        if self.targets == targets and now-self.exported < 10:
            return
        pending = self.target_file.with_suffix('.tmp')
        pending.write_text(json.dumps(targets))
        pending.chmod(0o640)
        pending.replace(self.target_file)
        self.targets, self.exported = targets, now

    def tick(self, store):
        now = time.time()
        enabled = max(site_tasks.since(RULE),site_tasks.enabled_since('quotes'))
        with store.lock, store.db:
            rules = store.db.execute("""SELECT profile,target,bark_enabled,master_since
                FROM tbtc_price_alerts WHERE master_enabled AND target IS NOT NULL
                AND (page_enabled OR bark_enabled)""").fetchall() if now>=enabled else []
            targets = sorted({str(int(Decimal(rule['target'])*10**18)) for rule in rules})
            self.export(targets, now)
            subscribed = {rule['profile']:rule for rule in rules if rule['bark_enabled']}
            states = {r['profile']:r for r in store.db.execute("SELECT * FROM tbtc_quote_health")}
            for profile in states.keys()-subscribed.keys():
                store.db.execute("DELETE FROM tbtc_quote_health WHERE profile=?", (profile,))
            if not subscribed:
                return
            version=filter_version()
            if version is None:return
            latest = 0
            search_since = min([now-60] + [r['warned'] for r in states.values() if r['warned']])
            if ROUND_HISTORY.is_file():
                try:
                    with closing(sqlite3.connect(ROUND_HISTORY.as_uri()+'?mode=ro',uri=True,timeout=.1)) as reader:
                        latest = latest_confirmed_round(reader,search_since,now,version)
                except sqlite3.OperationalError:
                    # A missing/unreadable collector cannot confirm the target either.
                    latest = 0
            for profile,rule in subscribed.items():
                state = states.get(profile)
                if state is None:
                    store.db.execute("INSERT INTO tbtc_quote_health VALUES(?,?,0)",(profile,now))
                    continue
                if state['warned'] and state['warned'] < version[1]:
                    store.db.execute('UPDATE tbtc_quote_health SET since=?,warned=0 WHERE profile=?',(version[1],profile))
                    continue
                since = max(state['since'], enabled, rule['master_since'], version[1])
                if latest>since and latest>state['warned']:
                    store.db.execute("UPDATE tbtc_quote_health SET since=?,warned=0 WHERE profile=?",
                                     (max(since,latest),profile))
                elif not state['warned'] and now-max(since,latest)>=60:
                    payload = dict(title='tBTC 报价待核实',body='已连续 60 秒未取得可用于到价提醒的核实报价。恢复后自动继续。',
                                   group='tBTC 报价状态',level='passive',target=rule['target'],
                                   quoteGapAt=now,filterRevision=version[0],url='https://leida.shenmiren.work/radar/tbtc/')
                    for device in store.db.execute("SELECT * FROM devices WHERE profile=?",(profile,)).fetchall():
                        store.event(profile,RULE,payload,device,now)
                    store.db.execute("UPDATE tbtc_quote_health SET warned=? WHERE profile=?",(now,profile))


def tick_prices(store):
    now = time.time()
    version=filter_version()
    wbtc_tick(store,now,version)
    if version is None:return
    start = max(site_tasks.since(RULE),version[1])
    if now < start: return
    with store.lock, store.db:
        rules = store.db.execute('SELECT * FROM tbtc_price_alerts WHERE master_enabled=1 AND target IS NOT NULL AND bark_enabled=1').fetchall()
        if not rules: return
        if ROUND_HISTORY.is_file():
            with closing(sqlite3.connect(ROUND_HISTORY.as_uri()+'?mode=ro',uri=True)) as reader:
                rounds=price_rounds(reader,max(start, min(r['round_cursor'] for r in rules)),now,version)
            if not rounds:return
            samples=[(captured,Decimal(raw).scaleb(-18),venue,at,mode)
                     for captured,raw,venue,at,mode in rounds if mode in PRICE_LABELS and raw is not None and venue and at is not None]
            through=rounds[-1][0]
        else:
            # Keep reading the live snapshot when running with the previous collector.
            quote=sample(now,version=version)
            if not quote:return
            samples=[(now,*quote)]
            through=now
        for rule in rules:
            if through<=rule['round_cursor']:continue
            fired=bool(rule['fired']) and rule['round_cursor'] >= start
            last=rule['last_sample']
            for captured,price,venue,at,mode in samples:
                if captured<=rule['round_cursor'] or at<max(start, rule['master_since']):continue
                reached=price>=Decimal(rule['target'])
                if reached==fired:continue
                fired=reached
                last=f'{venue}:{at}'
                if reached:
                    clock=time.strftime('%H:%M:%S',time.gmtime(at+8*3600))
                    label=PRICE_LABELS[mode]
                    payload=dict(title='tBTC '+label+'已达 '+rule['target'],
                                 body=f'触发时 1 cbBTC ≈ {price:.4f} tBTC · {venue} · {clock}（北京）',
                                 target=rule['target'],quoteAt=at,quotePrice=str(price),venue=venue,quoteMode=mode,
                                 filterRevision=version[0],
                                 group='tBTC 价格报警',level='critical',url='https://leida.shenmiren.work/radar/tbtc/')
                    devices=store.db.execute('SELECT * FROM devices WHERE profile=?',(rule['profile'],)).fetchall()
                    for device in devices or [None]:
                        store.event(rule['profile'],RULE,payload,device,now)
            store.db.execute('UPDATE tbtc_price_alerts SET last_sample=?,hits=?,fired=?,round_cursor=? WHERE profile=?',
                             (last,int(fired),int(fired),through,rule['profile']))


def tick(store):
    tick_prices(store)
    tick_chain(store)


def valid_delivery(store, profile, payload):
    if payload.get("asset")=="WBTC":
        cfg=state(store,profile)
        version=filter_version()
        return bool(version and cfg["masterEnabled"] and cfg["wbtcBark"] and cfg["wbtcTarget"]
                    and cfg["wbtcTarget"]==payload.get("target") and version[0]==payload.get("filterRevision")
                    and payload.get("quoteAt",0)>=max(version[1],cfg["wbtcSince"],cfg["masterSince"],site_tasks.since(WB_RULE)))
    row=store.db.execute('SELECT target FROM tbtc_price_alerts WHERE profile=? AND master_enabled=1 AND bark_enabled=1',(profile,)).fetchone()
    if not row or not row['target'] or row['target']!=payload.get('target'):
        return False
    version=filter_version()
    if version is None or payload.get('filterRevision',0)!=version[0]:
        return False
    if version[0] and payload.get('quoteGapAt',payload.get('quoteAt',0)) < version[1]:
        return False
    if 'quoteGapAt' in payload:
        health=store.db.execute("SELECT warned FROM tbtc_quote_health WHERE profile=?",(profile,)).fetchone()
        return bool(health and health['warned']==payload['quoteGapAt'])
    return True


def wbtc_sample(now,version):
    if version is None:
        return
    try:
        data=json.loads(SNAPSHOT.with_name("wbtc-tbtc.json").read_bytes())
        q=data["confirmed"]
        if not q or data["currency"]!="WBTC" or data["target"]!="tBTC" or data["size"]!=1:
            return
        if (data["confirmationPolicy"]!=DISTINCT_ROUTES or data["routePolicy"]!=BEST_POLICIES[-1]
                or data["filterRevision"]!=version[0] or q["filterRevision"]!=version[0]
                or not isinstance(q["leaders"],list) or len(q["leaders"])!=2
                or len(set(q["leaders"]))!=2 or not set(q["leaders"])<=MARKET_SOURCES
                or q["route"]!=q["leaders"][1] or not 0<=now-data["time"]<12
                or not max(version[1],site_tasks.since(WB_RULE))<=q["at"]<=now<q["validUntil"]<=q["at"]+12.001
                or not isinstance(q["venue"],str) or not re.fullmatch(r"[0-9]{1,30}",q["rawOut"]) or int(q["rawOut"])<=0):
            return
        return q,Decimal(q["rawOut"]).scaleb(-18)
    except (KeyError,TypeError,ValueError,OSError):
        return


def record_wbtc(store,profile,data):
    with store.lock,store.db:
        sample=wbtc_sample(time.time(),filter_version())
        state_now=state(store,profile)
        if not sample or not state_now["masterEnabled"] or not state_now["wbtcPage"]:
            return {"ok":True,"allowed":False}
        q,price=sample
        target=state_now["wbtcTarget"]
        if (not target or data.get("target")!=target or price<Decimal(target)
                or q["at"]<max(state_now["masterSince"],state_now["wbtcSince"])
                or any(data.get(k)!=q[k] for k in ("at","rawOut","venue","filterRevision"))):
            return {"ok":True,"allowed":False}
        result=store.db.execute("INSERT OR IGNORE INTO wbtc_tbtc_page VALUES(?,?,?,?,?)",
                                (profile,q["at"],q["venue"],target,format(price,'.4f')))
        store.db.execute("DELETE FROM wbtc_tbtc_page WHERE profile=? AND at<?",(profile,time.time()-30*86400))
        return {"ok":True,"allowed":result.rowcount==1}


def wbtc_tick(store,now,version):
    sample=wbtc_sample(now,version)
    if not sample:
        return
    q,price=sample
    at=q["at"]
    with store.lock,store.db:
        profiles=store.db.execute("""SELECT w.*,t.master_since FROM wbtc_tbtc_alerts w JOIN tbtc_price_alerts t
             USING(profile) WHERE master_enabled=1 AND w.bark=1 AND w.target IS NOT NULL AND w.last<?""",(at,)).fetchall()
        for w in profiles:
            if at<max(w["master_since"],w["changed"]):
                continue
            profile=w["profile"]
            reached=price>=Decimal(w["target"])
            if reached and (not w["fired"] or w["revision"]!=version[0]):
                clock=time.strftime('%H:%M:%S',time.gmtime(at+28800))
                msg=dict(title='WBTC → tBTC 两条路线已达 '+w["target"],
                         body=f"触发时 1 WBTC ≈ {price:.4f} tBTC · {q['venue']} · {clock}（北京）",
                         asset="WBTC",target=w["target"],quoteAt=at,quotePrice=str(price),venue=q["venue"],
                         quoteMode=BEST_MODE,filterRevision=version[0],group="tBTC 价格报警",
                         level="critical",url="https://leida.shenmiren.work/radar/tbtc/")
                devices=store.db.execute("SELECT * FROM devices WHERE profile=?",(profile,)).fetchall()
                for device in devices or [None]:
                    store.event(profile,WB_RULE,msg,device,now)
            store.db.execute("UPDATE wbtc_tbtc_alerts SET fired=?,last=?,revision=? WHERE profile=?",
                             (reached,at,version[0],profile))
