// Offline, reuses G26's frozen SQL, receipt and clarification checks.
import {globSync,readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,sep,resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
const root=process.argv[2];
assert.ok(root);
const dir=mkdtempSync(join(tmpdir(),'g28-audit-'));
const home=p=>join(root,String(p),'dsh');
function logs(p){
  return globSync(join(home(p),'sessions/*/*/*.zstd')).map(f=>{
    const [header,...events]=zstdDecompressSync(readFileSync(f)).toString().trim().split('\n').map(JSON.parse);
    return {header,events};
  });
}
function run(name,...args){
  return execFileSync(process.execPath,[fileURLToPath(new URL(name,import.meta.url)),...args],{encoding:'utf8'});
}
function audit(p){
  const files=[0,1].map(i=>{
    const file=join(dir,String(i)+'.json');
    writeFileSync(file,run('g26-audit.mjs',home(18067+i),home(p+i),...(i?['--holdout']:[])));
    return file;
  });
  const result=JSON.parse(run('g26-summary.mjs',...files));
  const cohorts={};
  for(const side of ['before','after']){
    const rows=[];
    for(const [index,group] of [result.primary,result.holdout].entries()){
      const port=side==='before'?18067+index:p+index;
      const data=logs(port);
      for(const [i,row] of group[side].measurements.entries()){
        const {events}=data.find(x=>!x.header.delegationDepth&&x.header.cwd===join(home(port),'trial-'+i));
        const calls=new Map(events.filter(e=>e.type==='tool/call').map(e=>[e.data.callId,e.data.name]));
        const accepted=[],checks=[];
        row.rejections=[];
        row.skillChars=0;
        row.knowledgeChars=0;
        row.digestChars=0;
        for(const e of events.filter(e=>e.type==='tool/result')){
          const msg=e.data.message,tool=calls.get(msg.toolCallId);
          const s=msg.content.map(c=>c.text??'').join('');
          if(['dari_answer','dari_plan_count','dari_check','dari_submit'].includes(tool)){
            const proof=s.match(/\nSemantic PROVEN ([0-9a-f]{64})(?:\n|$)/)?.[1];
            const rejected=s.match(/SEMANTIC_(UNPROVEN|MISMATCH)/)?.[1];
            if(rejected)row.rejections.push(rejected);
            if(proof&&!msg.isError&&s.startsWith('Succeed')){
              if(tool==='dari_check')checks.push(proof);
              else{
                const cards=events.filter(x=>x.data?.source?.kind==='push-to-user');
                assert.equal(cards.length,1);
                assert.equal(s.match(/answer message: ([\w-]+)/)?.[1],cards[0].data.id);
                accepted.push(proof);
              }
            }
          }
          if(tool==='skill')row.skillChars+=s.length;
          if(tool?.startsWith('dari_kg_')||tool==='dari_vocab')row.knowledgeChars+=s.length;
          if(tool==='dari_plan_count'&&s.startsWith('UNPROVEN_INTENT')&&s.includes('按需知识'))row.digestChars+=s.length;
        }
        if(side==='after'){
          assert.equal(accepted.length,row.needsChoice?0:1);
          if(!row.needsChoice){
            row.proof=accepted[0];
            if(!row.hit)assert.equal(checks.at(-1),row.proof);
          }
        }
        const original=group.before.measurements[i];
        // Specific test oracles belong here, never in runtime routing.
        if(original.rejected){
          const submits=events.filter(e=>e.type==='tool/call'&&e.data.name==='dari_submit');
          assert.equal(submits.length,1);
          const cwd=realpathSync(join(home(port),'trial-'+i));
          const file=realpathSync(resolve(cwd,JSON.parse(submits[0].data.arguments).src_path));
          assert.ok(file.startsWith(cwd+sep));
          const draft=readFileSync(file,'utf8').replace(/^\s*#.*$/gm,'');
          const exact=/\.manufacturer\s*==\s*"华为"/u.test(draft);
          const substring=/contains\s*\(\s*\w+\.site_name\s*,\s*"园区"\s*\)/u.test(draft);
          row.comparisonOK=row.key==='hw'?exact&&!/contains\s*\(/u.test(draft):row.key==='parkHas'&&substring;
          row.predicate=draft.split('\n').find(line=>line.includes('filter('))?.trim().slice(0,300);
        }
        rows.push({row,original});
      }
    }
    const sum=pick=>{
      const set=rows.filter(({original})=>pick(original));
      return Object.fromEntries(['correct','hit','decisionMs','firstMs','totalTokens','skillChars','knowledgeChars','digestChars']
        .map(k=>[k,set.reduce((n,x)=>n+Number(x.row[k]),0)]).concat([['n',set.length]]));
    };
    result.overall[side].all.withPredicateChecks=rows.filter(x=>x.row.correct&&x.row.comparisonOK!==false).length;
    result.overall[side].all.provenDeliveries=rows.filter(x=>x.row.proof).length;
    cohorts[side]={direct:sum(x=>x.direct),fallback:sum(x=>x.rejected),assisted:sum(x=>x.assisted),clarify:sum(x=>x.needsChoice)};
  }
  return {...result,cohorts};
}
try{
  const result=audit(18071);
  assert.equal(result.overall.after.all.withPredicateChecks,30);
  console.log(JSON.stringify(result,null,2));
}finally{
  rmSync(dir,{recursive:true,force:true});
}
