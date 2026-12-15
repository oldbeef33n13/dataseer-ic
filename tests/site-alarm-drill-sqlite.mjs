import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createServiceHandler} from '../vendors/dari/packages/dari/src/service.ts';
import {createIntegration,planTablePage,snapshotProfiles} from '../vendors/dari/packages/dari-model/src/index.ts';
import {navigationQuery} from '../vendors/dari/packages/dari-model/src/navigation.ts';
import {preflightInteractions} from '../vendors/dari/packages/dari-model/src/interaction-preflight.ts';
import {siteAlarmShape} from '../vendors/dari/packages/dari-model/src/site-alarm-drill.ts';
import {check} from '../vendors/dari/packages/dari-core/src/index.ts';
import {seedSiteAlarms} from './fixtures/site-alarm-data.mjs';

const model=process.argv[2]||'vendors/lab-ontology/dist/ic-model.wasm';
const source=readFileSync(new URL('fixtures/site-alarm-breakdown.dari',import.meta.url),'utf8');
const tmp=mkdtempSync(join(tmpdir(),'ic-site-drill-'));
const database=join(tmp,'alarms.sqlite');
const db=new DatabaseSync(database);
const now=Date.parse('2026-12-13T15:00:00+08:00');
const display={locale:'zh-CN',context:{now:new Date(now).toISOString(),epochMillis:now,timeZone:'Asia/Shanghai'},
 clientTimeZoneStatus:'resolved'};
