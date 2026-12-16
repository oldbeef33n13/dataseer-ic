import {installDomainTool} from "../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {definitionPublication} from '../vendors/dari/packages/dari-model/src/definition-package.ts';
import {validateBundle} from '../vendors/dari/packages/dari-model/src/definition-releases.ts';
import {cloudPublication,examplePolicy} from '../scripts/cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import manifest from '../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import spec from '../vendors/lab-ontology/kubernetes_model/intent.json' with {type:'json'};
import {synthetic as containers} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
import {DatabaseSync} from 'node:sqlite';
import {relationProvider} from '../vendors/dari/packages/dari-model/src/relation-provider.ts';

const vm='最近七个完整日按集群逐日统计 CPU 日均超过 80% 且有网卡丢包率超过 1% 的虚机占比，下钻参与主体';
const pod='最近七个完整日按集群、命名空间逐日统计 CPU 日均相对 requests 超过 80% 且有重启容器的 Pod 占比';
const domain={...manifest,...spec};
const grant={data:containers(),tenant:'demo',bindings:{since:end-604800,until:end,cpu:.8},permissions:domain.permissions};
async function open(t,publication=cloudPublication(synthetic(),end)){
  const registry=createDomainRegistry();
  registry.register(publication);
  registry.register(definitionPublication({domain,...grant}));
  const c=await registry.connect('demo',['cloudops','kubernetes']);
  t.after(()=>c.close());
  const events=[];
  const session={snapshotEvents:()=>events};
  const ask=(text,kind='user')=>events.push({type:'user/message',data:{source:{kind,rpcId:String(events.length)},content:[{type:'text',text}]}});
  const call=(action,args={})=>c.invoke({action,...args},session);
  const execute=()=>{
    const {expectedPlan}=call('discover');
    const {ref}=call('plan',expectedPlan);
    call('check',{ref});
    return call('submit',{ref});
  };
  return {ask,call,execute,session,c,answer:()=>c.prepareAnswer(session).finish()};
}

test('same goal name in two domains, mandatory conditions, corrected plan and bound decision',async t=>{
  const {ask,call,execute}=await open(t);
  ask(vm);
  const {expectedPlan}=call('discover');
  assert.deepEqual(expectedPlan,{action:'plan',domain:'cloudops',goals:['joint']});
  for(const changes of [{domain:'kubernetes'},{goals:['high']},{goals:['joint','high']},{expression:{}},{intent:'other'}]){
    assert.equal(call('plan',{...expectedPlan,...changes}).code,'INTENT_MISMATCH');
  }
  const {ref}=call('plan',expectedPlan);
  call('check',{ref});
  ask(pod);
  assert.throws(()=>call('submit',{ref}),/STALE_INTENT/);
  const r=execute();
  assert.equal(r.domain,'kubernetes');
  assert.deepEqual(r.receipt.contract.group,['cluster_id','namespace','day']);
  const row=r.rows.joint.findIndex(x=>x.namespace==='pay'&&x.cluster_id==='east');
  assert.equal(r.rows.joint[row].share,.25);
  assert.equal(call('drill',{goal:'joint',ref:r.ref,row}).members.length,4);
  ask(vm.replace('80%','90%'));
  ask(vm,'push-to-user');
  assert.equal(call('plan',expectedPlan).code,'INTENT_DECISION');
  ask('改为CPU日均超过80%');
  assert.deepEqual(call('discover').expectedPlan,expectedPlan);
  ask(vm.replace('且有','或有'));
  assert.equal(call('discover').code,'INTENT_DECISION');
  ask('无关内容');
  assert.equal(call('discover').domains.length,2);
});

test('X-only aliases, strict boundary, sample attribution, unknown reconciled in facts and members',async t=>{
  const {ask,call,execute}=await open(t,cloudPublication(synthetic(),end,examplePolicy,{aliases:{subject:['云主机']}}));
  ask(vm.replace('虚机','云主机'));
  const r=execute();
  const row=id=>r.rows.joint.findIndex(x=>x.cluster_id===id&&x.day==='2026-12-14');
  const detail=id=>call('drill',{goal:'joint',ref:r.ref,row:row(id)}).members;
  assert.deepEqual(detail('A').map(x=>[x.vm_id,x.hit]).sort(),[['x',1],['y',0],['z',null]]);
  assert.equal(detail('B').find(x=>x.vm_id==='x').cpu,70);
  assert.equal(detail('A').find(x=>x.vm_id==='x').cpu,90);
  const s=call('summarize',{ref:r.ref,cells:[{goal:'joint',row:row('A'),field:'share'}]});
  assert.match(s.summary,/分母 3 = 命中 1 .*明确未命中 1 .*未知 1。未知计入分母/);
  ask(pod);
  assert.throws(()=>detail('A'),/STALE_INTENT/);
});

