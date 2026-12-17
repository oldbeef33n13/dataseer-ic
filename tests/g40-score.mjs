import assert from 'node:assert/strict';
import {readFileSync,globSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import cases from './g40-cases.json' with {type:'json'};
import {check} from './g37-reference.mjs';
const home=process.argv[2],json=f=>JSON.parse(readFileSync(f));
const db=new DatabaseSync(join(home,'db.sqlite'),{readOnly:true});
const ledger=new DatabaseSync(join(home,'inference-budget.sqlite'),{readOnly:true});
const count=(table,key='id',where='')=>db.prepare('select count(distinct '+key+') n from '+table+' '+where).get().n;
const domains=['EntNetworkElementView','PhysicalServerView','HuaweiStorageDevice','EntPonElement','FCSwitchDevice','EntCollaborationElement'];
const expected={devices:[domains.reduce((s,d)=>s+count(d),0)],site:[count('V_SITE','SITE_ID')],pair:domains.slice(0,2).map(d=>count(d)),server:[count(domains[1])],filter:[count('V_SITE','SITE_ID',"where instr(NAME,'园区')>0")]};
const out=[];
for(const [index,q] of cases.flat().entries()){
 const n=index+1,path=join(home,'issued-'+n+'.json');
 if(!existsSync(path))continue;
 const {rpc,id}=json(path);
 const log=globSync(join(home,'sessions/*/'+id+'/*.zstd'))[0];
 const all=zstdDecompressSync(readFileSync(log)).toString().trim().split('\n').map(JSON.parse);
 const k=all.findIndex(x=>x.data?.source?.rpcId===rpc);
 assert.equal(all[k].data.content[0].text,q[0]);
 const start=all.slice(0,k).findLast(x=>x.type==='turn/start');
 let e=all.slice(k);
 const end=e.find(x=>x.type==='turn/end');
 if(end)e=e.slice(0,e.indexOf(end)+1);
 const calls=e.filter(x=>x.type==='tool/call'),steps=e.filter(x=>x.type==='assistant/message');
 assert(steps.every(x=>x.data.message.source.model==='deepseek-flash'));
 const params=[id,start.data.turn];
 const charges=ledger.prepare('select started,reserved,used,status,session from charges where root=? and turn=? order by started').all(...params);
 const pending=charges.filter(x=>x.status==='unconfirmed');
 assert(charges.length&&charges.every(x=>x.status==='settled'&&Number.isSafeInteger(x.used)||x.status==='unconfirmed'&&x.used===null));
 if(pending.length)assert.equal(end?.data.reason.kind,'error');
 const sum=rows=>rows.reduce((s,x)=>s+x.used,0);
 assert.equal(sum(charges.filter(c=>c.session===id)),steps.reduce((s,x)=>s+x.data.usage.totalTokens,0));
 const stops=ledger.prepare('select reason from stops where root=? and turn=?').all(...params);
 const projections=ledger.prepare('select removed,bytes from projections where root=? and turn=?').all(...params);
 const ask=calls.find(x=>x.data.name==='ask_user_question');
 const cards=e.filter(x=>x.type==='user/message'&&x.data.source?.kind==='push-to-user');
 const card=cards[0],names=calls.map(x=>x.data.name);
 const native=names.some(name=>['skill','dari_kg_discover','dari_kg_info','dari_submit'].includes(name));
 const done=end?.data.reason.kind==='completed';
 const elapsed=x=>x?x.time-start.time:null;
 const r={n,native,tools:names,requests:charges.length,tokens:sum(charges),stop:stops[0]?.reason,first:elapsed(card??ask),ms:elapsed(end??ask),projections,done,correct:false};
 r.reserved=pending.reduce((s,x)=>s+x.reserved,0);
 const main=charges.filter(c=>c.session===id&&c.status==='settled');
 assert.equal(main.length,steps.length);
 r.helperTokens=r.tokens-sum(main);
 r.timeoutMs=pending.length?end.time-pending[0].started:0;
 r.cacheRead=steps.reduce((s,x)=>s+x.data.usage.cacheReadTokens,0);
 r.modelMs=steps.reduce((s,x,i)=>s+x.time-main[i].started,0);
 r.preview=e.some(x=>x.type==='tool/result'&&x.data.message.content.some(b=>b.text?.startsWith('已联查 discover + info')));
 r.knowledgeCalls=names.filter(t=>t==='dari_vocab'||t.startsWith('dari_kg_')).length;
 // Disjoint wall-clock phases. Include decision time up to each tool in its phase.
 const stage=r.stages={knowledge:0,draft:0,check:0,submit:0,other:0,finish:0};
 let prev=start.time;
 for(const call of calls){
   const name=call.data.name;
   const result=e.find(x=>x.type==='tool/result'&&x.data.message.toolCallId===call.data.callId);
   const until=Math.max(prev,result?.time??call.time);
   const phase=name==='dari_vocab'||name==='skill'||name.startsWith('dari_kg_')||name==='dari_capability'?'knowledge':
     ['write','edit','glob','read','working_directory'].includes(name)?'draft':
     name==='dari_check'?'check':['dari_submit','dari_answer'].includes(name)?'submit':'other';
   stage[phase]+=until-prev;
   prev=until;
 }
 stage.wait=pending.length?Math.min(r.timeoutMs,r.ms-(prev-start.time)):0;
 stage.finish=r.ms-(prev-start.time)-stage.wait;
 assert(stage.finish>=0);
 try{
   if(q[1]==='ask'){
     const text=ask?JSON.parse(ask.data.arguments).questions.map(x=>x.question).join(''):steps.at(-1).data.message.content.filter(b=>b.type==='text').map(b=>b.text).join('');
     assert(!cards.length&&/健康/.test(text)&&/分母/.test(text)&&/时间|时点|周期/.test(text)&&!stops.length);
     r.clarified=true;
   }else{
     assert.equal(cards.length,1);
     const result=e.find(x=>x.type==='tool/result'&&!x.data.message.isError&&x.data.message.content[0]?.text?.includes('- answer message: '+card.data.id+'\n'));
     const issued=calls.find(x=>x.data.callId===result?.data.message.toolCallId);
     assert(issued);r.tool=issued.data.name;
     const text=readFileSync(new URL(card.data.source.href),'utf8');
     const table=card.data.source.interaction&&json(new URL(card.data.source.interaction.href)).table;
     if(q[1]==='sql'){
       assert.match(q[2],/^select /);
       const rows=db.prepare(q[2]).all().map(row=>Object.values(row).map(String));
       assert(rows.length);
       if(table){
         assert.equal(table.total,rows.length);
         assert.deepEqual(table.rows,rows);
       }else{
         const lines=text.split('\n').filter(s=>s.startsWith('|')).slice(2);
         assert.deepEqual(lines,rows.map(row=>'| '+row.join(' | ')+' |'));
       }
     }else if(q[1]==='sites'){
       assert(['asc','desc'].includes(q[3]));
       const rows=db.prepare('select SITE_ID, NAME from V_SITE order by SITE_ID '+q[3]+' limit ?').all(q[2]).map(x=>[x.SITE_ID,x.NAME]);
       if(table){assert.deepEqual(table.rows,rows);assert.equal(table.total,rows.length);}
       else assert.deepEqual(text.split('\n').filter(s=>s.startsWith('| V_SITE-')),rows.map(row=>'| '+row.join(' | ')+' |'));
       if(n===1)assert(new RegExp('(?:^|[^0-9])'+expected.site[0]+'(?![0-9])').test(text.split('|')[0]));
     }else if(expected[q[1]]){
       assert.deepEqual([...text.replace(/(\d),(?=\d{3})/g,'$1').matchAll(/\d+/g)].map(x=>Number(x[0])),expected[q[1]]);
       if(q[1]==='devices')assert(ask&&e.some(x=>x.type==='tool/result'&&x.data.message.toolCallId===ask.data.callId&&JSON.stringify(x.data.message.content).includes('六域设备（含无源分光器）')));
       if(q[1]==='pair')assert(/网络设备.*232[\s\S]*服务器.*198/.test(text));
     }else check(db,table,q);
     r.data=true;
   }
   r.correct=r.clarified===true||done;
 }catch(err){r.failure=err.code??err.name}
 out.push(r);
}
assert.equal(out.reduce((s,r)=>s+r.tokens,0),ledger.prepare('select sum(used) n from charges').get().n);
assert.equal(out.reduce((s,r)=>s+r.tokens+r.reserved,0),ledger.prepare('select sum(coalesce(used,reserved)) n from charges').get().n);
console.log(JSON.stringify(out,null,2));
