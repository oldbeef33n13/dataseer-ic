// Dedicated local trials. Each arm has an isolated ledger and a fresh workspace per chain.
import {DshPort,connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {readFileSync,writeFileSync,globSync,realpathSync,mkdirSync,copyFileSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {requireTrialBudget} from './paid-trial-budget.mjs';
import cases from './g39-cases.json' with {type:'json'};
const [mode,home]=process.argv.slice(2);
assert.equal(mode,'--paid');
const port=basename(join(home,'..'));
const supplement=port==='18167';
assert(['18165','18166','18167'].includes(port));
if(supplement){
 assert.equal(process.argv[4],'--supplement');
 let consumed=0;
 for(const arm of ['18165','18166']){
   const db=new DatabaseSync(join(home,'../..',arm,'dsh','inference-budget.sqlite'),{readOnly:true});
   const usage=db.prepare('select count(*) n,sum(coalesce(used,reserved)) tokens from charges').get();
   assert(usage.n>0);
   consumed+=usage.tokens;
   db.close();
 }
 assert(consumed+900000<=4800000);
}
assert.equal(realpathSync(join(home,'runtime')),join(home,'runtime'));
const policy=JSON.parse(readFileSync(join(home,'inference-budget.json')));
requireTrialBudget(policy,{turn:300000,session:2400000,batch:2400000});
assert.equal(policy.batchId,'g39-'+port);
assert.equal(policy.requests,null);
if(supplement)assert.equal(policy.batch,900000);
assert.equal(cases.flat().length,16);
assert.equal(createHash('sha256').update(readFileSync(new URL('./g39-cases.json',import.meta.url))).digest('hex'),'292959ddc6d30c7634990d4825f707c22c28f183b81ac2ac923b6b4c237a54e9');
const address=new URL(readFileSync(join(home,'token'),'utf8').trim());
assert.equal(address.origin,'http://127.0.0.1:'+port);
const cred=await connect(address),client=new DshPort(()=>cred);
const ledger=new DatabaseSync(join(home,'inference-budget.sqlite'),{readOnly:true});
const usage=()=>ledger.prepare('SELECT coalesce(sum(coalesce(used,reserved)),0) tokens FROM charges').get().tokens;
let n=0;
for(const [i,chain] of cases.entries()){
 const position=cases.slice(0,i).flat().length+1;
 if(supplement&&![1,14,16].includes(position))continue;
 n=position-1;
 const cwd=join(home,'chain-'+i);
 if(existsSync(cwd))throw Error('Refusing duplicate trial');
 mkdirSync(cwd);copyFileSync(join(home,'IC/dari.json'),join(cwd,'dari.json'));
 const {sessionId:id}=await client.createSession({cwd,agentPreset:'dari'});
 const replied=new Set();
 let kind;
 const cancel=client.subscribe(id,async event=>{
  if(event.type!=='question-raised'||replied.has(event.pendingId))return;
  const q=event.questions[0],choice='六域设备（含无源分光器）';
  if(kind==='devices'&&event.questions.length===1&&q.options.includes(choice)){
   replied.add(event.pendingId);
   await client.answerQuestion(id,event.pendingId,{[q.id]:choice});
  }
 });
 await delay(600);
 for(const [question,goal] of chain){
  kind=goal;
  if(usage()+policy.turn>policy.batch)process.exit(0);
  const rpc=crypto.randomUUID();n++;
  writeFileSync(join(home,'issued-'+n+'.json'),JSON.stringify({rpc,id}),{flag:'wx'});
  await client.sendPrompt(id,rpc,question);
  for(let t=0;;t++){
   assert(t<360,'Timeout');
   await delay(400);
   const file=globSync(join(home,'sessions/*/'+id+'/*.zstd'))[0];
   if(!file)continue;
   let events;
   try{events=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse)}catch{continue}
   const k=events.findIndex(x=>x.data?.source?.rpcId===rpc);
   if(k<0)continue;
   const turn=events.slice(k);
   const done=turn.find(x=>x.type==='turn/end'||x.type==='approval/asked'||
    goal!=='devices'&&x.type==='tool/call'&&x.data.name==='ask_user_question');
   if(!done)continue;
   console.log(n,done.data.reason?.kind??done.type,usage(),turn.filter(x=>x.type==='tool/call').map(x=>x.data.name).join(' '));
   break;
  }
 }
 cancel();
}
process.exit(0);
