// Run after a trial with tests/g34-extension installed in current/ic-metrics.
// Both sides load the exact same application files. No inference or network.
import assert from 'node:assert/strict';
import {readFileSync,globSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import cases from './g34-cases.json' with {type:'json'};
const root=process.argv[2],model=root+'/current/ic-model.wasm',lib=root+'/packages/dsh-plugin-dari/lib/index.mjs';
const dir=fileURLToPath(new URL('../vendors/dari/packages/',import.meta.url));
const hash=()=>[lib,model,dir+'dari-model/src/metric-discovery.ts',dir+'dsh/dsh-plugin-dari/src/adapters/ic-discovery.ts',
  dir+'dari-model/src/metric-expressions.ts'].map(f=>createHash('sha256').update(readFileSync(f)).digest('hex'));
const before=hash();
const base=process.argv[3]==='default';
if(!base)execFileSync(process.execPath,[fileURLToPath(import.meta.url),root,'default'],{env:{...process.env,DSH_HOME:''}});
process.env.DSH_HOME=base?'':root;
const {icInventory}=await import('../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts');
const {nativeRouter}=await import('../vendors/dari/packages/dari-model/src/native-route.ts');
const {matchesMetrics}=await import('../vendors/dari/packages/dari-model/src/metric-discovery.ts');
const read=icInventory({},{}),route=nativeRouter(new Map([['ic',read]]));
for(const i of [1,5,7]){
  const p=read(cases[i][0]);
  if(base)assert.notEqual(p?.kind,'plan');
  else assert.equal(p.kind,'plan');
}
if(!base){
  let replayed=0;
  for(const path of globSync(root+'/sessions/*/*/*.zstd')){
    const [header,...events]=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
    const call=events.find(e=>e.type==='tool/call'&&e.data.name==='dari_plan_metrics');
    if(!call)continue;
    const session={id:header.id,snapshotEvents:()=>events};
    const decision=route(session,'ic');
    const args=JSON.parse(call.data.arguments);
    assert(matchesMetrics(decision,args));
    assert(!matchesMetrics(decision,{...args,scope:'other'}));
    assert(!matchesMetrics(route({...session,id:'other'},'ic'),args));
    replayed++;
  }
  assert.equal(replayed,6);
  const worker=execute=>new Worker(lib,{workerData:{dariModelWorker:!execute,dariExecutionWorker:execute,model:execute?'':model,dialect:'Sqlite'}});
  const w=worker(false),r=worker(true);
  function send(w,request){
    return new Promise((resolve,reject)=>{
      w.once('message',m=>m.error?reject(Error(m.error)):resolve(m.result));
      w.postMessage({request});
    });
  }
  try{
    const ranking=read(cases[7][0]).ranking;
    const goal={goal:'online_rate',also:'alarm_rate',population:'network',online:'normal_alarm',denominator:'all',tenant:'V_TENANT-0001'};
    const cap=await send(w,{method:'capability',ranking,goal});
    assert.equal(cap.status,'Proven');
    const req={source:cap.source,context:{epochMillis:Date.now(),timeZone:'Asia/Shanghai'},contextPhase:'submit',
      clientTimeZoneStatus:'resolved',contextContractId:'dari-context/v2',enableTables:true,tableStatistics:true};
    const proofs=await send(w,{...req,method:'prepare'});
    const data=await send(r,{...req,proofs,model,database:root+'/db.sqlite',method:'resolve',grouped:true,ranking});
    const row=data.groupPreview.find(r=>r.site==='V_SITE-0013');
    assert.equal(row.m_normal,22);
    assert.equal(row.m_normal_rate,22/28);
    assert.deepEqual(before,hash());
    console.log(JSON.stringify({replayed,normal:row.m_normal,total:row.total,
      sha256:Object.fromEntries(['plugin','ontology','reader','adapter','expressions'].map((k,i)=>[k,before[i]]))},null,2));
  }finally{await Promise.all([w.terminate(),r.terminate()]);}
}
