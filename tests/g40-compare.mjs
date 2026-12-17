// Offline report. Keep failures in headline results and compare common wins separately.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import questions from './g40-cases.json' with {type:'json'};
const [before,after]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p)));
const all=questions.flat().map((q,i)=>i+1);
for(const arm of [before,after]){
  assert.deepEqual(arm.map(x=>x.n),all);
  assert(arm.reduce((s,r)=>s+r.tokens+r.reserved,0)<=3000000);
  for(const x of arm)assert.equal(Object.values(x.stages).reduce((a,b)=>a+b),x.ms);
}
function summarize(rows){
  const total=f=>rows.reduce((sum,x)=>sum+f(x),0);
  const mean=f=>rows.length?Math.round(total(f)/rows.length):null;
  const sorted=rows.map(x=>x.ms).sort((a,b)=>a-b);
  const cards=rows.filter(r=>r.data&&r.correct);
  return {n:rows.length,done:rows.filter(r=>r.done).length,correct:cards.length,
    tokens:total(x=>x.tokens),reserved:total(x=>x.reserved),requests:total(x=>x.requests),helperTokens:total(x=>x.helperTokens),
    mainCacheRead:total(x=>x.cacheRead),knowledgeCalls:total(x=>x.knowledgeCalls),
    preview:rows.filter(x=>x.preview).length,meanMs:mean(x=>x.ms),
    p95Ms:sorted[Math.ceil(rows.length*.95)-1],mainModelMs:mean(x=>x.modelMs),
    correctCardMs:cards.length?Math.round(cards.reduce((s,r)=>s+r.first,0)/cards.length):null,
    phasesMs:Object.fromEntries(Object.keys(before[0].stages).map(k=>[k,mean(x=>x.stages[k])]))};
}
const common=all.filter(i=>[before,after].every(a=>a[i-1].correct&&a[i-1].native));
const report={casesSha256:createHash('sha256').update(readFileSync(new URL('./g40-cases.json',import.meta.url))).digest('hex'),common};
for(const [label,rows] of Object.entries({g39:before,g40:after})){
  report[label]={all:summarize(rows),complex:summarize(rows.filter(r=>r.n===1||r.n>=8)),native:summarize(rows.filter(r=>r.native)),
    pairedNative:summarize(rows.filter(r=>common.includes(r.n))),rows};
}
console.log(JSON.stringify(report,null,2));
