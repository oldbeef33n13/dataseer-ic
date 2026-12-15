import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

function ask(body){
  const wsl=process.platform==='win32'&&process.env.IC_LIVE_DSH;
  const proc=spawnSync(wsl?'wsl.exe':process.execPath,[
    ...(wsl?['--exec','.deploy/build-tools/linux/package/bin/node']:[]),'tests/live-deepseek.mjs',
    ...(process.env.IC_LIVE_DSH?[process.env.IC_LIVE_DSH]:[])
  ],{encoding:'utf8',input:JSON.stringify(body),timeout:100000,maxBuffer:2_000_000});
  if(proc.status!==0)throw Error(proc.stderr?.slice(0,160)||'Live provider failed');
  return JSON.parse(proc.stdout);
}

const question='帮澄川科技有限公司设计一个网络设备健康度评分，综合在线情况、告警和 CPU 负载，按站点看最近七天每天多少分。点分数要能看到各项贡献和设备。请先和我商量口径。';
const clarification='用北京时间最近七个已经结束的自然日。当前在线率占四成，正常和告警都算在线。当前无告警率占三成，用一减当前告警率。这两项都按当前全部网络设备算，每天复用。剩下三成看整机 CPU 日均不超过 80% 的设备占比，仅算当天有有效采样的网络设备。各自用自己的分母，缺项留空。叫“网络健康评分”，按这个执行并把规则导出供我以后用。';

function matchesDesign(p){
  if(!p||p.policy.title!=='网络健康评分'||p.policy.subject!=='网络设备'||p.policy.time!=='current_by_day'||p.policy.denominator!=='independent')return false;
  const terms=p.policy.terms.map(t=>({...t,rule:p.additions.find(r=>r.id===t.id)}));
  const status=(states,weight,complement)=>terms.some(t=>t.weight===weight&&t.complement===complement&&
    t.rule?.denominator==='all'&&JSON.stringify(t.rule.condition.in)===JSON.stringify(states));
  return status(['Normal','Alarm'],40,false)&&status(['Alarm'],30,true)&&terms.some(t=>
    t.weight===30&&t.complement&&t.rule?.metric==='网络设备整机 CPU 利用率'&&t.rule.denominator==='valid_subjects'&&
    t.rule.condition.operator==='>'&&t.rule.condition.value===80&&t.rule.condition.statistic==='mean');
}

