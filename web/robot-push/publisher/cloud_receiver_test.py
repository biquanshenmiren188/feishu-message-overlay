"""Synthetic lifecycle checks; no SDK process, real credential, or network."""
import hashlib,json,tempfile,time
from pathlib import Path
from unittest.mock import patch
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
import server
from contract_local import crypto_command
from cloud_receiver import CloudReceiver

def run():
    checks=[];now=time.time();digest=lambda value:hashlib.sha256(value.encode()).hexdigest()
    with tempfile.TemporaryDirectory() as temporary:
        root=Path(temporary);key=ec.generate_private_key(ec.SECP256R1());public=root/'public.pem'
        public.write_bytes(key.public_key().public_bytes(serialization.Encoding.PEM,serialization.PublicFormat.SubjectPublicKeyInfo))
        private=root/'private';private.mkdir();(private/'application.json').write_text(json.dumps({'appId':'cli_fixture','appSecret':'synthetic-not-real','pinnedGroupId':'','phase':'prepared'}))
        with patch.object(server.subprocess,'run',crypto_command):
            p=server.Publisher(root/'state',public);r=CloudReceiver(p,private,'not-started','not-started')
            group=digest('oc_fixture');other=digest('oc_other')
            def msg(number,source=group):return {'id':digest(str(number)),'groupId':source,'senderType':'bot','sentAt':server.iso(now),'title':'强信号聚集 | Synthetic | 1组','body':'Fixture only','actions':[]}
            r.apply({'kind':'membership','verified':True,'groups':[{'id':'oc_fixture','groupId':group,'name':'Synthetic'},{'id':'oc_other','groupId':other,'name':'Other'}]},now)
            r.apply({'kind':'status','connected':True},now)
            r.apply({'kind':'message','message':msg(1)},now);r.apply({'kind':'message','message':msg(1)},now)
            assert len(p.normal)==1 and p.accepted==1 and p.duplicates==1;checks.append('persistent_dedup')
            r.select_pin(group);assert p.pin['id']==digest('1') and not p.normal
            r.apply({'kind':'message','message':msg(2)},now);assert p.pin['id']==digest('2') and not p.normal
            r.apply({'kind':'message','message':msg(3,other)},now);assert len(p.normal)==1;checks.append('independent_pin_replace')
            p.write(True,now+1801);assert len(p.normal)==1 and p.pin['id']==digest('2');checks.append('idle_history_preserves_pin')
            r.apply({'kind':'membership','verified':False,'groups':[]},now);assert p.pin is None and not r.state()['sourceConnected'];checks.append('membership_failure_closes_scope')
            r.apply({'kind':'message','message':msg(4)},now);assert p.accepted==3;checks.append('unverified_event_ignored')
            assert r.process is None;checks.append('test_never_starts_sdk')
            r.apply({'kind':'membership','verified':True,'groups':[{'id':'oc_fixture','groupId':group,'name':'Synthetic'}]},now)
            for n in range(10,217):
                item=msg(n);item['sentAt']=server.iso(now+n)
                r.apply({'kind':'message','message':item},now+n)
            history=r.history();assert len(history['messages'])==200
            assert [x['id'] for x in history['messages']]==[digest(str(n)) for n in range(216,16,-1)]
            assert history['currentId']==digest('216') and not p.normal
            r.apply({'kind':'message','message':item},now+217);assert len(r.history()['messages'])==200
            live=json.loads((root/'state'/'feed.json').read_text());assert live['messages']==[] and live['pinned']['id']==digest('216')
            checks.append('bounded_source_candidates_newest_first_dedup_separate_from_normal')
            p.db.close();p=server.Publisher(root/'state',public);r=CloudReceiver(p,private,'not-started','not-started')
            try:r.history();raise AssertionError('unverified history exposed')
            except server.Rejected:pass
            r.apply({'kind':'membership','verified':True,'groups':[{'id':'oc_fixture','groupId':group,'name':'Synthetic'}]},now+18)
            assert len(r.history()['messages'])==200
            p.pin_group=other
            try:r.history();raise AssertionError('other group history exposed')
            except server.Rejected:pass
            checks.append('history_persists_restart_and_membership_guard')
            now+=300
            stock={'id':'oc_stock','groupId':digest('oc_stock'),'name':'美股机会推送'}
            similar={'id':'oc_clone','groupId':digest('oc_clone'),'name':stock['name']}
            regular={'id':'oc_fixture','groupId':group,'name':'Regular'}
            def membership(groups, verified=True):
                r.apply({'kind':'membership','verified':verified,'groups':groups},now)
            def snapshot():
                return json.loads((root/'state'/'feed.json').read_text(encoding='utf-8'))
            membership([stock,similar,regular])
            assert snapshot()['usStockGroupId']=='' and snapshot()['usStockMessages']==[]
            r.apply({'kind':'status','connected':True},now)
            r.apply({'kind':'message','message':msg('existing',stock['groupId'])},now)
            membership([stock,regular])
            assert snapshot()['usStockGroupId']==stock['groupId']
            assert snapshot()['usStockMessages'][0]['id']==digest('existing')
            r.select_pin(stock['groupId'])
            for n in range(32):
                r.apply({'kind':'message','message':dict(msg('stock'+str(n),stock['groupId']),title='美股收盘简报')},now)
            assert r.history()['usStockGroupId']==stock['groupId']
            assert len(r.history()['messages'])==33
            r.select_pin('')
            for n in range(35):
                r.apply({'kind':'message','message':msg('regular'+str(n),group)},now)
            retained=snapshot()['usStockMessages']
            assert len(retained)==30 and all(m['groupId']==stock['groupId'] for m in retained)
            assert [m['id'] for m in retained]==[digest('stock'+str(n)) for n in range(31,1,-1)]
            assert all(m['groupId']==group for m in snapshot()['messages'])
            membership([],False)
            assert snapshot()['usStockMessages']==[] and snapshot()['usStockGroupId']==''
            membership([dict(stock,name='Renamed'),similar,regular])
            assert snapshot()['usStockMessages']==retained
            p.db.close();p=server.Publisher(root/'state',public);r=CloudReceiver(p,private,'not-started','not-started')
            assert snapshot()['usStockMessages']==[] and snapshot()['usStockGroupId']==''
            membership([dict(stock,name='Renamed'),similar,regular])
            assert snapshot()['usStockMessages']==retained and snapshot()['usStockGroupId']==stock['groupId']
            membership([similar,regular])
            assert snapshot()['usStockGroupId']=='' and snapshot()['usStockMessages']==[]
            membership([stock,regular])
            assert snapshot()['usStockGroupId']==stock['groupId'] and snapshot()['usStockMessages']==[]
            checks.append('stock_group_binding_backfill_independent_retention_pin_restart_and_revocation')
            p.db.close()
    return {'passed':True,'checks':checks,'syntheticOnly':True}

if __name__=='__main__':print(json.dumps(run()))
