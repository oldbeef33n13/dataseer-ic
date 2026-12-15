import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {seedSites} from '../vendors/lab-ontology/scripts/tests/site-fixture.mjs';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {icPublication} from '../scripts/ic-publication.mjs';
import {cloudPublication} from '../scripts/cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';
const model='vendors/lab-ontology/dist/ic-model.wasm';
const call=(s,action,params={})=>s.invoke({action,...params});
function query(s,domain,goals){
  const {ref}=call(s,'plan',{domain,goals});
  assert.equal(call(s,'check',{ref}).status,'Checked');
  return call(s,'submit',{ref});
}
test('one session, two real backends, stable IC contributors across a concurrent update',async t=>{
  const root=mkdtempSync(join(tmpdir(),'domain-'));
  const database=join(root,'ic.sqlite');
  const db=new DatabaseSync(database);
  db.exec('PRAGMA journal_mode=WAL');
  seedSites(db);
  const registry=createDomainRegistry();
  registry.register(icPublication({model,database}));
  const data=synthetic();
  for(const rows of Object.values(data))for(const row of rows)if(row[0]==='demo')row[0]='T1';
  registry.register(cloudPublication(data,end));
  registry.register(snapshotPublication(manifest,pods()));
  let session;
  t.after(async()=>{await session?.close();db.close();rmSync(root,{recursive:true,force:true})});
  session=await registry.connect('T1',['ic','cloudops','containers']);
  assert.deepEqual(call(session,'discover').domains.map(d=>d.backend),['dari-sqlite','relational-sqlite','relational-sqlite']);
  const ic=query(session,'ic',['online_rate','alarm_rate','count','online_count']);
  const row=ic.rows.online_rate.findIndex(r=>r.site==='A');
  assert.equal(ic.rows.online_rate[row].rate,2/3);
  assert.equal(ic.rows.alarm_rate.find(r=>r.site==='A').rate,1/3);
  assert.equal(ic.rows.count.find(r=>r.site==='A').total,3);
  assert.equal(ic.rows.online_count.find(r=>r.site==='A').online,2);
  assert.ok(!ic.rows.online_rate.some(r=>r.site==='D'));
  db.exec("delete from EntNetworkElementView where tenantId='T1'");
  const detail=call(session,'drill',{ref:ic.ref,goal:'online_rate',row});
  assert.equal(detail.members.length,3);
  for(const goal of ['alarm_rate','count','online_count']){
    const selected=ic.rows[goal].findIndex(r=>r.site==='A');
    assert.equal(call(session,'drill',{ref:ic.ref,goal,row:selected}).members.length,goal==='online_count'?2:3);
  }
  assert.equal(query(session,'containers',['online_rate']).rows.online_rate[0].rate,1/3);
  const vm=query(session,'cloudops',['joint','health']);
  const index=vm.rows.joint.findIndex(r=>r.cluster_id==='A'&&r.day==='2026-12-14');
  assert.equal(vm.rows.joint[index].share,1/3);
  assert.equal(call(session,'drill',{ref:vm.ref,goal:'joint',row:index}).members.length,3);
  assert.throws(()=>call(session,'drill',{ref:ic.ref,goal:'online_rate',row}),/INVALID_RESULT/);
});
import manifest from './fixtures/container-domain.json' with {type:'json'};
import {snapshotPublication} from '../vendors/dari/packages/dari-model/src/snapshot-publication.ts';
function pods(){
  return {pods:[['T1','p1',1],['T1','p2',0],['T1','p3',null],['T2','p1',1]]
    .map(([tenant_id,uid,ready])=>({tenant_id,uid,ready,namespace:'prod'}))};
}

