// Exercise each non-empty metric subset on both grains using installed workers.
import {Worker} from 'node:worker_threads';
import assert from 'node:assert/strict';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
const root=process.argv[2],model=root+'/current/ic-model.wasm';
function worker(execution){
  return new Worker(root+'/packages/dsh-plugin-dari/lib/index.mjs',{workerData:{
    dariModelWorker:!execution,dariExecutionWorker:execution,model:execution?'':model,dialect:'Sqlite'}});
}
function send(w,request){
  return new Promise((resolve,reject)=>{
    w.once('message',m=>m.error?reject(Error(m.error)):resolve(m.result));
    w.postMessage({request});
  });
}
const w=worker(false),r=worker(true),read=icInventory({},{});
const labels={total:'总数',online:'在线数',alarm:'告警数',rate:'在线率',alarm_rate:'告警率'};
const goal={goal:'online_rate',also:'alarm_rate',population:'network',online:'normal_alarm',denominator:'all',tenant:'V_TENANT-0002'};
let passed=0;
try{
  for(const joint of [false,true])for(let mask=1;mask<32;mask++){
    const visible=Object.keys(labels).filter((k,i)=>mask&(1<<i));
    const text='江南云栖数字科技有限公司按站点'+(joint?'和厂商':'')+'统计网络设备'+visible.map(k=>labels[k]).join('、');
    const {ranking}=read(text);
    assert.deepEqual(ranking.selection.visible,visible);
    const x=await send(w,{method:'capability',ranking,goal});
    assert.equal(x.status,'Proven',text+JSON.stringify(x.reason));
    assert.deepEqual(x.columns,ranking.columns);
    assert.equal(x.contributors.actions.length,visible.length);
    const req={source:x.source,context:{epochMillis:Date.now(),timeZone:'Asia/Shanghai'},contextPhase:'submit',
      clientTimeZoneStatus:'resolved',contextContractId:'dari-context/v2',enableTables:true,tableStatistics:true};
    const proofs=await send(w,{...req,method:'prepare'});
    const result=await send(r,{...req,method:'resolve',grouped:true,ranking,proofs,model,database:root+'/db.sqlite'});
    assert.equal(result.groupPreview.length,joint?18:27);
    const sample=result.groupPreview.find(row=>row.site==='V_SITE-0002'&&(!joint||row.vendor==='锐捷'));
    const expected={total:joint?2:5,online:joint?1:4,alarm:0,rate:joint?0.5:0.8,alarm_rate:0};
    for(const key of Object.keys(labels)){
      const needed=visible.includes(key)||key==='online'&&visible.includes('rate')||
        key==='alarm'&&visible.includes('alarm_rate')||key==='total'&&visible.some(k=>k.endsWith('rate'));
      assert.equal(sample[key],needed?expected[key]:undefined,text+key);
    }
    passed++;
  }
  console.log(passed,'metric sets passed');
}finally{await Promise.all([w.terminate(),r.terminate()]);}
