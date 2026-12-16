import {isDeepStrictEqual as equal} from 'node:util';
import {createDomainRegistry} from '../../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {definitionPublication} from '../../vendors/dari/packages/dari-model/src/definition-package.ts';
import {statusRequest} from '../../vendors/dari/packages/dari-model/src/adapters/ic/status-request.ts';
import {synthetic,end} from '../../vendors/lab-ontology/kubernetes_model/sample.mjs';
import manifest from '../../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import intent from '../../vendors/lab-ontology/kubernetes_model/intent.json' with {type:'json'};
import {register} from './domains.mjs';
import {corpus,webCases,filters,probeText} from './corpus.mjs';
import {distribution,checkTable} from './metrics.mjs';
import assert from 'node:assert/strict';

const events=[];
const session={snapshotEvents:()=>events};
const ask=text=>events.push({type:'user/message',data:{source:{kind:'user',rpcId:String(events.length)},content:[{type:'text',text}]}});
const c=await register(createDomainRegistry());
const timings={vm:[],pod:[]};
const probes=[];
try{
  for(let pass=0;pass<=15;pass++)for(const q of webCases.filter(q=>q.expected==='answer')){
    ask(q.text);
    const start=performance.now();
    const answer=c.prepareAnswer(session).finish();
    if(pass)timings[q.domain].push(+(performance.now()-start).toFixed(3));
    checkTable(q.domain,answer.table.map(r=>[...r.slice(1,-2),+(r.at(-1)*100).toFixed(2)]));
  }
  for(const [domain,items] of Object.entries(filters))for(const constraint of items){
    const text=probeText(domain,constraint);
    ask(corpus.find(q=>q.domain===domain).text);
    const baseline=domain==='ic'?statusRequest(session,'ic').expectedIntent:c.prepareAnswer(session).finish();
    ask(text);
    const match=domain==='ic'?statusRequest(session,'ic'):c.inspectRequest(session);
    const probe={domain,text,result:!match?'outside':match.question?'ask':'review'};
    if(match&&!match.question){
      if(domain==='ic'){
        probe.sameIntent=equal(match.expectedIntent,baseline);
        if(probe.sameIntent)probe.result='unchanged-intent';
      }else{
        const actual=c.prepareAnswer(session).finish();
        probe.samePlan=actual.plan===baseline.plan;
        probe.sameRows=equal(actual.table,baseline.table);
        if(probe.samePlan&&probe.sameRows)probe.result='unchanged-plan-and-data';
      }
    }
    probes.push(probe);
  }
}finally{await c.close()}
const scale=[];
for(const factor of [1,10,100]){
  const data=Object.fromEntries(Object.entries(synthetic()).map(([k,rows])=>[k,
    Array.from({length:factor},(_,i)=>rows.map(r=>({...r,uid:r.uid+'_'+i}))).flat()]));
  const registry=createDomainRegistry();
  registry.register(definitionPublication({domain:{...manifest,...intent},data,tenant:'demo',permissions:manifest.permissions,
    bindings:{since:end-604800,until:end,cpu:.8}}));
  const run=await registry.connect('demo',['kubernetes']);
  ask(webCases[1].text);
  const ms=[];
  try{
    for(let i=-2;i<20;i++){
      const start=performance.now();
      const r=run.prepareAnswer(session).finish();
      if(i>=0)ms.push(+(performance.now()-start).toFixed(3));
      assert.equal(r.table.length,21);
      for(const [,cluster,ns,,n,d,u,miss,share] of r.table){
        const [hits,total,unknown]=cluster==='west'?[0,1,0]:ns==='pay'?[1,4,1]:[1,1,0];
        assert.deepEqual([n,d,u,miss,share],[hits*factor,total*factor,unknown*factor,(total-hits-unknown)*factor,hits/total]);
      }
    }
  }finally{await run.close()}
  scale.push({factor,records:Object.values(data).reduce((s,r)=>s+r.length,0),ms:distribution(ms)});
}
console.log(JSON.stringify({vm:distribution(timings.vm),pod:distribution(timings.pod),scale,probes},null,2));

if(process.argv.includes('--strict')&&probes.some(p=>!['ask','outside'].includes(p.result)))process.exitCode=1;
