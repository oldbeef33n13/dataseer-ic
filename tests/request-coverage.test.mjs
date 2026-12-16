import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {statusRequest} from '../vendors/dari/packages/dari-model/src/adapters/ic/status-request.ts';
import {bindPopulation} from '../vendors/dari/packages/dari-model/src/evidence-binding.ts';
import vm from '../vendors/lab-ontology/cloudops_model/intent.json' with {type:'json'};
import {register} from './stability/domains.mjs';
import {filters,probeText,corpus} from './stability/corpus.mjs';
import {challenges} from './stability/coverage.mjs';

const base=domain=>corpus.find(q=>q.domain===domain).text;
async function open(t,x){
  const c=await register(createDomainRegistry(),x);
  t.after(()=>c.close());
  const log=[],session={snapshotEvents:()=>log};
  function user(text,kind='user'){
    log.push({type:'user/message',data:{source:{kind,rpcId:String(log.length)},content:[{type:'text',text}]}});
  }
  return {c,user,log,session,invoke:input=>c.invoke(input,session)};
}

test('unbound constraints require a decision before every protected operation',async t=>{
  const {user,session,c,invoke}=await open(t);
  for(const condition of filters.ic){
    user(probeText('ic',condition));
    assert.ok(statusRequest(session,'ic').question);
  }
  for(const {text} of challenges){
    user(text);
    const r=c.inspectRequest(session);
    assert.match(r.question,/无法确认/);
    assert.ok(r.coverage.gaps.length);
    for(const action of ['discover','plan','check','submit','drill','summarize']){
      assert.equal(invoke({action}).code,'INTENT_DECISION');
    }
    assert.equal(c.prepareAnswer(session).status,'NeedsDecision');
  }
});

test('proofs are derived from user text and remain bound through check and submit',async t=>{
  const {invoke,user,log,c,session}=await open(t,{aliases:{subject:['计算实例']}});
  const text=base('vm').replace('虚机','计算实例');
  user(text);
  const d=invoke({action:'discover'});
  const span=d.coverage.spans.find(s=>s.proof==='subject:vm_id');
  assert.equal(text.slice(span.start,span.end),'计算实例');
  assert.deepEqual(d.coverage.gaps,[]);
  const p=invoke(d.expectedPlan);
  assert.match(p.receipt.intentDigest,/^[0-9a-f]{64}$/);
  assert.equal(invoke({action:'check',ref:p.ref}).receipt.intentDigest,p.receipt.intentDigest);
  log[0].data.content[0].text=base('vm');
  assert.throws(()=>invoke({action:'submit',ref:p.ref}),/STALE_INTENT/);
  const pending=c.prepareAnswer(session);
  user('只统计华北虚机');
  user(base('vm'),'push-to-user');user('继续');
  assert.throws(()=>pending.finish(),/STALE_INTENT/);
  assert.equal(c.prepareAnswer(session).code,'INTENT_DECISION');
  user(base('vm'));
  assert.equal(c.prepareAnswer(session).finish().status,'Verified');
  user('换一个话题');
  assert.equal(c.inspectRequest(session),undefined);
});

test('unsupported edits cannot be erased by correction or a partial match',async t=>{
  const {user,session,c}=await open(t);
  for(const text of [base('pod').replace('超过80%','').replace('重启容器','重启容器超过80%'),'非'+base('pod'),base('vm').replace('80%','-80%'),
    base('pod').replace('80%','80%或95%'),base('vm')+'仅含跨区实例',
    base('vm').replace('丢包率超过 1%','丢包率超过 1%且丢包比例').replace('占比',''),
    base('vm').replace('虚机','虚机和专属主机')]){
    user(text);assert.equal(c.prepareAnswer(session).status,'NeedsDecision',text);
  }
  user(base('pod').replace('80%','90%')+'排除甲组');
  user('改为超过80%');
  assert.equal(c.prepareAnswer(session).status,'NeedsDecision');
  user(base('pod').replace('80%','90%'));user('改为超过80%');
  assert.equal(c.inspectRequest(session).coverage.replies[0].proof,'measure:cpu_day');
  assert.equal(c.prepareAnswer(session).status,'Ready');
});

test('publication rejects missing proofs, fabricated evidence, and X grammar overrides',()=>{
  const bind=(n,x)=>bindPopulation(n,x,vm.evidenceBinding);
  const n=structuredClone(vm.requestContract);
  assert.throws(()=>bind(n,{coverage:n.coverage}),/INVALID_REQUEST/);
  assert.throws(()=>bind(n,{aliases:{subject:['按']}}),/INVALID_REQUEST/);
  n.coverage.links.primary='measure:unverified';
  assert.throws(()=>bind(n),/INVALID_EVIDENCE/);
  delete n.coverage.links.primary;
  assert.throws(()=>bind(n),/INVALID_REQUEST/);
  delete n.coverage;
  assert.throws(()=>bind(n),/INVALID_REQUEST/);
});

test('reuse is isolated, immutable and invalidated by edits to earlier clarification turns',async t=>{
  const {user,session,log,c}=await open(t);
  user(base('vm'));
  const a=c.inspectRequest(session);
  assert.equal(a.coverage,c.inspectRequest(session).coverage);
  assert.throws(()=>{a.coverage.spans[0].item='unverified'},TypeError);
  const other={snapshotEvents:()=>structuredClone(log)};
  assert.notEqual(a.coverage,c.inspectRequest(other).coverage);
  user('继续');
  assert.equal(c.prepareAnswer(session).status,'Ready');
  log[0].data.content[0].text+='仅限生产';
  assert.equal(c.prepareAnswer(session).status,'NeedsDecision');
});
