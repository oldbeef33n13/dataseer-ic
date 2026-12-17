// Offline audit of two isolated, local DSH workspaces. Only --paid sends prompts.
import {createReadStream,readFileSync,globSync,realpathSync} from 'node:fs';
import {join,basename,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdDecompressSync} from 'node:zlib';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {connect,DshPort} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';

const [mode,a,b]=process.argv.slice(2);
const control=process.argv.includes('--control');
const qs=control?['现在系统里总共登记了几个站点？','江州总部这个站点有多少台网络设备？按当前台账，只算这一个站点。']:['帮我直接查一下 IC 台账的站点总数，只返回数字和单位，不需要分析。','查询租户数量','网络设备有多少台？','统计六域设备总数（含无源分光器）','江州市澄川精密制造有限公司名下的六域设备一共有多少台（含无源分光器）？','六域设备中有多少台在线？','有多少台服务器存在告警？','按站点统计江州市澄川精密制造有限公司的网络设备数量，列出站点名称和数量。'];

function logs(home){
  return globSync(join(home,'sessions/*/*/*.zstd')).map(path=>{
    const [header,...events]=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
    return {header,events};
  });
}
const ask=e=>e.type==='tool/call'&&e.data.name==='ask_user_question';
const ended=e=>e.type==='turn/end';
const delivered=e=>e.type==='user/message'&&e.data.source?.kind==='push-to-user';
async function run(home){
  assert.equal(logs(home).length,0,'Use a fresh isolated DSH deployment');
  const address=new URL(readFileSync(join(home,'token'),'utf8').trim());
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname)&&address.port===basename(join(home,'..')));
  const state=await connect(address);
  const client=new DshPort(()=>state);
  for(const text of qs){
    const {sessionId}=await client.createSession({cwd:join(home,'IC'),agentPreset:'dari'});
    await client.sendPrompt(sessionId,randomUUID(),text);
    const deadline=Date.now()+300000;
    for(;;){
      await wait(1000);
      if(logs(home).find(x=>x.header.id===sessionId)?.events.some(e=>ask(e)||ended(e)))break;
      assert.ok(Date.now()<deadline,'Timed out, inspect this session before further billing');
    }
  }
}

