import {proveQuery} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
import {recover} from "./g39-archive.mjs";
// Offline. Supply a deployed DSH home with the actual plugin worker and IC snapshot.
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {nativeRouter} from '../vendors/dari/packages/dari-model/src/native-route.ts';
import {readFileSync} from "node:fs";
const home=process.env.DSH_HOME,root=mkdtempSync(join(tmpdir(),'g39-'));
let host;
try{
  // PluginWorker resolves the built entry relative to its module.
  cpSync('vendors/dari/packages/dari-model/src',join(root,'src'),{recursive:true});
  symlinkSync(resolve('vendors/dari/node_modules'),join(root,'node_modules'),'dir');
  symlinkSync(join(home,'packages/dsh-plugin-dari/lib/index.mjs'),join(root,'src/index.mjs'));
  const {createDariTools}=await import(pathToFileURL(join(root,'src/dari-tools.ts')));
  const settings={domain:'ic',dataFile:join(home,'db.sqlite'),model:join(home,'current/ic-model.wasm')};
  const knowledge={ensureWorkspace:()=>({root,settings})};
  const audit=join(process.argv[2],'audit');
  const data=JSON.parse(readFileSync(join(audit,'evidence.json')));
  const drafts=recover(process.argv[2],data);
  const router=nativeRouter(new Map([['ic',icInventory(knowledge,{})]]),{nativeOnMiss:true});
  const zones=new WeakMap();
  host=createDariTools({knowledge,config:{},timeContext:{zones,install(){}},nativeRoute:router});
  const tool=host.tools.find(x=>x.name==='dari_check');
  assert.equal(Object.keys(data).length,601);
  for(const [key,row] of Object.entries(data)){
    const events=row.task.map((text,seq)=>({seq,type:'user/message',data:{source:{kind:'user',rpcId:key+'/'+seq},content:[{type:'text',text}]}}));
    const session={id:key,snapshotEvents:()=>events};
    zones.set(session,{kind:"resolved",timeZone:"Asia/Shanghai"});
    const decision=router(session,'ic');
    const source=drafts.get(key)??row.source.at(-1);
    let status;
    if(decision?.kind==='confirm')status='confirm';
    else if(decision?.kind==='plan')status='plan';
    else if(!source||source.includes('审阅摘取')||!source.includes('query_remote!'))status='unavailable';
    else try{
      writeFileSync(join(root,'draft.dari'),source);
      const result=decision?.kind==='query'
        ?await host.tools.find(x=>x.name==='dari_answer').execute({},{agent:{session}})
        :await tool.execute({src_path:'draft.dari'},{agent:{session}});
      if(decision?.kind==='query'){
        assert(result.text.includes('Capability '+decision.capability));
        assert.equal(proveQuery(decision.contract,decision.source).status,'PROVEN');
        assert.match(result.text,/Answer delivery unavailable/);
        status='regenerated';
      }else status=result.text.startsWith('Succeed')?'checked':'rejected';
    }catch(e){status='error:'+String(e.message).slice(0,75)}
    console.log(JSON.stringify({key,status}));
  }
}finally{
  host?.dispose();rmSync(root,{recursive:true,force:true});
}
