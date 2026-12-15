import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {openCloud,examplePolicy} from '../scripts/cloudops.mjs';
import {report} from '../scripts/cloudops-report.mjs';
import {snapshot,synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {catalog,domain} from '../vendors/lab-ontology/cloudops_model/domain.mjs';
import * as ops from '../vendors/dari/packages/dari-model/src/relational-composition.ts';

const day='2026-12-14',prev='2026-12-13';
const point=(rows,cluster='A',date=day)=>rows.find(r=>r.cluster_id===cluster&&r.day===date);
function service(t,data=synthetic(),policy){
  const api=openCloud(data,'demo',end,policy);
  t.after(()=>api.close());
  return api;
}
test('Telora emits tenant-qualified VM-host join and rejects incomplete order',t=>{
  const db=snapshot(synthetic(),'demo');
  t.after(()=>db.close());
  const request={"method":"cloudops/transform","input":{"intents":[{"op":"Graph","root":"vm","nodes":[{"id":"vm","entity":"vm"},{"id":"host","entity":"host"}],"edges":[{"relation":"vm_host","from":"vm","to":"host"}],"order_by":[{"node":"vm","dimension":"vm_id","direction":"Asc"}],"take":500,"select":[{"node":"vm","dimension":"vm_id"},{"node":"host","dimension":"host_id"}]}]}};
  const run=()=>JSON.parse(execFileSync('vendors/telora/target/release/telora-run',
    ['vendors/lab-ontology/dist/cloudops-model.wasm','--serve','stdio+jsonl://'],
    {input:JSON.stringify(request)+'\n',encoding:'utf8'})).ok;
  const {accepted,queries}=run();
  assert.equal(accepted,true);
  const [q]=queries;
  assert.match(q.sql,/vm.tenant_id = host.tenant_id/);
  const results=db.prepare(q.sql).all();
  assert.ok(results.length<q.max_rows,'native preview is capped');
  assert.deepEqual(results.map(x=>x.host_host_id),['h1','h2','h2','h1','h1']);
  delete request.input.intents[0].take;
  assert.equal(run().accepted,false);
});

test('V01–05 distinct inventory, empty cluster, CPU per VM before group, participants',t=>{
  const api=service(t);
  const {rows:r,drill}=api.submit(api.plan(['inventory','daily','high']));
  assert.deepEqual(r.inventory.find(x=>x.cluster_id==='A'),{cluster_id:'A',total:3,running:2,rate:2/3});
  assert.equal(r.inventory.find(x=>x.cluster_id==='empty').rate,null);
  assert.equal(point(r.daily,'A',prev).cpu,(80+82+88)/3);
  assert.equal(point(r.high,'A',prev).share,2/3);
  assert.equal(point(r.high).share,1);
  assert.deepEqual(drill('high','A',day).map(x=>x.vm_id).sort(),['x','y','z']);
  assert.throws(()=>drill('high','A','2026-12-07'),/INVALID_POINT/);
});

test('V06–15 capacity, NIC existence, independent rates, ranking, sums and weights',t=>{
  const api=service(t);
  const {rows:r}=api.submit(api.plan(Object.keys(catalog)));
  assert.deepEqual(r.host_load.find(x=>x.host_id==='h1'),{host_id:'h1',cluster_id:'A',running:2,overcommit:2,allocation:1});
  const config=point(r.high_config.filter(x=>x.vm_id==='x'));
  assert.equal(config.current_nics,2);
  assert.equal(config.current_gib,192);
  assert.equal(point(r.lossy).share,1/2);
  const x=point(r.comparison.filter(x=>x.vm_id==='x'));
  assert.deepEqual([x.cpu,x.mem,x.bps],[90,60,2400]);
  assert.equal(r.ranking.find(x=>x.day===day&&x.position===1).overloaded,3);
  assert.equal(point(r.nic_day.filter(x=>x.nic_id==='x1'),'A',prev).loss,2/1000);
  assert.equal(point(r.daily).weighted_cpu,(4*90+2*82+4*88)/10);
  assert.deepEqual(r.low_use.map(x=>x.vm_id),['low']);
  assert.equal(r.host_cpu.length,14);
});

test('V16–19 historical residence, half-open boundary, before/after and unavailable evidence',t=>{
  const api=service(t);
  const plan=api.plan(['moves','before_after','history','location','joint']);
  assert.ok(plan.graph.pruned.some(x=>x.rule==='shortcut'&&x.condition==='sample_location'));
  assert.equal(plan.graph.selected.steps.filter(s=>s.id==='history').length,1);
  const {rows:r,drill}=api.submit(plan);
  assert.equal(r.moves.length,1);
  assert.deepEqual(r.before_after,[{vm_id:'x',ts:end-43200,old_host:'h1',new_host:'h2',before_cpu:90,after_cpu:70}]);
  assert.equal(r.history.filter(x=>x.vm_id==='x').length,2);
  assert.equal(r.location.find(x=>x.vm_id==='x'&&x.ts===end-43200).cluster_id,'B');
  assert.equal(r.joint.length,14);
  assert.deepEqual(point(r.joint),{cluster_id:'A',day,hits:1,total:3,unknown:1,share:1/3});
  assert.deepEqual(point(r.joint,'B'),{cluster_id:'B',day,hits:0,total:2,unknown:0,share:0});
  assert.equal(point(r.joint,'A',prev).share,0);
  const members=drill('joint','A',day);
  assert.deepEqual(Object.fromEntries(members.map(m=>[m.vm_id,m.hit])),{x:1,y:0,z:null});
  assert.equal(drill('joint','B',day).find(m=>m.vm_id==='x').cpu,70);
});

test('policy replay, unknown, isolation and model correction',t=>{
  const data=synthetic();
  data.readings.push(['other','x',end-1,100,100]);
  const api=service(t,data);
  const plan=api.plan(['joint','health']);
  const {rows,drill}=api.submit(plan);
  const groups=drill('health','A',day);
  assert.deepEqual(groups.current_vm.map(m=>m.vm_id).sort(),['idle','y','z']);
  assert.deepEqual(groups.cpu_day.map(m=>m.vm_id).sort(),['x','y','z']);
  assert.deepEqual(groups.loss_vm.map(m=>m.vm_id).sort(),['x','y']);
  assert.equal(point(rows.joint,'B').share,0);
  assert.equal(point(rows.health).score,100*(.4*2/3+.3*.5));
  const changed=service(t,data,{...examplePolicy,cpu:90});
  assert.equal(point(changed.submit(changed.plan(['joint'])).rows.joint).hits,0);
  assert.throws(()=>changed.submit(plan),/STALE/);
  plan.graph.selected.steps.reverse();
  assert.throws(()=>api.submit(plan),/FORGED/);
  assert.throws(()=>service(t,data,{...examplePolicy,netWeight:1}),/INVALID_POLICY/);
  assert.equal(api.tool({action:'plan',goals:['sql']}).error,'UNKNOWN_GOAL');
  assert.throws(()=>api.tool({action:'plan',goals:['joint'],tenant:'other'}),/INVALID_TOOL/);
  const {token}=api.tool({action:'plan',goals:['joint']});
  assert.equal(api.tool({action:'submit',token}).rows.joint.length,14);
  assert.throws(()=>api.tool({action:'submit',token}),/INVALID_TOOL/);
  data.packets=[];
  const missing=service(t,data);
  const {rows:r}=missing.submit(missing.plan(['joint','health']));
  assert.equal(point(r.health).score,null);
  assert.equal(point(r.joint).unknown,3);
});

test('reject broken evidence and duplicate rows',t=>{
  for(const [edit,error] of [
    [d=>d.stays.push(['demo','x','h1',end-1,null]),/AMBIGUOUS_STAY/],
    [d=>d.stays[0][4]-=3600,/UNBOUND_SAMPLE/],
    [d=>d.nics[0][2]='no_vm',/MISSING_vm/],
    [d=>d.readings.push(d.readings[0]),/UNIQUE/],
  ]){const d=synthetic();edit(d);assert.throws(()=>service(t,d),error)}
  const def=domain(ops);
  def.permissions=[];
  assert.equal(ops.planRelations(def,['joint']).status,'Blocked');
  const db=snapshot(synthetic(),'demo');
  t.after(()=>db.close());
  const dup={sources:['nics'],preserve:[],permissions:[],recipes:{
    flags:{sql:'select subnet_id,vm_id,1 flag from @nics'},bad:ops.populationShare('flags',['subnet_id'],'vm_id','flag')}};
  const proof=ops.planRelations(dup,['bad']);
  assert.throws(()=>ops.executeRelations(db,dup,['bad'],proof,{}),/FAN_OUT/);
  assert.equal(db.prepare('select count(*) n from sqlite_temp_master').get().n,0);
});

test('independent sample-level oracle for uneven intervals, nulls and arbitrary NIC counts',t=>{
  let seed=21;
  const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n};
  const data=synthetic();
  data.readings=[];
  data.packets=[];
  let total=0,hits=0,unknown=0;
  for(let i=0;i<150;i++){
    const id='guest'+i;
    data.vms.push(['demo',id,'h1','running',1,2]);
    data.stays.push(['demo',id,'h1',end-86400,null]);
    const readings=Array.from({length:next(6)},()=>next(5)?60+next(41):null);
    readings.forEach((cpu,k)=>data.readings.push(['demo',id,end-100+k,cpu,30]));
    const valid=readings.filter(Number.isFinite);
    const rates=[];
    for(let j=next(5);j>0;j--){
      const nic=id+'-'+j;
      data.nics.push(['demo',nic,id,'s']);
      let sent=0,lost=0;
      for(let k=next(5);k>0;k--){
        const attempts=next(8)*100,drops=attempts?next(7):0;
        data.packets.push(['demo',nic,end-k,drops,attempts,500,5]);
        lost+=drops;
        sent+=attempts;
      }
      if(sent)rates.push(lost/sent);
    }
    if(!valid.length)continue;
    total++;
    if(!rates.length)unknown++;
    else if(valid.reduce((a,b)=>a+b)>80*valid.length&&rates.some(r=>r>0.01))hits++;
  }
  assert.ok(hits&&unknown&&total<150);
  const api=service(t,data);
  const {rows,drill}=api.submit(api.plan(['joint']));
  assert.deepEqual(rows.joint,[{cluster_id:'A',day,total,hits,unknown,share:hits/total}]);
  assert.equal(new Set(drill('joint','A',day).map(m=>m.vm_id)).size,total);
});

test('expand actual synthetic participants in Chromium',async()=>{
  const {chromium}=createRequire(new URL('../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent(await report());
    assert.equal(await page.locator('summary').count(),14);
    await page.locator('summary').first().click();
    assert.equal(await page.locator('details[open] tbody tr').count(),3);
    assert.match(await page.locator('details[open] tbody').innerText(),/未知/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }finally{await browser.close()}
});
