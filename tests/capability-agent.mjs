import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {seedSites} from '../vendors/lab-ontology/scripts/tests/site-fixture.mjs';

const tmp = process.env.TMPDIR || join(homedir(),'.cache/tmp');
mkdirSync(tmp,{recursive:true});
const root = mkdtempSync(join(tmp,'ic-agent-'));
const plugin = resolve('vendors/dari/packages/dsh/dsh-plugin-dari');
const lib = join(root,'lib');
const disposers = [], messages = [], tools = new Map(), files = new Map();
let session = {id:'agent',cwd:root,snapshotEvents:()=>[],append(){}};
const agent = {get session(){return session;},inject:m=>messages.push(m)};
const call = (name,args,who=agent)=>tools.get(name).execute(args,{agent:who});
const capability = args=>call('dari_capability',args);
const goal = {action:'plan',goal:'online_rate',tenant_name:'澄川科技有限公司'};
let db, skill, route, archived=false;
let approveDesign=async()=>'rejected';
const realNow=Date.now;
try {
  copyFileSync(process.env.IC_MODEL || 'vendors/lab-ontology/dist/ic-model.wasm',join(root,'ic-model.wasm'));
  const configure=(onlinePolicy,businessPolicies)=>writeFileSync(join(root,'dari.json'),JSON.stringify({domain:'ic',model:'ic-model.wasm',dataFile:'db.sqlite',onlinePolicy,businessPolicies}));
  configure();
  db = new DatabaseSync(join(root,'db.sqlite'));
  seedSites(db);
  db.exec("UPDATE V_TENANT SET TENANT_NAME=CASE REL_TENANT_ID WHEN 'T1' THEN '澄川科技有限公司' ELSE '澄川建设有限公司' END");
  const bundler=join(plugin,'node_modules/tsdown/dist/run.mjs');
  for(const cwd of [join(plugin,'../../dari'),plugin])
    execFileSync(process.execPath,[bundler,'--out-dir',lib,'--no-clean'],{cwd,stdio:'inherit'});
  const {apply}=await import(pathToFileURL(join(lib,'index.mjs')));
  const contracts=process.argv[2]==='--contracts'?await (await import('./intent-contracts.mjs')).prepare(root):undefined;
  apply({
    get(key){
      if(key==='approval')return {request:input=>approveDesign(input)};
      if(key==='sessions')return {get:id=>id===session.id?session:undefined};
      if(key==='workspaceRegistry')return {archivedSessionIds:archived?[session.id]:[]};
      if(key==='connection')return {fetch:{register(value){route=value;}}};
      if(key==='skills')return {register(value){skill=value;}};
      if(key==='attachments')return {
      async saveFile({name,data}){files.set(name,data.toString());return {name,attachmentId:name,bytes:data.length};},
      fileHostPath:({name})=>join(root,name),
    };},
    logger:{info(){}},tools:{register(t){tools.set(t.name,t);}},
    effect(fn){const d=fn();if(typeof d==='function')disposers.push(d);},on(){return ()=>{};},
  },contracts?.config??{});
  assert.equal(skill.name,'dari-work');
  assert.match(skill.content,/dari_capability[\s\S]+plan_ref/);
  const interaction=()=>JSON.parse([...files].filter(([name])=>name.endsWith('-interaction.json')).at(-1)[1]);
  const request=(payload,actionId,extra={})=>route.fetch(new Request('http://localhost'+route.path,{
    method:'POST',headers:{'content-type':'application/json','x-dari-action':'drill'},
    body:JSON.stringify({action:'profile',version:1,sessionId:session.id,deliveryId:payload.deliveryId,
      chartId:payload.table.id,actionId,...extra})
  }));
  const click=async(payload,actionId)=>{
    const response=await request(payload,actionId);
    assert.equal(response.status,200);
    return response.json();
  };
  const cell=(payload,column,row)=>payload.table.entities.find(e=>e.column===column).ids[row];
  const native=(contracts||process.argv[2]==='--stability'||process.argv[2]==='--integrity')&&process.env.DSH_MODULES;
  if(native){
    const {Session}=await import(pathToFileURL(join(native,'@deepseek-ai/dsh-session/lib/index.js')));
    const log=Session.create('agent');
    log.append('turn/start',{turn:1});
    session={...session,get seq(){return log.seq;},eventAt:i=>log.eventAt(i),
      snapshotEvents:()=>log.snapshotEvents(),append:(...args)=>log.append(...args)};
  }
  const events=[];
  const user=(text,kind='user')=>{
    events.push({type:'user/message',data:{source:{kind,rpcId:String(events.length)},content:[{type:'text',text}]}});
    if(native)return session.append('user/message',events.at(-1).data,{surfaceOp:'append'});
    Object.assign(session,{seq:events.length,eventAt:i=>events[i],snapshotEvents:()=>events});
  };
  if(process.argv[2]==='--stability'){
    await (await import('./stability/ic.mjs')).checkIC({user,call,interaction,click,cell,messages});
  }else if(contracts){
    await contracts.run({user,call,interaction,click,cell,messages});
  }else if(process.argv[2]==='--integrity'){
    const {runIntegrity}=await import('./intent-integrity.mjs');
    await runIntegrity({root,user,call,interaction,click,cell,messages});
  }else if(process.argv[2]==='--live'){
    const {runLive}=await import('./capability-live.mjs');
    const started=realNow();
    Date.now=()=>Date.parse('2026-12-15T05:00:00.000Z')+(realNow()-started);
    await runLive({user,tools,call,db,files,interaction,click,cell,configure,
      switchSession:id=>{session={...session,id};},
      onApproval:handler=>{approveDesign=handler;}});
  }else if(process.env.IC_AGENT_INTERACTIVE==='1'){
    const {createInterface}=await import('node:readline');
    const input=createInterface({input:process.stdin,terminal:false});
    console.log(tools.get('dari_capability').description);
    for await(const line of input){
      if(line.trim()==='exit'){
        input.close();
        process.stdin.destroy();
        break;
      }
      try {
        const [name,args]=JSON.parse(line);
        console.log(tools.get(name).output.render(args,await call(name,args)).map(b=>b.text).join('\n'));
      } catch(error){console.error(error.message);}
    }
  } else {
    Date.now=()=>Date.parse('2026-12-15T05:00:00.000Z');
    const discovery=await capability({action:'discover'});
    const focus=(purpose,terms,subject='网络设备')=>capability({action:'discover',focus:{purpose,subject,terms}});
    const size=v=>Buffer.byteLength(JSON.stringify(v));
    const scoreFocus=await focus('score',['在线','告警','CPU']);
    assert.equal(scoreFocus.status,'Proven',JSON.stringify(scoreFocus));
    assert.deepEqual(scoreFocus.factors.map(f=>f.target),['online_rate','alarm_rate','metric/cpu_mean']);
    assert.match(scoreFocus.recommendation.limitation,/当前/);
    const memoryFocus=await focus('observation',['内存']);
    assert.deepEqual(memoryFocus.observations,discovery.observations.filter(m=>m.goal==='memory_mean'));
    for(const compact of [scoreFocus,memoryFocus])assert.ok(size(compact)<size(discovery)/2);
    assert.equal((await focus('observation',['CPU','电池'])).status,'Ambiguous');
    assert.equal((await focus('observation',['温度'],'网络设备')).code,'NO_MATCH');
    assert.equal((await focus('inventory',['端口'])).count,1);
    assert.equal((await focus('status',['在线'])).count,1);
    assert.equal((await capability({...goal,focus:{purpose:'policy'}})).code,'INVALID_INPUT');
    console.log('P17 discovery bytes: full',size(discovery),'score',size(scoreFocus),'memory',size(memoryFocus));
    assert.equal(discovery.observations.length,15);
    assert.deepEqual(discovery.observations.find(m=>m.goal==='cpu_mean').reductions,['mean','max','above_mean_share']);
    assert.deepEqual(discovery.choices.find(c=>c.population==='all').pair,['online_rate','alarm_rate']);
    assert.equal(new Set(discovery.observations.map(o=>o.goal)).size,15);
    for(const old of ['cpu_mean','memory_mean','port_in_mean','port_out_mean'])
      assert.ok(discovery.observations.some(o=>o.goal===old));
    assert.ok(discovery.observations.some(o=>o.subject==='网络插槽'&&o.unit==='°C'));
    assert.ok(discovery.observations.some(o=>o.unit==='packets/s'));
    assert.ok(discovery.observations.every(o=>o.weights.join(',')==='sample,subject'));
    assert.equal(discovery.status,'Proven');
    assert.deepEqual(discovery.choices.find(c=>c.population==='port').targets,['count']);
    assert.ok(discovery.choices.find(c=>c.population==='all').targets.includes('online_rate'));
    // 对发现的每种组合独立走一遍租户解析、证明和编译，避免向模型发布无法规划的选项。
    for(const {population,targets} of discovery.choices){
      for(const target of targets){
        const candidate=await capability({...goal,population,goal:target});
        assert.equal(candidate.status,'Proven',population+'/'+target);
        const contract=candidate.evidence.capability;
        assert.equal(contract.version,1);
        assert.equal(contract.kind,'members');
        assert.equal(contract.search.reason,'only');
        assert.equal(contract.search.candidates,1);
        if(target.endsWith('_rate'))assert.deepEqual(contract.search.reused,['distinct']);
        assert.equal(contract.time,'current');
        assert.equal(contract.value,target.endsWith('_rate')?'share':'count');
        assert.equal(contract.sessionDrill,population!=='port');
        assert.equal(contract.drill,population==='port'?'unavailable':'candidate');
        assert.deepEqual(contract.keys,['site']);
        assert.deepEqual(contract.lostKeys,candidate.evidence.identity);
        assert.equal(candidate.evidence.drillCandidates.length,population==='port'?0:target.endsWith('_rate')?3:1,population+'/'+target);
        assert.equal('denominator' in candidate.evidence,target.endsWith('_rate'));
        assert.equal('online' in candidate.evidence,target.startsWith('online'));
        assert.match((await call('dari_check',{plan_ref:candidate.plan_ref})).text,/Succeed/);
      }
    }
    for(const [patch,code] of [
      [{sql:'SELECT 1'},'INVALID_INPUT'],[{tenant:'T1'},'INVALID_INPUT'],
      [{time:'historical'},'HISTORICAL'],[{population:'port'},'INVALID_POPULATION'],
      [{denominator:'other'},'INVALID_OPTION'],[{goal:'count',online:'normal'},'INCOMPATIBLE_POLICY'],
      [{tenant_name:''},'TENANT_REQUIRED'],[{tenant_name:'公司'},'INVALID_TENANT'],
      [{tenant_name:'澄川'},'TENANT_AMBIGUOUS'],
      [{goal:'alarm_rate',denominator:'registered'},'INCOMPATIBLE_POLICY'],
      [{goal:'cpu_mean'},'WEIGHT_REQUIRED'],[{goal:'port_out_mean',weight:'sample'},'WINDOW_REQUIRED'],
      [{goal:'cpu_mean',reduction:'above_mean_share'},'THRESHOLD_REQUIRED'],
      [{goal:'cpu_mean',reduction:'above_mean_share',threshold:101},'THRESHOLD_REQUIRED'],
      [{goal:'cpu_mean',reduction:'max',weight:'sample'},'INCOMPATIBLE_POLICY'],
      [{also:'alarm_rate',denominator:'registered'},'INCOMPATIBLE_POLICY'],
      [{goal:'interface_kpi__if_in_errors_mean'},'UNKNOWN_GOAL'],
      [{goal:'invented_mean'},'UNKNOWN_GOAL'],[{goal:'site;select'},'INVALID_OPTION'],
    ]){
      const failure=await capability({...goal,...patch});
      assert.equal(failure.code,code);
      assert.ok(failure.instruction&&!failure.plan_ref);
      assert.doesNotMatch(JSON.stringify(failure),/T1|T2/);
    }
    const previous=await capability({...goal,online:'normal',denominator:'registered'});
    assert.deepEqual(previous.evidence.online,['Normal']);
    assert.deepEqual(previous.evidence.denominator,['Normal','Alarm','Offline']);
    assert.equal(previous.evidence.capability.denominator,'eligible');
    const plan=await capability(goal);
    assert.equal(plan.status,'Proven');
    assert.deepEqual(plan.evidence.identity,['resource_kind','device_id']);
    assert.deepEqual(plan.evidence.online,['Normal','Alarm']);
    assert.equal(plan.evidence.denominator,'all');
    assert.equal(plan.evidence.capability.denominator,'all');
    assert.deepEqual(plan.evidence.checked,['site']);
    assert.deepEqual(plan.evidence.absent,['collaboration_device']);
    assert.doesNotMatch(JSON.stringify(plan),/T1|T2|query_remote|SELECT/);
    const ref={plan_ref:plan.plan_ref};
    await assert.rejects(call('dari_check',{plan_ref:previous.plan_ref}),/STALE_PLAN/);
    await assert.rejects(call('dari_check',ref,{session:{...session,id:'other'}}),/STALE_PLAN/);
    await assert.rejects(call('dari_check',{...ref,src_path:'a.dari'}),/exactly one/);
    await assert.rejects(call('dari_submit',ref),/CHECK_REQUIRED/);
    assert.match((await call('dari_check',ref)).text,/Option\(Ratio\)/);
    assert.equal(files.size,0);
    const receipt=await call('dari_submit',ref);
    assert.match(receipt.text,/85\.71%/);
    const answer=[...files].find(([name])=>name.endsWith('-answer.md'))[1];
    assert.ok(answer.includes('| A | 同名 | 6 | 7 | 85.71% |'));
    assert.ok(answer.includes('| B | 同名 | 1 | 5 | 20% |'));
    assert.ok(answer.includes('| C | 空站 | 0 | 0 |  |'));
    assert.doesNotMatch(answer,/跨租户|conflicts/);
    await assert.rejects(call('dari_submit',ref),/STALE_PLAN/);
    assert.equal(messages.length,1);
    const delivered=interaction();
    assert.equal(delivered.manifest.blocks[0].actions.filter(a=>a.kind==='drill_down').length,3);
    assert.doesNotMatch(JSON.stringify(delivered),/query_remote|ic::TenantById|unified_status/);
    const devices=await click(delivered,cell(delivered,4,0));
    assert.equal(devices.fields.length,7);
    assert.equal(new Set(devices.fields.filter(f=>f.value.startsWith('1 ·')).map(f=>f.label)).size,4);
    assert.ok(devices.fields.some(f=>f.value.startsWith('fc-1 ·')&&f.label.includes('存储')));
    assert.deepEqual((await click(delivered,cell(delivered,3,0))).fields,devices.fields);
    const online=(await click(delivered,cell(delivered,2,0))).fields;
    assert.equal(online.length,6);
    assert.deepEqual(online,devices.fields.filter(f=>f.value.endsWith(' · 计入在线')));
    assert.equal((await click(delivered,cell(delivered,4,1))).fields.length,5);
    assert.deepEqual((await click(delivered,cell(delivered,2,1))).fields,[{label:'网络设备',value:'2 · 计入在线'}]);
    for(const col of [2,3,4])assert.equal(cell(delivered,col,2),null);
    for(const extra of [{site:'B'},{sessionId:'other'},{deliveryId:'other'},{chartId:'table_2'},{actionId:'invalid'}])
      assert.ok((await request(delivered,cell(delivered,4,0),extra)).status>=400);
    if(process.env.IC_AGENT_BROWSER==='1'){
      const {verifyClicks}=await import('./capability-browser.mjs');
      await verifyClicks(delivered,id=>click(delivered,id));
    }
    const expired=await capability(goal);
    const now=Date.now;
    try {
      Date.now=()=>now()+601000;
      await assert.rejects(call('dari_check',{plan_ref:expired.plan_ref}),/STALE_PLAN/);
    } finally {Date.now=now;}
    const checked=async(overrides={})=>{
      const candidate=await capability({...goal,...overrides});
      assert.equal(candidate.status,'Proven',JSON.stringify(candidate));
      if(overrides.weight){
        const proof=candidate.evidence.capability;
        assert.equal(proof.kind,'samples');
        assert.equal(proof.weight,overrides.weight);
        assert.ok(proof.lostKeys.includes(candidate.evidence.identity[0]));
        assert.equal(proof.traceable,true);
        assert.equal(proof.time,'window');
      }
      const {plan_ref}=candidate;
      await call('dari_check',{plan_ref});
      return {plan_ref};
    };
    await call('dari_submit',await checked({population:'network',online:'normal',denominator:'registered'}));
    const changed=interaction();
    assert.equal((await click(changed,cell(changed,4,1))).fields.length,2);
    assert.equal(cell(changed,2,1),null);
    assert.equal((await click(changed,cell(changed,2,0))).fields.length,1);
    // Change only X. Keep the exact Wasm, database, session and tool instance.
    const oldPolicy=await checked();
    const strictPolicy={id:'strict',version:1,online:['Normal'],denominator:'known',exclude:['Alarm','Unregistered']};
    configure(strictPolicy);
    await assert.rejects(call('dari_submit',oldPolicy),/STALE_PLAN/);
    assert.equal((await request(changed,cell(changed,4,1))).status,409);
    const strictDirectory=await capability({action:'discover'});
    assert.deepEqual(strictDirectory.onlinePolicy,{...strictPolicy,eligible:['Normal','Offline']});
    assert.equal(strictDirectory.choices.some(c=>c.pair),false);
    for(const arg of [{also:'alarm_rate'},{online:'normal_alarm'},{denominator:'registered'},{denominator:'all'}])
      assert.equal((await capability({...goal,...arg})).code,'INCOMPATIBLE_POLICY');
    assert.equal((await capability({...goal,onlinePolicy:strictPolicy})).code,'INVALID_INPUT');
    const strictIntent={subject:'六域设备',groupBy:['site'],result:'share',statuses:['online'],drill:['numerator','denominator']};
    const planOnline=intent=>capability({action:'plan',tenant_name:goal.tenant_name,intent});
    assert.equal((await planOnline({...strictIntent,statuses:['online','alarm']})).code,'INCOMPATIBLE_POLICY');
    assert.equal((await planOnline({...strictIntent,denominator:'all'})).code,'INCOMPATIBLE_POLICY');
    const strictPlan=await planOnline(strictIntent);
    assert.deepEqual(strictPlan.evidence.onlinePolicy,strictDirectory.onlinePolicy);
    assert.deepEqual(strictPlan.evidence.denominator,['Normal','Offline']);
    const strictRef={plan_ref:strictPlan.plan_ref};
    await call('dari_check',strictRef);
    await call('dari_submit',strictRef);
    const strictTable=interaction();
    assert.match([...files].filter(([name])=>name.endsWith('-answer.md')).at(-1)[1],/strict v1/);
    assert.deepEqual(strictTable.table.typedRows.map(row=>row.slice(2,4)),[[5,6],[0,2],[0,0]]);
    assert.ok(Math.abs(strictTable.table.typedRows[0][4]-500/6)<1e-9);
    assert.equal(strictTable.table.typedRows[1][4],0);
    assert.equal(strictTable.table.typedRows[2][4],null);
    const strictMembers=(await click(strictTable,cell(strictTable,4,0))).fields;
    assert.equal(strictMembers.length,6);
    assert.deepEqual((await click(strictTable,cell(strictTable,2,0))).fields,strictMembers.filter(f=>f.value.endsWith(' · 计入在线')));
    assert.equal((await click(strictTable,cell(strictTable,4,1))).fields.length,2);
    assert.deepEqual((await capability({...goal,goal:'online_count',online:'normal'})).evidence.online,['Normal']);
    assert.equal((await capability({...goal,goal:'alarm_rate'})).evidence.denominator,'all');
    const versionOne=await checked();
    configure({...strictPolicy,version:2});
    await assert.rejects(call('dari_submit',versionOne),/STALE_PLAN/);
    assert.equal((await request(strictTable,cell(strictTable,4,0))).status,409);
    configure({...strictPolicy,exclude:['Normal']});
    const invalidDirectory=await capability({action:'discover'});
    assert.ok(invalidDirectory.policyError);
    assert.ok(invalidDirectory.choices.every(c=>!c.targets.some(t=>t.startsWith('online'))));
    assert.equal((await capability(goal)).code,'INVALID_ONLINE_POLICY');
    assert.equal((await planOnline(strictIntent)).code,'INVALID_ONLINE_POLICY');
    assert.equal((await capability({...goal,goal:'alarm_rate'})).status,'Proven');
    configure({id:'full',version:1,online:['Normal'],denominator:'all'});
    const fullDirectory=await capability({action:'discover'});
    assert.deepEqual(fullDirectory.choices.find(c=>c.population==='all').pair,['online_rate','alarm_rate']);
    await call('dari_submit',await checked({also:'alarm_rate',online:'normal',denominator:'all'}));
    const fullPair=interaction();
    assert.deepEqual(fullPair.table.typedRows.map(r=>[r[2],r[3],r[5]]),[[5,7,1],[0,5,1],[0,0,0]]);
    assert.equal((await click(fullPair,cell(fullPair,4,1))).fields.length,5);
    assert.equal((await click(fullPair,cell(fullPair,5,1))).fields.length,1);
    configure();
    console.log('P12 passed: workspace-only switch, online 5/6 and 0/2, null, drill, conflicts, stale and invalid policy.');
    const oldModel=await checked();
    const wasm=join(root,'ic-model.wasm');
    writeFileSync(wasm,'invalid wasm');
    assert.equal((await capability({action:'discover'})).status,'Blocked');
    copyFileSync(process.env.IC_MODEL || 'vendors/lab-ontology/dist/ic-model.wasm',wasm);
    // 追加一个合法的空自定义节，改变模型指纹，保留相同的公开能力。
    writeFileSync(wasm,Buffer.from([0,2,1,120]),{flag:'a'});
    await assert.rejects(call('dari_submit',oldModel),/STALE_PLAN/);
    assert.equal((await request(delivered,cell(delivered,4,0))).status,409);
    assert.equal((await capability({action:'discover'})).status,'Proven');
    const stale=await checked();
    db.exec("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<120) INSERT INTO V_SITE SELECT 'Z'||i,'empty','T1' FROM n");
    await assert.rejects(call('dari_submit',stale),/STALE_PLAN/);
    const large=await call('dari_submit',await checked());
    assert.match(large.text,/123 行/);
    const all=JSON.parse([...files].find(([name])=>name.endsWith('-sites.json'))[1]);
    assert.equal(new Set(all.map(r=>r.site)).size,123);
    assert.equal(all[0].rate,6/7);
    assert.equal(all.at(-1).rate,null);
    assert.ok(!('conflicts' in all[0]));
    db.exec("INSERT INTO EntNetworkElementView(id,tenantId,unifiedStatus,projectId) VALUES ('99','T1','0','Z99'),('99','T1','1','Z99')");
    await assert.rejects(call('dari_submit',await checked()),/冲突/);
    assert.equal(messages.length,5);
    db.exec("DELETE FROM EntNetworkElementView WHERE projectId='Z99'; WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<115) INSERT INTO EntNetworkElementView(id,tenantId,unifiedStatus,projectId) SELECT 'n'||i,'T1','0','C' FROM n");
    await call('dari_submit',await checked());
    const paged=interaction();
    const ids=[];
    let next=cell(paged,4,2);
    for(let i=0;next&&i<6;i++){
      const page=await click(paged,next);
      ids.push(...page.fields.map(f=>f.value));
      next=page.links?.find(link=>link.label==='下一页')?.profileId;
    }
    assert.equal(ids.length,115);
    assert.equal(new Set(ids).size,115);
    db.exec("UPDATE EntNetworkElementView SET unifiedStatus='1' WHERE id='n1'");
    assert.equal((await request(paged,cell(paged,4,2))).status,409);
    archived=true;
    const staticOnly=await call('dari_submit',await checked());
    assert.match(staticOnly.text,/无法打开贡献设备/);
    assert.ok(!interaction().table.entities?.some(e=>e.type==='device-contributors'));
    archived=false;
    const alarm=await call('dari_submit',await checked({goal:'alarm_rate'}));
    assert.match(alarm.text,/14\.29%/);
    assert.match(alarm.text,/20%/);
    const alarms=interaction();
    assert.equal((await click(alarms,cell(alarms,4,0))).fields.length,7);
    assert.deepEqual((await click(alarms,cell(alarms,2,0))).fields,[{label:'网络设备',value:'2 · 计入告警'}]);
    db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,projectId TEXT,cpuUsage REAL,memUsage REAL);
      INSERT INTO NetworkDeviceKPI VALUES
      ('x','T1','2026-12-07T16:00:00.000Z','A',10,30),
      ('x','T1','2026-12-07T17:00:00.000Z','A',20,30),
      ('x','T1','2026-12-07T18:00:00.000Z','A',30,30),
      ('y','T1','2026-12-07T19:00:00.000Z','A',80,30),
      ('z','T1','2026-12-07T19:00:00.000Z','A',NULL,NULL),
      ('x','T1','2026-12-08T16:00:00.000Z','A',0,0),
      ('y','T1','2026-12-07T20:00:00.000Z','B',NULL,NULL),
      ('x','T2','2026-12-07T16:00:00.000Z','A',100,100),
      ('x','T1','2026-12-14T16:00:00.000Z','A',100,100);
      CREATE TABLE NetworkDeviceInterfaceKPI AS SELECT resId,tenantId,ts,projectId,
        cpuUsage AS ifInBandRate, memUsage AS ifOutBandRate,
        cpuUsage AS ifInPktSpeed,cpuUsage AS ifOutPktSpeed,cpuUsage AS ifHCInOctetsSpeed,cpuUsage AS ifHCOutOctetsSpeed,
        cpuUsage AS ifHCInMulticastPktsSpeed,cpuUsage AS ifHCOutMulticastPktsSpeed,
        cpuUsage AS ifHCInBroadtPktSpeed,cpuUsage AS ifHCOutBroadPktSpeed FROM NetworkDeviceKPI;
      CREATE TABLE NetworkDeviceBoardKPI AS SELECT *,cpuUsage AS hwEntityTemperature FROM NetworkDeviceKPI;`);
    for(const metric of discovery.observations){
      for(const weight of metric.weights){
        const result=await call('dari_submit',await checked({goal:metric.goal,days:7,weight,zone:'Asia/Shanghai'}));
        const payload=interaction();
        const expected=['memory_mean','port_out_mean'].includes(metric.goal)||metric.goal.endsWith('__raw_mem_usage_mean')?
          30:weight==='sample'?35:50;
        assert.deepEqual(payload.table.typedRows,[
          ['A','2026-12-08',expected,weight==='sample'?4:2],
          ['B','2026-12-08',null,0],['A','2026-12-09',0,1],
        ]);
        assert.match(result.text,/查看贡献/);
        assert.equal(cell(payload,2,1),null);
        assert.equal((await click(payload,cell(payload,2,2))).fields.length,1);
        const page=await click(payload,cell(payload,2,0));
        assert.equal(page.fields.length,2);
        assert.equal(page.fields[0].label,metric.subject);
        assert.ok(page.fields[0].value.includes(metric.unit+' · '));
        if(metric.unit!=='%')assert.ok(payload.table.headers[2].includes(metric.unit));
        assert.match(page.fields[0].value,/^x .*3 个有效采样/);
        assert.match(page.fields[1].value,/^y .*1 个有效采样/);
        if(process.env.IC_AGENT_BROWSER==='1'&&(metric.goal==='port_in_mean'||metric.unit==='°C')&&weight==='sample'){
          const {verifyClicks}=await import('./capability-browser.mjs');
          await verifyClicks(payload,id=>click(payload,id),metric.unit==='°C'?'temperature':'port');
        }
      }
    }
    console.log('P6 passed: 15 published observations, 30 weight combinations, units, identities, empty and zero samples.');
    let extra=0;
    for(const metric of discovery.observations){
      const constant=['memory_mean','port_out_mean'].includes(metric.goal)||metric.goal.endsWith('__raw_mem_usage_mean');
      for(const reduction of metric.reductions.filter(r=>r!=='mean')){
        const peak=reduction==='max';
        await call('dari_submit',await checked({goal:metric.goal,days:7,zone:'Asia/Shanghai',reduction,...(!peak&&{threshold:25})}));
        const delivered=interaction();
        assert.deepEqual(delivered.table.typedRows[0],peak?['A','2026-12-08',constant?30:80,4]:
          ['A','2026-12-08',constant?100:50,2,constant?2:1],metric.goal);
        assert.equal((await click(delivered,cell(delivered,peak?2:4,0))).fields.length,constant?2:1);
        extra++;
      }
    }
    console.log('P7 additional observation combinations passed:',extra);
    await call('dari_submit',await checked({also:'alarm_rate'}));
    const pair=interaction();
    // The delivered table scales ratios to percentage points.
    const [site,name,onlineN,total,onlineRate,alarmCount,alarmRate]=pair.table.typedRows[0];
    assert.deepEqual([site,name,onlineN,total,alarmCount],['A','同名',6,7,1]);
    assert.ok(Math.abs(onlineRate-600/7)<1e-10&&Math.abs(alarmRate-100/7)<1e-10);
    for(const [col,n] of [[2,6],[3,7],[4,7],[5,1],[6,7]]){
      assert.equal((await click(pair,cell(pair,col,0))).fields.length,n);
      assert.equal(cell(pair,col,pair.table.typedRows.findIndex(r=>r[0]==='Z1')),null);
    }
    assert.match((await click(pair,cell(pair,5,0))).fields[0].value,/计入告警/);
    assert.equal((await click(pair,cell(pair,6,0))).fields.filter(f=>f.value.includes(' · 计入告警')).length,1);
    db.exec(`INSERT INTO NetworkDeviceKPI VALUES
      ('p','T1','2026-12-07T20:00:00.000Z','A',100,NULL),
      ('q','T1','2026-12-07T21:00:00.000Z','A',100,NULL),
      ('q','T1','2026-12-07T22:00:00.000Z','A',40,NULL)`);
    const cpu={goal:'cpu_mean',days:7,zone:'Asia/Shanghai'};
    await call('dari_submit',await checked({...cpu,reduction:'max'}));
    const peaks=interaction();
    assert.deepEqual(peaks.table.typedRows,[['A','2026-12-08',100,7],['B','2026-12-08',null,0],['A','2026-12-09',0,1]]);
    assert.deepEqual((await click(peaks,cell(peaks,2,0))).fields.map(f=>f.value[0]),['p','q']);
    await call('dari_submit',await checked({...cpu,reduction:'above_mean_share',threshold:80}));
    const share=interaction();
    assert.deepEqual(share.table.typedRows,[['A','2026-12-08',25,4,1],['B','2026-12-08',null,0,0],['A','2026-12-09',0,1,0]]);
    assert.equal((await click(share,cell(share,2,0))).fields.length,4);
    assert.equal((await click(share,cell(share,4,0))).fields[0].value,'p · 均值 100% · 1 个有效采样 · 超阈值');
    assert.equal(cell(share,4,2),null);
    assert.equal(cell(share,2,1),null);
    if(process.env.IC_AGENT_BROWSER==='1'){
      const {verifyClicks}=await import('./capability-browser.mjs');
      await verifyClicks(share,id=>click(share,id),'threshold');
    }
    console.log('P7 passed: paired status rates, tied maxima and strict mean threshold with valid subjects.');
    const planIntent=(intent,extra={})=>capability({action:'plan',tenant_name:goal.tenant_name,intent,...extra});
    const windowArgs={days:7,zone:'Asia/Shanghai'};
    const requested=['numerator','denominator'];
    const daily={subject:'网络设备',metric:'网络设备整机 CPU 利用率',groupBy:['site','day']};
    const condition={statistic:'mean',operator:'>',value:80,unit:'%'};
    const threshold={...daily,result:'share',condition,denominator:'valid_subjects',drill:requested};
    const both={subject:'六域设备',groupBy:['site'],result:'share',statuses:['alarm','online'],drill:requested};
    for(const [intent,code,args=windowArgs] of [
      [{...threshold,metric:'单板CPU利用率'},'UNKNOWN_METRIC'],
      [{...threshold,denominator:'all'},'INCOMPATIBLE_POLICY'],
      [{...daily,result:'share',condition},'DENOMINATOR_REQUIRED'],
      [{...threshold,condition:{...condition,operator:'>='}},'UNSUPPORTED_CONDITION'],
      [{...threshold,condition:{...condition,unit:'°C'}},'UNIT_MISMATCH'],
      [{...threshold,condition:{...condition,sql:'select 1'}},'UNSUPPORTED_CONDITION'],
      [{...threshold,groupBy:['site','site']},'INVALID_GRAIN'],
      [{...threshold,steps:[]},'INVALID_INTENT'],
      [{...daily,result:'mean'},'WEIGHT_REQUIRED'],
      [threshold,'MIXED_INTENT',{goal:'cpu_mean'}],
      [both,'HISTORICAL'],
      [{...both,denominator:'registered'},'INCOMPATIBLE_POLICY',{}],
      [{subject:'网络端口',groupBy:['site'],result:'count',drill:['contributors']},'DRILL_UNAVAILABLE',{}],
    ]){
      const rejected=await planIntent(intent,args);
      assert.equal(rejected.code,code,JSON.stringify(rejected));
      assert.ok(!rejected.plan_ref);
    }
    const deliverIntent=async(intent,args={})=>{
      const candidate=await planIntent(intent,args);
      assert.equal(candidate.status,'Proven',JSON.stringify(candidate));
      assert.deepEqual(candidate.evidence.intent,intent);
      const ref={plan_ref:candidate.plan_ref};
      await call('dari_check',ref);
      await call('dari_submit',ref);
      return {payload:interaction(),evidence:candidate.evidence};
    };
    {
      const healthy={id:'healthy',title:'设备健康率',version:1,subject:'六域设备',condition:{in:['Normal']},
        result:'share',denominator:'known',exclude:['Unregistered']};
      const offline={id:'offline',title:'离线设备数',version:1,subject:'网络设备',condition:{in:['Offline']},result:'count'};
      const hot={id:'hot',title:'高负载设备占比',version:1,subject:daily.subject,metric:daily.metric,
        condition,result:'share',denominator:'valid_subjects'};
      const low={...hot,id:'lowPeak',title:'低峰设备数',condition:{...condition,statistic:'max',operator:'<',value:80},result:'count',denominator:undefined};
      const reference=({id,version,subject,result,metric})=>({policy:{id,version},subject,result,
        groupBy:metric?['site','day']:['site'],drill:result==='count'?['contributors']:requested});
      const rules=[healthy,offline,hot];
      configure(strictPolicy,rules);
      const catalog=await capability({action:'discover'});
      assert.deepEqual(catalog.policyDiagnostics,[]);
      assert.deepEqual(catalog.businessPolicies.map(p=>p.id),rules.map(p=>p.id));
      assert.deepEqual(catalog.onlinePolicy,strictDirectory.onlinePolicy);
      assert.equal((await planIntent(reference(low),windowArgs)).code,'UNKNOWN_POLICY');
      for(const [patch,code] of [[{condition},'POLICY_OVERRIDE'],[{denominator:'all'},'POLICY_OVERRIDE'],
        [{groupBy:['site','day']},'INCOMPATIBLE_POLICY'],[{subject:'服务器'},'INCOMPATIBLE_POLICY'],
        [{policy:{id:'healthy',version:2}},'STALE_POLICY']])
        assert.equal((await planIntent({...reference(healthy),...patch})).code,code);
      const health=await deliverIntent(reference(healthy));
      assert.equal(health.evidence.businessPolicy.id,'healthy');
      assert.ok(!('online' in health.evidence));
      assert.deepEqual(health.payload.table.typedRows.slice(0,2).map(r=>r.slice(2,4)),[[5,7],[0,3]]);
      assert.equal(health.payload.table.typedRows.find(r=>r[0]==='Z1')[4],null);
      const healthPanel=await click(health.payload,cell(health.payload,4,0));
      assert.equal(healthPanel.fields.length,7);
      assert.match(healthPanel.note,/设备健康率/);
      assert.equal((await click(health.payload,cell(health.payload,2,0))).fields.length,5);
      assert.equal((await click(health.payload,cell(health.payload,4,1))).fields.length,3);
      const down=await deliverIntent(reference(offline));
      assert.equal(down.payload.table.typedRows[0][2],1);
      assert.equal((await click(down.payload,cell(down.payload,2,0))).fields[0].value,'3 · 符合条件');
      assert.equal((await planIntent(reference(hot))).code,'WINDOW_REQUIRED');
      const high=await deliverIntent(reference(hot),windowArgs);
      assert.deepEqual(high.payload.table.typedRows,share.table.typedRows);
      assert.equal((await click(high.payload,cell(high.payload,2,0))).fields.length,4);
      assert.match((await click(high.payload,cell(high.payload,4,0))).fields[0].value,/^p ·/);
      if(process.env.IC_AGENT_BROWSER==='1'){
        const {verifyClicks}=await import('./capability-browser.mjs');
        await verifyClicks(high.payload,id=>click(high.payload,id),'threshold');
      }
      const old=await planIntent(reference(hot),windowArgs);
      configure(strictPolicy,[healthy,offline,{...hot,version:2},low,
        {...hot,id:'bad',title:'错单位',condition:{...condition,unit:'°C'}}]);
      await assert.rejects(call('dari_check',{plan_ref:old.plan_ref}),/STALE_PLAN/);
      assert.equal((await request(high.payload,cell(high.payload,2,0))).status,409);
      assert.equal((await planIntent(reference(hot),windowArgs)).code,'STALE_POLICY');
      const more=await capability({action:'discover'});
      assert.equal(more.businessPolicies.length,4);
      assert.match(more.policyDiagnostics[0].reason,/UNIT_MISMATCH/);
      const extra=await deliverIntent(reference(low),windowArgs);
      assert.equal(extra.payload.table.typedRows[0][2],1);
      assert.match((await click(extra.payload,cell(extra.payload,2,0))).fields[0].value,/^x · 峰值 30%/);
      configure();
      console.log('P13 passed: named state and daily policies, X-only addition, version guards, drill and invalid sibling.');
      const active={id:'active',version:1,title:'当前网络设备在线率',subject:'网络设备',result:'share',condition:{in:['Normal','Alarm']},denominator:'all'};
      const alert={...active,id:'alert',title:'当前网络设备告警率',condition:{in:['Alarm']}};
      const term=(p,weight,complement=false)=>({id:p.id,version:p.version,weight,complement});
      const score={id:'health',title:'设备健康度',version:1,subject:'网络设备',result:'score',
        time:'current_by_day',denominator:'independent',terms:[term(active,40),{...term(alert,30,true),label:'当前无告警率'},{...term(hot,30,true),label:'CPU 达标率'}]};
      const nowScore={...score,id:'nowScore',title:'台账评分',time:'same',denominator:'same',terms:[term(active,50),term(alert,50,true)]};
      const nested={...score,id:'nested',title:'嵌套评分',terms:[term(nowScore,70),term(hot,30,true)]};
      const scoreIntent=p=>({policy:{id:p.id,version:p.version},subject:p.subject,groupBy:p.time==='same'?['site']:['site','day'],result:'score',drill:['contributors']});
      configure(undefined,[score,nested,nowScore,active,alert,hot]);
      const scores=await capability({action:'discover'});
      assert.deepEqual(scores.policyDiagnostics,[],JSON.stringify(scores.policyDiagnostics));
      assert.equal((await planIntent(scoreIntent(score))).code,'WINDOW_REQUIRED');
      const report=await deliverIntent(scoreIntent(score),windowArgs);
      assert.equal(report.evidence.resultUnit,'points');
      assert.equal(report.evidence.capability.kind,'score');
      assert.deepEqual(report.evidence.capability.search.targets,['health@1']);
      assert.equal(report.evidence.capability.search.steps,4);
      assert.equal(report.evidence.capability.time,'mixed');
      assert.equal(report.evidence.capability.denominator,'independent');
      assert.ok(report.evidence.capability.pending.includes('membership'));
      assert.equal(report.evidence.dependencies.length,3);
      const table=report.payload;
      const first=table.table.typedRows[0];
      assert.deepEqual(first.slice(0,2),['A','2026-12-08']);
      assert.ok(Math.abs(first[2]-(70*2/3+22.5))<1e-9,JSON.stringify(first));
      assert.equal(first[5],75);
      assert.equal(table.table.typedRows[2][2],null);
      assert.equal(table.table.typedRows[2][5],null);
      assert.equal(table.table.typedRows[2][3],first[3]);
      assert.match([...files].filter(([name])=>name.endsWith('-answer.md')).at(-1)[1],/混合时间口径/);
      const breakdown=await click(table,cell(table,2,0));
      assert.equal(breakdown.fields.length,3);
      assert.match(breakdown.fields[2].value,/3\/4/);
      const cpuDetail=await click(table,breakdown.links[2].profileId);
      assert.equal(cpuDetail.fields.length,4);
      assert.deepEqual(cpuDetail.fields.filter(f=>f.value.endsWith(' · 计入')).map(f=>f.label).sort(),['q','x','y']);
      assert.match(cpuDetail.fields.find(f=>f.label==='y').value,/80%/);
      assert.equal((await click(table,cell(table,4,0))).fields.length,3);
      if(process.env.IC_AGENT_BROWSER==='1'){
        const {verifyClicks}=await import('./capability-browser.mjs');
        await verifyClicks(table,id=>click(table,id),'score');
      }
      const currentReport=await deliverIntent(scoreIntent(nowScore));
      assert.ok(Math.abs(currentReport.payload.table.typedRows[0][1]-200/3)<1e-9);
      const second=await deliverIntent(scoreIntent(nested),windowArgs);
      assert.equal(second.evidence.capability.search.steps,5);
      const outer=await click(second.payload,cell(second.payload,2,0));
      const inner=await click(second.payload,outer.links[0].profileId);
      assert.equal((await click(second.payload,inner.links[0].profileId)).fields.length,3);
      const review={...score,id:'review',title:'综合复核',time:'same',terms:[term(score,50),term(nested,50)]};
      configure(undefined,[review,nested,score,nowScore,active,alert,hot]);
      const combined=await deliverIntent({...scoreIntent(review),groupBy:['site','day']},windowArgs);
      assert.deepEqual(combined.evidence.capability.search.reused,[active,alert,hot].map(p=>p.id+'@'+p.version));
      assert.equal(combined.evidence.capability.search.steps,7);
      const combinedRows=combined.payload.table.typedRows;
      assert.equal(combinedRows.length,table.table.typedRows.length);
      for(const [i,row] of combinedRows.entries()){
        const a=table.table.typedRows[i],b=second.payload.table.typedRows[i];
        assert.deepEqual(row.slice(0,2),a.slice(0,2));
        assert.deepEqual(row.slice(0,2),b.slice(0,2));
        if(a[2]===null||b[2]===null)assert.equal(row[2],null);
        else assert.ok(Math.abs(row[2]-(a[2]+b[2])/2)<1e-9);
      }
      assert.equal(combinedRows[2][2],null);
      const parts=await click(combined.payload,cell(combined.payload,2,0));
      assert.equal(parts.links.length,2);
      assert.equal((await click(combined.payload,parts.links[0].profileId)).links.length,3);
      configure();
      assert.equal((await request(table,breakdown.links[2].profileId)).status,409);
      console.log('P14 passed: mixed time, complements, missing days, current and nested scores, recursive profiles.');
      const design={title:'推导健康度',subject:'网络设备'};
      const derive=patch=>capability({action:'derive',design:{...design,...patch}});
      const empty=await derive({});
      assert.equal(empty.code,'DECISIONS_REQUIRED',JSON.stringify(empty));
      assert.ok(empty.choices.some(c=>c.target==='metric/cpu_mean'));
      assert.ok(!empty.proposal_ref);
      const factors=[{target:'online_rate',weight:40,complement:false},
        {target:'alarm_rate',weight:30,complement:true,label:'当前无告警率'},
        {target:'metric/cpu_mean',statistic:'mean',operator:'<=',value:80,unit:'%',weight:30,label:'CPU 达标率'}];
      const decisions={factors,time:'current_by_day',denominator:'independent'};
      const incomplete=await derive({factors});
      assert.deepEqual(incomplete.questions.map(q=>q.field).sort(),['denominator','time']);
      assert.equal((await derive({...decisions,denominator:'same'})).code,'DENOMINATOR_CONFLICT');
      const proposal=await derive(decisions);
      assert.equal(proposal.status,'Proposed',JSON.stringify(proposal));
      assert.equal(proposal.additions.length,4);
      assert.equal(proposal.additions[2].condition.operator,'>');
      assert.equal(proposal.policy.terms[2].complement,true);
      assert.ok(!proposal.plan_ref);
      const accept=p=>({action:'plan',proposal_ref:p.proposal_ref,tenant_name:goal.tenant_name,export_policy:true,...windowArgs});
      assert.equal((await capability({...accept(proposal),intent:proposal.intent})).code,'PROPOSAL_OVERRIDE');
      assert.equal((await call('dari_capability',accept(proposal),{session:{...session,id:'other'}})).code,'STALE_PROPOSAL');
      const before=files.size;
      assert.equal((await capability(accept(proposal))).code,'PROPOSAL_DECLINED');
      assert.equal(files.size,before);
      assert.equal((await capability(accept(proposal))).code,'STALE_PROPOSAL');
      const expiredDesign=await derive(decisions);
      const clock=Date.now;
      try{
        Date.now=()=>clock()+601000;
        assert.equal((await capability(accept(expiredDesign))).code,'STALE_PROPOSAL');
      }finally{Date.now=clock;}
      let confirmation;
      approveDesign=async input=>{confirmation=input;return 'allowed-once';};
      const proposed=await derive(decisions);
      const approved=await capability(accept(proposed));
      assert.equal(approved.status,'Proven',JSON.stringify(approved));
      assert.match(confirmation.reason,/当前台账在各日复用/);
      assert.match(confirmation.reason,/<=80%/);
      const newRef={plan_ref:approved.plan_ref};
      await assert.rejects(call('dari_submit',newRef),/CHECK_REQUIRED/);
      await call('dari_check',newRef);
      await call('dari_submit',newRef);
      const derived=interaction();
      assert.deepEqual(derived.table.typedRows,table.table.typedRows);
      const components=await click(derived,cell(derived,2,0));
      assert.deepEqual((await click(derived,components.links[2].profileId)).fields,cpuDetail.fields);
      assert.equal((await capability({action:'discover'})).businessPolicies.length,0);
      const saved=JSON.parse(files.get(approved.exported.name));
      assert.deepEqual(saved.businessPolicies,proposed.additions);
      configure(undefined,saved.businessPolicies);
      assert.deepEqual((await deliverIntent(proposed.intent,windowArgs)).payload.table.typedRows,table.table.typedRows);
      const view=await focus('policy',['推导健康度']);
      assert.equal(view.count,1);
      assert.equal(view.policies[0].components.length,3);
      const short={policy:view.policies[0].policy,drill:['contributors']};
      const compact=await deliverIntent(short,windowArgs);
      assert.deepEqual(compact.payload.table.typedRows,table.table.typedRows);
      assert.deepEqual((await click(compact.payload,cell(compact.payload,5,0))).fields,cpuDetail.fields);
      assert.equal((await planIntent({...short,subject:'服务器'},windowArgs)).code,'INCOMPATIBLE_POLICY');
      assert.equal((await planIntent({policy:{...short.policy,version:99}},windowArgs)).code,'STALE_POLICY');
      const reused=await derive({...decisions,title:'另一评分'});
      assert.equal(reused.reused.length,3);
      assert.equal(reused.additions.length,1);
      configure();
      assert.equal((await capability(accept(reused))).code,'STALE_PROPOSAL');
      const ledgerOnly=await derive({title:'当前状态评分',factors:[{...factors[0],weight:60},{...factors[1],weight:40}],denominator:'same'});
      assert.equal(ledgerOnly.status,'Proposed');
      const fewer=await derive({title:'当前状态评分',factors:[{...factors[0],weight:60},{target:'alarm_rate',complement:true,label:factors[1].label}]});
      assert.deepEqual(fewer.policy,ledgerOnly.policy);
      assert.deepEqual(fewer.inferred.map(f=>f.value),[40,'same','same']);
      console.log('P17 passed: exact policy shorthand, identical drill, inferred time, denominator and weight.');
      const ledgerArgs={action:'plan',proposal_ref:fewer.proposal_ref,tenant_name:goal.tenant_name};
      const ledgerPlan=await capability(ledgerArgs);
      assert.equal(ledgerPlan.status,'Proven',JSON.stringify(ledgerPlan));
      assert.equal(ledgerPlan.exported,undefined);
      await call('dari_check',{plan_ref:ledgerPlan.plan_ref});
      await call('dari_submit',{plan_ref:ledgerPlan.plan_ref});
      assert.ok(Math.abs(interaction().table.typedRows[0][1]-200/3)<1e-9);
      const concurrent=await derive(decisions);
      approveDesign=async()=>{configure(strictPolicy);return 'allowed-once';};
      assert.equal((await capability(accept(concurrent))).code,'STALE_PROPOSAL');
      configure();
      approveDesign=async()=>'rejected';
      console.log('P15 passed: inverse planning, decisions, host confirmation, drill, export, replay and dependency reuse.');
    }
    const pairedIntent=await deliverIntent(both);
    const pairSearch=pairedIntent.evidence.capability.search;
    assert.deepEqual(pairSearch.targets,['share','share.second']);
    assert.deepEqual(pairSearch.reused,['distinct','denominator']);
    assert.equal(pairSearch.steps,6);
    assert.deepEqual(pairedIntent.payload.table.typedRows,pair.table.typedRows);
    assert.equal(pairedIntent.evidence.requiredActions.length,4);
    const peakIntent=await deliverIntent({...daily,result:'max',drill:['contributors']},windowArgs);
    assert.deepEqual(peakIntent.payload.table.typedRows,peaks.table.typedRows);
    const inferred=await deliverIntent(threshold,windowArgs);
    assert.deepEqual(inferred.payload.table.typedRows,share.table.typedRows);
    assert.deepEqual(inferred.evidence.operations.slice(-4),['Mean','GreaterThan','CountIfValid','Ratio']);
    assert.equal((await click(inferred.payload,cell(inferred.payload,2,0))).fields.length,4);
    if(process.env.IC_AGENT_BROWSER==='1'){
      const {verifyClicks}=await import('./capability-browser.mjs');
      await verifyClicks(inferred.payload,id=>click(inferred.payload,id),'threshold');
    }
    const temp=await deliverIntent({...daily,subject:'网络插槽',metric:'插槽部件温度',result:'mean',weight:'subject'},windowArgs);
    assert.equal(temp.payload.table.typedRows[0][2],50);
    const inventory=await deliverIntent({subject:'六域设备',groupBy:['site'],result:'count',drill:['contributors']});
    assert.equal(inventory.payload.table.typedRows[0][2],7);
    const planned=await planIntent(both);
    archived=true;
    await assert.rejects(call('dari_check',{plan_ref:planned.plan_ref}),/DRILL_UNAVAILABLE/);
    assert.equal((await planIntent(both)).code,'DRILL_UNAVAILABLE');
    const summaryOnly=await capability(goal);
    assert.equal(summaryOnly.status,'Proven');
    assert.equal(summaryOnly.evidence.capability.drill,'candidate');
    assert.equal(summaryOnly.evidence.capability.sessionDrill,false);
    await call('dari_check',{plan_ref:summaryOnly.plan_ref});
    archived=false;
    console.log('P8 passed: semantic targets, policy correction, equivalent tables, required actions and session guards.');
    const rules=discovery.observations.find(o=>o.goal==='cpu_mean').conditions;
    assert.equal(rules.length,8);
    const subjectCount={...daily,condition,result:'count',drill:['contributors']};
    assert.equal((await planIntent({...subjectCount,denominator:'all'},windowArgs)).code,'INCOMPATIBLE_POLICY');
    assert.equal((await planIntent({...subjectCount,drill:['denominator']},windowArgs)).code,'UNSUPPORTED_DRILL');
    const packet={...subjectCount,subject:'网络端口',metric:'接口接收包速率',
      condition:{...condition,statistic:'max',unit:'packets/s'}};
    assert.equal((await planIntent(packet,windowArgs)).code,'UNSUPPORTED_REDUCTION');
    for(const {statistic,operator,result} of rules){
      const peak=statistic==='max',above=operator==='>',count=result==='count';
      const value=peak?90:80;
      const expected=above?(peak?['p','q']:['p']):(peak?['x','y']:['q','x']);
      const {payload,evidence}=await deliverIntent({...(count?subjectCount:threshold),
        condition:{statistic,operator,value,unit:'%'}},windowArgs);
      const ops=[peak?'Max':'Mean',above?'GreaterThan':'LessThan','CountIfValid',...(count?[]:['Ratio'])];
      assert.deepEqual(evidence.operations.slice(-ops.length),ops);
      assert.equal(evidence.comparison,operator);
      assert.equal(evidence.statistic,statistic);
      assert.equal(evidence.resultUnit,count?'count':'ratio');
      assert.equal(evidence.capability.unit,evidence.resultUnit);
      assert.equal(evidence.capability.search.steps,ops.length);
      assert.deepEqual(evidence.capability.search.targets,[count?'group.count':'group.share']);
      if(!count)assert.equal(evidence.capability.denominator,'valid_subjects');
      const n=expected.length;
      assert.deepEqual(payload.table.typedRows,count?
        [['A','2026-12-08',n,4],['B','2026-12-08',0,0],['A','2026-12-09',above?0:1,1]]:
        [['A','2026-12-08',25*n,4,n],['B','2026-12-08',null,0,0],['A','2026-12-09',above?0:100,1,above?0:1]]);
      const col=count?2:4;
      const members=await click(payload,cell(payload,col,0));
      assert.deepEqual(members.fields.map(f=>f.value[0]).sort(),expected);
      assert.ok(members.fields.every(f=>f.value.includes(peak?'峰值':'均值')));
      assert.equal(cell(payload,col,1),null);
      if(!count)assert.equal((await click(payload,cell(payload,2,0))).fields.length,4);
    }
    let verified=rules.length;
    for(const observation of discovery.observations){
      if(observation.title===daily.metric)continue;
      const constant=observation.goal==='memory_mean'||observation.goal==='port_out_mean'||observation.goal.endsWith('__raw_mem_usage_mean');
      for(const {statistic,operator,result} of observation.conditions){
        const count=result==='count',above=operator==='>';
        const value=above?25:40;
        const values=constant?[30,30]:[statistic==='mean'?20:30,80];
        const n=values.filter(v=>above?v>value:v<value).length;
        const {payload}=await deliverIntent({...(count?subjectCount:threshold),subject:observation.subject,metric:observation.title,
          condition:{statistic,operator,value,unit:observation.unit}},windowArgs);
        assert.deepEqual(payload.table.typedRows[0],count?['A','2026-12-08',n,2]:['A','2026-12-08',50*n,2,n],observation.title);
        const panel=await click(payload,cell(payload,count?2:4,0));
        assert.equal(panel.fields.length,n);
        assert.ok(panel.fields.every(f=>f.value.includes(observation.unit+' · ')));
        verified++;
      }
    }
    assert.equal(verified,88);
    console.log('P9 published conditions checked through delivery and drill:',verified);
    db.exec("UPDATE NetworkDeviceKPI SET memUsage=cpuUsage WHERE tenantId='T1' AND resId='x'");
    const lowMemory={...threshold,metric:'网络设备整机内存利用率',condition:{...condition,operator:'<',value:30}};
    const memoryResult=await deliverIntent(lowMemory,windowArgs);
    const low=memoryResult.payload;
    assert.deepEqual(low.table.typedRows,[['A','2026-12-08',50,2,1],['B','2026-12-08',null,0,0],['A','2026-12-09',100,1,1]]);
    assert.equal((await click(low,cell(low,4,0))).fields[0].value,'x · 均值 20% · 3 个有效采样 · 低于阈值');
    if(process.env.IC_AGENT_BROWSER==='1'){
      const {verifyClicks}=await import('./capability-browser.mjs');
      await verifyClicks(low,id=>click(low,id),'memory');
    }
    console.log('P9 passed: atomic condition search, all eight CPU combinations, low memory, permission and contributor checks.');
    assert.deepEqual(discovery.related.results,['count','compare','share']);
    const related={subject:'网络端口',attribution:'current'};
    const portCount={...subjectCount,groupBy:['site','day','device'],related};
    const portAlarms={subject:'网络设备',groupBy:['site'],result:'share',denominator:'all',
      related:{...related,predicate:'uncleared_alarm'},drill:requested};
    const compare={...daily,groupBy:portCount.groupBy,result:'compare',drill:['contributors'],
      related:{...related,metrics:['接口流入带宽利用率','接口流出带宽利用率'],weight:'subject'}};
    for(const intent of [{...portCount,related:{...related,attribution:'historical'}},
        {...compare,related:{...compare.related,weight:'sample'}},{...portAlarms,denominator:'registered'},
        {...portAlarms,related:{...related,predicate:'down'}},{...portCount,groupBy:['site','day']}]){
      assert.equal((await planIntent(intent)).code,'UNSUPPORTED_RELATION');
    }
    db.exec(`ALTER TABLE EnterpriseNetworkLTP ADD COLUMN portIndex TEXT;
      UPDATE EnterpriseNetworkLTP SET portIndex='1';
      INSERT INTO EntNetworkElementView(id,tenantId,projectId,sn) VALUES ('p','T1','B','sp'),('q','T1','A','sq');
      INSERT INTO EnterpriseNetworkLTP VALUES ('in1','T1','p','2'),('in2','T1','p','3'),
        ('other','T2','p','2'),('dupe','T1','1','1');
      CREATE TABLE T_CURRENT_ALARM(CSN INTEGER,MEDN TEXT,TENANTID TEXT,MECATEGORY TEXT,MOI TEXT,CLEARED INTEGER);
      INSERT INTO T_CURRENT_ALARM VALUES (1,'2','T1','NetworkElement','Port ID=1',0),
        (2,'2','T1','NetworkElement','Port ID=1',0),(3,'sp','T1','NetworkElement','Port ID=2',0),
        (4,'1','T1','NetworkElement','Port ID=1',0),(5,'p','T1','NetworkElement','Port ID=3',1),
        (6,'2','T2','NetworkElement','Port ID=1',0),(7,'q','T1','NetworkElement','Port ID=4',0),
        (8,'2','T1','NetworkElement','Port ID=missing',0),(9,'2','T1','PhysicalServer','Port ID=1',0);
      INSERT INTO NetworkDeviceInterfaceKPI(resId,tenantId,ts,projectId,ifInBandRate,ifOutBandRate) VALUES
        ('in1','T1','2026-12-07T16:00:00.000Z','A',10,30),('in1','T1','2026-12-07T17:00:00.000Z','A',20,30),
        ('in1','T1','2026-12-07T18:00:00.000Z','A',30,30),('in2','T1','2026-12-07T16:00:00.000Z','A',80,NULL),
        ('in2','T1','2026-12-07T17:00:00.000Z','B',100,100),('in2','T2','2026-12-07T16:00:00.000Z','A',100,100),
        ('in2','T1','2026-12-08T16:00:00.000Z','A',100,100);`);
    const cnt=await deliverIntent(portCount,windowArgs);
    assert.equal(cnt.evidence.capability.kind,'relation');
    assert.equal(cnt.evidence.capability.time,'mixed');
    assert.ok(cnt.evidence.capability.pending.includes('ownership'));
    assert.deepEqual(cnt.evidence.inputKeys.anchor,['day','site','subject']);
    assert.ok(cnt.evidence.cardinality.some(e=>e.from==='port'&&e.to==='network_device'&&e.reverse==='Many0'));
    assert.deepEqual(cnt.payload.table.typedRows,[['A','2026-12-08','p',100,2]]);
    assert.deepEqual((await click(cnt.payload,cell(cnt.payload,4,0))).fields.map(f=>f.value),['in1','in2']);
    const list=await deliverIntent({...portCount,condition:{...condition,value:10}},windowArgs);
    const deviceValue=(result,device)=>result.payload.table.typedRows.find(row=>row[2]===device);
    assert.equal(deviceValue(list,'q')[4],0);
    assert.equal(deviceValue(list,'x')[4],null);
    const joined=await deliverIntent(compare,windowArgs);
    assert.deepEqual(joined.evidence.inputKeys.measure0,['day','site','subject']);
    assert.deepEqual(joined.evidence.checked,['site','day','device']);
    assert.deepEqual(deviceValue(joined,'p'),['A','2026-12-08','p',100,50,30]);
    assert.deepEqual(deviceValue(joined,'q').slice(3),[70,null,null]);
    const pRow=joined.payload.table.typedRows.findIndex(row=>row[2]==='p');
    assert.equal((await click(joined.payload,cell(joined.payload,4,pRow))).fields.length,2);
    assert.equal((await click(joined.payload,cell(joined.payload,5,pRow))).fields.length,1);
    if(process.env.IC_AGENT_BROWSER==='1'){
      const {verifyClicks}=await import('./capability-browser.mjs');
      await verifyClicks(joined.payload,id=>click(joined.payload,id),'ports-by-device');
    }
    const byAlarm=await deliverIntent(portAlarms);
    assert.deepEqual(byAlarm.evidence.capability.runtimeIdentity,{alarms:['csn']});
    assert.ok(byAlarm.evidence.capability.pending.includes('identity'));
    assert.deepEqual(byAlarm.payload.table.typedRows.slice(0,2),[['A',1,4,25],['B',2,5,40]]);
    const marked=await click(byAlarm.payload,cell(byAlarm.payload,1,1));
    assert.deepEqual(marked.fields.map(f=>f.value),['2 · 告警端口 p2','p · 告警端口 in1']);
    assert.equal((await click(byAlarm.payload,cell(byAlarm.payload,3,0))).fields.length,4);
    assert.deepEqual(byAlarm.payload.table.typedRows.find(r=>r[0]==='Z1'),['Z1',0,0,null]);
    if(discovery.inventory?.length){
      const current=(subject,child)=>({subject,groupBy:['site','device'],result:'count',drill:['contributors'],
        related:{subject:child,attribution:'current'}});
      db.exec(`CREATE TABLE EnterpriseFrame(frameDn TEXT,refParentNE TEXT,tenantId TEXT);
      INSERT INTO EnterpriseFrame VALUES ('f','p','T1');
      CREATE TABLE EnterpriseSlot(id TEXT,slotNativeId TEXT,refParentNE TEXT,tenantId TEXT,frameNativeId TEXT);
      INSERT INTO EnterpriseSlot VALUES ('s1','native1','p','T1','f'),('s2','native2','p','T1','f'),('s1','native1','p','T1','f'),('cross','native3','p','T2','f');
      INSERT INTO NetworkDeviceBoardKPI(resId,tenantId,ts,projectId,cpuUsage,memUsage,hwEntityTemperature) VALUES
        ('native1','T1','2026-12-07T16:00:00.000Z','A',10,15,30),
        ('native1','T1','2026-12-07T17:00:00.000Z','A',30,20,50),
        ('native2','T1','2026-12-07T16:00:00.000Z','A',80,25,60),
        ('s1','T1','2026-12-07T18:00:00.000Z','A',100,100,100);
      ALTER TABLE PhysicalServerView ADD COLUMN oriResId TEXT;
      UPDATE PhysicalServerView SET oriResId='origin-'||id;
      CREATE TABLE PhysicalServerDisk(id TEXT,parentResId TEXT,tenantId TEXT);
      INSERT INTO PhysicalServerDisk VALUES ('D1','origin-1','T1'),('D2','origin-1','T1'),('bad','1','T1'),('wrong','origin-2','T2');
      CREATE TABLE PhysicalServerFan(id TEXT,parentResId TEXT,tenantId TEXT);
      INSERT INTO PhysicalServerFan VALUES ('Fan1','origin-2','T1'),('Fan2','origin-2','T2');
      CREATE TABLE SYS_StorageDisk(id TEXT,parentResId TEXT,tenantId TEXT);
      INSERT INTO SYS_StorageDisk VALUES ('X','1','T1'),('X','1','T1'),('Y','1','T1'),('Z','1','T2');`);
      const expected=new Map([
        ['网络端口',['B','p',2]],['网络插槽',['B','p',2]],['网络机框',['B','p',1]],
        ['存储磁盘',['A','1',2]],['服务器磁盘',['A','1',2]],['服务器风扇',['B','2',1]]
      ]);
      assert.ok(discovery.inventory.length>=5);
      for(const {subject,part} of discovery.inventory){
        const {payload,evidence}=await deliverIntent(current(subject,part));
        assert.deepEqual(evidence.checked,['site','device']);
        assert.deepEqual(evidence.inputKeys.parts,['part']);
        const [site,device,count]=expected.get(part);
        const index=payload.table.typedRows.findIndex(row=>row[0]===site&&row[1]===device);
        assert.deepEqual(payload.table.typedRows[index],[site,device,count],part);
        const detail=await click(payload,cell(payload,2,index));
        assert.equal(detail.fields.length,count);
        if(part==='服务器磁盘'){
          assert.deepEqual(detail.fields.map(f=>f.value),['D1','D2']);
          assert.deepEqual(payload.table.typedRows[1],['B','2',0]);
          assert.equal(cell(payload,2,1),null);
        }
      }
      assert.equal((await planIntent(current('服务器','存储磁盘'))).code,'UNSUPPORTED_RELATION');
      assert.equal((await planIntent(current('服务器','虚拟机'))).code,'UNSUPPORTED_RELATION');
      const slotCount=await deliverIntent({...portCount,related:{...related,subject:'网络插槽'}},windowArgs);
      assert.deepEqual(slotCount.payload.table.typedRows,[['A','2026-12-08','p',100,2]]);
      const slotIntent={...compare,related:{...compare.related,subject:'网络插槽',metrics:['插槽部件温度','单板CPU利用率']}};
      const slots=await deliverIntent(slotIntent,windowArgs);
      assert.equal(slots.evidence.partIdentity,'slot_id');
      assert.equal(slots.evidence.partSampleIdentity,'native_id');
      const row=slots.payload.table.typedRows.findIndex(r=>r[2]==='p');
      assert.deepEqual(slots.payload.table.typedRows[row],['A','2026-12-08','p',100,50,50]);
      const panel=await click(slots.payload,cell(slots.payload,4,row));
      assert.deepEqual(panel.fields.map(f=>f.value),['s1 · 均值 40°C · 2 个有效采样','s2 · 均值 60°C · 1 个有效采样']);
      if(process.env.IC_AGENT_BROWSER==='1'){
        const {verifyClicks}=await import('./capability-browser.mjs');
        await verifyClicks(slots.payload,id=>click(slots.payload,id),'slot-pair');
      }
      db.exec("INSERT INTO EnterpriseSlot VALUES ('dup','native1','q','T1','f')");
      await assert.rejects(deliverIntent(slotIntent,windowArgs),/采样身份对应多个部件/);
      console.log('P11 passed: inventory paths, scoped keys, true zero, alternate identities and units',discovery.inventory.map(p=>p.part).join(','));
    }
    db.exec("INSERT INTO EnterpriseNetworkLTP VALUES ('in1','T1','q','1')");
    assert.equal((await request(joined.payload,cell(joined.payload,4,pRow))).status,409);
    await assert.rejects(deliverIntent(compare,windowArgs),/部件归属/);
    console.log('P10 passed: site-day-device alignment, equal port weighting, current ownership, unique alarm index, stale and conflicting identities.');
    console.log('Contributors passed: numerator, denominator, policy, replay rejection and 115 devices.');
    writeFileSync(join(root,'a.dari'),'answer tree! { Answer [p ["ok"]] };');
    assert.match((await call('dari_check',{src_path:'a.dari'})).text,/Succeed/);
    const config=join(root,'dari.json');
    writeFileSync(config,JSON.stringify({domain:'ic',model:'ic-model.wasm',dataFile:'db.sqlite',requireRunApproval:true}));
    assert.equal((await capability(goal)).code,'UNAVAILABLE');
    writeFileSync(config,'invalid');
    assert.equal((await capability({action:'discover'})).code,'UNAVAILABLE');
    console.log('IC agent passed: discovery, correction, evidence, session, expiry, snapshot, delivery, 123 sites, conflicts and file compatibility.');
    console.log('P19 passed: v1 proofs, group and lineage, drill eligibility, weights, denominator, relation and score obligations.');
    console.log('P20 passed: backward composition, shared member and denominator nodes, versioned scores and checked reduction paths.');
  }
} finally {
  Date.now=realNow;
  for(const dispose of disposers.reverse())await dispose();
  db?.close();
  rmSync(root,{recursive:true,force:true,maxRetries:5});
}