test('declarative third domain, same goal, scoped references, invalidation and immutable points',async t=>{
  const registry=createDomainRegistry();
  const publication=snapshotPublication(manifest,pods());
  const remove=registry.register(publication);
  assert.throws(()=>registry.register(publication),/DOMAIN_EXISTS/);
  const first=await registry.connect('T1',['containers']);
  const second=await registry.connect('T2',['containers']);
  t.after(async()=>{await first.close();await second.close()});
  const req={domain:'containers',goals:['online_rate']};
  assert.throws(()=>call(first,'plan',{...req,domain:'ic'}),/UNKNOWN_DOMAIN/);
  for(const extra of [{tenant:'T2'},{sql:'select 1'},{steps:[]},{module:'elsewhere'}])
    assert.throws(()=>call(first,'plan',{...req,...extra}),/INVALID_INPUT/);
  assert.throws(()=>call(first,'plan',{...req,goals:['members']}),/UNKNOWN_GOAL/);
  const planned=call(first,'plan',req);
  assert.throws(()=>call(second,'check',{ref:planned.ref}),/INVALID_PLAN/);
  assert.throws(()=>call(first,'submit',{ref:planned.ref}),/CHECK_REQUIRED/);
  const {rows,ref}=query(first,req.domain,req.goals);
  assert.equal(rows.online_rate[0].rate,1/3);
  assert.equal(query(second,req.domain,req.goals).rows.online_rate[0].rate,1);
  rows.online_rate[0].namespace='forged';
  const point={ref,goal:'online_rate',row:0};
  assert.equal(call(first,'drill',point).members.length,3);
  assert.throws(()=>call(first,'drill',{...point,row:1}),/INVALID_POINT/);
  assert.throws(()=>call(second,'drill',point),/INVALID_RESULT/);
  const {ref:old}=call(first,'plan',req);
  remove();
  registry.register({...publication,version:'2'});
  assert.throws(()=>call(first,'check',{ref:old}),/DOMAIN_REVOKED/);
  assert.throws(()=>call(first,'drill',point),/DOMAIN_REVOKED/);
  await first.close();
  assert.throws(()=>call(first,'discover'),/SESSION_CLOSED/);
});

test('compiler rejects invalid columns, missing permits, duplicate identities and changed proof',async t=>{
  const bad=structuredClone(manifest);
  bad.definition.recipes.members.sql='select wrong_column from @pods';
  const denied=structuredClone(manifest);
  denied.definition.permissions=[];
  for(const [def,pattern] of [[bad,/wrong_column/],[denied,/NO_PATH/]]){
    const reg=createDomainRegistry();
    reg.register(snapshotPublication(def,pods()));
    const session=await reg.connect('T1',['containers']);
    t.after(()=>session.close());
    assert.throws(()=>query(session,'containers',['online_rate']),pattern);
  }
  const dup=pods();
  dup.pods.push(dup.pods[0]);
  assert.throws(()=>snapshotPublication(manifest,dup).open('T1'),/UNIQUE/);
  const reg=createDomainRegistry();
  let version=1;
  reg.register({id:'probe',version:'1',open:()=>({catalog:{rate:'rate'},backend:'test',close(){},
    compile:()=>({evidence:{version},steps:[],drillable:[],run(){assert.fail('stale plan executed')}})})});
  const session=await reg.connect('T1',['probe']);
  t.after(()=>session.close());
  const {ref}=call(session,'plan',{domain:'probe',goals:['rate']});
  call(session,'check',{ref});
  version++;
  assert.throws(()=>call(session,'submit',{ref}),/STALE_PLAN/);
});

test('DSH opt-in tool checks session and one-time approvals before reading rows and members',async t=>{
  const reg=createDomainRegistry();
  reg.register(snapshotPublication(manifest,pods()));
  const connection=await reg.connect('T1',['containers']);
  t.after(()=>connection.close());
  const session={};
  let tool,permission='rejected';
  installDomainTool({tools:{register(def){tool=def}},get:()=>({request:async()=>permission})},s=>s===session?connection:null);
  const invoke=args=>tool.execute(args,{agent:{session}});
  await assert.rejects(tool.execute({action:'discover'},{agent:{session:{}}}),/UNAUTHORIZED/);
  assert.equal((await invoke({action:'discover'})).domains[0].id,'containers');
  assert.equal((await invoke({action:'plan',domain:'containers',goals:['wrong']})).error,'UNKNOWN_GOAL');
  const {ref}=await invoke({action:'plan',domain:'containers',goals:['online_rate']});
  await invoke({action:'check',ref});
  await assert.rejects(invoke({action:'submit',ref}),/APPROVAL_REQUIRED/);
  permission='allowed-once';
  const result=await invoke({action:'submit',ref});
  assert.equal(result.rows.online_rate[0].total,3);
  assert.equal((await invoke({action:'submit',ref})).error,'INVALID_PLAN');
  permission='rejected';
  const point={action:'drill',ref:result.ref,goal:'online_rate',row:0};
  await assert.rejects(invoke(point),/APPROVAL_REQUIRED/);
  permission='allowed-once';
  assert.equal((await invoke(point)).members.length,3);
});
