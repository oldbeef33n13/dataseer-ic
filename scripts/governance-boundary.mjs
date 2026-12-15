import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const roots=['dari-core','dari-model','dsh/dsh-plugin-dari'].map(p=>'vendors/dari/packages/'+p+'/src')
  .concat('vendors/lab-ontology/ontology/src');
// Count each token separately. Moving a legacy dependency to another shared file is a regression.
const terms=/ic::|\b(?:online_rate|alarm_rate|network_device|server_device|storage_device|TenantById|Normal|Alarm|Offline|Unregistered|site_daily\w*|cloudops|kubernetes|vm_id|nic_id|pod_id|vcpu|cluster_id|unified_status|normal_alarm|cpu_day)\b|在线率|告警率|网络设备|虚机|丢包率|站点/gi;
export function countTerms(text){
  const counts={};
  for(const token of text.match(terms)??[])counts[token]=(counts[token]??0)+1;
  return counts;
}
export function inventory(){
  const files={};
  for(const root of roots){
    for(const path of readdirSync(root,{recursive:true}).sort()){
      const relative=path.replaceAll('\\','/');
      if(!/\.(?:[cm]?[jt]s|telora)$/.test(relative)||relative.startsWith('adapters/ic/'))continue;
      const counts=countTerms(readFileSync(join(root,path),'utf8'));
      if(Object.keys(counts).length)files[root+'/'+relative]=counts;
    }
  }
  return files;
}
export function violations(actual,limits){
  return Object.entries(actual).flatMap(([file,terms])=>Object.entries(terms)
    .filter(([name,n])=>n>(limits[file]?.[name]??0)).map(([name])=>file+' '+name));
}
