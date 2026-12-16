// Compare the original same-build traces. No API or network dependency.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {distribution} from './metrics.mjs';
import {webCases} from './corpus.mjs';
import {challenges} from './coverage.mjs';

const cases=[...webCases,...challenges];
const round=n=>Math.round(100*n)/100;
export function checkRun(r,parallel,bank=cases){
  assert.deepEqual(r.errors,[]);
  assert.equal(r.stats.length,bank.length);
  assert.equal(r.requests,bank.length);
  const samples=r.calls.flatMap(c=>c.sample??[]);
  const costs=r.calls.flatMap(c=>c.usage??[]);
  assert.equal(samples.length,bank.length);
  assert.equal(costs.length,bank.length);
  assert.deepEqual(r.calls.flatMap(c=>c.action??[]),bank.map(()=>'answer'));
  const rows=bank.map(({id,target,expected,domain},i)=>{
    const s=r.stats[i],m=s.browser,sample=samples[i],t=sample.stages;
    assert.deepEqual([s.id,s.domain,s.expected,s.ok],[id,domain,expected,true]);
    assert.equal(sample.calls,1);
    assert.equal(sample.tokens,s.tokens);
    assert.equal(s.tokens,costs[i].totalTokens);
    assert.ok(s.tokens>0);
    const complete=expected==='answer';
    assert.equal(sample.outcome,complete?'final':'question');
    assert.equal(m.approvals??0,complete?target?2:1:0);
    assert.equal('gates' in t,complete&&parallel);
    for(const k of ['tableAt','tableApproval','read','publish','verify'])assert.equal(k in t,complete);
    for(const k of ['detailRead','detailApproval','drillTool'])assert.equal(k in t,!!target);
    const metrics={begin:t.begin,model:t.answerModel,prepare:t.prepare,elapsed:sample.elapsedMs,
      complete:s.completedMs,tokens:s.tokens};
    if(complete){
      assert.equal(s.fallback,false);
      assert.ok(m.approvalDom<=m.click&&m.click<=m.tableDom&&m.tableDom<=m.tableFrame);
      Object.assign(metrics,{approval:t.tableApproval,read:t.read,publish:t.publish,verify:t.verify,
        gate:parallel?t.gates:round(t.answerModel+t.tableApproval),
        hostTable:t.tableAt,approvalDom:m.approvalDom,clickDelay:round(m.click-m.approvalDom),
        postClick:round(m.tableDom-m.click),render:round(m.tableFrame-m.tableDom),
        firstFrame:m.tableFrame,table:s.tableMs});
      if(parallel)assert.ok(t.gates+.02>=Math.max(t.answerModel,t.tableApproval));
    }
    if(target)Object.assign(metrics,{detailApproval:t.detailApproval,detailRead:t.detailRead,
      detailClick:round(m.detailClick-m.detailDom),open:s.openMs,back:s.returnMs});
    for(const [name,v] of Object.entries(metrics))assert.ok(Number.isFinite(v)&&v>=0,id+' '+name);
    return {id,group:target?'vm':complete?'pod':'ask',metrics};
  });
  assert.equal(r.total,rows.reduce((sum,s)=>sum+s.metrics.tokens,0));
  return rows;
}
export function summarize(rows){
  const stats={};
  for(const [group,list] of Object.entries({answer:rows.filter(q=>q.group!=='ask'),
    vm:rows.filter(q=>q.group==='vm'),pod:rows.filter(q=>q.group==='pod'),ask:rows.filter(q=>q.group==='ask')})){
    const keys=new Set(list.flatMap(q=>Object.keys(q.metrics)));
    stats[group]=Object.fromEntries([...keys].map(k=>[k,distribution(list.flatMap(q=>q.metrics[k]??[]))]));
  }
  return stats;
}
export function comparison(){
  const read=name=>JSON.parse(readFileSync(new URL('../../doc/g21-'+name+'.json',import.meta.url)));
  const before=read('before'),after=read('after');
  const left=checkRun(before,false),right=checkRun(after,true);
  const middle=read('intermediate');
  const mid=checkRun(middle,true);
  const detail=after.calls.flatMap(c=>c.sample?.stages.dispatch===undefined?[]:[c.sample.stages.dispatch]);
  assert.equal(detail.length,cases.length);
  const pairs=left.map(({id,group,metrics},i)=>({id,group,before:metrics,after:right[i].metrics}));
  const improved=key=>pairs.filter(p=>p.after[key]<p.before[key]).length;
  return {before:{requests:before.requests,tokens:before.total,...summarize(left)},
    after:{requests:after.requests,tokens:after.total,...summarize(right)},
    intermediate:{requests:middle.requests,tokens:middle.total,...summarize(mid)},
    total:{requests:before.requests+middle.requests+after.requests,tokens:before.total+middle.total+after.total},
    dispatch:distribution(detail),
    fasterTables:improved('table'),fasterFrames:improved('firstFrame'),pairs};
}
if(import.meta.main){
  const {pairs,...summary}=comparison();
  console.log(JSON.stringify(summary,null,2));
}
