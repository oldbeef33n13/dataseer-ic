import assert from 'node:assert/strict';
import {mkdtempSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createServiceHandler} from '../vendors/dari/packages/dari/src/service.ts';
import {createIntegration, planTablePage, tableQuery} from '../vendors/dari/packages/dari-model/src/index.ts';
import {check,canLinkCategory} from '../vendors/dari/packages/dari-core/src/index.ts';
import {canPage,profileField} from '../vendors/dari/packages/dari-model/src/table-page.ts';
import {preflightInteractions} from '../vendors/dari/packages/dari-model/src/interaction-preflight.ts';

const model=process.argv[2]||'vendors/lab-ontology/dist/ic-model.wasm';
// The compiler lowers a fallback over five optional joins to a projection
// wrapper. Its alarm CSN is a tie breaker and must never leak into a search.
const source=`
data minimum=8;
data levels=query_remote! {
 let a=from(ic::CurrentAlarm::SOURCE);
 let selected=a |> filter(a.alarm_csn > minimum);
 let g=selected |> group_by({severity:a.alarm_severity});
 let counts=g |> project({severity:g.severity,n:count()});
 counts |> order_by(asc(counts.severity))
};
data first=query_remote! {
 let a=from(ic::CurrentAlarm::SOURCE);
 let rows=a |> filter(a.alarm_csn > minimum)
   |> project({number:a.identifier,severity:a.alarm_severity,csn:a.alarm_csn});
 rows |> order_by(desc(rows.csn)) |> truncate(110)
};
data details=query_remote! {
 let a=from(ic::CurrentAlarm::SOURCE);
 let net=from(ic::NetworkDevice::SOURCE);
 let srv=from(ic::ServerDevice::SOURCE);
 let sto=from(ic::StorageDevice::SOURCE);
 let fcs=from(ic::FcSwitch::SOURCE);
 let pon=from(ic::PonDevice::SOURCE);
 let joined=a |> filter(a.alarm_csn > minimum)
  |> connect(allow_none(ic::ALARM_MAIN_NETWORK_DEVICE),a,net)
  |> connect(allow_none(ic::ALARM_MAIN_SERVER_DEVICE),a,srv)
  |> connect(allow_none(ic::ALARM_MAIN_STORAGE_DEVICE),a,sto)
  |> connect(allow_none(ic::ALARM_MAIN_FC_SWITCH),a,fcs)
  |> connect(allow_none(ic::ALARM_MAIN_PON_DEVICE),a,pon);
 let rows=joined |> project({number:a.identifier,alarm:a.alarm_name,severity:a.alarm_severity,
  device:net.device_name |> or(srv.name) |> or(sto.name) |> or(fcs.name) |> or(pon.pon_name),
  occurred:a.occur_time,csn:a.alarm_csn});
 rows |> order_by(desc(rows.occurred),desc(rows.csn)) |> truncate(110)
};
interaction! { on levels.severity in by_level { filter(target:first.severity); } }
answer tree! {Answer [
 PieChart(view="by_level",data=levels,spec={x:$.severity,value:$.n}),
 Table(view="primary",data=first),
 Table(view="reference",data=details,spec={columns:[$.number,$.alarm,$.severity,$.device]})
]};`;
const directory=mkdtempSync(join(tmpdir(),'ic-joined-'));
const database=join(directory,'fixture.sqlite');
const db=new DatabaseSync(database);
let backend,replay;
try{
 db.exec(`CREATE TABLE T_CURRENT_ALARM(CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, OCCURTIME INTEGER,
    MEDN TEXT,MECATEGORY TEXT,TENANTID TEXT,SEVERITY INTEGER,IDENTIFIER INTEGER);
 CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT,sn TEXT,tenantId TEXT);
 CREATE TABLE PhysicalServerView AS SELECT * FROM EntNetworkElementView;
 CREATE TABLE HuaweiStorageDevice AS SELECT * FROM EntNetworkElementView;
 CREATE TABLE FCSwitchDevice AS SELECT * FROM EntNetworkElementView;
 CREATE TABLE EntPonElement AS SELECT * FROM EntNetworkElementView;
 CREATE TABLE EntCollaborationElement AS SELECT * FROM EntNetworkElementView;
 INSERT INTO EntNetworkElementView VALUES('N','主设备甲','SN-N','T1');
 INSERT INTO PhysicalServerView VALUES('S','服务器乙','SN-S','T1');
 INSERT INTO HuaweiStorageDevice VALUES('D','阵列丙','SN-D','T1');
 INSERT INTO FCSwitchDevice VALUES('F','交换机丁','SN-F','T1');
 INSERT INTO EntPonElement VALUES('P','网元戊','SN-P','T1');
 INSERT INTO EntCollaborationElement VALUES('C','协作甲','SN-C','T1'),('C2','协作乙','SN-C','T1');`);
 const insert=db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?,?,?,?,?,?,?,?)');
 const targets=[
  ['N','NetworkElement','主设备甲'],['SN-S','PhysicalServer','服务器乙'],
  ['D','HuaweiStorageDevice','阵列丙'],['F','FCSwitchDevice','交换机丁'],['P','EntPonElement','网元戊'],
  ['N','PhysicalServer',''],['SN-C','CollaborationElement',''],['SN-N','NetworkElement','主设备甲'],
 ];
 const expected=[];
 db.exec('BEGIN');
 for(let i=1;i<=561;i++){
  const [key,category,name]=targets[i%targets.length];
  const tenant=i%13?'T1':'T2',time=1750000000000+i%3*1000;
  const major=i%2===1,number=10000+i,alarm='事件 '+i;
  insert.run(i,alarm,time,key,category,tenant,major?2:3,number);
  if(i>8)expected.push({i,time,major,number,row:[String(number),alarm,major?'重要':'次要',tenant==='T1'?name:'']});
 }
 db.exec('COMMIT');
 expected.sort((a,b)=>b.time-a.time||b.i-a.i);
 backend=await createIntegration({model,database});
 const handler=createServiceHandler(backend,undefined,planTablePage);
 const resolve=async text=>(await handler({method:'resolve',source:text,
  contextContractId:backend.options.contextContractId})).tableBlocks;
 const preflight=(text,field='severity')=>{
  const {bindings}=check(text,backend.checker,backend.options);
  const binding=bindings.get('details');
  assert.equal(profileField(binding,['number','alarm','severity','device']),canPage(binding)?'device':undefined);
  return [canPage(binding),canLinkCategory({binding:bindings.get('levels'),column:'severity'},{binding,field},bindings)];
 };
 assert.deepEqual(preflight(source),[true,true]);
 assert.deepEqual(preflight(source,'device'),[true,false]);
 const note=preflightInteractions(check(source,backend.checker,backend.options));
 assert.match(note,/reference 可检查全量分页/);
 assert.match(note,/by_level → primary 分类筛选候选（显式）/);
 assert.doesNotMatch(note,/by_level → reference/);
 const blocks=await resolve(source);
 const plan=blocks[1].plan;
 assert.equal(plan.total,553);
 const linked=tableQuery(backend,source,{...plan,internalDevices:true},0,false);
 assert.equal(linked.internalAlarmColumn,1);
 assert.equal(linked.internalProfileColumn,3);
 const byName=new Map([['主设备甲','N'],['服务器乙','S'],['阵列丙','D'],['交换机丁','F'],['网元戊','P']]);
 assert.deepEqual(linked.internalDevices,expected.slice(0,25).map(({row})=>row[3]?{id:byName.get(row[3])}:null));
 assert.deepEqual(linked.internalAlarms,expected.slice(0,25).map(({i})=>({id:String(i)})));
 assert.equal(blocks[0].filters.length,1);
 assert.equal(blocks[1].filters,undefined);
 const switched=source.replace('target:first.severity','target:reference.severity');
 const redirected=await resolve(switched);
 assert.equal(redirected[0].filters,undefined);
 assert.equal(redirected[1].filters[0].member,'alarm_severity');
 const off=switched.replace('target:reference.severity','target:reference.severity,mode:off');
 assert.equal((await resolve(off))[1].filters,undefined);
 const automatic=source.replace(/interaction![^\n]*/,'');
 assert.deepEqual((await resolve(automatic)).map(b=>b.filters.length),[1,1]);

 // Replay the exact signed page and category requests on a separate integration.
 const stacked={size:10,filter:{member:'alarm_severity',value:'Major'},search:'主设备',
  columnFilters:[{field:'column_1',op:'gte',value:10100}],sort:[{field:'column_1',direction:'asc'}]};
 backend.bridge.startProofs();
 for(const opts of [{},stacked,{search:'SN-S'}])tableQuery(backend,source,{...plan,...opts},0,true);
 replay=await createIntegration({database,proofs:structuredClone(backend.bridge.proofs())});
 backend.bridge.resetProofs();
 const read=(page,opts={})=>tableQuery(replay,source,{...plan,...opts},page,false);
 const pages=Array.from({length:Math.ceil(553/25)},(_,i)=>read(i));
 assert.deepEqual(pages.flatMap(page=>page.rows),expected.map(e=>e.row));
 assert.deepEqual(read(4),pages[4]);
 assert.equal(read(0,{search:'SN-S'}).total,0);
 const selected=expected.filter(e=>e.major&&e.row[3]==='主设备甲'&&e.number>=10100).sort((a,b)=>a.i-b.i);
 assert.ok(selected.length>20);
 assert.equal(read(1,stacked).total,selected.length);
 assert.deepEqual(read(1,stacked).rows,selected.slice(10,20).map(e=>e.row));

 // A mandatory to-one lookup can still page, but differs from the pie's scope.
 const inner=automatic.replace('allow_none(ic::ALARM_MAIN_NETWORK_DEVICE)','deny_none(ic::ALARM_MAIN_NETWORK_DEVICE)')
  .replace(/device:net.device_name .*?,\n/,'device:net.device_name,\n');
 const required=(await resolve(inner))[1];
 assert.equal(required.filters,undefined);
 const network=expected.filter(e=>e.row[3]==='主设备甲');
 assert.equal(required.plan.total,network.length);
 assert.deepEqual(tableQuery(backend,inner,required.plan,4,false).rows,network.slice(100,125).map(e=>e.row));
 assert.deepEqual(preflight(inner),[true,false]);
 const scoped=automatic.replace('let joined=a |> filter(a.alarm_csn > minimum)','let joined=a |> filter(a.alarm_csn > 90)');
 assert.deepEqual(preflight(scoped),[true,false]);
 assert.equal((await resolve(scoped))[1].filters,undefined);
 const relatedFilter=automatic.replace('a,pon);','a,pon) |> filter(is_some(srv.name));');
 assert.deepEqual(preflight(relatedFilter),[true,false]);
 assert.equal((await resolve(relatedFilter))[1].filters,undefined);
 // Missing tie term is repaired using the projected root identity only.
 const tied=automatic.replace(',desc(rows.csn)','');
 const tiedPlan=(await resolve(tied))[1].plan;
 const byTime=expected.slice().sort((a,b)=>b.time-a.time||a.i-b.i);
 assert.deepEqual(tableQuery(backend,tied,tiedPlan,5,false).rows,byTime.slice(125,150).map(e=>e.row));
 const duplicate=automatic.replace('let pon=from(ic::PonDevice::SOURCE);','let pon=from(ic::CollaborationDevice::SOURCE);')
  .replace('ALARM_MAIN_PON_DEVICE','ALARM_MAIN_COLLABORATION_DEVICE').replace('pon.pon_name','pon.name');
 // v4 permits expanded detail projections. The two matches for SN-C add
 // one row per matching T1 alarm, so the original alarm key is no longer unique.
 assert.deepEqual(preflight(duplicate),[false,false]);
 const [unchanged,fanout]=await resolve(duplicate);
 const extra=expected.filter(({i})=>targets[i%targets.length][0]==='SN-C' && i%13!==0).length;
 assert.ok(extra>0);
 assert.equal(unchanged.plan.total,expected.length);
 assert.equal(fanout.total,expected.length+extra);
 assert.equal(fanout.preview.rows.length,110);
 assert.equal(fanout.plan,undefined);
 assert.equal(fanout.filters,undefined);
 // Verify the planner also refuses a fan-out on a direct projection.
 const binding=check(source,backend.checker,backend.options).bindings.get('details');
 const leaf=binding.intent.source.inputs[0];
 const expanded={...leaf,steps:leaf.steps.map(step=>step.kind==='connect'?
   {...step,relation:{...step.relation,toCardinality:'Many0'}}:step)};
 assert.equal(canPage({...binding,intent:{...binding.intent,source:{kind:'regroup',inputs:[expanded]}}}),false);
 for(const invalid of [tied.replace('a.occur_time,csn:a.alarm_csn','a.occur_time'),
   automatic.replaceAll('truncate(110)','top(110)')]){
  assert.equal(preflight(invalid)[0],false);
  assert.equal((await resolve(invalid))[1].plan,undefined);
 }
 console.log('Joined alarm tables passed: 553 rows, five scoped optional lookups, full paging, chart scope, filters, proof replay and fan-out rejection');
}finally{
 await replay?.close();await backend?.close();
 db.close();unlinkSync(database);rmdirSync(directory);
}
