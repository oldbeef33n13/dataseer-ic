// Read-only. Pair the same DSH questions, replay selected plans and bind their
// independently checked fingerprints to the actual user-visible card IDs.
import {globSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {proveCount} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
const root=process.argv[2];
const home=p=>join(root,String(p),'dsh');
const file=name=>fileURLToPath(new URL(name,import.meta.url));
const interpret=icInventory({},{});
const groups=[
  ['primary',18071,18082,[]],
  ['holdout',18072,18083,['--holdout']],
  ['extra',18081,18084,['--cases',file('g29-extra.json')]]
];
function enrich(group,port,current){
  const logs=globSync(join(home(port),'sessions/*/*/*.zstd')).map(f=>{
    const [header,...events]=zstdDecompressSync(readFileSync(f)).toString().trim().split('\n').map(JSON.parse);
    return {header,events};
  });
  for(const [i,r] of group.measurements.entries()){
    const {events}=logs.find(x=>!x.header.delegationDepth&&x.header.cwd===join(home(port),'trial-'+i));
    const cards=events.filter(e=>e.data?.source?.kind==='push-to-user');
    const calls=events.filter(e=>e.type==='tool/call');
    const receipt=c=>events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===c.data.callId)?.data.message;
    const checks=[];
    r.writes=calls.filter(c=>['write','edit'].includes(c.data.name)).length;
    for(const c of calls){
      if(!['dari_check','dari_submit','dari_answer','dari_plan_count'].includes(c.data.name))continue;
      const msg=receipt(c),s=msg?.content[0]?.text??'';
      if(msg?.isError||!s.startsWith('Succeed'))continue;
      const fingerprint=s.match(/\nSemantic PROVEN ([0-9a-f]{64})(?:\n|$)/)?.[1];
      if(c.data.name==='dari_check'){checks.push(fingerprint);continue;}
      assert.ok(fingerprint);
      assert.equal(cards.length,1);
      assert.equal(s.match(/answer message: ([\w-]+)/)?.[1],cards[0].data.id);
      assert.ok(!r.proof);
      r.proof=fingerprint;
      if(!r.hit)assert.equal(checks.at(-1),fingerprint);
      if(current&&r.hit){
        const route=interpret(r.question);
        const plan=r.direct?route:route.proposal.accept(JSON.parse(c.data.arguments));
        assert.equal(plan.kind,'query');
        const proof=proveCount(plan.contract,plan.source);
        assert.equal(proof.status,'PROVEN');
        assert.equal(proof.fingerprint,fingerprint);
        const ir=plan.semantic;
        assert.ok(s.includes('\nGenerated count '+ir.layout+' '+ir.subjects.length+'\nCapability '));
        r.generated=ir;
      }
    }
    assert.equal(!!r.proof,cards.length===1);
    if(r.correct&&!r.needsChoice)assert.ok(r.proof);
  }
}
function stats(rows){
  const sum=k=>rows.reduce((n,r)=>n+Number(r[k]??0),0);
  const times=rows.map(r=>r.decisionMs).sort((a,b)=>a-b),n=rows.length;
  const counts=Object.fromEntries(['correct','blocked','asked','direct','assisted','attempts','rejected','writes',
    'inputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','totalTokens','steps','childSteps','childTokens'].map(k=>[k,sum(k)]));
  return {...counts,cases:n,eligible:n-sum('needsChoice'),correctChoices:rows.filter(r=>r.correct&&r.needsChoice).length,
    hits:sum('hit'),validHits:rows.filter(r=>r.hit&&r.correct&&!r.needsChoice).length,
    proofs:rows.filter(r=>r.proof).length,generated:rows.filter(r=>r.generated).length,
    firstMs:sum('firstMs')/n,decisionMs:sum('decisionMs')/n,medianMs:(times[(n-1)>>1]+times[n>>1])/2,p95Ms:times[Math.ceil(n*.95)-1]};
}
const paired={};
for(const [name,a,b,flags] of groups){
  const pair=JSON.parse(execFileSync(process.execPath,[file('g26-audit.mjs'),home(a),home(b),...flags],{encoding:'utf8'}));
  enrich(pair.before,a,false);
  enrich(pair.after,b,true);
  paired[name]=pair;
}
const overall={};
for(const side of ['before','after']){
  const {primary,holdout,extra}=paired;
  const rows=[...primary[side].measurements,...holdout[side].measurements];
  for(const k of ['db','ontology','model','plugin']){
    for(const group of [holdout,extra])assert.equal(primary[side][k],group[side][k]);
  }
  const more=extra[side].measurements;
  const focus=rows.filter((_,i)=>[...primary.before.measurements,...holdout.before.measurements][i].rejected);
  assert.equal(focus.length,2);
  overall[side]={all:stats([...rows,...more]),original:stats(rows),focus:stats(focus),
    other:stats(rows.filter(r=>!focus.includes(r))),extra:stats(more)};
}
for(const group of Object.values(paired)){
  group.after.measurements.forEach((r,i)=>{
    const old=group.before.measurements[i];
    if(old.proof&&r.proof)assert.equal(old.proof,r.proof,r.question);
  });
}
const newTokens=overall.before.extra.totalTokens+overall.after.all.totalTokens;
console.log(JSON.stringify({newTokens,overall,...paired},null,2));