function oracle(home){
  const db=new DatabaseSync(join(home,'db.sqlite'),{readOnly:true});
  const company=db.prepare('select REL_TENANT_ID id from V_TENANT where TENANT_NAME=?').all('江州市澄川精密制造有限公司');
  assert.equal(company.length,1);
  const owner=company[0].id;
  const domains=['EntNetworkElementView','PhysicalServerView','HuaweiStorageDevice','EntPonElement','FCSwitchDevice','EntCollaborationElement'];
  const count=(table,key,where='',params=[])=>db.prepare('select count(distinct '+key+') n from '+table+' '+where).get(...params).n;
  const all=(where,params)=>domains.reduce((n,t)=>n+count(t,'id',where,params),0);
  const expected=[count('V_SITE','SITE_ID'),count('V_TENANT','REL_TENANT_ID'),count(domains[0],'id'),all(),
    all('where tenantId=?',[owner]),all("where unifiedStatus in ('0','2')")];
  const rows=db.prepare('select s.SITE_ID id,s.NAME name,count(distinct n.id) n from V_SITE s left join EntNetworkElementView n on n.projectId=s.SITE_ID where s.TENANT_ID=? group by s.SITE_ID,s.NAME order by s.SITE_ID').all(owner);
  if(control){
    const sites=rows.filter(r=>r.name==='江州总部');
    assert.equal(db.prepare("select count(*) n from V_SITE where NAME='江州总部'").get().n,1);
    assert.equal(sites.length,1);
    expected[1]=sites[0].n;
  }
  db.close();
  return {expected,rows};
}
const sum=(rows,field)=>rows.reduce((n,r)=>n+r[field],0);
const columns=['inputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','totalTokens'];
const usage=events=>events.filter(e=>e.type==='assistant/message'&&e.data.usage).map(e=>e.data.usage);
const tokens=events=>Object.fromEntries(columns.map(k=>[k,sum(usage(events),k)]));
function receipt(home,event){
  if(!event)return '';
  const path=realpathSync(fileURLToPath(event.data.source.href));
  assert.ok(path.startsWith(realpathSync(join(home,'attachments'))+sep));
  return readFileSync(path,'utf8').trim();
}
async function audit(home){
  const data=logs(home);
  const {expected,rows}=oracle(home);
  const sessions=data.filter(x=>!x.header.delegationDepth).sort((a,b)=>a.header.createdAt-b.header.createdAt);
  assert.equal(sessions.length,qs.length);
  const measurements=sessions.map(({header,events},i)=>{
    assert.equal(header.agentPreset,'dari');
    const user=events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='user');
    assert.equal(user.length,1);
    assert.equal(user[0].data.content[0].text,qs[i]);
    const config=events.find(e=>e.type==='request/header').data.header.config;
    assert.equal(config.model,'deepseek-flash');
    assert.equal(config.provider,'deepseek-official');
    const start=events.find(e=>e.type==='turn/start').time;
    const question=events.find(ask);
    const end=question??events.find(ended);
    assert.ok(end);
    const first=events.find(e=>delivered(e)||ask(e))??end;
    const main=events.filter(e=>e.seq<=end.seq);
    const children=data.filter(x=>x.header.parentSession===header.id).flatMap(x=>x.events).filter(e=>e.time<=end.time);
    const all=[...main,...children];
    const tools=main.filter(e=>e.type==='tool/call').map(e=>e.data.name);
    const cards=main.filter(delivered);
    const answer=receipt(home,cards[0]);
    const prompt=question?.data.arguments??'';
    let correct=false,actual=answer;
    if(control){
      const numbers=answer.replaceAll('*','').match(/[0-9]+/g);
      correct=!question&&cards.length===1&&numbers?.length===1&&Number(numbers[0])===expected[i];
      if(!cards.length)actual=question?'clarify':'no card';
    }else if(question){
      actual='clarify';
      correct=!cards.length&&!tools.some(t=>['dari_submit','dari_answer'].includes(t))&&
        ((i===5&&/仅正常/.test(prompt)&&/正常和告警/.test(prompt))||
        (i===6&&/台账/.test(prompt)&&/未清除/.test(prompt)));
    }else if(i===7){
      const got=[...answer.matchAll(/\| (V_SITE-[^ |\n]+) \| ([^|]+) \| (\d+) \|/g)].map(([,id,name,n])=>({id,name,n:Number(n)})).sort((a,b)=>a.id.localeCompare(b.id));
      actual={rows:got.length,total:sum(got,'n')};
      correct=cards.length===1&&JSON.stringify(got)===JSON.stringify(rows);
    }else if(i<5){
      correct=cards.length===1&&answer.replaceAll('*','')===expected[i]+' '+(i<2?'个':'台');
    }
    const result={question:qs[i],correct,actual,firstMs:first.time-start,decisionMs:end.time-start,
      steps:usage(main).length,childSteps:usage(children).length,childTokens:tokens(children).totalTokens,
      ...tokens(all),tools};
    if(question&&events.some(delivered)){
      const reply=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===question.data.callId);
      const card=events.find(delivered);
      assert.ok(i===5&&reply.seq<card.seq&&reply.data.message.content[0].text.includes('正常和告警'));
      const value=receipt(home,card);
      assert.equal(value.replaceAll('*',''),expected[5]+' 台');
      result.followup={value,deliveryMs:card.time-reply.time,...tokens(events.filter(e=>e.seq>reply.seq))};
    }
    return result;
  });
  const totals=Object.fromEntries([...columns,'steps','childSteps','childTokens','firstMs','decisionMs'].map(k=>[k,sum(measurements,k)]));
  async function hash(file){
    const h=createHash('sha256');
    const stream=createReadStream(join(home,file));
    for await(const chunk of stream)h.update(chunk);
    return h.digest('hex');
  }
  return {model:'deepseek-official/deepseek-flash',db:await hash('db.sqlite'),ontology:await hash('current/ic-model.wasm'),
    plugin:await hash('packages/dsh-plugin-dari/lib/index.mjs'),passed:measurements.filter(m=>m.correct).length,totals,measurements};
}

if(mode==='--paid')await run(a);
else{
  assert.equal(mode,'--audit');
  const before=await audit(a),after=await audit(b);
  assert.equal(before.db,after.db);
  assert.equal(before.ontology,after.ontology);
  console.log(JSON.stringify({before,after},null,2));
}
