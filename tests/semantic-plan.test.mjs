import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {lowerSemantics} from '../vendors/dari/packages/dari-model/src/semantic-plan.ts';
import {planRelations,executeRelations} from '../vendors/dari/packages/dari-model/src/relational-composition.ts';
import {semanticPublication} from '../vendors/dari/packages/dari-model/src/snapshot-publication.ts';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {model} from '../vendors/lab-ontology/cloudops_model/semantics.mjs';
import {snapshot,synthetic as cloud} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {synthetic,end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
import manifest from '../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import {kubernetesPublication} from '../scripts/kubernetes.mjs';
import {cloudPublication} from '../scripts/cloudops.mjs';
import {report} from '../scripts/semantic-report.mjs';

const since=end-604800,day='2026-12-14';
async function session(t,...pubs){
  const registry=createDomainRegistry();
  pubs.forEach(p=>registry.register(p));
  const s=await registry.connect('demo',pubs.map(p=>p.id));
  t.after(()=>s.close());
  return s.invoke;
}
function query(invoke,domain,goals){
  const plan=invoke({action:'plan',domain,goals});
  const {ref}=plan;
  assert.deepEqual(invoke({action:'check',ref}).operators,plan.operators);
  const result=invoke({action:'submit',ref});
  return {plan,rows:result.rows,drill:(goal,row)=>invoke({action:'drill',goal,row,ref:result.ref}).members};
}
const east=r=>r.day===day&&r.cluster_id==='east'&&r.namespace==='pay';

test('two domains use the same semantic operators, distinct ratio semantics and derived drill',async t=>{
  assert.doesNotMatch(JSON.stringify([model,manifest]),/\b(sql|select|join|recipes)\b/i);
  const api=await session(t,kubernetesPublication(synthetic(),end),cloudPublication(cloud(),end));
  const vm=query(api,'cloudops',['joint','daily','high','lossy']);
  const ops=p=>p.operators.map(x=>x.derivation.operator);
  assert.ok(ops(vm.plan).includes('ratioOfSums'));
  assert.ok(ops(vm.plan).includes('SubjectAndWeightedMean'));
  assert.deepEqual(vm.plan.operators.find(o=>o.id==='net').derivation.joins,
    ['one packets → nics','interval nics → history','one history → hosts']);
  assert.equal(vm.plan.steps.filter(x=>x==='cpu_day').length,1);
  const vmRow=vm.rows.joint.findIndex(r=>r.day===day&&r.cluster_id==='A');
  assert.equal(vm.rows.joint[vmRow].share,1/3);
  assert.equal(vm.drill('joint',vmRow).length,3);
  const k=query(api,'kubernetes',['joint','high','restarted']);
  for(const op of ['Exists','LeftWitness','PopulationShare'])assert.ok(ops(vm.plan).includes(op)&&ops(k.plan).includes(op));
  assert.ok(ops(k.plan).includes('meanRatio'));
  assert.doesNotMatch(JSON.stringify(k.plan),/\bselect\b/i);
  assert.equal(k.rows.joint.length,21);
  assert.deepEqual(k.rows.joint.find(east),{cluster_id:'east',namespace:'pay',day,total:4,hits:1,unknown:1,share:.25});
  assert.equal(k.rows.high.find(east).share,.75);
  assert.equal(k.rows.restarted.find(east).share,.75);
  assert.equal(k.rows.joint.find(x=>x.cluster_id==='west').share,0);
  assert.equal(k.rows.joint.find(x=>x.namespace==='web').share,1);
  const members=k.drill('joint',k.rows.joint.findIndex(east));
  assert.deepEqual(Object.fromEntries(members.map(r=>[r.uid,r.hit])),{a:1,b:0,c:null,e:0});
  const a=members.find(r=>r.uid==='a');
  assert.equal(a.cpu,.85);
  assert.equal(a.observed,2);
  assert.equal(a.samples,2);
  assert.equal(members.find(r=>r.uid==='b').cpu,.8);
});

test('changed inputs and rules alter the physical plan without a new query template',async t=>{
  const data=synthetic();
  data.restarts=[];
  data.usage.push({...data.usage[0],ts:end,used_mc:0},{...data.usage[0],ts:since-1});
  const api=await session(t,kubernetesPublication(data,end));
  const result=query(api,'kubernetes',['joint']);
  assert.equal(result.rows.joint.find(east).unknown,4);
  assert.equal(result.rows.joint.find(east).hits,0);
  const high=query(api,'kubernetes',['high']);
  assert.equal(high.rows.high.length,21);
  assert.ok(!high.plan.steps.includes('container_day'));
  const custom=structuredClone(manifest);
  custom.semantics.measures.cpu_day.aggregate='ratioOfSums';
  custom.bindings={cpu:.8,since,until:end};
  const modified=query(await session(t,semanticPublication(custom,synthetic())),'kubernetes',['joint']);
  assert.equal(modified.rows.joint.find(east).hits,0);
  const empty=synthetic();
  empty.usage=[];
  assert.deepEqual(query(await session(t,kubernetesPublication(empty,end)),'kubernetes',['joint']).rows.joint,[]);
});

test('invalid metadata, cardinality and unsafe expansions block before execution',()=>{
  const change=(edit,code)=>{const d=structuredClone(model);edit(d);assert.throws(()=>lowerSemantics(d),code)};
  change(d=>d.relations.push(d.relations[0]),/AMBIGUOUS_PATH/);
  change(d=>d.relations[0].kind='many',/NO_SAFE_PATH/);
  change(d=>d.relations[1].kind='one',/UNPROVEN_CARDINALITY/);
  change(d=>d.shares.joint.witness='nic_day',/SUBJECT_GRAIN_REQUIRED/);
  change(d=>d.measures.nic_day.divisor='absent',/UNKNOWN_FIELD/);
  change(d=>d.measures.cpu_day.above='x) or true',/INVALID_IDENTIFIER/);
  change(d=>d.measures.cpu_day.aggregate='sql',/INVALID_MEASURE/);
  change(d=>d.streams.location.dimensions=['vcpu'],/NO_SAFE_PATH/);
  const k=structuredClone(manifest);
  k.bindings={since,until:end,cpu:.8};
  k.semantics.group=['namespace','day'];
  assert.throws(()=>semanticPublication(k,synthetic()),/INCOMPLETE_IDENTITY/);
  k.semantics.group=manifest.semantics.group;
  k.tables.usage.columns.used_mc='text';
  assert.throws(()=>semanticPublication(k,synthetic()),/INVALID_MEASURE_TYPE/);
});

test('runtime guards catch actual overlap, holes and invalid weights even after source validation',t=>{
  const db=snapshot(cloud(),'demo');
  t.after(()=>db.close());
  const {recipes}=lowerSemantics(model);
  const def={sources:['readings','packets','stays','hosts','vms','nics'],recipes,preserve:[],
    permissions:['stable_owner','unique_interval','mean_proof']};
  const run=goal=>executeRelations(db,def,[goal],planRelations(def,[goal]),{since,until:end,cpu:80,loss:.01});
  db.exec("insert into stays values ('demo','x','h2',"+(since+1)+",null)");
  assert.throws(()=>run('joint'),/INVALID_RESIDENCE/);
  db.exec("delete from stays where vm_id='x'");
  assert.throws(()=>run('joint'),/INVALID_RESIDENCE/);
  db.exec("insert into stays values ('demo','x','h2',"+since+",null); update vms set vcpu=0 where id='x'");
  assert.throws(()=>run('daily'),/INVALID_WEIGHT/);
  assert.equal(db.prepare('select count(*) n from sqlite_temp_master').get().n,0);
});

test('duplicate conflicts, missing owners, invalid policy and capability revocation',async t=>{
  const data=synthetic();
  data.usage.push({...data.usage[0],request_mc:7});
  assert.throws(()=>kubernetesPublication(data,end).open('demo'),/UNIQUE/);
  assert.throws(()=>kubernetesPublication(data,end,{cpu:NaN}),/INVALID_THRESHOLD/);
  const orphan=synthetic();
  orphan.pods.shift();
  const api=await session(t,kubernetesPublication(orphan,end));
  assert.throws(()=>query(api,'kubernetes',['joint']),/INVALID_LOOKUP/);
  const missing=synthetic();
  missing.pods[0].namespace=null;
  const nullKey=await session(t,kubernetesPublication(missing,end));
  assert.throws(()=>query(nullKey,'kubernetes',['joint']),/MISSING_GRAIN/);
  const denied=await session(t,semanticPublication({...manifest,permissions:['pod_identity'],bindings:{cpu:.8,since,until:end}},synthetic()));
  assert.throws(()=>query(denied,'kubernetes',['joint']),/NO_PATH/);
  assert.equal(query(denied,'kubernetes',['high']).rows.high.length,21);
});

test('independent deterministic Pod oracle, repeated names, invalid requests and multiple containers',async t=>{
  let seed=42;
  const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n};
  const data={pods:[],usage:[],restarts:[]},expected=new Map();
  for(let i=0;i<200;i++){
    const uid='pod'+i,base={tenant_id:'demo',cluster_id:'east',uid};
    data.pods.push({...base,namespace:'pay',name:'app'});
    const cpu=[],restart=[];
    for(let j=rand(6);j>0;j--){
      const used_mc=rand(40)*50,request_mc=rand(7)*100;
      data.usage.push({...base,ts:end-j,used_mc,request_mc});
      if(request_mc>0)cpu.push(used_mc/request_mc);
    }
    for(let j=rand(5);j>0;j--){
      const delta=rand(4)-1;
      data.restarts.push({...base,container:'c'+j,ts:end-1,delta});
      if(delta>=0)restart.push(delta);
    }
    if(cpu.length)expected.set(uid,!restart.length?null:Number(cpu.reduce((a,b)=>a+b)/cpu.length>.8&&restart.some(x=>x>0)));
  }
  const answer=query(await session(t,kubernetesPublication(data,end)),'kubernetes',['joint']);
  const members=answer.drill('joint',0);
  assert.deepEqual(new Map(members.map(r=>[r.uid,r.hit])),expected);
  const hits=[...expected.values()].filter(v=>v===1).length;
  const unknown=[...expected.values()].filter(v=>v===null).length;
  assert.ok(hits&&unknown&&expected.size<200);
  assert.deepEqual(answer.rows.joint,[{cluster_id:'east',namespace:'pay',day,hits,total:expected.size,unknown,share:hits/expected.size}]);
});

test('two-domain browser report shows checked operators and correct participants after sorting',async()=>{
  const {chromium}=createRequire(new URL('../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent(await report());
    for(const [id,count,members,label] of [['kubernetes',21,4,'比值的均值'],['cloudops',14,3,'和的比值']]){
      await page.locator('a[href="#'+id+'"]').click();
      const section=page.locator('#'+id);
      assert.equal(await section.locator('.point').count(),count);
      await section.locator('.plan summary').click();
      assert.ok((await section.locator('.plan ol').innerText()).includes(label));
      await section.locator('.point summary').first().click();
      assert.equal(await section.locator('tbody tr:visible').count(),members);
      assert.equal(await section.locator('.snull:visible').count(),1);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
  }finally{await browser.close()}
});
