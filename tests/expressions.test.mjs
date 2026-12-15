import {test} from 'node:test';
import assert from 'node:assert/strict';
import {examples,expressions,execute,examplePods,gt} from '../scripts/expression-examples.mjs';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {kubernetesPublication} from '../scripts/kubernetes.mjs';
import {end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';

const k='kubernetes',v='cloudops',day='2026-12-14';
const east=r=>r.day===day&&r.namespace==='pay'&&r.cluster_id==='east';
async function start(t,data){
  const r=createDomainRegistry();
  if(data)r.register(kubernetesPublication(data,end));
  const s=await (data?r.connect('demo',[k]):examples());
  t.after(()=>s.close());
  return s.invoke;
}
test('discover and compile ad hoc trees in both domains without joint',async t=>{
  const invoke=await start(t);
  const dir=invoke({action:'discover'});
  assert.equal(dir.domains[0].expressions.fields.restarts.unit,'count');
  assert.equal(dir.domains[1].expressions.fields.loss.unit,'percent');
  assert.doesNotMatch(JSON.stringify(dir),/\bselect\b/i);
  const a=execute(invoke,k,expressions[k]);
  const row=a.rows.findIndex(east);
  assert.deepEqual(a.rows[row],{cluster_id:'east',namespace:'pay',day,total:4,hits:2,unknown:1,share:.5});
  const members=a.drill(row);
  assert.deepEqual(Object.fromEntries(members.map(m=>[m.uid,m.hit])),{a:0,b:1,c:null,d:1});
  assert.equal(members.find(m=>m.uid==='a').restarts,3);
  assert.equal(members.find(m=>m.uid==='d').cpu,null);
  assert.equal(a.plan.steps.filter(s=>s==='cpu_samples').length,1);
  assert.equal(Object.keys(a.plan.description.tests).length,4);
  assert.ok(!a.plan.steps.includes('joint'));
  assert.equal(a.rows.length,21);
  const b=execute(invoke,v,expressions[v]);
  const index=b.rows.findIndex(r=>r.day===day&&r.cluster_id==='A');
  assert.deepEqual(b.rows[index],{day,cluster_id:'A',total:3,hits:1,unknown:1,share:1/3});
  assert.equal(b.drill(index).find(m=>m.vm_id==='x').loss,2);
  assert.equal(b.rows.length,14);
  assert.ok(!b.plan.steps.includes('joint'));
  assert.deepEqual(invoke({action:'discover'}),dir);
});

test('Kleene AND, OR, NOT with known and missing observations',async t=>{
  const data={pods:[],usage:[],restarts:[]};
  const values=[0,1,null],expected={all:{},any:{},not:{}};
  for(const a of values)for(const b of values){
    const uid=String(a)+'-'+b;
    const pod={tenant_id:'demo',cluster_id:'c',uid};
    data.pods.push({...pod,namespace:'prod',name:uid});
    data.usage.push({...pod,ts:end-10,used_mc:a,request_mc:1,used_bytes:b,request_bytes:1});
    data.restarts.push({...pod,ts:end-10,container:'c',delta:1});
    expected.all[uid]=a===0||b===0?0:a===1&&b===1?1:null;
    expected.any[uid]=a===1||b===1?1:a===0&&b===0?0:null;
    expected.not[uid]=a===null?null:1-a;
  }
  const invoke=await start(t,data);
  const pair=[gt('cpu',50),gt('memory',50)];
  for(const op of Object.keys(expected)){
    const match=op==='not'?{not:pair[0]}:{[op]:pair};
    const result=execute(invoke,k,{population:['restarts'],match});
    assert.deepEqual(Object.fromEntries(result.drill(0).map(m=>[m.uid,m.hit])),expected[op]);
  }
  const complete=execute(invoke,k,{population:['restarts'],where:{all:[{known:'cpu'},{known:'memory'}]},
    match:{field:'cpu',op:'gte',other:'memory'}});
  assert.equal(complete.rows[0].total,4);
  assert.equal(complete.rows[0].hits,3);
  assert.equal(complete.rows[0].unknown,0);
});

test('temporary thresholds, branch pruning, field comparison, bindings and frozen receipts',async t=>{
  const invoke=await start(t);
  const leaf=gt('cpu',80);
  const expression={population:['cpu'],match:{any:[leaf,leaf]}};
  const plan=invoke({action:'plan',domain:k,expression});
  leaf.value=500;
  plan.description.expression.population.push('memory');
  const checked=invoke({action:'check',ref:plan.ref});
  assert.equal(checked.description.tests.test_0.value,80);
  assert.equal(Object.keys(checked.description.tests).length,1);
  assert.deepEqual(checked.description.expression.population,['cpu']);
  assert.ok(!checked.steps.includes('memory_day')&&!checked.steps.includes('restart_sum'));
  const result=invoke({action:'submit',ref:plan.ref});
  // This expression has no environment filter. The unlabelled Pod participates.
  assert.equal(result.rows.expression.find(east).hits,4);
  assert.throws(()=>invoke({action:'submit',ref:plan.ref}),/INVALID_PLAN/);
  assert.equal(execute(invoke,k,expression).rows.find(east).hits,0);
  const attack={field:'environment',op:'eq',unit:'text',value:"prod' OR 1=1 --"};
  assert.deepEqual(execute(invoke,k,{population:['cpu'],where:attack,match:leaf}).rows,[]);
  const same=execute(invoke,k,{population:['cpu'],match:{field:'cpu',op:'lt',other:'memory'}});
  assert.equal(same.rows.find(east).hits,1);
  const data=examplePods();
  for(const r of data.usage)if(r.uid==='b'){r.used_mc=110;r.request_mc=100}
  const precise=execute(await start(t,data),k,{population:['cpu'],match:gt('cpu',110)});
  assert.equal(precise.rows.find(east).hits,0);
});

test('type, scope, shape and resource errors are blocked before execution',async t=>{
  const invoke=await start(t);
  const bad=(match,code)=>assert.throws(()=>invoke({action:'plan',domain:k,expression:{population:['cpu'],match}}),code);
  bad(gt('uid',2),/UNKNOWN_FIELD/);
  bad(gt('cpu',.8,'ratio'),/UNIT_MISMATCH/);
  bad(gt('restarts',2.5,'count'),/INVALID_LITERAL/);
  bad(gt('environment',3,'text'),/INVALID_OPERATOR/);
  bad(gt('cpu',NaN),/INVALID_LITERAL/);
  bad({field:'cpu',op:'eq',other:'restarts'},/UNIT_MISMATCH/);
  bad({...gt('cpu',50),sql:'not allowed'},/INVALID_EXPRESSION/);
  bad({known:'constructor'},/UNKNOWN_FIELD/);
  bad({all:[]},/INVALID_LOGIC/);
  bad({any:Array(10).fill({all:Array(12).fill({known:'cpu'})})},/EXPRESSION_LIMIT/);
  let deep={known:'cpu'};
  for(let n=0;n<14;n++)deep={not:deep};
  bad(deep,/EXPRESSION_LIMIT/);
  const request={action:'plan',domain:k,expression:expressions[k]};
  for(const population of [[],['cpu','cpu'],['environment']])
    assert.throws(()=>invoke({...request,expression:{...request.expression,population}}),/INVALID_POPULATION/);
  assert.throws(()=>invoke({...request,goals:['joint']}),/INVALID_INPUT/);
  assert.throws(()=>invoke({...request,domain:v}),/UNKNOWN_FIELD/);
  assert.throws(()=>invoke({action:'plan',domain:k,goals:['expression']}),/UNKNOWN_GOAL/);
});

test('DSH exposes the grammar, repairs type errors and gates execution and drill',async t=>{
  const connection=await examples();
  t.after(()=>connection.close());
  const session={};
  let tool,allowed=false;
  installDomainTool({tools:{register(x){tool=x}},get:()=>({request:async()=>allowed?'allowed-once':'rejected'})},
    s=>s===session?connection:null);
  const ask=args=>tool.execute(args,{agent:{session}});
  assert.ok(tool.parameters.properties.expression);
  const request={action:'plan',domain:k,expression:expressions[k]};
  const bad=await ask({...request,expression:{...expressions[k],match:gt('restarts',3)}});
  assert.equal(bad.error,'UNIT_MISMATCH');
  const {ref}=await ask(request);
  await ask({action:'check',ref});
  await assert.rejects(ask({action:'submit',ref}),/APPROVAL_REQUIRED/);
  allowed=true;
  const result=await ask({action:'submit',ref});
  const point={action:'drill',ref:result.ref,goal:'expression',row:result.rows.expression.findIndex(east)};
  allowed=false;
  await assert.rejects(ask(point),/APPROVAL_REQUIRED/);
  allowed=true;
  assert.equal((await ask(point)).members.length,4);
});

test('independent randomized oracle for eligibility, subject-day sums and three-valued conditions',async t=>{
  let seed=24;
  const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n};
  const data={pods:[],usage:[],restarts:[]},expected=new Map();
  for(let i=0;i<300;i++){
    const uid='p'+i,base={tenant_id:'demo',cluster_id:'a',uid};
    const environment=['prod','prod','dev','test',null][rand(5)];
    data.pods.push({...base,namespace:'x',name:'same',environment});
    const cpu=[],mem=[],deltas=[];
    for(let j=rand(5);j>0;j--){
      const c=rand(130),m=rand(130),cr=rand(2)*100,mr=rand(2)*100;
      data.usage.push({...base,ts:end-j,used_mc:c,request_mc:cr,used_bytes:m,request_bytes:mr});
      if(cr)cpu.push(c);
      if(mr)mem.push(m);
    }
    for(let j=rand(5);j>0;j--){
      const delta=rand(6)-1;
      data.restarts.push({...base,ts:end-j,container:'c'+(j%2),delta});
      if(delta>=0)deltas.push(delta);
    }
    if(!environment||environment==='test'||(!cpu.length&&!mem.length))continue;
    const sum=a=>a.reduce((x,y)=>x+y,0);
    const hot=sum(cpu)>80*cpu.length||sum(mem)>90*mem.length;
    const cold=!hot&&cpu.length&&mem.length;
    const low=deltas.length&&sum(deltas)<=3;
    expected.set(uid,cold||low?0:hot&&sum(deltas)>3?1:null);
  }
  data.restarts.push({...data.restarts[0]});
  data.usage.push({...data.usage[0]});
  const answer=execute(await start(t,data),k,expressions[k]);
  assert.deepEqual(new Map(answer.drill(0).map(m=>[m.uid,m.hit])),expected);
  const hits=[...expected.values()].filter(x=>x===1).length;
  const unknown=[...expected.values()].filter(x=>x===null).length;
  assert.ok(hits&&unknown&&expected.size>50);
  assert.equal(answer.rows[0].share,hits/expected.size);
  assert.equal(answer.rows[0].unknown,unknown);
});

test('mobile report switches checked thresholds, boolean groups and domains with sorted drill',async()=>{
  const {report}=await import('../scripts/expression-report.mjs');
  const {createRequire}=await import('node:module');
  const {chromium}=createRequire(new URL('../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent(await report());
    assert.deepEqual(errors,[]);
    const first=page.locator('#rows details').first();
    const check=async(rate,n)=>{
      assert.equal(await first.locator('b').innerText(),rate);
      await first.locator('summary').click();
      assert.equal(await first.locator('tbody tr:visible').count(),n);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    };
    await check('50.00%',4);
    assert.equal(await first.locator('.snull').count(),1);
    await page.selectOption('#limit','2');
    await check('75.00%',4);
    await page.selectOption('#logic','all');
    await check('0.00%',4);
    await page.click('#cloudops');
    await check('33.33%',3);
    await page.selectOption('#limit','2');
    await check('0.00%',3);
    await page.click('#proof summary');
    assert.match(await page.locator('pre').innerText(),/expr_members/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
});
