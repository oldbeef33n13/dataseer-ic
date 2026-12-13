import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createServiceHandler} from '../vendors/dari/packages/dari/src/service.ts';
import {createIntegration,planTablePage,tableQuery,snapshotProfiles} from '../vendors/dari/packages/dari-model/src/index.ts';
import {preflightInteractions} from '../vendors/dari/packages/dari-model/src/interaction-preflight.ts';
import {check} from '../vendors/dari/packages/dari-core/src/index.ts';

const model=process.argv[2]||'vendors/lab-ontology/dist/ic-model.wasm';
const tmp=mkdtempSync(join(tmpdir(),'ic-link-table-'));
const database=join(tmp,'links.sqlite');
const db=new DatabaseSync(database);
const source=readFileSync(new URL('fixtures/link-navigation.dari',import.meta.url),'utf8');
const peers=`data peers=query_remote! {
 let l=from(ic::PHYSICAL_LINK);
 let p=l |> project({
   wire:l.physical_link_name,
   local:case_when((l.physical_link_a_ne_name=="核心") |> unwrap_or(False),l.a_port_name,l.physical_link_z_port_name),
   peer:case_when((l.physical_link_a_ne_name=="核心") |> unwrap_or(False),l.physical_link_z_ne_name,l.physical_link_a_ne_name),
   remote:case_when((l.physical_link_a_ne_name=="核心") |> unwrap_or(False),l.physical_link_z_port_name,l.a_port_name)
 });
 p |> order_by(asc(p.wire)) |> top(4)
};
answer tree! {Answer[Table(data=peers)]};`;
let backend,replay;
try{
 db.exec(`CREATE TABLE EnterpriseNetworkLTP(id TEXT PRIMARY KEY,refParentNE TEXT,name TEXT);
 CREATE TABLE EnterprisePhysicalLink(id TEXT PRIMARY KEY,name TEXT,linkStatus INTEGER,
  aNeResId TEXT,aNeName TEXT,aPortDn TEXT,aPortName TEXT,zNeResId TEXT,zNeName TEXT,zPortDn TEXT,zPortName TEXT);
 INSERT INTO EnterpriseNetworkLTP VALUES
 ('private-core','private-0','GE1'),('private-edge1','private-1','GE1'),('private-edge2','private-2','GE1');`);
 const insert=db.prepare('INSERT INTO EnterprisePhysicalLink VALUES(?,?,0,?,?,?,?,?,?,?,?)');
 for(let i=0;i<130;i++){
  const core=['private-0','核心','private-core','GE1'];
  const edge=['private-'+(i%2+1),'同名设备',i===2?'private-missing':i===3?'private-edge1':'private-edge'+(i%2+1),'GE1'];
  insert.run('private-wire-'+i,'链路-'+String(i).padStart(3,'0'),...i%2?[...edge,...core]:[...core,...edge]);
 }
 backend=await createIntegration({model,database});
 const handler=b=>createServiceHandler(b,undefined,planTablePage,undefined,undefined,snapshotProfiles);
 const resolve=(b,source)=>handler(b)({method:'resolve',source,contextContractId:b.options.contextContractId});
 const delivered=await resolve(backend,source);
 const plan={...delivered.tableAction,internalProfiles:true};
 assert.equal(plan.total,130);
 const get=(page,index)=>page.internalEntities.find(e=>e.index===index).ids;
 const page=tableQuery(backend,source,plan,0,false);
 assert.deepEqual(page.internalEntities.map(e=>[e.index,e.domain]),[[2,'link'],[0,'device'],[1,'port'],[3,'device'],[4,'port']]);
 assert.deepEqual(get(page,0).slice(0,2),['private-0','private-2']);
 assert.deepEqual(get(page,3).slice(0,2),['private-1','private-0']);
 assert.equal(get(page,4)[2],null); // port not present
 assert.equal(get(page,1)[3],null); // port belongs to another device
 assert.equal(get(page,2)[3],'private-wire-3');
 assert.equal(tableQuery(backend,source,{...plan,search:'private-'},0,false).total,0);
 const opts={...plan,search:'链路-0',size:10,sort:[{field:'column_3',direction:'desc'}]};
 const filtered=tableQuery(backend,source,opts,1,false);
 assert.equal(filtered.total,100);
 assert.equal(filtered.rows[0][2],'链路-089');
 assert.equal(get(filtered,2)[0],'private-wire-89');
 assert.equal(get(filtered,1)[0],'private-edge2');
 const off=source.replace('answer tree!', 'interaction! { on lines.a_device in wires {open_profile(mode:off);} } answer tree!');
 const message=preflightInteractions(check(off,backend.checker,backend.options));
 assert.match(message,/a_device 已关闭档案/);
 assert.match(message,/z_device 设备档案候选/);
 assert.match(message,/line 物理链路详情候选/);
 backend.bridge.startProofs();
 tableQuery(backend,source,opts,1,true);
 await handler(backend)({method:'check',source:peers});
 replay=await createIntegration({database,proofs:structuredClone(backend.bridge.proofs())});
 backend.bridge.resetProofs();
 assert.deepEqual(tableQuery(replay,source,structuredClone(opts),1,false),filtered);
 const result=await resolve(replay,peers);
 const [block]=result.tableBlocks;
 assert.doesNotMatch(JSON.stringify([block.preview,result.dataDocument,result.answer]),/__dari_|private-/);
 assert.deepEqual(get(block.profiles,1),Array(4).fill('private-core'));
 assert.deepEqual(get(block.profiles,2),['private-1','private-2','private-1','private-2']);
 assert.deepEqual(get(block.profiles,3),['private-edge1','private-edge2',null,null]);
 console.log('实体导航通过，覆盖 A/Z 双端、同名设备及端口、缺失和矛盾引用、条件换向、筛选翻页、列级关闭与回放');
}finally{
 await replay?.close();await backend?.close();db.close();unlinkSync(database);rmdirSync(tmp);
}
