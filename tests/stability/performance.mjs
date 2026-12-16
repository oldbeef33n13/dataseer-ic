// Regenerate comparisons from the saved paired runs without contacting the model.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {distribution} from './metrics.mjs';
import {webCases} from './corpus.mjs';
import {challenges} from './coverage.mjs';

const read=name=>JSON.parse(readFileSync(new URL('../../doc/g20-'+name+'.json',import.meta.url)));
const cases=[...webCases,...challenges];
function summarize(name){
  const r=read(name);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.stats.map(s=>s.id),cases.map(q=>q.id));
  assert.ok(r.stats.every((s,i)=>s.ok&&s.expected===cases[i].expected&&s.domain===cases[i].domain));
  const complete=r.stats.filter(s=>s.expected==='answer');
  assert.equal(complete.length,20);
  assert.equal(r.result.combined.passed,complete.length);
  assert.deepEqual(r.result.combined.tableMs,distribution(complete.map(s=>s.tableMs)));
  assert.deepEqual(r.result.combined.completedMs,distribution(complete.map(s=>s.completedMs)));
  assert.equal(r.result.ask.passed,16);
  const usage=r.calls.filter(c=>c.usage);
  const fast=name==='after';
  assert.deepEqual(r.calls.filter(c=>c.action).map(c=>c.action),cases.flatMap(q=>
    ['answer',...(!fast&&q.target?['drill']:[]),...(!fast&&q.expected==='answer'?['final']:[])]));
  assert.equal(r.requests,usage.length);
  assert.equal(r.total,r.stats.reduce((sum,s)=>sum+s.tokens,0));
  assert.equal(r.total,usage.reduce((sum,c)=>sum+c.usage.totalTokens,0));
  const samples=r.calls.flatMap(c=>c.sample??[]);
  if(fast){
    assert.equal(samples.length,cases.length);
    for(const [i,s] of samples.entries()){
      assert.equal(s.tokens,r.stats[i].tokens);
      assert.equal(s.calls,1);
      assert.equal(Object.hasOwn(s.stages,'drillTool'),!!cases[i].target);
      assert.equal(Object.hasOwn(s.stages,'verify'),cases[i].expected==='answer');
      assert.equal(s.outcome,cases[i].expected==='ask'?'question':'final');
    }
  }
  const stages=Object.fromEntries([...new Set(samples.flatMap(s=>Object.keys(s.stages)))].map(k=>
    [k,distribution(samples.flatMap(s=>s.stages[k]??[]))]));
  const ic=read('ic-'+name),runtime=read('runtime-'+name);
  assert.equal(ic.samples.length,10);
  assert.equal(ic.probes.filter(p=>p.result==='INTENT_DECISION').length,4);
  assert.equal(runtime.probes.filter(p=>p.result==='ask').length,12);
  return {result:r.result,requests:r.requests,tokens:r.total,cacheFraction:r.cachedFraction,
    completeTokens:complete.reduce((n,s)=>n+s.tokens,0),modelMs:distribution(usage.map(c=>c.ms)),
    postTableMs:distribution(complete.map(s=>s.completedMs-s.tableMs)),stages,
    coldMs:ic.samples[0],coldStages:ic.stages[0],warmMs:ic.afterFirst,
    vmMs:runtime.vm,podMs:runtime.pod,scale:runtime.scale};
}
const before=summarize('before'),after=summarize('after');
assert.ok(after.requests<before.requests&&after.tokens<before.tokens);
const interrupted=read('interrupted');
const all=[before,interrupted,after];
const total={requests:all.reduce((n,r)=>n+r.requests,0),
  tokens:before.tokens+after.tokens+interrupted.total};
console.log(JSON.stringify({before,after,total},null,2));