let backend,replay;
try{
 const {siteId,expectedIds}=seedSiteAlarms(db,now);
 backend=await createIntegration({model,database});
 const handler=createServiceHandler(backend,undefined,planTablePage,undefined,preflightInteractions,snapshotProfiles);
 const deliver=(source,method='resolve')=>handler({method,source,...display,preflight:method==='check',
  contextContractId:backend.options.contextContractId});
 const delivered=await deliver(source);
 const table=delivered.tableBlocks[0].profiles,chart=delivered.chartBlocks[0].breakdown;
 assert.equal(table.internalBreakdown.column,1);
 assert.equal(table.internalEntities.find(e=>e.domain==='site').index,0);
 assert.deepEqual(chart.labels,['江州总部','江州智造园区']);
 const groups=[chart.groups,table.internalBreakdown.groups];
 assert.deepEqual(groups.map(g=>g[0].binding),['chart_rows','rank_rows']);
 assert.equal(chart.declarationAt,undefined);
 assert.equal(table.internalBreakdown.declarationAt,undefined);

 const allow='drill_down(by: ic::CurrentAlarm::SOURCE);';
 const deny='drill_down(by: ic::CurrentAlarm::SOURCE, mode: off);';
 const unsupported='drill_down(by: ic::Tenant::SOURCE);'; // present in both queries but not an alarm event
 const declare=rule=>source.replace('answer tree!',`interaction! {
  on chart_rows.n { ${rule} }
  on rank_rows.n { ${rule} }
 } answer tree!`);
 const declared=declare(allow);
 const checked=await deliver(declared,'check');
 assert.equal(checked.warnings,undefined);
 assert.match(checked.preflight,/chart_rows\.n .*显式/);
 assert.match(checked.preflight,/rank_rows\.n .*显式/);
 const enabled=await deliver(declared);
 assert.equal(enabled.warnings,undefined);
 const explicit=[enabled.chartBlocks[0].breakdown,enabled.tableBlocks[0].profiles.internalBreakdown];
 for(const [i,item] of explicit.entries()){
  assert.equal(typeof item.declarationAt,'number');
  assert.deepEqual(item.groups,groups[i]);
  const first=navigationQuery(backend,item.groups[0],false,display,declared);
  assert.deepEqual(first.links[0].target,{domain:'alarm',id:'8611'});
 }
 for(const rule of [deny,unsupported,allow+unsupported]){
  const checkResult=await deliver(declare(rule),'check');
  assert.doesNotMatch(checkResult.preflight,/可检查站点计数/);
  const rejected=await deliver(declare(rule));
  if(rule===deny)assert.equal(rejected.warnings,undefined);
  else assert.ok(rejected.warnings,rule);
  assert.equal(rejected.chartBlocks[0].breakdown,undefined,rule);
  const profiles=rejected.tableBlocks[0].profiles;
  assert.equal(profiles.internalBreakdown,undefined,rule);
  assert.deepEqual(profiles.internalEntities,table.internalEntities,rule);
 }
 const hiddenCount=await deliver(declared.replace('$.site_name, $.n, $.site_id','$.site_name, $.site_id')
  .replace('n: "告警条数",',''));
 assert.equal(hiddenCount.tableBlocks[0].profiles.internalBreakdown,undefined);
 assert.equal(typeof hiddenCount.chartBlocks[0].breakdown.declarationAt,'number');

 // Each pair shares one query. A scoped rule can enable or disable just
 // one view, with the source-wide rule still in effect for its sibling.
 const siblings=source.slice(0,source.indexOf('answer tree!'))+`
 interaction! {
  on chart_rows.n { ${deny} }
  on chart_rows.n in bars_a { ${allow} }
  on rank_rows.n { ${allow} }
  on rank_rows.n in ranks_a { ${deny} }
 }
 answer tree! { Answer [
  BarChart(view="bars_a",data=chart_rows,spec={category:$.site_name,value:$.n}),
  BarChart(view="bars_b",data=chart_rows,spec={category:$.site_name,value:$.n}),
  Table(view="ranks_a",data=rank_rows,spec={columns:[$.site_name,$.n]}),
  Table(view="ranks_b",data=rank_rows,spec={columns:[$.site_name,$.n]})
 ] };`;
 const scoped=await deliver(siblings);
 assert.equal(scoped.warnings,undefined);
 assert.deepEqual(scoped.chartBlocks.map(b=>typeof b.breakdown?.declarationAt),['number','undefined']);
 assert.deepEqual(scoped.tableBlocks.map(b=>typeof b.profiles.internalBreakdown?.declarationAt),['undefined','number']);
 assert.ok(scoped.tableBlocks.every(b=>b.profiles.internalEntities.some(e=>e.domain==='site')));

 const [hq]=table.internalBreakdown.groups;
 const open=a=>navigationQuery(replay,structuredClone(a),false,display,source);
 for(const [address,park] of groups){
  assert.equal(address.id,siteId);
  assert.equal(address.count,239);
  assert.deepEqual(address.parameters,[now-7*86400000,now]);
  backend.bridge.startProofs();
  assert.equal(navigationQuery(backend,address,true,display,source),undefined);
  const proofs=structuredClone(backend.bridge.proofs());
  backend.bridge.resetProofs();
  await replay?.close();
  replay=await createIntegration({database,proofs});
  const events=[];
  let cursor=address;
  for(let i=0;i<10;i++){
   const detail=open(cursor);
   const alarms=detail.links.filter(l=>l.target.domain==='alarm');
   assert.equal(detail.title,'江州总部 · 历史告警明细');
   assert.equal(alarms.length,i===9?14:25);
   if(i===0){
    assert.equal(detail.fields[0].value,'第 1–25 条，共 239 条');
    assert.equal(alarms[0].label,'链路质量下降 · 2026-12-13 14:59:00 +08:00 [Asia/Shanghai] · #8611');
   }
   if(i===9)assert.equal(detail.fields[0].value,'第 226–239 条，共 239 条');
   events.push(...alarms.map(l=>Number(l.target.id)));
   const previous=detail.links.find(l=>l.label==='上一页')?.target;
   assert.equal(previous?.offset,i?(i-1)*25:undefined);
   cursor=detail.links.find(l=>l.label==='下一页')?.target;
   assert.equal(cursor?.offset,i===9?undefined:(i+1)*25);
  }
  // Includes the exact left edge, cleared rows and the tie between rows 25/26.
  assert.deepEqual(events,expectedIds);
  assert.equal(open(park).fields[0].value,'第 1–25 条，共 37 条');
  assert.throws(()=>open({...address,id:'site-other'}),/identity count mismatch/);
  assert.throws(()=>open({...address,count:238}),/identity count mismatch/);
  assert.throws(()=>open({...address,parameters:[]}),/source changed/);
  for(const offset of [-25,1,250])assert.throws(()=>open({...address,offset}),/Invalid site alarm selection/);
 }
 const binding=check(source,backend.checker,backend.options).bindings.get(hq.binding);
 const {intent}=binding,[leaf]=intent.source.inputs;
 const fanout={...leaf,steps:leaf.steps.map(s=>s.kind==='connect'?{...s,relation:{...s.relation,toCardinality:'Many0'}}:s)};
 assert.equal(siteAlarmShape({...binding,intent:{...intent,source:{kind:'regroup',inputs:[fanout]}}}),undefined);
 const steps=intent.steps.map(s=>s.kind==='project'?{...s,value:{...s.value,
  fields:{...s.value.fields,n:{kind:'call',name:'count_distinct',args:[]}}}}:s);
 assert.equal(siteAlarmShape({...binding,intent:{...intent,steps}}),undefined);

 // Distinct sites can have identical names and counts. The bars are
 // ambiguous, while the visible site IDs keep the two table rows distinct.
 db.exec(`UPDATE V_SITE SET NAME='江州总部' WHERE SITE_ID='site-park';
  UPDATE T_CURRENT_ALARM SET STREXT13=NULL WHERE CSN BETWEEN 8373 AND 8574;`);
 const tied=await deliver(source);
 assert.equal(tied.chartBlocks?.[0]?.breakdown,undefined);
 const tiedRows=tied.tableBlocks[0].profiles.internalBreakdown.groups;
 assert.deepEqual(tiedRows.map(g=>[g.id,g.count]),[['site-hq',37],['site-park',37]]);
 assert.deepEqual(tiedRows.map(g=>navigationQuery(backend,g,false,display,source).links[0].target.id),['8611','9100']);
 db.exec(`UPDATE V_SITE SET NAME='江州智造园区' WHERE SITE_ID='site-park';
  UPDATE T_CURRENT_ALARM SET STREXT13='site-hq' WHERE CSN BETWEEN 8373 AND 8574;`);

 // Corrupt the test data to contradict the declared to-one relationship:
 // 239 unique keys, but twice as many joined rows. Then restore the join and
 // put the same event key on pages 1 and 10 without changing the row count.
 db.exec(`ALTER TABLE V_TENANT RENAME TO original_tenants;
  CREATE VIEW V_TENANT AS SELECT * FROM original_tenants UNION ALL SELECT * FROM original_tenants;`);
 assert.throws(()=>open(hq),/Site alarm count mismatch/);
 db.exec(`DROP VIEW V_TENANT;
  ALTER TABLE original_tenants RENAME TO V_TENANT;
  ALTER TABLE T_CURRENT_ALARM RENAME TO original_events;
  CREATE TABLE T_CURRENT_ALARM AS SELECT * FROM original_events;
  UPDATE T_CURRENT_ALARM SET CSN=8611 WHERE CSN=8373;`);
 assert.throws(()=>open(hq),/identity count mismatch/);
 console.log('Site alarm drill passed for scoped declarations, top and truncate, 239 event keys over 10 pages, duplicate and fan-out rejection');
}finally{
 await replay?.close();
 await backend?.close();
 db.close();
 unlinkSync(database);
 rmdirSync(tmp);
}
