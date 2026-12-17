// Offline. Supply a deployed DSH home with the actual plugin worker and IC snapshot.
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {nativeRouter} from '../vendors/dari/packages/dari-model/src/native-route.ts';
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
  let text="有多少个站点？同时给出站点 ID 最小的五个站点的 ID 和名称。",rpcId='1';
  const session={id:'g38-local',snapshotEvents:()=>[{seq:1,type:'user/message',data:{
    source:{kind:'user',rpcId},content:[{type:'text',text}]}}]};
  host=createDariTools({knowledge,config:{},timeContext:{zones:new Map(),install(){}},
    nativeRoute:nativeRouter(new Map([["ic",read]]),{nativeOnMiss:true})});
  const run=name=>host.tools.find(t=>t.name===name).execute({src_path:'draft.dari'},{agent:{session}});
  assert.equal(host.route({agent:{session}}).nativeMiss,true);
  writeFileSync(join(root,'draft.dari'),`
data total = query_remote! {
  let s = from(ic::Site::SOURCE);
  let grouped = s |> group_by({});
  grouped |> project({n: count()}) |> into_opt()
};
data site_count = map_opt(total, $.n);
data sites = query_remote! {
  let s = from(ic::Site::SOURCE);
  let rows = s |> project({site_id:s.site_id,site_name:s.site_name});
  rows |> order_by(asc(rows.site_id)) |> top(5)
};
answer tree! {
  Answer [
    UseValue(ref = site_count),
    Table(data = sites, spec = {columns: [$.site_id,$.site_name],labels:{site_id:"ID",site_name:"名称"}})
  ]
};`);
  assert.match((await run('dari_check')).text,/Succeed/);
  const result=(await run('dari_submit')).text;
  const db=new DatabaseSync(settings.dataFile,{readOnly:true});
  try{
    const {n}=db.prepare('select count(distinct SITE_ID) n from V_SITE').get();
    assert.ok(result.includes('*'+n+'*'));
    const expected=db.prepare('select SITE_ID,NAME from V_SITE order by SITE_ID limit 5').all();
    const actual=result.split('\n').filter(line=>line.startsWith('| ')).slice(2);
    assert.deepEqual(actual,expected.map(r=>'| '+r.SITE_ID+' | '+r.NAME+' |'));
  }finally{db.close()}
  text='有多少个设备';
  await assert.rejects(run('dari_submit'),/AMBIGUOUS/);
  text='服务器里有多少台是甲乙生产的？';
  await assert.rejects(run('dari_submit'),/SEMANTIC_MISMATCH/);
  console.log('Fallback count and 5 rows verified. Ambiguous and mismatched submissions rejected.');
}finally{
  host?.dispose();
  rmSync(root,{recursive:true,force:true});
}
