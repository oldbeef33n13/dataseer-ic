// Dedicated IC trial only. Never mix batches or share a writable runtime.
import {requireTrialBudget} from './paid-trial-budget.mjs';
import {DshPort,connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {globSync,readFileSync,copyFileSync,mkdirSync,realpathSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import cases from './g34-cases.json' with {type:'json'};
import assert from 'node:assert/strict';

const [mode,home,...indices]=process.argv.slice(2);
assert.equal(mode,'--paid');
assert.equal(realpathSync(join(home,'runtime')),join(home,'runtime'));
const policy=JSON.parse(readFileSync(join(home,'inference-budget.json')));
requireTrialBudget(policy,{batch:300000,turn:100000,requests:8});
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
for(const arg of indices){
  const i=Number(arg);
  const q=i===10?'江州市澄川精密制造有限公司，请按站点列出网络设备厂商分布，并分别列出每个厂商的型号分布。':cases[i][0];
  const cwd=join(home,'trial-'+i);
  if(existsSync(cwd))continue;
  mkdirSync(cwd);copyFileSync(join(home,'IC/dari.json'),join(cwd,'dari.json'));
  const {sessionId:id}=await client.createSession({cwd,agentPreset:'dari'});
  const before=existsSync(join(home,'inference-budget.sqlite'))?ledger():{tokens:0,n:0};
  if(before.tokens>=policy.batch)break;
  await client.sendPrompt(id,crypto.randomUUID(),q);
  for(let j=0;j<160;j++){
    await delay(1000);
    const file=globSync(join(home,'sessions/*/*/*.zstd')).find(p=>p.includes(id));
    if(!file){assert(j<159,'No session log');continue;}
    const events=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
    const end=events.find(e=>e.type==='turn/end'||e.type==='approval/asked'||e.type==='tool/call'&&e.data.name==='ask_user_question');
    if(!end){assert(j<159,'No response');continue;}
    const after=ledger();
    console.log(i,end.data.reason?.kind??end.type,events.filter(e=>e.type==='tool/call').map(e=>e.data.name),after);
    if(end.data.reason?.kind==='error'||after.n<=before.n)process.exitCode=2;
    break;
  }
  if(process.exitCode)break;
}