test('publication checks actual units, thresholds, window, evidence identity and denominator',async()=>{
  await validateBundle({domain},grant);
  for(const [patch,pattern] of [[{cpu:80},/THRESHOLD/],[{since:end-86400},/WINDOW/]]){
    await assert.rejects(validateBundle({domain},{...grant,bindings:{...grant.bindings,...patch}}),pattern);
  }
  for(const patch of [{subject:'name'},{group:['cluster_id','day']},{members:'cpu_day'},{witness:'other'}]){
    await assert.rejects(validateBundle({domain:{...domain,evidenceBinding:{...domain.evidenceBinding,...patch}}},grant),/EVIDENCE/);
  }
  const bad=structuredClone(domain);
  bad.evidenceBinding.measures[0].fields=['used_bytes','request_bytes'];
  await assert.rejects(validateBundle({domain:bad},grant),/EVIDENCE/);
});

test('no accepted proof for changed thresholds, loss of history, corrupted rows or duplicate members',async t=>{
  const {ask,call}=await open(t,cloudPublication(synthetic(),end,{...examplePolicy,loss:.02}));
  ask(vm);
  assert.throws(()=>call('plan',call('discover').expectedPlan),/THRESHOLD/);
  const p=cloudPublication(synthetic(),end).open('demo');
  t.after(()=>p.close());
  const c=p.compile(['joint']);
  const v=c.run(),row=v.rows.joint.find(r=>r.cluster_id==='A'&&r.day==='2026-12-14');
  const members=v.drill('joint',row);
  const damaged=structuredClone(c.operators);
  damaged.find(o=>o.id==='location').derivation.joins=[];
  assert.throws(()=>p.request.verify({...c,operators:damaged},p),/EVIDENCE/);
  assert.throws(()=>p.request.verify({...c,drillable:[]},p),/EVIDENCE/);
  assert.throws(()=>p.request.verifyRows([row,row]),/DUPLICATE_GROUP/);
  assert.throws(()=>p.request.verifyRows([{...row,unknown:3}]),/UNVERIFIED_RATIO/);
  assert.throws(()=>p.request.verifyMembers(row,[members[0],members[0],members[2]]),/INVALID_MEMBERS/);
  assert.throws(()=>p.request.verifyMembers(row,members.map(m=>({...m,hit:0}))),/INVALID_MEMBERS/);
  const swapped=members.map(m=>({...m,hit:m.hit===null?null:1-m.hit}));
  assert.throws(()=>p.request.verifyMembers(row,swapped),/INVALID_MEMBERS/);
});

test('cached preflight invalidates on schema and binding changes, rows always execute',t=>{
  const db=new DatabaseSync(':memory:');
  db.exec('create table input(n integer);insert into input values (1)');
  const bindings={delta:1};
  const provider=relationProvider({db,definition:{sources:['input'],recipes:{answer:{sql:'select n+$delta as value from @input'}},
    permissions:[],preserve:[]},bindings,catalog:{answer:'value'},keys:['value'],details:{},revision:'1'});
  t.after(()=>provider.close());
  const run=()=>provider.compile(['answer']).run().rows.answer[0].value;
  assert.equal(run(),2);
  db.exec('update input set n=3');
  assert.equal(run(),4);
  bindings.delta=4;
  assert.equal(run(),7);
  db.exec('alter table input rename column n to changed');
  assert.throws(()=>provider.compile(['answer']),/no such column/);
});

test('one-shot Pod answer preserves namespace grain and manual result order',async t=>{
  const {ask,answer,execute}=await open(t);
  ask(pod);
  const result=answer();
  assert.equal(result.domain,'kubernetes');
  assert.equal(result.status,'Verified');
  assert.ok(result.columns.some(k=>k.includes('namespace')));
  const manual=execute().rows.joint;
  assert.ok(manual.length);
  assert.deepEqual(result.table,manual.map((point,i)=>result.columns.map(k=>
    k==='row'?i:k==='misses'?point[result.columns.at(-4)]-point[result.columns.at(-5)]-point[result.columns.at(-3)]:point[k])));
});

test('Pod delivery preserves namespace and rejects publication replacement during final refresh',async t=>{
  const {ask,session,c}=await open(t);
  ask(pod);
  let tool,active=c,replace=false;
  const frames=[];
  const host=installDomainTool({tools:{register(d){tool=d}},get:()=>({request:async()=>'allowed-once'})},
    s=>s===session?active:undefined,async()=>{if(replace)active=undefined});
  const exec={agent:{session}};
  const first=await host.begin(session,f=>frames.push(f));
  const a=await tool.execute({action:'answer'},exec);
  const final=await first.finish(JSON.stringify(a.final));
  assert.ok(final.answer.columns.some(k=>k.includes('namespace')));
  assert.equal(final.answer.domain,'kubernetes');
  assert.equal(final.fallback,false);
  const next=await host.begin(session,f=>frames.push(f));
  const b=await tool.execute({action:'answer'},exec);
  replace=true;
  await assert.rejects(next.finish(JSON.stringify(b.final)),/STALE_DELIVERY/);
  assert.deepEqual(frames.map(f=>f.kind),['table','final','table']);
});
