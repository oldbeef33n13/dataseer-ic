import scope from '../examples/extensions/cloudops-delivery.json' with {type:'json'};
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,appendFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture,cases,grade,system} from './answer-pairs.mjs';
import {end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';

const live=process.argv[2]==='--live';
const paired=process.argv.includes('--delivery');
const baseline=paired?process.env.IC_G15_ROOT:process.env.IC_G14_ROOT;
const load=path=>import(pathToFileURL(resolve(path)));
const dsh=name=>load(join(process.env.DSH_MODULES,'@deepseek-ai',name,'lib/index.js'));
const {Context}=await dsh('cordis');
const {Session}=await dsh('dsh-session');
const model='deepseek-flash';
const output=process.env.IC_PAIR_LOG;
if(live)assert.ok(output&&!existsSync(output),'Choose a fresh IC_PAIR_LOG file');
const variants=paired?{G15:baseline,G16:process.cwd()}:{G14:baseline,G15:process.cwd()};
const {evaluateDelivery}=await import('./delivery-grade.mjs');
assert.ok(baseline,'Set the baseline checkout for the selected pair');
const runId=randomUUID();
let adapter;
if(live){
  const {DeepSeekAdapter,resolveAdapterOptions}=await dsh('dsh-llm-deepseek');
  const {parseCredentialsDocument}=await dsh('dsh-credentials-local');
  const path=join(process.env.IC_LIVE_DSH,'.credentials.yaml');
  const key=parseCredentialsDocument(readFileSync(path,'utf8'),path).refs.get('DEEPSEEK_API_KEY');
  assert.ok(key);
  const config=resolveAdapterOptions({});
  assert.equal(config.baseURL,'https://api.deepseek.com/anthropic');
  adapter=new DeepSeekAdapter({options:()=>config,resolveUserId:()=>runId,
    resolveAuth:async()=>({headers:{'x-api-key':key}}),prepareExtensions:async()=>({fields:{}})});
}
async function run(version,name){
  const root=variants[version];
  const {createDomainRegistry}=await load(join(root,'vendors/dari/packages/dari-model/src/domain-runtime.ts'));
  const {cloudPublication}=await load(join(root,'scripts/cloudops.mjs'));
  const {installDomainTool}=await load(join(root,'vendors/dari/dist/dsh-plugin-dari/lib/index.mjs'));
  const ctx=new Context(),id=randomUUID(),session=Session.create(id),agent={session,ctx,id};
  const {question,data,cluster}=fixture(name);
  const registry=createDomainRegistry();
  registry.register(cloudPublication(data,end));
  const connection=await registry.connect('demo',['cloudops']);
  const trace=[],usage=[];
  let approvals=0,text='',failure;
  try{
    for(const part of ['session-projection','system-prompt','tools','user-approval','tool-executor-native']){
      const plugin=await dsh('dsh-'+part);
      await ctx.plugin(plugin.default??plugin);
    }
    ctx.on('approval/request',async req=>{
      if(req.agent!==agent||req.toolName!=='dari_domain')return 'rejected';
      approvals++;return 'allowed-once';
    });
    const host=installDomainTool(ctx,s=>s===session?connection:undefined);
    session.append('turn/start',{turn:1});
    const user={role:'user',content:[{type:'text',text:question}],source:{kind:'user',rpcId:randomUUID()}};
    session.append('user/message',user,{surfaceOp:'append'});
    const tool=ctx.tools.get('dari_domain');
    assert.equal(tool.parameters.properties.action.enum.includes('answer'),version!=='G14');
    const messages=[user],start=performance.now();
    const frames=[],timings=[];
    const delivery=version==='G16'?await host.begin(session,f=>{
      timings.push({kind:f.kind,ms:Math.round(performance.now()-start)});
      frames.push(f);
    },undefined,scope):undefined;
    async function call(args){
      const t=performance.now();
      const response=await ctx.tools.execute({agent,signal:AbortSignal.timeout(30000),
        calls:[{type:'tool-call',name:tool.name,id:randomUUID(),arguments:JSON.stringify(args)}]});
      const r=response.results[0].result;
      const result=r.isError?{error:'TOOL_ERROR'}:JSON.parse(r.content[0].text);
      trace.push({args,result,ms:+(performance.now()-t).toFixed(3)});
      return result;
    }
    if(!live){
      let r=await call({action:version==='G14'?'discover':'answer'});
      if(delivery){
        if(name!=='clarify'){
          assert.equal(r.status,'Displayed');
          r=await call(r.next);
        }
        const final=await delivery.finish(JSON.stringify(r.final??{ask:true}));
        const {checks}=evaluateDelivery(name,frames,final,trace,approvals);
        if(process.env.IC_DELIVERY_DEMO)await (await import("./delivery-browser.mjs")).verifyBrowser(frames,name);
        assert.ok(Object.values(checks).every(Boolean),JSON.stringify(checks));
        return;
      }
      if(name==='clarify')return assert.equal(r.code,'INTENT_DECISION');
      if(version==='G14'){
        const p=await call(r.expectedPlan);
        await call({action:'check',ref:p.ref});
        r=await call({action:'submit',ref:p.ref});
      }
      const row=r.table?.find(v=>v[1]===cluster&&v[2]==='2026-12-14')[0]??
        r.rows.joint.findIndex(v=>v.cluster_id===cluster&&v.day==='2026-12-14');
      await call({action:'drill',ref:r.ref,row,goal:'joint'});
      if(r.rows)await call({action:'summarize',ref:r.ref,cells:r.rows.joint.flatMap((v,row)=>v.day==='2026-12-14'?[{row,goal:'joint',field:'share'}]:[])});
      const {drill,evidence}=grade(name,'{}',trace,approvals);
      assert.ok(drill&&evidence);
      return;
    }
    try{
      for(let turn=1;turn<=9;turn++){
        const content=[],before=performance.now();
        let cost;
        for await(const chunk of adapter.stream({provider:'deepseek',model,reasoningEffort:'off',messages,system:delivery?.system??system,
          tools:delivery?.tools()??[{name:tool.name,description:tool.description,parameters:tool.parameters}],signal:AbortSignal.timeout(90000)})){
          if(chunk.type==='block-end')content.push(chunk.block);
          if(chunk.type==='usage')cost=chunk.usage;
        }
        assert.ok(Number.isFinite(cost?.totalTokens));
        usage.push({...cost,ms:Math.round(performance.now()-before)});
        messages.push({role:'assistant',source:{kind:'model',provider:'deepseek',model},content});
        const calls=content.filter(c=>c.type==='tool-call');
        if(!calls.length){text=content.map(c=>c.text).join('');break}
        for(const c of calls){
          assert.equal(c.name,tool.name);assert.ok(trace.length<15);
          const r=await call(JSON.parse(c.arguments));
          messages.push({role:'tool',toolCallId:c.id,content:[{type:'text',text:JSON.stringify(r)}]});
        }
      }
    }catch(e){failure=e.code??'RUN_FAILED'}
    let final;
    if(delivery&&!failure){
      try{final=await delivery.finish(text)}catch{failure='DELIVERY_FAILED'}
    }
    const elapsed=Math.round(performance.now()-start);
    const evaluated=delivery?evaluateDelivery(name,frames,final,trace,approvals):undefined;
    const checks=evaluated?.checks??grade(name,text,trace,approvals);
    let strictJSON=false;
    try{JSON.parse(text);strictJSON=true}catch{}
    const extra=paired?{timings,firstTableMs:name==='clarify'?null:delivery?
      timings.find(f=>f.kind==='table')?.ms??null:checks.rows?elapsed:null,
      detailStatus:final?.detailStatus,fallback:final?.fallback??false}:{};
    const stats={version,name,strictJSON,...extra,elapsed,approvals,turns:usage.length,
      tokens:usage.reduce((s,c)=>s+c.totalTokens,0),checks,passed:!failure&&Object.values(checks).every(Boolean),
      actions:trace.map(t=>t.args.action),drillRows:trace.filter(t=>t.args.action==='drill').map(t=>t.args.row),toolMs:+trace.reduce((s,t)=>s+t.ms,0).toFixed(2),failure};
    console.log(JSON.stringify(stats));
    appendFileSync(output,JSON.stringify({...stats,model,question,usage,text,delivered:evaluated?.text})+'\n',{mode:0o600});
    if(failure==='DELIVERY_FAILED')process.exitCode=1;
    else if(failure)throw Error('DSH request interrupted '+failure);
  }finally{await connection.close();await ctx.fiber.dispose()}
}
const selected=process.env.IC_PAIR_CASE;
if(selected)assert.ok(cases.includes(selected));
for(const [i,name] of cases.entries()){
  if(selected&&selected!==name)continue;
  const order=Object.keys(variants);
  if(i%2)order.reverse();
  for(const version of order)await run(version,name);
}
if(!live)console.log('Paired DSH rehearsal passed');
