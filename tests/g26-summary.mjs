// Aggregate paired audits without making additional requests.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [primary,holdout]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8')));
const stats=rows=>{
  const sum=field=>rows.reduce((n,x)=>n+Number(x[field]),0);
  const durations=rows.map(x=>x.decisionMs).sort((a,b)=>a-b);
  const n=rows.length;
  const totals=Object.fromEntries(['firstMs','decisionMs','inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens',
    'totalTokens','steps','childSteps','childTokens','attempts','rejected','blocked','direct','assisted','asked','correct','legacyPlan'].map(f=>[f,sum(f)]));
  return {...totals,cases:n,eligible:n-sum('needsChoice'),correctChoices:rows.filter(x=>x.correct&&x.needsChoice).length,
    hits:sum('hit'),validHits:rows.filter(x=>x.correct&&x.hit&&!x.needsChoice).length,
    medianMs:n?(durations[Math.floor((n-1)/2)]+durations[Math.floor(n/2)])/2:null,
    p95Ms:n?durations[Math.ceil(n*.95)-1]:null,
    continuationTokens:rows.reduce((n,x)=>n+(x.continuation?.totalTokens??0),0)};
};
const overall={};
for(const key of ['before','after']){
  for(const field of ['db','ontology','plugin','model'])assert.equal(primary[key][field],holdout[key][field]);
  const rows=[...primary[key].measurements,...holdout[key].measurements];
  overall[key]={all:stats(rows),hits:stats(rows.filter(x=>x.hit)),fallback:stats(rows.filter(x=>!x.needsChoice&&!x.hit)),
    focus:stats(rows.slice(0,2)),extension:stats(rows.slice(2)),holdout:stats(holdout[key].measurements)};
}
console.log(JSON.stringify({overall,primary,holdout},null,2));
