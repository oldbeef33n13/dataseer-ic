import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {cloudPublication} from './cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';

const question='最近七个完整日，按集群逐日统计 CPU 日均超过 80% 且有网卡日丢包率超过 1% 的虚机占比。按采样时归属，有有效 CPU 的虚机作分母，缺网卡证据单列未知。点击看参与虚机。';
const session={snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'user',rpcId:'bench'},content:[{type:'text',text:question}]}}]};
const registry=createDomainRegistry();
registry.register(cloudPublication(synthetic(),end));
const connection=await registry.connect('demo',['cloudops']);
let tool;
installDomainTool({tools:{register(t){tool=t}},get:()=>({request:async()=>'allowed-once'})},()=>connection);
const samples={};
const runs=100,warmup=12;
let bytes,guarded;
try{
  for(let i=-warmup;i<runs;i++){
    const record=(name,start)=>{if(i>=0)(samples[name]??=[]).push(performance.now()-start)};
    async function call(action,args={}){
      const start=performance.now();
      const value=await tool.execute({action,...args},{agent:{session}});
      record(action,start);
      assert.ok(!value.error,value.error);
      return value;
    }
    const begin=performance.now();
    const catalog=await call('discover');
    guarded=!!catalog.expectedPlan;
    bytes=Buffer.byteLength(JSON.stringify(catalog));
    const {ref}=await call('plan',{domain:'cloudops',goals:['joint']});
    assert.ok(ref);
    await call('check',{ref});
    const output=await call('submit',{ref});
    const goal='joint',row=output.rows.joint.findIndex(r=>r.cluster_id==='A'&&r.day==='2026-12-14');
    assert.equal(output.rows.joint[row].share,1/3);
    const detail=await call('drill',{ref:output.ref,goal,row});
    assert.equal(detail.members.length,3);
    const summary=await call('summarize',{ref:output.ref,cells:[{goal,row,field:'share'}]});
    assert.equal(summary.facts[0].value,1/3);
    record('total',begin);
  }
  if(connection.inspectRequest){
    for(let i=0;i<runs;i++){
      const start=performance.now();
      for(let j=0;j<100;j++)connection.inspectRequest(session);
      (samples.recognition??=[]).push((performance.now()-start)/100);
    }
    const start=performance.now();
    for(let i=0;i<runs;i++){
      const r=await tool.execute({action:'plan',domain:'cloudops',goals:['high']},{agent:{session}});
      assert.equal(r.code,'INTENT_MISMATCH');
    }
    samples.rejectedMean=[(performance.now()-start)/runs];
    assert.ok(guarded);
  }
  const ms={};
  for(const [name,values] of Object.entries(samples)){
    values.sort((a,b)=>a-b);
    ms[name]=[.5,.95].map(q=>+values[Math.ceil(q*values.length)-1].toFixed(4));
  }
  console.log(JSON.stringify({node:process.version,runs,warmup,guarded,bytes,ms}));
}finally{await connection.close()}
