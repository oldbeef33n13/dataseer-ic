import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {semanticPublication} from '../vendors/dari/packages/dari-model/src/snapshot-publication.ts';
import {relationProvider} from '../vendors/dari/packages/dari-model/src/relation-provider.ts';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';
import {inventory,countTerms,violations} from '../scripts/governance-boundary.mjs';
import limits from '../doc/governance-debt.json' with {type:'json'};
import radio from './fixtures/radio-domain.json' with {type:'json'};
import {cases,podData,vmData,timeSession,runTime} from '../scripts/time-examples.mjs';
import {cloudPublication,examplePolicy} from '../scripts/cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
const data={observations:[-60,-80,-100,-170,-50].map((power,i)=>({power,receiver:'r'+i,
  tenant_id:i===4?'other':'private',region:'north',ts:1}))};
const request={action:'plan',domain:'radio',intent:'signal_quality'};
const submit=(s,{ref})=>{
  const checked=s.invoke({action:'check',ref});
  const response=s.invoke({action:'submit',ref});
  assert.equal(checked.receipt.plan,response.receipt.plan);
  return response;
};
async function open(t,host={},manifest=radio){
  const registry=createDomainRegistry();
  const revoke=registry.register(semanticPublication(manifest,data));
  const s=await registry.connect('private',['radio'],host);
  t.after(()=>s.close());
  return {s,revoke};
}
test('G1 freeze legacy domain terms by path and token',()=>{
  assert.deepEqual(violations(inventory(),limits),[]);
  assert.equal(violations({engine:countTerms("if (metric==='online_rate') return ['Alarm']")},limits).length,2);
});
test('G3/G5/G6/G8 new signed measurement via N only, no forged decision or unsupported claims',async t=>{
  const {s,revoke}=await open(t);
  const other=(await open(t)).s;
  assert.equal(s.invoke({action:'discover'}).domains[0].definitions.intents.signal_quality.compare,true);
  assert.throws(()=>s.invoke({action:'plan',domain:'radio',goals:['minimum_rate']}),/INTENT_REQUIRED/);
  const ask=s.invoke(request);
  assert.equal(ask.status,'NeedsDecision');
  assert.throws(()=>s.invoke({action:'decide',ref:ask.ref}),/INVALID_ACTION/);
  assert.throws(()=>other.confirm(ask.ref,'standard_rate'),/INVALID_DECISION/);
  assert.throws(()=>s.confirm(ask.ref,'fake'),/INVALID_DECISION/);
  const planned=s.confirm(ask.ref,'*');
  assert.throws(()=>s.confirm(ask.ref,'*'),/INVALID_DECISION/);
  const result=submit(s,planned);
  assert.equal(result.rows.standard_rate[0].share,1/3);
  assert.equal(result.rows.minimum_rate[0].share,2/3);
  assert.equal(result.receipt.decision.source,'confirmed:once');
  assert.doesNotMatch(JSON.stringify(result.receipt),/private|select |tenant_id/i);
  const {ref}=result;
  const point={goal:'standard_rate',row:0};
  const drill=s.invoke({action:'drill',ref,...point});
  assert.equal(drill.members.length,3);
  assert.deepEqual(drill.receipt,result.receipt);
  result.rows.standard_rate[0].share=99;
  const summary={action:'summarize',ref,cells:[{...point,field:'share'}]};
  const [fact]=s.invoke(summary).facts;
  assert.equal(fact.value,1/3);
  assert.equal(fact.point.total,3);
  for(const extra of [{value:99},{cause:'because'},{field:'bad'},{row:1}])
    assert.throws(()=>s.invoke({...summary,cells:[{...summary.cells[0],...extra}]}),/INVALID_CLAIM/);
  assert.equal(s.invoke({...request,followup:ref}).receipt.decision.source,'followup');
  assert.equal(s.invoke(request).status,'NeedsDecision');
  revoke();
  assert.throws(()=>s.invoke(summary),/DOMAIN_REVOKED/);
});
test('G3 scoped decisions, policy conflicts and revocation after check',async t=>{
  const rules=[];
  const {s}=await open(t,{read:()=>rules,save:r=>{rules.push(r);return true}});
  const ask=s.invoke(request);
  const plan=s.confirm(ask.ref,'minimum_rate','project');
  assert.equal(rules.length,1);
  submit(s,plan);
  assert.equal(s.invoke(request).receipt.decision.source,'project');
  rules[0].version='expired';
  const next=s.invoke(request);
  s.confirm(next.ref,'standard_rate','session');
  assert.equal(s.invoke(request).receipt.decision.source,'session');
  const {ref}=s.invoke(request);
  s.invoke({action:'check',ref});
  rules.push({...rules[0],version:next.version,locked:true,scope:'organization'});
  assert.throws(()=>s.invoke({action:'submit',ref}),/POLICY_CHANGED/);
  assert.equal(s.invoke(request).status,'Conflict');
  const {s:denied}=await open(t);
  assert.throws(()=>denied.confirm(denied.invoke(request).ref,'minimum_rate','personal'),/PERSISTENCE_DENIED/);
  await s.close();
  assert.throws(()=>s.invoke(request),/SESSION_CLOSED/);
});
test('G3 DSH approval prompts name actual trusted choice and scope',async t=>{
  const {s}=await open(t);
  let tool,reason,permission='rejected';
  installDomainTool({tools:{register(d){tool=d}},get:()=>({request:async a=>{reason=a.reason;return permission}})},()=>s);
  const call=args=>tool.execute(args,{agent:{session:{}}});
  const ask=await call(request);
  const choice={action:'decide',goal:'standard_rate',ref:ask.ref};
  await assert.rejects(call(choice),/APPROVAL_REQUIRED/);
  assert.match(reason,/-70 dBm/);
  assert.match(reason,/once/);
  permission='allowed-once';
  const {ref}=await call(choice);
  await call({action:'check',ref});
  permission='rejected';
  await assert.rejects(call({action:'submit',ref}),/APPROVAL_REQUIRED/);
});
test('G2/G5 different thresholds, separate missing witness vs three-valued conditions, preview coverage',async t=>{
  async function query(cpu){
    const r=createDomainRegistry();
    const rows=synthetic();
    rows.packets=[];
    r.register(cloudPublication(rows,end,{...examplePolicy,cpu}));
    const s=await r.connect('demo',['cloudops'],{preview:1});
    t.after(()=>s.close());
    const plan=x=>submit(s,s.invoke({action:'plan',domain:'cloudops',...x}));
    const a=plan({goals:['high','joint']});
    assert.equal(a.rows.high.length,1);
    assert.ok(a.receipt.counts.high.total>1);
    assert.equal(a.rows.joint[0].unknown,a.rows.joint[0].total);
    assert.equal(a.receipt.rules.parameters.cpu,cpu);
    const b=plan({expression:{population:['cpu'],match:{all:[{field:'cpu',op:'gt',value:100,unit:'percent'},
      {field:'loss',op:'gt',unit:'percent',value:1}]}}});
    assert.equal(b.rows.expression[0].unknown,0);
    assert.ok(b.receipt.coverage.included>0);
    assert.equal(b.receipt.coverage.filtered,0);
    return a.receipt;
  }
  assert.notEqual((await query(80)).policy,(await query(95)).policy);
});
test('G4/G7 signed values, units, zero divisor and dense budget',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec("create table samples(id text,ts integer,level real,n integer,d integer);insert into samples values ('a',1,-60,1,4),('a',2,-50,1,4),('b',2,0,1,0)");
  const temporal={series:{signal:{port:'samples',keys:['id'],clock:'ts',step:86400,metrics:{
    level:{kind:'mean',value:'level',unit:'points'},fraction:{kind:'ratio',value:'n',divisor:'d',unit:'ratio'},
    percent:{kind:'ratioOfSums',value:'n',divisor:'d',unit:'percent'}}}}};
  const p=relationProvider({db,definition:{sources:['samples'],recipes:{},permissions:[],preserve:[]},
    bindings:{since:0,until:86400},catalog:{},keys:['id'],details:{},revision:'one',temporal});
  const get=formula=>p.compile(['temporal'],undefined,{series:'signal',periods:1,mode:'latest',formula}).run().rows.temporal;
  assert.equal(get('level')[0].result,-55);
  assert.equal(get('fraction')[0].result,.25);
  assert.equal(get('percent')[0].result,25);
  assert.equal(get('percent')[1].result,null);
  temporal.maxPoints=1;
  assert.throws(()=>get('level'),/TIME_GRID_LIMIT/);
  p.close();
});
test('G7 sparse streaks tolerate 100 clusters but never bridge missing buckets',async t=>{
  const k=podData();
  k.capacity=Array.from({length:100},(_,i)=>[1,2,i===0?3:4].map(n=>({...k.capacity[0],
    cluster_id:'c'+i,ts:end-300*n,used_mc:95}))).flat();
  const s=await timeSession(vmData(),k);
  t.after(()=>s.close());
  assert.deepEqual(runTime(s,cases.pressure).rows.map(x=>x.cluster_id),['c0']);
});

