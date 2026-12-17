// Dedicated IC trial only. Never mix batches or share a writable runtime.
import {requireTrialBudget} from './paid-trial-budget.mjs';
import {DshPort,connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {globSync,readFileSync,copyFileSync,mkdirSync,realpathSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import standard from './g38-cases.json' with {type:'json'};
import history from './g38-history.json' with {type:'json'};
const cases=process.argv.includes('--history')?history:standard;
import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const [mode,home,...indices]=process.argv.slice(2);
assert.equal(mode,'--paid');
assert.equal(realpathSync(join(home,'runtime')),join(home,'runtime'));
const policy=JSON.parse(readFileSync(join(home,'inference-budget.json')));
requireTrialBudget(policy,{batch:900000,session:900000,turn:300000,requests:8});
const hash=readFileSync(join(home,"runtime/pnpm-lock.yaml"),"utf8").match(/dsh-llm-deepseek@[^\n]+?: ([0-9a-f]{64})/)[1];
const adapter=globSync(join(home,'runtime/node_modules/.pnpm/@deepseek-ai+dsh-llm-deepseek@*/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js')).filter(path=>path.includes(hash.slice(0,32)));
assert.equal(adapter.length,1);
assert(readFileSync(adapter[0],'utf8').includes('lease = budget.reserve'));
const address=new URL(readFileSync(join(home,'token'),'utf8').trim());
assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname)&&address.port===basename(join(home,'..')));
const cred=await connect(address);
const client=new DshPort(()=>cred);
function ledger(){
  const db=new DatabaseSync(join(home,'inference-budget.sqlite'),{readOnly:true});
  try{return db.prepare('SELECT coalesce(sum(coalesce(used,reserved)),0) tokens,count(*) n FROM charges WHERE batch=?').get(policy.batchId);}
  finally{db.close();}
}
const port=basename(join(home,'..'));
const group=execFileSync('systemctl',['--user','show','g38-'+port,'-p','ControlGroup','--value'],{encoding:'utf8'}).trim();
assert(group.endsWith('/g38-'+port+'.service'));
function sample(){
  const pids=readFileSync('/sys/fs/cgroup'+group+'/cgroup.procs','utf8').trim().split(/\s+/);
  let kb=0;
  for(const pid of new Set(pids)){
    try{kb+=Number(readFileSync('/proc/'+pid+'/status','utf8').match(/^VmRSS:\s+(\d+)/m)?.[1]??0);}
    catch(e){if(e.code!=='ENOENT')throw e;}
  }
  if(kb)appendFileSync(join(home,'memory.jsonl'),JSON.stringify([Date.now(),kb])+'\n');
}
assert(!existsSync(join(home,'memory.jsonl')));
sample();
const timer=setInterval(sample,200);
timer.unref();
for(const arg of indices.filter(i=>i!=='--history')){
  const i=Number(arg),cwd=join(home,'trial-'+i);
  if(existsSync(cwd))continue;
  mkdirSync(cwd);copyFileSync(join(home,'IC/dari.json'),join(cwd,'dari.json'));
  const {sessionId:id}=await client.createSession({cwd,agentPreset:'dari'});
  for(const [q] of cases[i]){
    const rpc=crypto.randomUUID();
    if(existsSync(join(home,'inference-budget.sqlite'))&&ledger().tokens>=policy.batch)process.exit(2);
    await client.sendPrompt(id,rpc,q);
    for(let j=0;;j++){
      assert(j<320,'No response');
      await delay(500);
      const file=globSync(join(home,'sessions/*/*/*.zstd')).find(p=>p.includes(id));
      if(!file)continue;
      const events=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
      const k=events.findIndex(e=>e.data?.source?.rpcId===rpc);
      if(k<0)continue;
      const turn=events.slice(k);
      const end=turn.find(e=>e.type==='turn/end'||e.type==='approval/asked'||e.type==='tool/call'&&e.data.name==='ask_user_question');
      if(!end)continue;
      console.log(i,end.data.reason?.kind??end.type,turn.filter(e=>e.type==='tool/call').map(e=>e.data.name),ledger());
      sample();
      if(end.type!=='turn/end'||end.data.reason.kind!=='completed'){
        if(end.data.name==='ask_user_question'&&cases[i].at(-1)[0]===q)break;
        throw Error('TURN_STOPPED');
      }
      break;
    }
  }
}
