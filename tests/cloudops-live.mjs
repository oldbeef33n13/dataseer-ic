import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {openCloud} from '../scripts/cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';

const question='最近七个完整 UTC 日，各集群每天 CPU 日均超过 80% 且有网卡日丢包率超过 1% 的虚机占比是多少？按采样时集群归属，分母为有效 CPU 虚机，缺网卡证据单列未知，点一天要能看参与虚机。';
const cloud=openCloud(synthetic(),'demo',end);
try {
  const {catalog}=cloud.tool({action:'discover'});
  let accepted=false;
  for(let attempt=1;attempt<=3;attempt++){
    const body={model:'deepseek-flash',max_tokens:400,thinking:{type:'disabled'},
      system:'从公开能力表选一个最准确的目标，调用 plan 工具。只填一个目标 ID。'+JSON.stringify(catalog),
      tools:[{name:'plan',description:'规划一个统计目标',input_schema:{type:'object',properties:{
        goals:{type:'array',items:{type:'string',enum:Object.keys(catalog)},minItems:1,maxItems:1}},
        required:['goals'],additionalProperties:false}}],
      messages:[{role:'user',content:question+(attempt===1?'':' 上一次选择不满足要求，请复核复合条件和分母并调用工具。')}]};
    const response=JSON.parse(execFileSync(process.execPath,['tests/live-deepseek.mjs',
      ...(process.env.IC_LIVE_DSH?[process.env.IC_LIVE_DSH]:[])],{input:JSON.stringify(body),timeout:100000,encoding:'utf8'}));
    assert.equal(response.model,'deepseek-flash');
    const calls=response.content.filter(c=>c.type==='tool_use');
    console.log(JSON.stringify({model:response.model,attempt,usage:response.usage}));
    if(calls.length!==1||calls[0].name!=='plan')continue;
    const input=calls[0].input;
    if(Object.keys(input).length!==1||JSON.stringify(input.goals)!=='["joint"]')continue;
    const {token}=cloud.tool({action:'plan',goals:input.goals});
    const result=cloud.tool({action:'submit',token});
    assert.equal(result.rows.joint.find(r=>r.cluster_id==='A'&&r.day==='2026-12-14').share,1/3);
    assert.equal(result.drill('joint','A','2026-12-14').length,3);
    accepted=true;
    console.log('joint: 14 cluster-days, local drill verified');
    break;
  }
  assert.ok(accepted,'no valid model selection');
} finally {cloud.close()}
