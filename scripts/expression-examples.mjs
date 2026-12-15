import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {cloudPublication} from './cloudops.mjs';
import {kubernetesPublication} from './kubernetes.mjs';
import {synthetic as cloud} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {synthetic as pods,end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';

// Example caller data only. No new named goal is installed in either domain.
export const gt=(field,value,unit='percent')=>({field,op:'gt',value,unit});
const utilization={any:[gt('cpu',80),gt('memory',90)]};
export const expressions={
  kubernetes:{population:['cpu','memory'],
    where:{not:{field:'environment',op:'eq',value:'test',unit:'text'}},
    match:{all:[utilization,gt('restarts',3,'count')]}},
  cloudops:{population:['cpu','memory'],match:{all:[utilization,gt('loss',1)]}},
};
export function examplePods(){
  const data=pods();
  for(const row of data.pods)row.environment=row.uid==='e'?'test':'prod';
  for(const row of data.usage){
    row.used_bytes=({a:40,b:95,c:null,d:99,e:50,f:60})[row.uid];
    row.request_bytes=100;
  }
  for(const row of data.restarts){
    if(row.uid==='b')row.delta=4;
    if(row.uid==='d')row.delta=5;
  }
  const unknown={tenant_id:'demo',cluster_id:'east',uid:'unlabelled'};
  data.pods.push({...unknown,name:'api',namespace:'pay',environment:null});
  data.usage.push({...unknown,ts:end-1,used_mc:100,request_mc:100});
  data.restarts.push({...unknown,ts:end-1,container:'main',delta:6});
  return data;
}
export async function examples(){
  const registry=createDomainRegistry();
  registry.register(kubernetesPublication(examplePods(),end));
  registry.register(cloudPublication(cloud(),end));
  return registry.connect('demo',['kubernetes','cloudops']);
}
export function execute(invoke,domain,expression){
  const plan=invoke({action:'plan',domain,expression});
  const checked=invoke({action:'check',ref:plan.ref});
  const result=invoke({action:'submit',ref:checked.ref});
  return {plan:checked,rows:result.rows.expression,
    drill:row=>invoke({action:'drill',ref:result.ref,goal:'expression',row}).members};
}
