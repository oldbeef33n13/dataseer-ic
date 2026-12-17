// Read-only replay. Never run archived application code or submit archived queries.
import {globSync,readFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {nativeRouter} from '../vendors/dari/packages/dari-model/src/native-route.ts';
import {proveQuery} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
import {statusRequest} from '../vendors/dari/packages/dari-model/src/adapters/ic/status-request.ts';
const dir=process.argv[2], read=p=>JSON.parse(readFileSync(join(dir,p),'utf8'));
const evidence=read('audit/evidence.json'),scores=read('audit/verdicts.json');
const valid=new Map(read('audit/ledger.json').filter(x=>x.finish==='completed'&&!x.invalid&&x.id!=='_OPENING').map(x=>[x.session+'/'+x.id+'_'+x.step,x]));
const sessions=new Map(read('exam-service/state.json').state.sessions);
const router=nativeRouter(new Map([['ic',icInventory({}, {})]]),{nativeOnMiss:true});
const output=[];
for(const path of globSync(join(dir,'dsh/sessions/*/*/*.zstd'))){
 const [header,...events]=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
 if(header.delegationDepth||!header.cwd)continue;
 const name=basename(header.cwd), plan=sessions.get(name)?.plan;
 if(!plan)continue;
 let i=-1;
 const session={id:header.id,snapshotEvents:()=>history}, history=[];
 for(const event of events){
  history.push(event);
  if(event.type==='turn/start')i++;
  if(event.type!=='turn/end'||!plan[i])continue;
  const q=plan[i],key=q.task_id+'_'+q.question_number;
  if(!valid.has(name+'/'+key))continue;
  const user=history.findLastIndex(x=>x.data?.source?.rpcId&&x.data.source.kind==='user');
  assert(user>=0,key);
  const raw=history[user].data.content.map(x=>x.text).join('');
  assert.equal(raw.trim(),q.text.trim(),key);
  const before=router({id:header.id,snapshotEvents:()=>history.slice(0,user+1)},'ic');
  const result=router(session,'ic');
  const source=evidence[key].source.at(-1);
  const contract=result?.contract??result?.proposal?.contract;
  const proof=!contract?'none':!source||source.includes('审阅摘取')||!source.includes('query_remote!')?'missing':proveQuery(contract,source).status;
  const owner=statusRequest(session,'ic');
  const route=result?.kind==='manual'||!result?
    owner?'intent':result?.proofRequired?'blocked':result?.proposal?
      result.nativeMiss?'nativeCandidate':contract?'guardedCandidate':'blocked':'native':
      result.kind;
  output.push({key,scopeCandidate:!!result?.proposal?.scopePossible,prior:scores[key].v,route,initial:before?.kind??'native',proof,follow:q.question_number>0,
   clarified:history.slice(user).some(x=>x.type==='tool/call'&&x.data.name==='ask_user_question')});
 }
}
assert.equal(new Set(output.map(x=>x.key)).size,601);assert.equal(output.length,601);
console.log(JSON.stringify(output.sort((a,b)=>a.key.localeCompare(b.key))));
