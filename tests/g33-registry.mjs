// The same installed plugin and ontology serve both runs. No paid requests.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import cases from './g33-cases.json' with {type:'json'};

const root=process.argv[2],model=root+'/current/ic-model.wasm',lib=root+'/packages/dsh-plugin-dari/lib/index.mjs';
const fingerprint=()=>[lib,model].map(f=>createHash('sha256').update(readFileSync(f)).digest('hex'));
const [q]=cases.find(([,key])=>key==='extended');
if(process.argv[3]==='base'){
  const {icInventory}=await import('../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts');
  const parse=icInventory({},{});
  assert.notEqual(parse(q)?.kind,'plan');
  process.stdout.write(parse(cases[0][0]).ranking.revision);
}else{
  const before=fingerprint();
  const revision=execFileSync(process.execPath,[fileURLToPath(import.meta.url),root,'base'],
    {env:{...process.env,DSH_HOME:''},encoding:'utf8'});
  process.env.DSH_HOME=root;
  const {icInventory}=await import('../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts');
  const parse=icInventory({},{});
  const {ranking}=parse(q);
  assert.notEqual(ranking.revision,revision);
  const worker=(execute,home)=>new Worker(lib,{env:{...process.env,DSH_HOME:home},
    workerData:{dariModelWorker:!execute,dariExecutionWorker:execute,model:execute?'':model,dialect:'Sqlite'}});
  const base=worker(false,''),current=worker(false,root),runtime=worker(true,root);
  function send(w,request){
    return new Promise((resolve,reject)=>{
      w.once('message',m=>m.error?reject(Error(m.error)):resolve(m.result));
      w.postMessage({request});
    });
  }
  try{
    const goal={goal:'online_rate',also:'alarm_rate',population:'network',online:'normal_alarm',denominator:'all',tenant:'V_TENANT-0001'};
    const capability={method:'capability',goal,ranking};
    const old={...capability,ranking:{...parse(cases[0][0]).ranking,revision}};
    assert.equal((await send(base,old)).status,'Proven');
    assert.equal((await send(current,old)).status,'Blocked');
    assert.equal((await send(base,capability)).status,'Blocked');
    const x=await send(current,capability);
    assert.equal(x.status,'Proven');
    const req={source:x.source,context:{epochMillis:Date.now(),timeZone:'Asia/Shanghai'},contextPhase:'submit',
      clientTimeZoneStatus:'resolved',contextContractId:'dari-context/v2',enableTables:true,tableStatistics:true};
    const proofs=await send(current,{...req,method:'prepare'});
    const data=await send(runtime,{...req,proofs,model,database:root+'/db.sqlite',method:'resolve',grouped:true,ranking});
    assert.equal(data.groupPreview.length,5);
    const row=data.groupPreview.find(r=>r.site==='V_SITE-0013');
    assert.equal(row.m_combined,5);
    assert.equal(row.m_combined_rate,5/28);
    const source=x.contributors.detail;
    const detail=await send(runtime,{...req,source,proofs:await send(current,{...req,source,method:'prepare'}),
      method:'contributors',model,database:root+'/db.sqlite',contributors:{...x.contributors,row,set:'m_combined',metric:'m_combined'}});
    assert.equal(new Set(detail.map(d=>d.id)).size,5);
    assert.deepEqual(fingerprint(),before);
    console.log(JSON.stringify({pluginEntry:before[0],ontology:before[1],base:revision,extended:ranking.revision,
      oldPlan:'Blocked',combined:row.m_combined,total:row.total,detail:detail.length},null,2));
  }finally{await Promise.all([base,current,runtime].map(w=>w.terminate()));}
}
