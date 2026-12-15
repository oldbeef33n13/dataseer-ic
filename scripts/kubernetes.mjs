import manifest from '../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import extension from '../vendors/lab-ontology/kubernetes_model/temporal.json' with {type:'json'};
import {semanticPublication} from '../vendors/dari/packages/dari-model/src/snapshot-publication.ts';

export function kubernetesPublication(data,until,{cpu=0.8}={}){
  if(!Number.isSafeInteger(until)||until%86400!==0)throw Error('UTC_DAY_REQUIRED');
  if(!Number.isFinite(cpu)||cpu<0)throw Error('INVALID_THRESHOLD');
  return semanticPublication({...manifest,definitions:{ratios:Object.fromEntries(["joint","expression"].map(goal=>[goal,
      {value:'share',numerator:'hits',denominator:'total',unknown:'unknown'}])),version:manifest.version,rules:{cpu,unit:'ratio',since:until-7*86400,until,
    joint:manifest.catalog.joint,expression:'按请求指定分母，三值逻辑'}},tables:{...manifest.tables,...extension.tables},temporal:extension.temporal,
    bindings:{since:until-7*86400,until,cpu}},{capacity:[],...data});
}
