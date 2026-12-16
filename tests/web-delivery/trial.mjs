import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,appendFileSync,mkdtempSync,realpathSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createDomainRegistry} from '../../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {installDomainTool,installWebDelivery} from '../../vendors/dari/dist/dsh-plugin-dari/lib/index.mjs';
import {cloudPublication} from '../../scripts/cloudops.mjs';
import {synthetic,end} from '../../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import scope from '../../examples/extensions/cloudops-delivery.json' with {type:'json'};
import {fixture} from '../answer-pairs.mjs';
import {trialCases as webCases} from '../stability/coverage.mjs';
import {register} from '../stability/domains.mjs';
export const inject=['sessionController','agents','tools','workspaceRegistry','llm'];
export function apply(ctx){
  const home=realpathSync(process.env.DSH_HOME);
  assert.equal(home,process.env.IC_WEB_TRIAL);
  const long=process.env.IC_WEB_LONG==='1';
  function memory(){
    const {rss,heapUsed,external}=process.memoryUsage();
    return long?{hostMemory:{rss,heapUsed,external}}:{};
  }
  const scale=process.env.IC_WEB_SCALE==='1';
  const fast=scale&&process.env.IC_WEB_VERIFIED==='1';
  const live=process.env.IC_WEB_PAID==='1';
  const log=item=>appendFileSync(join(home,'metrics.jsonl'),JSON.stringify(item)+'\n');
  const registry=createDomainRegistry();
  if(!scale)registry.register(cloudPublication(synthetic(),end));
  let agent,connection,adapter,count=0;
  const load=name=>import(join(process.env.DSH_MODULES,'@deepseek-ai',name,'lib/index.js'));
  // The isolated trial never forwards other DSH calls, history, or attachment data.
  ctx.on('llm/stream',async function*(opts){
    const {system,tools,messages,signal}=opts;
    if(opts.purpose!=='dari-delivery'){
      log({skipped:opts.purpose??'ordinary'});
      yield {type:'finish',reason:{kind:'stop'}};return;
    }
    const text=messages[0].content[0].text;
    const bank=scale?webCases.map(q=>q.text):['original','migration','clarify'].map(n=>fixture(n).question);
    assert.ok(bank.some(q=>q.replace(/\s/g,'')===text.replace(/\s/g,'')));
    if(long){
      assert.equal(opts.sessionId,agent.session.id);
      assert.equal(text.replace(/\s/g,''),bank[count]?.replace(/\s/g,''));
    }
    assert.ok(++count<=(long?100:scale?60+webCases.length-24:12));
    const action=tools[0]?.parameters.properties.action.enum[0]??'final';
    log({action});
    if(live){
      const start=Date.now();
      for await(const chunk of adapter.stream({system,tools,messages,signal,provider:'deepseek',model:'deepseek-flash',reasoningEffort:'off'})){
        if(chunk.type==='usage')log({usage:chunk.usage,ms:Date.now()-start});
        yield chunk;
      }
      return;
    }
    const reply=action==='answer'?{}:JSON.parse(messages.at(-1).content[0].text);
    yield {type:'block-end',block:action==='final'?{type:'text',text:'{"status":"bad"}'}:
      {type:'tool-call',id:randomUUID(),name:'dari_domain',arguments:JSON.stringify(reply.next??{action})}};
    yield {type:'finish',reason:{kind:tools.length?'tool-calls':'stop'}};
  },{prepend:true});
  const host=installDomainTool(ctx,s=>agent&&s===agent.session?connection:undefined);
  installWebDelivery(ctx,host,id=>agent?.session.id===id?{scope,parallelApproval:process.env.IC_WEB_PARALLEL==='1',completion:fast?'verified':'model',labels:{
    row:'行号',cluster_id:'集群',day:'日期',hits:'命中',total:'分母',unknown:'未知',misses:'未命中',share:'占比',vm_id:'虚机',hit:'命中',cpu:'CPU 日均 (%)',hot:'CPU 超限',samples:'采样数',peak:'最高丢包率 (比值)',bad:'丢包超限',observed:'观测数'
  }}:undefined,fast?sample=>log({sample,...memory()}):undefined);
  async function start(){
    if(live){
      const {DeepSeekAdapter,resolveAdapterOptions}=await load('dsh-llm-deepseek');
      const {parseCredentialsDocument}=await load('dsh-credentials-local');
      const path=join(process.env.IC_LIVE_DSH,'.credentials.yaml');
      const key=parseCredentialsDocument(readFileSync(path,'utf8'),path).refs.get('DEEPSEEK_API_KEY');
      assert.ok(key);
      const config=resolveAdapterOptions({});
      assert.equal(config.baseURL,'https://api.deepseek.com/anthropic');
      const id=randomUUID();
      adapter=new DeepSeekAdapter({options:()=>config,resolveUserId:()=>id,
        resolveAuth:async()=>({headers:{'x-api-key':key}}),prepareExtensions:async()=>({fields:{}})});
    }
    connection=scale?await register(registry):await registry.connect('demo',['cloudops']);
    const path=mkdtempSync(join(home,'vm-'));
    const workspace=await ctx.workspaceRegistry.create(path,'DataSeer · 虚机运维');
    const {sessionId}=await ctx.sessionController.create({workspaceId:workspace.id,agentPreset:'dari'});
    agent=ctx.agents.get(sessionId);
    agent.session.append("user/message",{role:"user",id:randomUUID(),source:{kind:"push-to-user",label:"DataSeer"},content:[{type:"text",text:"虚机运维 · 合成快照"}]},{surfaceOp:"append"});
    await ctx.sessionController.rename({sessionId,title:'虚机运维验收'});
    log({ready:true,...memory()});
  }
  ctx.effect(()=>{
    const stop=ctx.get('appReady').onReady(()=>{void start().catch(e=>log({failed:e.code??e.name}))});
    return ()=>{stop();return connection?.close()};
  });
}
