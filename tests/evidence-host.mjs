import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {installDomainTool} from '../vendors/dari/dist/dsh-plugin-dari/lib/index.mjs';
import {cloudPublication} from '../scripts/cloudops.mjs';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';

const load=name=>import(pathToFileURL(join(process.env.DSH_MODULES,'@deepseek-ai',name,'lib/index.js')));
const {Context}=await load('cordis');
const {Session}=await load('dsh-session');
const ctx=new Context(),id=randomUUID(),session=Session.create(id),agent={session,ctx,id};
const registry=createDomainRegistry();
registry.register(cloudPublication(synthetic(),end));
const connection=await registry.connect('demo',['cloudops']);
const question='最近七个完整日，按集群逐日统计 CPU 日均超过 80% 且有网卡日丢包率超过 1% 的虚机占比。按采样时归属，有有效 CPU 的虚机作分母，缺网卡证据单列未知。点击看参与虚机。请下钻最后一天 A 集群，列出各虚机命中情况，用已核验的数字总结末日 A、B 两个集群。';
let approvals=0;
try{
  for(const name of ['session-projection','system-prompt','tools','user-approval','tool-executor-native']){
    const plugin=await load('dsh-'+name);
    await ctx.plugin(plugin.default??plugin);
  }
  ctx.on('approval/request',async req=>{
    if(req.agent!==agent||req.toolName!=='dari_domain')return 'rejected';
    approvals++;return 'allowed-once';
  });
  installDomainTool(ctx,s=>s===session?connection:undefined);
  session.append('turn/start',{turn:1});
  const user={role:'user',content:[{type:'text',text:question}]};
  session.append('user/message',{...user,source:{kind:'user',rpcId:randomUUID()}},{surfaceOp:'append'});
  const stats=[],verified=new Set();
  let rowA,output;
  async function call(args){
    const start=performance.now();
    const response=await ctx.tools.execute({agent,signal:AbortSignal.timeout(30000),
      calls:[{type:'tool-call',name:'dari_domain',id:randomUUID(),arguments:JSON.stringify(args)}]});
    const result=response.results[0].result;
    assert.ok(!result.isError,'DSH tool invocation failed');
    const r=JSON.parse(result.content[0].text);
    stats.push({action:args.action,ms:+(performance.now()-start).toFixed(2),status:r.status??r.error??'ok'});
    console.log(stats.at(-1));
    if(args.action==='discover')assert.deepEqual(r.expectedPlan,{action:'plan',domain:'cloudops',goals:['joint']});
    if(r.rows){
      output=r;
      assert.equal(r.rows.joint.length,14);
      rowA=r.rows.joint.findIndex(v=>v.cluster_id==='A'&&v.day==='2026-12-14');
      const b=r.rows.joint.find(v=>v.cluster_id==='B'&&v.day==='2026-12-14');
      assert.equal(r.rows.joint[rowA].share,1/3);
      assert.equal(r.rows.joint[rowA].unknown,1);
      assert.equal(b.share,0);assert.equal(b.total,2);
      verified.add('submit');
    }
    if(r.members&&args.row===rowA){
      assert.deepEqual(Object.fromEntries(r.members.map(v=>[v.vm_id,v.hit])),{x:1,y:0,z:null});
      verified.add('drill');
    }
    for(const fact of r.facts??[])if(fact.field==='share'&&fact.point.day==='2026-12-14')verified.add(fact.point.cluster_id);
    return r;
  }
  if(process.argv[2]!=='--live'){
    const {expectedPlan}=await call({action:'discover'});
    assert.equal((await call({action:'plan',domain:'cloudops',goals:['high']})).code,'INTENT_MISMATCH');
    const {ref}=await call({action:'plan',...expectedPlan});
    await call({action:'check',ref});
    const r=await call({action:'submit',ref});
    await call({action:'drill',goal:'joint',row:rowA,ref:r.ref});
    await call({action:'summarize',ref:r.ref,cells:r.rows.joint.flatMap((v,row)=>v.day==='2026-12-14'?[{row,goal:'joint',field:'share'}]:[])});
  }else{
    const {DeepSeekAdapter,resolveAdapterOptions}=await load('dsh-llm-deepseek');
    const {parseCredentialsDocument}=await load('dsh-credentials-local');
    const path=join(process.env.IC_LIVE_DSH,'.credentials.yaml');
    const key=parseCredentialsDocument(readFileSync(path,'utf8'),path).refs.get('DEEPSEEK_API_KEY');
    assert.ok(key,'Missing DSH API key');
    const config=resolveAdapterOptions({});
    assert.equal(config.baseURL,'https://api.deepseek.com/anthropic');
    const adapter=new DeepSeekAdapter({options:()=>config,resolveUserId:()=>id,
      resolveAuth:async()=>({headers:{'x-api-key':key}}),prepareExtensions:async()=>({fields:{}})});
    const {name,description,parameters}=ctx.tools.get('dari_domain');
    const messages=[user],start=performance.now();
    let answer='';
    for(let turn=1;turn<=10;turn++){
      const content=[],before=performance.now();
      let usage;
      try{
        for await(const chunk of adapter.stream({provider:'deepseek',model:'deepseek-flash',reasoningEffort:'off',
          messages,system:'使用唯一的工具查数。先发现能力，按回执规划、检查、提交。末日以实际日期为准。先下钻用户要求的行，再用 summarize 核验末日各集群的占比。最后用中文简洁回答，不要编造。',tools:[{name,description,parameters}],signal:AbortSignal.timeout(90000)})){
          if(chunk.type==='block-end')content.push(chunk.block);
          if(chunk.type==='usage')usage=chunk.usage;
        }
      }catch(error){throw Error('DSH transport '+error.code+' '+(error.cause?.code??''));}
      console.log(JSON.stringify({turn,ms:Math.round(performance.now()-before),usage}));
      messages.push({role:'assistant',source:{kind:'model',model:'deepseek-flash',provider:'deepseek'},content});
      const calls=content.filter(c=>c.type==='tool-call');
      if(!calls.length){answer=content.map(b=>b.text).join('');break}
      for(const c of calls){
        assert.equal(c.name,name);assert.ok(stats.length<16);
        const args=JSON.parse(c.arguments);
        console.log('call',args.action,Object.keys(args),args.goals??args.intent??'');
        const result=await call(args);
        messages.push({role:'tool',toolCallId:c.id,content:[{type:'text',text:JSON.stringify(result)}]});
      }
    }
    console.log('elapsed_ms',Math.round(performance.now()-start),'tools_ms',stats.reduce((v,x)=>v+x.ms,0));
    console.log(answer);
    assert.match(answer,/33\.3|1\s*\/\s*3/);
    assert.match(answer,/未知.{0,20}(计入|纳入|包含|算入|保留).{0,8}分母|分母.{0,18}(含|包括|计入).{0,8}未知/);
    assert.doesNotMatch(answer,/未知.{0,25}(未计入|不计入|不纳入|排除|不算入).{0,10}分母/);
    assert.match(answer,/0%|0\s*\/\s*2/);
  }
  assert.ok(output&&approvals>=3);
  assert.deepEqual([...verified].sort(),['A','B','drill','submit']);
  console.log('DSH native verification passed');
}finally{await connection.close();await ctx.fiber.dispose()}
