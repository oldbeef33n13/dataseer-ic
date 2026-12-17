import {DshPort,connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {globSync,readFileSync,copyFileSync,mkdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {zstdDecompressSync} from 'node:zlib';
import original from './g26-cases.json' with {type:'json'};

const extra=process.argv.includes("--extra");
const cases=extra?(await import("./g29-extra.json",{with:{type:"json"}})).default:process.argv.includes("--holdout")?(await import("./g26-holdout.json",{with:{type:"json"}})).default:original;
import assert from 'node:assert/strict';

const [mode,home,peer]=process.argv.slice(2);
assert.ok(peer);
function budget(){
  let tokens=0;
  for(const dir of new Set([home,...peer.split(",")])){
    for(const path of globSync(join(dir,'sessions/*/*/*.zstd'))){
      const events=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
      for(const e of events)if(e.type==='assistant/message'&&e.data.usage){
        const n=e.data.usage.totalTokens;
        assert.ok(Number.isSafeInteger(n)&&n>=0);
        tokens+=n;
      }
    }
  }
  console.log('logged',tokens);
  return tokens<1_000_000;
}
assert.equal(mode,'--paid');
assert.equal(globSync(join(home,'sessions/*/*/*.zstd')).length,0);
const address=new URL(readFileSync(join(home,'token'),'utf8').trim());
assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname)&&address.port===basename(join(home,'..')));
const cred=await connect(address);
const client=new DshPort(()=>cred);
async function lane(n){
 for(let i=n;i<cases.length;i+=3){
  if(!budget())return;
  const cwd=join(home,'trial-'+i);
  mkdirSync(cwd);
  copyFileSync(join(home,'IC/dari.json'),join(cwd,'dari.json'));
  const {sessionId:id}=await client.createSession({cwd,agentPreset:'dari'});
  console.log(new Date().toISOString(),i,id);
  if(!budget())return;
  await client.sendPrompt(id,crypto.randomUUID(),cases[i][0]);
  for(let j=0;j<300;j++){
    await delay(1000);
    const path=globSync(join(home,'sessions/*/*/*.zstd')).find(p=>p.includes(id));
    if(path){
      const events=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
      if(events.some(e=>e.type==='turn/end'||e.type==='approval/asked'||e.type==='tool/call'&&e.data.name==='ask_user_question')){
        console.log('done',i,events.filter(e=>e.type==='tool/call').at(-1)?.data.name);
        break;
      }
    }
    assert.ok(j<299,'Timeout');
  }
 }
}
await Promise.all([0,1,2].map(lane));
