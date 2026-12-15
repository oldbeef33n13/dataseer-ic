import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {cloudPublication} from './cloudops.mjs';
import {kubernetesPublication} from './kubernetes.mjs';
import {synthetic as cloud} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {synthetic as pods,end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';

export const day=86400;
export const lag=(arg,n=1)=>({op:'lag',arg,n});
export const sum=(arg,n)=>({op:'sum',arg,n});
export const gt=(arg,value,unit='percent')=>({op:'gt',arg,value,unit});
export const growth={op:'change',left:sum('restarts',7),right:lag(sum('restarts',7),7)};
export const cases={
  rising:{domain:'cloudops',temporal:{series:'vm',periods:7,mode:'subjects',consecutive:2,
    formula:gt({op:'sub',left:'cpu',right:lag('cpu')},0,'points')}},
  weekly:{domain:'kubernetes',temporal:{series:'pod',periods:14,mode:'latest',formula:gt(growth,50)}},
  pressure:{domain:'kubernetes',temporal:{series:'cluster',periods:7*288,mode:'matches',consecutive:3,
    formula:{op:'or',left:gt('cpu',90),right:gt('memory',90)}}},
  migration:{domain:'cloudops',temporal:{event:'migration',metrics:['cpu','loss'],seconds:3600}},
};
export function vmData(){
  const data=cloud();
  const start=end-7*day;
  data.readings=data.readings.filter(([tenant,id,ts])=>tenant!=='demo'||id!=='y'||ts<start+day||ts>=start+day*2);
  for(const row of data.readings){
    const [tenant,id,ts]=row;
    if(tenant!=='demo')continue;
    const index=Math.floor((ts-start)/day);
    if(id==='x'&&index<6)row[3]=[50,55,60,60,80,70][index];
    if(id==='y')row[3]=[40,50,60,60,60,60,60][index];
    if(id==='z')row[3]=[60,60,60,60,80,81,82][index];
  }
  return data;
}
export function podData(){
  const data=pods();
  data.restarts=[];
  for(const {tenant_id,cluster_id,uid} of data.pods){
    for(let d=14;d>=1;d--){
      if(uid==='c'&&d===10)continue;
      const current=d<=7;
      let delta=1;
      if(uid==='a'&&cluster_id==='east')delta=current?2:1;
      if(uid==='b')delta=current?3:2;
      if(uid==='d'&&!current)delta=0;
      if(uid==='e')delta=current?0:2;
      data.restarts.push({tenant_id,cluster_id,uid,ts:end-day*d,container:'main',delta});
    }
  }
  data.capacity=[];
  for(const cluster_id of ['east','west']){
    for(let i=6;i>=1;i--){
      if(cluster_id==='west'&&i===3)continue;
      data.capacity.push({tenant_id:'demo',cluster_id,ts:end-300*i,
        used_mc:i===5?90:i===4||i===2?95:40,allocatable_mc:100,
        used_bytes:i===3?96:50,allocatable_bytes:100});
    }
  }
  return data;
}
export async function timeSession(vm=vmData(),k8s=podData()){
  const r=createDomainRegistry();
  r.register(cloudPublication(vm,end));
  r.register(kubernetesPublication(k8s,end));
  return r.connect('demo',['cloudops','kubernetes']);
}
export function runTime(session,{domain,temporal}){
  const plan=session.invoke({action:'plan',domain,temporal});
  const checked=session.invoke({action:'check',ref:plan.ref});
  const result=session.invoke({action:'submit',ref:checked.ref});
  return {plan:checked,rows:result.rows.temporal,drill:row=>
    session.invoke({action:'drill',ref:result.ref,goal:'temporal',row}).members};
}