import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {seedSites} from '../vendors/lab-ontology/scripts/tests/site-fixture.mjs';
import {icPublication} from '../scripts/ic-publication.mjs';
test('G3 IC actual Wasm, choose both definitions and drill from the same pinned snapshot',async t=>{
  const root=mkdtempSync(join(tmpdir(),'decision-'));
  const database=join(root,'ic.sqlite');
  const db=new DatabaseSync(database);
  seedSites(db);
  db.close();
  let s;
  t.after(async()=>{await s?.close();rmSync(root,{recursive:true,force:true})});
  const r=createDomainRegistry();
  r.register(icPublication({model:'vendors/lab-ontology/dist/ic-model.wasm',database,askOnline:true}));
  s=await r.connect('T1',['ic']);
  const ask=s.invoke({action:'plan',domain:'ic',intent:'availability'});
  assert.equal(ask.status,'NeedsDecision');
  const result=submit(s,s.confirm(ask.ref,'*'));
  const a=row=>row.site==='A';
  assert.equal(result.rows.online_rate.find(a).rate,2/3);
  assert.equal(result.rows.normal_only.find(a).rate,1/3);
  const row=result.rows.normal_only.findIndex(a);
  const summary=s.invoke({action:'summarize',ref:result.ref,cells:[{row,goal:'normal_only',field:'rate'}]});
  assert.match(summary.summary,/1 \/ 3 = 33.3333%/);
  assert.equal(s.invoke({action:'drill',ref:result.ref,goal:'normal_only',row}).members.length,3);
});
test('G3 explicit, unique, missing input, ambiguity, blocked, unavailable and policy replacement',async t=>{
  for(const kind of ['NeedsInput','Ambiguous','Unavailable','unique','preferred']){
    const m=structuredClone(radio);
    const i=m.definitions.intents.signal_quality;
    if(kind==='unique')i.options.pop();
    else if(kind==='Unavailable')i.options=[];
    else if(kind==='preferred')i.preferred='standard_rate';
    else i.kind=kind;
    const {s}=await open(t,{},m);
    const p=s.invoke(request);
    if(kind==='unique'||kind==='preferred')assert.equal(p.receipt.decision.source,kind==='unique'?'unique':'ontology');
    else assert.equal(p.status,kind);
  }
  let choice='standard_rate';
  const {s}=await open(t,{read:(domain,intent,version)=>[{domain,intent,version,scope:'once',goal:choice}]});
  const p=s.invoke(request);
  assert.equal(p.receipt.decision.source,'once');
  choice='minimum_rate';
  assert.throws(()=>s.invoke({action:'check',ref:p.ref}),/POLICY_CHANGED/);
  const registry=createDomainRegistry();
  registry.register({id:'radio',version:'1',open:()=>({catalog:radio.catalog,definitions:radio.definitions,
    backend:'test',compile(){throw Error('PERMISSION_REQUIRED')},close(){}})});
  const denied=await registry.connect('private',['radio']);
  t.after(()=>denied.close());
  assert.equal(denied.invoke(request).status,'Blocked');
});
test('G7 one planned graph and two reuses, no detail row crosses SQLite until drill',async t=>{
  const events=[];
  const db=new DatabaseSync(':memory:');
  db.exec("create table observations(k text); insert into observations values ('a'),('a'),('b')");
  const r=createDomainRegistry();
  r.register({id:'probe',version:'1',open:()=>relationProvider({db,revision:'one',catalog:{summary:'summary'},
    keys:['k'],details:{summary:['observations']},bindings:{},observe:(...args)=>events.push(args),
    definition:{sources:['observations'],recipes:{summary:{sql:'select k,count(*) n from @observations group by k'}},
      permissions:[],preserve:[]}})});
  const s=await r.connect('private',['probe']);
  t.after(()=>s.close());
  const {ref}=submit(s,s.invoke({action:'plan',domain:'probe',goals:['summary']}));
  assert.deepEqual(events.map(e=>e[0]),['plan','reuse','reuse']);
  s.invoke({action:'drill',ref,goal:'summary',row:0});
  assert.deepEqual(events.at(-1),['detail',2]);
});