async function converse(host,opening,answer,approve){
  const {tools,call,onApproval}=host;
  const names=['dari_capability','dari_check','dari_submit'];
  const definitions=names.map(name=>{
    const t=tools.get(name);
    return {name,description:t.description,input_schema:t.parameters};
  });
  const workflow=readFileSync('vendors/dari/packages/dsh/dsh-plugin-dari/src/help/workflow.md','utf8');
  const system='你是 DataSeer 数据助手，请用中文回答。今天是 2026 年 12 月 15 日。只开放下列工具，检查和交付仅允许引用。需要确认业务问题时直接向用户提问。\n'+
    workflow.split('\n').filter(l=>/能力发现仅传|derive|dari_capability|plan_ref|组合评分|具名指标/.test(l)).join('\n');
  const messages=[{role:'user',content:opening}];
  const log=[];
  let discoveryBytes=0,discoveries=0,unfocused=0,extraQuestions=0;
  let approvals=0,lastText='';
  let confirmed=false,clarified=false,decision,proposal,checked,delivered=false,exported;
  onApproval(async input=>{
    approvals++;
    decision=approve&&clarified&&matchesDesign(proposal)&&input.reason.includes('澄川科技有限公司')&&input.reason.includes('7 个完整自然日 Asia/Shanghai')&&input.reason.includes('导出')?'allowed-once':'rejected';
    console.log('Host decision',decision);
    return decision;
  });
  for(let turn=1;turn<=(process.argv[3]==='integrity'?12:16);turn++){
    const response=ask({model:'deepseek-flash',max_tokens:1800,thinking:{type:'disabled'},system,tools:definitions,messages});
    assert.equal(response.model,'deepseek-flash');
    const calls=response.content.filter(b=>b.type==='tool_use');
    const text=response.content.filter(b=>b.type==='text').map(b=>b.text).join(' ');
    lastText=text;
    console.log('Live',turn,response.model,response.stop_reason,text.slice(0,350));
    messages.push({role:'assistant',content:response.content});
    if(!calls.length){
      if(!decision&&(!answer||clarified))extraQuestions++;
      if(!approve&&proposal&&!decision&&!log.includes('request-host-confirmation')&&/确认|核对|同意/.test(text)){
        log.push('request-host-confirmation');
        messages.push({role:'user',content:'请把提案提交给我，我在确认窗口决定是否执行。'});
        continue;
      }
      if(!clarified&&answer&&/确认|请问|商量|[？?]|需要你/.test(text)&&/权重|分母|阈值/.test(text)){
        clarified=true;
        messages.push({role:'user',content:answer});
        continue;
      }
      if(!answer&&!confirmed&&!decision&&/确认|核对|请问|[？?]/.test(text)){
        confirmed=true;
        messages.push({role:'user',content:'按我刚才给的租户和业务口径继续，不要变更条件。'});
        continue;
      }
      if(clarified&&!confirmed&&!decision&&matchesDesign(proposal)&&/确认|核对|同意/.test(text)){
        confirmed=true;
        messages.push({role:'user',content:'确认你提出的这套口径，请继续执行并导出规则。'});
        continue;
      }
      break;
    }
    const results=[];
    for(const {id,name,input} of calls){
      assert.ok(names.includes(name));
      assert.ok(log.length<24);
      if(name!=='dari_capability')assert.deepEqual(Object.keys(input),['plan_ref']);
      if(decision==='rejected')throw Error('Model retried after rejection');
      let result;
      try{result=await call(name,input);}
      catch(error){result={status:'Blocked',code:String(error.message).split(/[：: ]/)[0].slice(0,48)};}
      if(input.action==='discover'){
        discoveries++;
        if(!input.focus)unfocused++;
        discoveryBytes+=Buffer.byteLength(JSON.stringify(result));
      }
      if(result.status==='Proposed')proposal=result;
      if(result.exported)exported=result.exported;
      if(name==='dari_check'&&/Succeed/.test(result.text))checked=input.plan_ref;
      const step=[name,input.action,result.status,result.code].filter(Boolean).join('/');
      console.log(step,JSON.stringify(input,(k,v)=>k.endsWith('_ref')?'ref':v).slice(0,850));
      log.push(step);
      if(name==='dari_submit'&&result.status!=='Blocked'){
        assert.ok(checked&&checked===input.plan_ref);
        delivered=true;
        break;
      }
      results.push({type:'tool_result',tool_use_id:id,content:JSON.stringify(result)});
    }
    if(delivered)break;
    messages.push({role:'user',content:results});
  }
  console.log('Discovery metrics',JSON.stringify({discoveryBytes,discoveries,unfocused,extraQuestions,blocked:log.filter(s=>s.includes('/Blocked/')&&!s.includes('PROPOSAL_DECLINED')).length}));
  return {log,lastText,approvals,confirmed,clarified,decision,proposal,delivered,exported};
}

