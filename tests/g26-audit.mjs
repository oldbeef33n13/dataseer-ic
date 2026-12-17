// Read-only. Scores actual DSH cards and tool receipts, not model self-evaluations.
import {createReadStream,readFileSync,globSync,realpathSync} from 'node:fs';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import original from './g26-cases.json' with {type:'json'};
import holdout from './g26-holdout.json' with {type:'json'};
const custom=process.argv.indexOf('--cases');
const extra=custom>=0||process.argv.includes('--holdout');
const cases=custom>=0?JSON.parse(readFileSync(process.argv[custom+1],'utf8')):extra?holdout:original;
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
  const n='EntNetworkElementView',s='PhysicalServerView';
  const count=(table,key='id',where='1',args=[])=>db.prepare('select count(distinct '+key+') n from '+table+' where '+where).get(...args).n;
  const sites=(where='1')=>count('V_SITE','SITE_ID',where);
  const tenants=(where='1')=>count('V_TENANT','REL_TENANT_ID',where);
  const at=(table,name)=>{
    const rows=db.prepare('select SITE_ID id from V_SITE where NAME=?').all(name);
    assert.equal(rows.length,1);
    return count(table,'id','projectId=?',[rows[0].id]);
  };
  const device=(table,where)=>count(table,'id',where);
  const hw="manufacturer='华为'",pair={网络设备:count(n),服务器:count(s)};
  const result={
    tenant:tenants(),network:count(n),server:count(s),hqServer:at(s,'江州总部'),
    parkServer:at(s,'江州智造园区'),parkNetwork:at(n,'江州智造园区'),site:sites(),hq:at(n,'江州总部'),siteHas:sites("NAME like '%江州%'"),siteNot:sites("NAME not like '%江州%'"),
    parkHas:sites("NAME like '%园区%'"),tenantHas:tenants("TENANT_NAME like '%江州%'"),
    hw:device(s,hw),h3c:device(n,"manufacturer='新华三'"),
    and:sites("NAME like '%园区%' and NAME not like '%江州%'"),or:sites("NAME like '%总部%' or NAME like '%东区%'"),
    gt:device(s,'serviceDuration>100'),le:device(s,'serviceDuration<=50'),
    pair,reverse:pair,mixed:{站点:sites(),租户:tenants()},
    scopePair:{服务器:at(s,'江州总部'),网络设备:at(n,'江州总部')},
    shared:{网络设备:device(n,hw),服务器:device(s,hw)},
    triple:{租户:tenants(),服务器:count(s),站点:sites()},
    notHuawei:device(n,"manufacturer!='华为'"),exact:sites("NAME='江州总部'"),
    range:device(s,'serviceDuration>=20 and serviceDuration<40'),
    parkPair:{网络设备:at(n,'江州智造园区'),服务器:at(s,'江州智造园区')},
    andFirst:device(s,"manufacturer='华为' or (manufacturer='浪潮' and serviceDuration>90)"),
  };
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
  subject:[/六域/,/网络设备/],mode:[/分开|分别|单独/,/合并|合计/],logic:[/且/,/或/,/先|顺序/],online:[/仅正常/,/正常和告警/],alarm:[/台账/,/未清除/],
};
// Bind counts to labels whether the card is prose, a row table or separate sections.
function matches(answer,expected){
  if(typeof expected==='number'){
    const values=answer.match(/\d+/g)??[];
    return values.length===1&&Number(values[0])===expected;
  }
  const found=new Map();
  let section;
  for(const line of answer.split(/\n|；|，/)){
    const heading=/^## (\S+)$/.exec(line);
    if(heading){section=heading[1];continue;}
    const pair=/(网络设备|服务器|站点|租户)(?:数量|总数)?[\s|：:]*(\d+)/.exec(line);
    const row=section&&/^\| [^|]+ \| (\d+) \|$/.exec(line);
    if(!pair&&!row)continue;
    const label=pair?pair[1]:section;
    if(found.has(label))return false;
    found.set(label,Number(pair?pair[2]:row[1]));
  }
  return found.size===Object.keys(expected).length&&Object.entries(expected).every(([key,n])=>found.get(key)===n);
}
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
    const end=clarification??events.find(ended)??events.find(e=>e.type==='approval/asked');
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
        (tool!=='dari_submit'?/\nCapability [\w/]+$/.test(text):!!JSON.parse(call.data.arguments).plan_ref);
    });
    const direct=!!receiptFor('dari_answer'),assisted=!!receiptFor('dari_plan_count');
    const hit=direct||assisted;
    const candidates=calls.filter(c=>c.data.name==='dari_plan_count').map(c=>{
      const {subjects,scope,filters,logic}=JSON.parse(c.data.arguments);
      return {subjects,scope,filters,logic};
    });
    const attempts=candidates.length,blocked=end.type==='approval/asked';
    const rejected=calls.filter(c=>c.data.name==='dari_plan_count'&&main.some(e=>e.type==='tool/result'&&
      e.data.message.toolCallId===c.data.callId&&e.data.message.content?.[0]?.text?.startsWith('UNPROVEN_INTENT'))).length;
    assert.equal(attempts,rejected+Number(assisted));
    const legacyPlan=!!receiptFor('dari_submit');
    const answer=receipt(home,cards[0]).replaceAll('*','');

    const prompt=clarification?.data.arguments;
    const needsChoice=!!choices[key];
    let correct=false;
    if(needsChoice){
      correct=!!prompt&&!cards.length&&!tools.some(t=>['dari_answer','dari_submit','dari_plan_count'].includes(t))&&choices[key].every(re=>re.test(prompt));
    }else if(!prompt&&cards.length===1){
      correct=matches(answer,expected[key]);
    }
    let continuation;
    if(clarification&&events.some(delivered)){
      const reply=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===clarification.data.callId);
      const card=events.find(delivered);
      const testReply=key==='logic'?'先算且':key==='mode'?'分别统计':null;
      assert.ok(testReply&&reply.seq<card.seq&&reply.data.message.content[0].text.includes(testReply));
      const value=receipt(home,card).replaceAll('*','');
      assert.ok(matches(value,key==='logic'?expected.andFirst:expected.pair));
      continuation={value,firstMs:card.time-reply.time,...tokens(events.filter(e=>e.seq>reply.seq))};
    }
    return {question,key,candidates,attempts,rejected,direct,assisted,blocked,correct,needsChoice,hit,legacyPlan,asked:!!prompt,continuation,
      actual:prompt?JSON.parse(prompt).questions[0].question:answer.slice(0,400),expected:expected[key]??key,
      firstMs:first.time-start,decisionMs:end.time-start,steps:usage(main).length,childSteps:usage(children).length,
      childTokens:tokens(children).totalTokens,...tokens([...main,...children]),tools};
  });
  function metrics(rows){
    const totals=Object.fromEntries([...columns,'attempts','rejected','steps','childSteps','childTokens','firstMs','decisionMs'].map(k=>[k,sum(rows,k)]));
    const n=f=>rows.filter(f).length;
    assert.equal(totals.totalTokens,totals.inputTokens+totals.cacheReadTokens+totals.cacheWriteTokens+totals.outputTokens);
    return {cases:rows.length,correct:n(x=>x.correct),eligible:n(x=>!x.needsChoice),hits:n(x=>x.hit),direct:n(x=>x.direct),assisted:n(x=>x.assisted),blocked:n(x=>x.blocked),
      validHits:n(x=>x.hit&&x.correct),legacy:n(x=>x.legacyPlan),asked:n(x=>x.asked),correctChoices:n(x=>x.needsChoice&&x.correct),...totals};
  }
  const billed=tokens(data.flatMap(x=>x.events));
  for(const field of columns)assert.equal(billed[field],sum(measurements,field));
  return {model:'deepseek-official/deepseek-flash',db:await hash(join(home,'db.sqlite')),
    ontology:await hash(join(home,'current/ic-model.wasm')),plugin:await hash(join(home,'packages/dsh-plugin-dari/lib/index.mjs')),
    totals:metrics(measurements),focus:extra?undefined:metrics(measurements.slice(0,2)),measurements};
}
const [a,b]=process.argv.slice(2);
const before=await audit(a),after=await audit(b);
assert.equal(before.db,after.db);
assert.equal(before.ontology,after.ontology);
assert.notEqual(before.plugin,after.plugin);
console.log(JSON.stringify({before,after},null,2));
