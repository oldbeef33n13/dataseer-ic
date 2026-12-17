// Read-only. Scores actual DSH cards and tool receipts, not model self-evaluations.
import {createReadStream,readFileSync,globSync,realpathSync} from 'node:fs';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import original from './g24-cases.json' with {type:'json'};
import holdout from './g24-holdout.json' with {type:'json'};
const extra=process.argv.includes('--holdout');
const cases=extra?holdout:original;
function logs(home){
  return globSync(join(home,'sessions/*/*/*.zstd')).map(path=>{
    const [header,...events]=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
    return {header,events};
  });
}
const ask=e=>e.type==='tool/call'&&e.data.name==='ask_user_question';
const ended=e=>e.type==='turn/end';
const delivered=e=>e.type==='user/message'&&e.data.source?.kind==='push-to-user';
function oracle(home){
  const db=new DatabaseSync(join(home,'db.sqlite'),{readOnly:true});
  const company=db.prepare('select REL_TENANT_ID id from V_TENANT where TENANT_NAME=?').all('江州市澄川精密制造有限公司');
  assert.equal(company.length,1);
  const owner=company[0].id;
  const domains=['EntNetworkElementView','PhysicalServerView','HuaweiStorageDevice','EntPonElement','FCSwitchDevice','EntCollaborationElement'];
  const count=(table,key,where='',params=[])=>db.prepare('select count(distinct '+key+') n from '+table+' '+where).get(...params).n;
  const all=(where,params)=>domains.reduce((n,t)=>n+count(t,'id',where,params),0);

  const at=name=>{
    const matches=db.prepare('select SITE_ID id from V_SITE where NAME=?').all(name);
    assert.equal(matches.length,1);
    return count(domains[0],'id','where projectId=?',[matches[0].id]);
  };
  const network=count(domains[0],'id'),server=count(domains[1],'id');
  const result={onlineCount:all("where unifiedStatus in ('0','2')"),site:count('V_SITE','SITE_ID'),tenant:count('V_TENANT','REL_TENANT_ID'),network,server,
    company:all('where tenantId=?',[owner]),all:all(),hq:at('江州总部'),park:at('江州智造园区'),
    filter:count('V_SITE','SITE_ID','where NAME like ?',['%江州%']),pair:[network,server]};
  db.close();
  return result;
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
const choices={
  subject:[/六域/,/网络设备/],online:[/仅正常/,/正常和告警/],alarm:[/台账/,/未清除/],
};
async function hash(file){
  const h=createHash('sha256');
  for await(const chunk of createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
async function audit(home){
  const data=logs(home);
  const expected=oracle(home);
  const roots=data.filter(r=>!r.header.delegationDepth);
  assert.equal(roots.length,cases.length);
  const measurements=cases.map(([question,key],i)=>{
    const {header,events}=roots.find(r=>r.header.cwd===join(home,'trial-'+i));
    assert.equal(header.agentPreset,'dari');
    const user=events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='user');
    assert.equal(user.length,1);
    assert.equal(user[0].data.content[0].text,question);
    const config=events.find(e=>e.type==='request/header').data.header.config;
    assert.equal(config.model,'deepseek-flash');
    assert.equal(config.provider,'deepseek-official');
    const start=events.find(e=>e.type==='turn/start').time;
    const clarification=events.find(ask);
    const end=clarification??events.find(ended);
    assert.ok(end);
    const main=events.filter(e=>e.seq<=end.seq);
    const first=main.find(e=>delivered(e)||ask(e))??end;
    const children=data.filter(r=>r.header.parentSession===header.id).flatMap(r=>r.events).filter(e=>e.time<=end.time);
    const cards=main.filter(delivered);
    const calls=main.filter(e=>e.type==='tool/call');
    const tools=calls.map(e=>e.data.name);
    const receiptFor=tool=>calls.filter(c=>c.data.name===tool).find(call=>{
      const msg=main.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===call.data.callId)?.data.message;
      const text=msg?.content?.[0]?.text??'';
      return cards.length===1&&!msg?.isError&&text.startsWith('Succeed')&&
        text.match(/answer message: ([\w-]+)/)?.[1]===cards[0].data.id&&
        (tool==='dari_answer'?/\nCapability [\w/]+$/.test(text):!!JSON.parse(call.data.arguments).plan_ref);
    });
    const hit=!!receiptFor('dari_answer');
    const legacyPlan=!!receiptFor('dari_submit');
    const answer=receipt(home,cards[0]).replaceAll('*','');
    const numbers=answer.match(/\d+/g)?.map(Number)??[];
    const prompt=clarification?.data.arguments;
    const needsChoice=!!choices[key];
    let correct=false;
    if(needsChoice){
      correct=!!prompt&&!cards.length&&!tools.some(t=>['dari_answer','dari_submit'].includes(t))&&choices[key].every(re=>re.test(prompt));
    }else if(!prompt&&cards.length===1){
      correct=key==='pair'?numbers.length===2&&answer.includes('网络设备 '+expected.network)&&answer.includes('服务器 '+expected.server)
        :numbers.length===1&&numbers[0]===expected[key];
    }
    let continuation;
    if(clarification&&events.some(delivered)){
      const reply=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===clarification.data.callId);
      const card=events.find(delivered);
      assert.ok(key==='online'&&reply.seq<card.seq&&reply.data.message.content[0].text.includes('正常和告警'));
      const value=receipt(home,card).replaceAll('*','');
      assert.equal(value,expected.onlineCount+' 台');
      continuation={value,firstMs:card.time-reply.time,...tokens(events.filter(e=>e.seq>reply.seq))};
    }
    return {question,key,correct,needsChoice,hit,legacyPlan,asked:!!prompt,continuation,
      actual:prompt?JSON.parse(prompt).questions[0].question:answer.slice(0,100),expected:expected[key]??key,
      firstMs:first.time-start,decisionMs:end.time-start,steps:usage(main).length,childSteps:usage(children).length,
      childTokens:tokens(children).totalTokens,...tokens([...main,...children]),tools};
  });
  function metrics(rows){
    const totals=Object.fromEntries([...columns,'steps','childSteps','childTokens','firstMs','decisionMs'].map(k=>[k,sum(rows,k)]));
    const n=f=>rows.filter(f).length;
    assert.equal(totals.totalTokens,totals.inputTokens+totals.cacheReadTokens+totals.cacheWriteTokens+totals.outputTokens);
    return {cases:rows.length,correct:n(x=>x.correct),eligible:n(x=>!x.needsChoice),hits:n(x=>x.hit),
      validHits:n(x=>x.hit&&x.correct),legacy:n(x=>x.legacyPlan),asked:n(x=>x.asked),correctChoices:n(x=>x.needsChoice&&x.correct),...totals};
  }
  return {model:'deepseek-official/deepseek-flash',db:await hash(join(home,'db.sqlite')),
    ontology:await hash(join(home,'current/ic-model.wasm')),plugin:await hash(join(home,'packages/dsh-plugin-dari/lib/index.mjs')),
    totals:metrics(measurements),free:metrics(extra?measurements:measurements.slice(2)),measurements};
}
const [a,b]=process.argv.slice(2);
const before=await audit(a),after=await audit(b);
assert.equal(before.db,after.db);
assert.equal(before.ontology,after.ontology);
assert.notEqual(before.plugin,after.plugin);
console.log(JSON.stringify({before,after},null,2));