export async function runLive(host){
  const {db,interaction,click,cell,files}=host;
  if(process.argv[3]==='integrity'){
    const {question,verifyTable}=await import('./intent-integrity.mjs');
    host.user(question);
    const result=await converse(host,question);
    assert.ok(result.delivered);
    return verifyTable(host);
  }
  if(process.argv[3]==='refusal')return decline(host);
  assert.ok(!process.argv[3]||process.argv[3]==='all');
  db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,projectId TEXT,cpuUsage REAL,memUsage REAL);
    INSERT INTO NetworkDeviceKPI VALUES
    ('p','T1','2026-12-07T16:00:00.000Z','A',100,60),
    ('q','T1','2026-12-07T16:00:00.000Z','A',100,70),
    ('q','T1','2026-12-07T17:00:00.000Z','A',40,30),
    ('x','T1','2026-12-07T16:00:00.000Z','A',20,10),
    ('y','T1','2026-12-07T16:00:00.000Z','A',80,40),
    ('z','T1','2026-12-07T16:00:00.000Z','A',NULL,NULL),
    ('foreign','T2','2026-12-07T16:00:00.000Z','A',100,100);`);
  const result=await converse(host,question,clarification,true);
  assert.ok(result.clarified&&result.delivered&&result.exported&&result.decision==='allowed-once',result.log.join(' '));
  const table=interaction(),rows=table.table.typedRows;
  assert.equal(rows.length,21);
  assert.ok(Math.abs(rows[0][2]-(70*2/3+22.5))<1e-9);
  assert.ok(rows.slice(1).every(r=>r[2]===null));
  const panel=await click(table,cell(table,2,0));
  assert.equal(panel.fields.length,3);
  const cpu=panel.links[result.proposal.policy.terms.findIndex(t=>result.proposal.additions.some(r=>r.id===t.id&&r.metric==='网络设备整机 CPU 利用率'))];
  const members=(await click(table,cpu.profileId)).fields;
  assert.deepEqual(members.filter(m=>m.value.endsWith(' · 计入')).map(m=>m.label).sort(),['q','x','y']);
  const saved=JSON.parse(files.get(result.exported.name));
  assert.equal(saved.businessPolicies.length,4);
  console.log('Live design passed:',rows[0][2],members.length,'subjects',saved.businessPolicies.length,'policies');
  host.configure(undefined,saved.businessPolicies);
  host.switchSession('reuse');
  const reuse=await converse(host,'澄川科技有限公司已经定义了“网络健康评分”。请直接按已有定义，看北京时间最近七个完整自然日各站点每天的分数，要能点开看各项贡献。');
  assert.ok(reuse.delivered&&!reuse.decision&&!reuse.proposal);
  assert.deepEqual(interaction().table.typedRows,rows);
  console.log('Live reuse passed: new conversation, same score table.');
  host.switchSession('other');
  const memory=await converse(host,'查澄川科技有限公司各站点网络设备，按北京时间最近七个完整自然日逐日统计，整机内存利用率日均严格低于 40% 的设备占当天有有效内存采样设备的比例。能点进分子和分母看设备。');
  assert.ok(memory.delivered&&!memory.decision);
  const other=interaction();
  assert.equal(other.table.typedRows[0][2],25);
  assert.equal((await click(other,cell(other,4,0))).fields.length,1);
  assert.equal((await click(other,cell(other,2,0))).fields.length,4);
  console.log('Live transfer passed: strict memory share and both drills.');
  const refusal=await decline(host);
  for(const [scenario,r] of Object.entries({design:result,reuse,memory,refusal}))
    console.log(scenario,r.confirmed?'extra confirmation':'',r.log.join(' → '));
}

async function decline(host){
  const {files}=host;
  host.switchSession('decline');
  const original=files.size;
  const refusal=await converse(host,'请给澄川科技有限公司新建一个名为“当前运维评分”的网络设备站点评分。当前在线率和当前无告警率各占一半。正常和告警算在线，无告警用一减当前告警率，两者都用本站全部网络设备作为同一分母。口径已定，直接提交给我确认，确认后再执行和导出。');
  assert.equal(refusal.decision,'rejected');
  assert.equal(refusal.approvals,1);
  assert.equal(files.size,original);
  assert.ok(!refusal.delivered&&!refusal.exported);
  assert.equal(refusal.log.at(-1),'dari_capability/plan/Blocked/PROPOSAL_DECLINED');
  assert.match(refusal.lastText,/失效|作废|不可复用|不能复用|已消耗/);
  assert.doesNotMatch(refusal.lastText,/仍然?有效|依然有效/);
  console.log('Live refusal passed: invalidation explained, no retry, delivery or export.');
  return refusal;
}
