// Offline. Supply a deployed DSH home with the actual plugin worker and IC snapshot.
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {nativeRouter} from '../vendors/dari/packages/dari-model/src/native-route.ts';
import cases from './g26-cases.json' with {type:'json'};
const home=resolve(process.argv[2]),root=mkdtempSync(join(tmpdir(),'g28-'));
let host;
try{
  // PluginWorker resolves the built entry relative to its module.
  cpSync('vendors/dari/packages/dari-model/src',join(root,'src'),{recursive:true});
  symlinkSync(resolve('vendors/dari/node_modules'),join(root,'node_modules'),'dir');
  symlinkSync(join(home,'packages/dsh-plugin-dari/lib/index.mjs'),join(root,'src/index.mjs'));
  const {createDariTools}=await import(pathToFileURL(join(root,'src/dari-tools.ts')));
  const settings={domain:'ic',dataFile:join(home,'db.sqlite'),model:join(home,'current/ic-model.wasm')};
  const knowledge={ensureWorkspace:()=>({root,settings})};
  const read=icInventory(knowledge,{});
  let text=cases[8][0],rpcId='1';
  const session={id:'g28-local',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
    source:{kind:'user',rpcId},content:[{type:'text',text}]}}]};
  host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},
    nativeRoute:nativeRouter(new Map([['ic',read]]))});
  const run=name=>host.tools.find(t=>t.name===name).execute({src_path:'draft.dari'},{agent:{session}});
  const good=read(text).proposal.contract.reference;
  const file=join(root,'draft.dari');
  writeFileSync(file,good);
  const checked=await run('dari_check');
  assert.match(checked.text,/Semantic PROVEN [a-f0-9]{64}/);
  writeFileSync(file,good.replace('d.manufacturer == "华为"','contains(d.manufacturer, "华为")'));
  await assert.rejects(run('dari_submit'),/SEMANTIC_MISMATCH/);
  writeFileSync(file,good);
  const pending=run('dari_check');
  rpcId='2';
  await assert.rejects(pending,/STALE_INTENT/);
  text='服务器里有多少台是甲乙生产的？';
  await assert.rejects(run('dari_submit'),/SEMANTIC_MISMATCH/);
  console.log('Real IC check passed. Post-check mutation, in-flight turn change and replay rejected.');
}finally{
  host?.dispose();
  rmSync(root,{recursive:true,force:true});
}
