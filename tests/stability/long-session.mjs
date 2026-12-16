import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {longCases} from './coverage.mjs';
import {checkRun,summarize} from './first-table.mjs';
import {distribution} from './metrics.mjs';

const mib=n=>Math.round(n/1048576*100)/100;
function memory(page,host){
  const {elements,rows,cards,heapUsed,retained}=page;
  for(const n of [elements,rows,cards,heapUsed,host.heapUsed,host.external,host.rss])assert.ok(Number.isSafeInteger(n)&&n>=0);
  return {elements,rows,cards,heap:mib(heapUsed),rss:mib(host.rss),host:mib(host.heapUsed),external:mib(host.external),
    ...(retained!==undefined&&{retained:mib(retained)})};
}

export function analyze(r){
  const rows=checkRun(r,true,longCases);
  assert.equal(r.revisit?.ok,true);
  assert.ok(Number.isFinite(r.revisit.ms)&&r.revisit.ms>=0);
  for(const [field,key] of Object.entries({input:'inputTokens',output:'outputTokens',cache:'cacheReadTokens'})){
    assert.equal(r[field],r.calls.reduce((n,c)=>n+(c.usage?.[key]??0),0));
  }
  assert.equal(r.total,r.input+r.output+r.cache);
  assert.equal(r.cachedFraction,r.cache/(r.cache+r.input));
  assert.deepEqual(r.calls.map(c=>c.ready?'start':c.action??(c.sample?'sample':'usage')),
    ['start',...longCases.flatMap(()=>['answer','usage','sample'])]);
  const samples=r.calls.filter(c=>c.sample);
  const initial=memory(r.initial,r.calls[0].hostMemory);
  assert.ok(initial.retained>0);
  assert.equal(initial.cards,0);
  const checkpoints=[initial];
  let cards=0;
  for(const [i,row] of rows.entries()){
    const {sample,hostMemory}=samples[i];
    for(const key of ['dispatch','answerTool',...(row.group==='vm'?['drillTool']:[])]){
      const value=sample.stages[key];
      assert.ok(Number.isFinite(value)&&value>=0,row.id+' '+key);
      row.metrics[key]=value;
    }
    row.memory=memory(r.stats[i].memory,hostMemory);
    if(row.group!=='ask')cards++;
    assert.equal(row.memory.cards,cards,row.id);
    if((i+1)%25===0){
      assert.ok(row.memory.retained>0);
      checkpoints.push(row.memory);
    }
    if(row.group==='ask'){
      assert.equal(r.stats[i].browser.approvals,undefined);
      assert.equal(sample.stages.gates,undefined);
    }
  }
  const quarters=Array.from({length:4},(_,i)=>{
    const slice=rows.slice(i*25,i*25+25);
    const stats=summarize(slice);
    assert.deepEqual([stats.vm.table.count,stats.pod.table.count,stats.ask.complete.count],[10,10,5]);
    return {...stats,tokens:slice.reduce((sum,r)=>sum+r.metrics.tokens,0)};
  });
  const peak=Object.fromEntries(['elements','rows','heap','rss','host','external'].map(k=>[k,Math.max(initial[k],...rows.map(r=>r.memory[k]))]));
  return {stats:summarize(rows),requests:r.requests,tokens:r.total,quarters,peak,checkpoints,
    input:r.input,output:r.output,cached:r.cache,historyMs:r.revisit.ms,cache:r.cachedFraction,rows};
}

export function longComparison(){
  const load=name=>analyze(JSON.parse(readFileSync(new URL('../../doc/g22-'+name+'.json',import.meta.url))));
  const before=load('before'),after=load('after');
  const pairs=before.rows.map(({id,group,metrics,memory},i)=>{
    const other=after.rows[i];assert.equal(id,other.id);
    return {id,group,before:{...metrics,...memory},after:{...other.metrics,...other.memory}};
  });
  const faster=key=>pairs.filter(p=>p.before[key]>p.after[key]).length;
  const totals={requests:before.requests+after.requests,tokens:before.tokens+after.tokens};
  // A memory checkpoint is sampled after the round and outside visible latency.
  const kept=key=>distribution(after.rows.map(s=>s.memory[key]));
  return {before,after,pairs,totals,fasterTables:faster('table'),fasterOpen:faster('open'),mounted:kept('rows')};
}
if(import.meta.main){
  const {before,after,pairs:_,...summary}=longComparison();
  const compact=({rows,...rest})=>rest;
  console.log(JSON.stringify({before:compact(before),after:compact(after),...summary},null,2));
}
