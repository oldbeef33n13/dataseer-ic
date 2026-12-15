import {bindPopulation} from '../vendors/dari/packages/dari-model/src/evidence-binding.ts';
import contract from '../vendors/lab-ontology/cloudops_model/intent.json' with {type:'json'};
import {createHash} from 'node:crypto';
import {relationProvider} from '../vendors/dari/packages/dari-model/src/relation-provider.ts';
import {isDeepStrictEqual} from 'node:util';
import * as ops from '../vendors/dari/packages/dari-model/src/relational-composition.ts';
import {proveCapability,verifyCapability} from '../vendors/dari/packages/dari-model/src/capability-model.ts';
import {catalog,domain} from '../vendors/lab-ontology/cloudops_model/domain.mjs';
import {snapshot} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {temporal} from '../vendors/lab-ontology/cloudops_model/temporal.mjs';

export const examplePolicy=Object.freeze({cpu:80,loss:0.01,low:10,cores:4,runningWeight:0.4,cpuWeight:0.3,netWeight:0.3});
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function cloudPublication(data,until,policy=examplePolicy,extension){
  const request=bindPopulation(contract.requestContract,extension,contract.evidenceBinding);
  return {id:'cloudops',version:'1',open:tenant=>({...openCloud(data,tenant,until,policy).provider,request})};
}
export function openCloud(data,tenant,until,policy=examplePolicy){
  const p={...policy};
  const weights=[p.runningWeight,p.cpuWeight,p.netWeight];
  if(!isDeepStrictEqual(Object.keys(p).sort(),Object.keys(examplePolicy).sort())||
    !Object.values(p).every(Number.isFinite)||p.cpu>100||p.low<0||p.low>=p.cpu||p.loss<0||p.loss>1||
    !Number.isSafeInteger(p.cores)||p.cores<1||weights.some(w=>w<0)||Math.abs(weights.reduce((a,b)=>a+b)-1)>1e-9)
    throw Error('INVALID_POLICY');
  if(!Number.isSafeInteger(until)||until%86400)throw Error('UTC_DAY_REQUIRED');
  const bindings={...p,since:until-7*86400,until};
  const def=domain(ops);
  const {details}=def;
  const group=['cluster_id','day'],subject=[...group,'vm_id'];
  const facts={kind:'samples',dataset:'readings',scope:tenant,identity:['vm_id'],group,projection:group,
    traceable:true,field:'cpu',clock:'ts',rowKeys:['vm_id','ts'],unit:{symbol:'%',quantity:'utilization',scale:0.01},
    multiplicity:'preserved',maximum:false,mean:true,repeatMean:false,threshold:p.cpu};
  const path=[{op:'Mean',keys:subject},{op:'GreaterThan',keys:subject}];
  const cpuProof=proveCapability(facts,path);
  const revision=digest({tenant,bindings,def,data});
  const db=snapshot(data,tenant);
  const provider=relationProvider({db,definition:def,bindings,catalog,details,keys:group,
    definitions:{ratios:Object.fromEntries(["high","lossy","joint","expression"].map(goal=>[goal,
      {value:'share',numerator:'hits',denominator:'total',unknown:'unknown'}])),version:'1',rules:{parameters:bindings,grain:group,units:{cpu:'percent',loss:'ratio'},
      joint:'有效 CPU 虚机为分母，按采样时归属，缺网卡证据单列未知',expression:'按请求指定分母，三值逻辑'}},scope:def.scope,temporal,
    portKeys:{current_vm:['cluster_id']},revision,prove(steps){
      if(!steps.includes('cpu_day'))return null;
      verifyCapability(facts,path,cpuProof);
      return cpuProof;
    }});
  function plan(goals){
    if(!Array.isArray(goals)||!goals.length||new Set(goals).size!==goals.length||
      goals.some(g=>typeof g!=='string'||!Object.hasOwn(catalog,g)))throw Error('UNKNOWN_GOAL');
    const targets=[...new Set([...goals,...goals.flatMap(g=>details[g]??[])])];
    const graph=ops.planRelations(def,targets);
    if(graph.status!=='Proven')throw Error(graph.code);
    return structuredClone({goals,revision,bindings,graph,cpuProof:graph.selected.steps.some(x=>x.output==='cpu_day')?cpuProof:null});
  }
  function submit(receipt){
    const expected=plan(receipt.goals);
    if(!isDeepStrictEqual(receipt,expected))throw Error('STALE_OR_FORGED_PLAN');
    if(receipt.cpuProof)verifyCapability(facts,path,receipt.cpuProof);
    const result=ops.executeRelations(db,def,receipt.graph.targets,receipt.graph,bindings);
    const rows=Object.fromEntries(receipt.goals.map(g=>[g,structuredClone(result[g])]));
    function drill(goal,cluster,day){
      if(!expected.goals.includes(goal)||!details[goal]||
        !result[goal].some(r=>r.cluster_id===cluster&&r.day===day))throw Error('INVALID_POINT');
      const ports=details[goal];
      const members=port=>result[port].filter(r=>r.cluster_id===cluster&&(!Object.hasOwn(r,'day')||r.day===day));
      return structuredClone(ports.length===1?members(ports[0]):Object.fromEntries(ports.map(port=>[port,members(port)])));
    }
    return {rows,drill};
  }
  // Opaque handles keep the host's plan and data outside the model context.
  let pending;
  function tool(input){
    if(isDeepStrictEqual(input,{action:'discover'}))return structuredClone({catalog,bindings,drill:Object.keys(details)});
    if(input?.action==='plan'&&isDeepStrictEqual(input,{action:'plan',goals:input.goals})){
      pending=undefined;
      try{
        pending=plan(input.goals);
        return {token:digest(pending),steps:pending.graph.selected.steps.map(s=>s.id),bindings:{...bindings}};
      }catch(e){return {error:e.message,allowed:Object.keys(catalog)}}
    }
    if(pending&&isDeepStrictEqual(input,{action:'submit',token:digest(pending)})){
      const receipt=pending;
      pending=undefined;
      return submit(receipt);
    }
    throw Error('INVALID_TOOL_CALL');
  }
  return {plan,submit,tool,provider,close:provider.close};
}
