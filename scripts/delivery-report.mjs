// Only use synthetic logs from test-delivery-pairs-live.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {cases,fixture} from '../tests/answer-pairs.mjs';

function report(path,complete){
  const samples=readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  const totals={};
  for(const version of ['G15','G16']){
    const rows=samples.filter(s=>s.version===version);
    if(complete)assert.deepEqual(rows.map(s=>s.name),cases);
    for(const r of rows){
      assert.equal(r.question,fixture(r.name).question);
      assert.equal(r.model,'deepseek-flash');
      assert.equal(r.tokens,r.usage.reduce((x,u)=>x+u.totalTokens,0));
      // Rescore all iterations against the final scope requirement.
      r.scopedPass=r.passed&&(r.name==='clarify'?r.approvals===0:
        r.approvals===2&&r.actions.filter(a=>a==='drill').length===1);
    }
    const sum=f=>rows.reduce((s,r)=>s+Number(f(r)),0);
    const sorted=rows.map(r=>r.elapsed).sort((a,b)=>a-b);
    const middle=Math.floor(sorted.length/2);
    totals[version]={count:rows.length,correct:sum(r=>r.scopedPass),fallback:sum(r=>r.fallback),
      turns:sum(r=>r.turns),tokens:sum(r=>r.tokens),ms:sum(r=>r.elapsed),
      medianMs:rows.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2,
      firstTableMs:rows.filter(r=>r.name!=='clarify').map(r=>r.firstTableMs),
      toolMs:+sum(r=>r.toolMs).toFixed(2)};
    for(const k of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'])
      totals[version][k]=sum(r=>r.usage.reduce((s,u)=>s+u[k],0));
  }
  return {totals,samples};
}
const [, ,release,...prior]=process.argv;
const result=report(release,true),iterations=prior.map(p=>report(p,false));
const all=[...iterations,result].flatMap(v=>v.samples);
const total=key=>all.reduce((s,r)=>s+r[key],0);
console.log(JSON.stringify({requests:total('turns'),tokens:total('tokens'),result,iterations},null,2));
