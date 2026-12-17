// Offline validation of DSH deliveries, independent SQL and semantic proofs.
import {globSync,readFileSync,realpathSync} from 'node:fs';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {proveQuery} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
import cases from './g30-cases.json' with {type:'json'};
const home=process.argv[2],match=icInventory({},{});
const db=new DatabaseSync(join(home,'db.sqlite'),{readOnly:true});
const one=(expr,where='1')=>db.prepare('select '+expr+' as value from PhysicalServerView where '+where).get().value;
const top=expr=>db.prepare('select manufacturer, '+expr+' as v from PhysicalServerView group by manufacturer order by v desc,manufacturer asc limit 2').all().map(r=>[r.manufacturer,r.v]);
const expected={
  avg:one('avg(serviceDuration)'),sum:one('sum(serviceDuration)'),min:one('min(serviceDuration)'),
  dellMax:one('max(serviceDuration)',"manufacturer='戴尔'"),distinct:one('count(distinct manufacturer)'),
  topCount:top('count(distinct id)'),topAvg:top('avg(serviceDuration)'),
  hwAvg:one('avg(serviceDuration)',"manufacturer='华为'"),empty:one('avg(serviceDuration)','serviceDuration>10000'),
  choose:['平均值','总和','最小值','最大值'],count:one('count(distinct id)'),hwCount:one('count(distinct id)',"manufacturer='华为'")
};
db.close();
function verifyCard(answer,value){
  if(value===null)return answer==='无有效值';
  if(Array.isArray(value)){
    const lines=answer.split('\n').filter(l=>l.startsWith('|')).slice(2);
    return lines.length===value.length&&lines.every((line,i)=>{
      const [,label,n]=line.split('|').map(s=>s.trim());
      return label===value[i][0]&&Math.abs(Number(n)-value[i][1])<=0.005;
    });
  }
  return /^-?\d+(?:\.\d+)?(?: 台| 家)?$/.test(answer)&&Math.abs(parseFloat(answer)-value)<=0.005;
}
const logs=globSync(join(home,'sessions/*/*/*.zstd')).map(p=>{
  const [header,...events]=zstdDecompressSync(readFileSync(p)).toString().trim().split('\n').map(JSON.parse);
  return {header,events};
});
assert.equal(logs.filter(l=>!l.header.delegationDepth).length,cases.length);
const tokens=e=>e.filter(x=>x.type==='assistant/message'&&x.data.usage).reduce((n,x)=>n+x.data.usage.totalTokens,0);
const rows=cases.map(([question,k],i)=>{
  const {header,events:e}=logs.find(l=>!l.header.delegationDepth&&l.header.cwd===join(home,'trial-'+i));
  const config=e.find(x=>x.type==='request/header').data.header.config;
  assert.equal(header.agentPreset,'dari');
  assert.equal(config.provider,'deepseek-official');assert.equal(config.model,'deepseek-flash');
  assert.deepEqual(e.filter(x=>x.type==='user/message'&&x.data.source?.kind==='user').map(x=>x.data.content[0].text),[question]);
  const start=e.find(x=>x.type==='turn/start').time;
  const cards=e.filter(x=>x.data?.source?.kind==='push-to-user');
  const calls=e.filter(x=>x.type==='tool/call'),tools=calls.map(c=>c.data.name);
  const ask=calls.find(c=>c.data.name==='ask_user_question');
  const end=ask??e.find(x=>x.type==='turn/end');
  const observation={question,k,expected:expected[k],tools,firstMs:(cards[0]??ask??end).time-start,
    decisionMs:end.time-start,totalTokens:tokens(e)+logs.filter(x=>x.header.parentSession===header.id).reduce((n,v)=>n+tokens(v.events),0)};
  const route=match(question);
  if(k==='choose'){
    assert.equal(route.kind,'confirm');
    assert.deepEqual(tools,['ask_user_question']);assert.equal(cards.length,0);
    const options=JSON.parse(ask.data.arguments).questions[0].options.map(o=>o.label);
    assert.deepEqual([...options].sort(),[...expected[k]].sort());
    for(const option of options)assert.equal(match(question,option)?.kind,'query');
    return {...observation,options,correct:true};
  }
  assert.equal(cards.length,1);assert.ok(!ask);
  const call=calls.find(c=>['dari_plan_count','dari_answer'].includes(c.data.name));
  const msg=e.find(x=>x.type==='tool/result'&&x.data.message.toolCallId===call.data.callId).data.message;
  const receipt=msg.content[0].text;
  assert.ok(!msg.isError&&receipt.startsWith('Succeed'));
  assert.equal(receipt.match(/answer message: ([\w-]+)/)?.[1],cards[0].data.id);
  const plan=call.data.name==='dari_answer'?route:route.proposal.accept(JSON.parse(call.data.arguments));
  assert.equal(plan.kind,'query');
  const proof=proveQuery(plan.contract,plan.source);
  assert.equal(proof.status,'PROVEN');
  assert.ok(receipt.includes('\nSemantic PROVEN '+proof.fingerprint+'\nGenerated '+plan.semantic.operation+' '+plan.semantic.layout+' 1\nCapability '+plan.capability));
  const path=realpathSync(fileURLToPath(cards[0].data.source.href));
  assert.ok(path.startsWith(realpathSync(join(home,'attachments'))+sep));
  const actual=readFileSync(path,'utf8').trim().replaceAll('*','');
  return {...observation,plan:plan.semantic,proof:proof.fingerprint,actual,correct:verifyCard(actual,expected[k])};
});
const sum=key=>rows.reduce((n,x)=>n+x[key],0);
assert.equal(sum('totalTokens'),tokens(logs.flatMap(x=>x.events)));
const sha=file=>createHash('sha256').update(readFileSync(join(home,file))).digest('hex');
const totals={n:rows.length,correct:rows.filter(x=>x.correct).length,proven:rows.filter(x=>x.proof).length,
  firstMs:sum('firstMs')/rows.length,decisionMs:sum('decisionMs')/rows.length,totalTokens:sum('totalTokens')};
console.log(JSON.stringify({model:'deepseek-official/deepseek-flash',plugin:sha('packages/dsh-plugin-dari/lib/index.mjs'),
  ontology:sha('current/ic-model.wasm'),totals,rows},null,2));
