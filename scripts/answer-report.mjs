// Read synthetic DSH pair logs only. Preserve the tool checks made during execution.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {cases,grade,fixture} from '../tests/answer-pairs.mjs';

function report(path,expected){
  const records=readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(records.length,expected.length*2);
  const samples=records.map(r=>{
    const {version,name,question,model,elapsed,toolMs,actions,turns,approvals,tokens,text,usage,checks,failure}=r;
    assert.equal(question,fixture(name).question);
    assert.equal(model,records[0].model);
    assert.equal(usage.length,turns);
    assert.equal(tokens,usage.reduce((s,u)=>s+u.totalTokens,0));
    let strictJSON=false;
    try{JSON.parse(text);strictJSON=true}catch{}
    const normalized=grade(name,text,[],approvals);
    const content=!failure&&(name==='clarify'?checks.clarify:
      normalized.rows&&normalized.members&&normalized.summary);
    const verified=content&&(name==='clarify'||checks.drill&&checks.evidence);
    return {version,name,model,elapsed,toolMs,actions,turns,approvals,tokens,usage,
      checks,strictJSON,content,verified,failure,text};
  });
  const totals={};
  for(const version of ['G14','G15']){
    const rows=samples.filter(r=>r.version===version);
    assert.deepEqual(rows.map(r=>r.name),expected);
    const sum=fn=>rows.reduce((s,r)=>s+Number(fn(r)),0);
    totals[version]={content:sum(r=>r.content),strictContent:sum(r=>r.strictJSON&&r.content),
      verified:sum(r=>r.verified),strictVerified:sum(r=>r.strictJSON&&r.verified),
      elapsed:sum(r=>r.elapsed),tokens:sum(r=>r.tokens),turns:sum(r=>r.turns),
      toolMs:+sum(r=>r.toolMs).toFixed(2)};
    for(const k of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'])
      totals[version][k]=sum(r=>r.usage.reduce((s,u)=>s+u[k],0));
  }
  return {totals,samples};
}
const [, ,first,followup]=process.argv;
console.log(JSON.stringify({paired:report(first,cases),clarificationRetest:followup?report(followup,['clarify']):undefined},null,2));
