import {parseOnlinePolicy,describeOnline,legacyMatches} from '../vendors/dari/packages/dari-model/src/online-policy.ts';
import {createIntegration} from '../vendors/dari/packages/dari-model/src/dari-integration.ts';
import {check} from '../vendors/dari/packages/dari-core/src/compiler.ts';
import {resolve} from '../vendors/dari/packages/dari-core/src/runtime.ts';
import {groupedCapability,validatedGroupExecutor,readContributors} from '../vendors/dari/packages/dari-model/src/grouped.ts';

const catalog={online_rate:'各站点网络设备在线率',alarm_rate:'各站点网络设备告警率',
  count:'各站点网络设备总数',online_count:'各站点在线网络设备数'};
const choices=[
  {goal:'online_rate',label:'正常和告警均在线',effect:'正常和告警计入分子，分母为全部网络设备'},
  {goal:'normal_only',label:'仅正常在线',effect:'告警只进入分母，分母为全部网络设备'}
];
export function icPublication({model,database,policy,askOnline=false}){
  if(askOnline&&policy!==undefined)throw Error('CONFLICTING_POLICY');
  return {id:'ic',version:'1',async open(tenant){
    const settings=structuredClone(policy);
    const effective=parseOnlinePolicy(settings??{id:'ic_default',version:1,online:legacyMatches(),denominator:'all'});
    const integration=await createIntegration({model,database,pinSnapshot:true});
    const {checker,options,close}=integration;
    return {catalog:askOnline?{online_rate:catalog.online_rate,normal_only:'各站点仅正常在线率',alarm_rate:catalog.alarm_rate,count:catalog.count}:catalog,
      definitions:{ratios:{online_rate:{value:'rate',numerator:'online',denominator:'total'},
        normal_only:{value:'rate',numerator:'online',denominator:'total'},
        alarm_rate:{value:'rate',numerator:'alarm',denominator:'total'}},intents:askOnline?{availability:{question:'哪些状态算在线？',compare:true,options:choices}}:undefined,version:String(effective.version),rules:{online:askOnline?choices:describeOnline(effective,true),
      population:'当前网络设备，按站点和完整身份去重，无归属排除',alarm:'当前告警设备数除以全部设备数'}},backend:'dari-sqlite',close,compile(goals){
      const plans=goals.map(goal=>{
        const report=groupedCapability(integration,{tenant,...(goal==='normal_only'?{goal:'online_rate',online:'normal'}:{goal}),population:'network'},settings);
        if(report.status!=='Proven')throw Error('IC_COMPILE_BLOCKED');
        const {source,contributors,contract,proof,plan}=report;
        const program=check(source,checker,options);
        const action=contributors?.actions.find(a=>a.set==='total')??contributors?.actions[0];
        return {goal,program,contributors,action,operations:plan.operations,
          evidence:{goal,source,contributors,contract,proof,plan}};
      });
      return {steps:plans.flatMap(p=>p.operations.map(op=>p.goal+'.'+op)),
        drillable:plans.filter(p=>p.action).map(p=>p.goal),evidence:plans.map(p=>p.evidence),
        run(){
          const rows={};
          for(const {goal,program} of plans){
            const {model,rows:all}=validatedGroupExecutor(integration);
            resolve(program,{}, {model,contextContractId:options.contextContractId});
            rows[goal]=all;
          }
          return {rows,drill(goal,row){
            const {contributors:{detail,union,domain},action:{metric,set}}=plans.find(p=>p.goal===goal);
            return readContributors(integration,detail,{row,union,domain,metric,set});
          }};
        }};
    }};
  }};
}