import {facts} from '../vendors/dari/packages/dari-model/src/result-facts.ts';
test('G6 reject inconsistent ratios and disclose undefined zero denominators',()=>{
  const cells=[{goal:'standard_rate',row:0,field:'share'}];
  const check=point=>facts({standard_rate:[point]},cells,radio.definitions.ratios);
  assert.throws(()=>check({total:2,hits:1,unknown:0,share:.6}),/UNVERIFIED_RATIO/);
  assert.throws(()=>check({total:2,hits:1,unknown:2,share:.5}),/UNVERIFIED_RATIO/);
  assert.match(check({total:0,hits:0,unknown:0,share:null})[0].text,/分母为零/);
});

import kubernetes from '../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import {synthetic as pods,end as until} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
test('G2/G4 named and logical predicates agree when N declares the same missing evidence policy',async t=>{
  const input=pods();
  input.restarts=[];
  const match={all:[{field:'cpu',unit:'percent',op:'gt',value:80},{field:'restarts',unit:'count',op:'gt',value:0}]};
  for(const missing of ['separate','logical']){
    const m=structuredClone(kubernetes);
    m.semantics.shares.joint.missing=missing;
    const registry=createDomainRegistry();
    registry.register(semanticPublication({...m,bindings:{since:until-86400,until,cpu:.8}},input));
    const s=await registry.connect('demo',[m.id]);
    t.after(()=>s.close());
    const query=params=>submit(s,s.invoke({action:'plan',domain:m.id,...params}));
    const east=x=>x.cluster_id==='east'&&x.namespace==='pay';
    const fixed=query({goals:['joint']});
    const row=fixed.rows.joint.findIndex(east);
    const members=s.invoke({action:'drill',ref:fixed.ref,goal:'joint',row}).members;
    // One valid subject sits exactly at the threshold. The remaining three exceed it.
    assert.deepEqual(members.filter(x=>x.uid==='b').map(x=>x.hit),[missing==='logical'?0:null]);
    const point=fixed.rows.joint[row];
    assert.equal(point.total,4);
    assert.equal(point.unknown,missing==='logical'?3:4);
    const dynamic=query({expression:{population:['cpu'],match}}).rows.expression.find(east);
    assert.equal(dynamic.unknown,3);
    if(missing==='logical')assert.deepEqual(dynamic,point);
  }
});
