import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cases,day,growth,gt,lag,sum,podData,vmData,timeSession,runTime} from '../scripts/time-examples.mjs';
import {end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
async function open(t,...args){
  const s=await timeSession(...args);
  t.after(()=>s.close());
  return s;
}
test('strict consecutive days exclude gaps and ties and include both parts of a migration day',async t=>{
  const s=await open(t);
  const q=runTime(s,cases.rising);
  assert.deepEqual(q.rows.map(r=>r.vm_id),['x','z']);
  assert.equal(q.rows[1].windows,2);
  const all=runTime(s,{...cases.rising,temporal:{...cases.rising.temporal,mode:'matches'}});
  assert.deepEqual(all.rows.map(r=>r.vm_id),['x','z','z']);
  assert.deepEqual(all.drill(0).map(r=>r.cpu),[50,55,60]);
  assert.equal(q.rows[0].window_start,end-7*day);
  assert.equal(q.rows[0].at_time,end-5*day);
  const d=runTime(s,{domain:'cloudops',temporal:{series:'vm',periods:7,mode:'latest',formula:'cpu'}});
  assert.equal(d.rows.find(r=>r.vm_id==='x').result,80);
});
test('adjacent complete weeks, zero baseline, missing day, exact threshold and UID reuse',async t=>{
  const s=await open(t);
  const weekly=runTime(s,cases.weekly);
  const values=Object.fromEntries(weekly.rows.map(r=>[r.cluster_id+r.uid,r.result]));
  assert.deepEqual(values,{easta:1,eastb:0,eastc:null,eastd:null,easte:0,eastf:0,westa:0});
  assert.equal(weekly.rows.find(r=>r.uid==='d').reason,'ZERO_BASE');
  assert.equal(weekly.rows.find(r=>r.uid==='c').reason,'MISSING_EVIDENCE');
  const evidence=weekly.drill(weekly.rows.findIndex(r=>r.uid==='c'));
  assert.equal(evidence.length,14);
  assert.equal(evidence.filter(r=>r.restarts===null).length,1);
  const q=runTime(s,{domain:'kubernetes',temporal:{...cases.weekly.temporal,formula:growth}});
  assert.deepEqual(q.rows.slice(0,5).map(r=>r.result),[100,50,null,null,-100]);
  assert.equal(q.plan.steps.filter(x=>x.startsWith('time_calc')).length,3);
});
test('CPU or memory over 90 percent, three adjacent five-minute buckets',async t=>{
  const s=await open(t);
  const q=runTime(s,cases.pressure);
  assert.deepEqual(q.rows,[{cluster_id:'east',at_time:end-600,window_start:end-1200,result:1,reason:null}]);
  assert.deepEqual(q.drill(0).map(r=>[r.cpu,r.memory]),[[95,50],[40,96],[95,50]]);
});
test('event partitioning, per-metric validity and packet ratio of sums',async t=>{
  const s=await open(t);
  const q=runTime(s,cases.migration);
  assert.equal(q.rows.length,1);
  const [m]=q.rows;
  assert.deepEqual([m.old_host,m.new_host,m.cpu_before,m.cpu_after,m.cpu_improvement],['h1','h2',90,70,20]);
  assert.ok(Math.abs(m.loss_improvement-2/3)<1e-10);
  assert.equal(q.drill(0).length,4);
  assert.equal(q.drill(0).find(r=>r.side==='before'&&r.metric==='loss').samples,2);
});

test('rolling windows, offset, differences, ratios and undefined arithmetic',async t=>{
  const s=await open(t);
  const calculate=(formula,offset=0)=>runTime(s,{domain:'cloudops',temporal:{series:'vm',periods:4,mode:'latest',formula,offset}});
  const mean=calculate({op:'mean',arg:'cpu',n:3},4-1);
  assert.equal(mean.rows.find(r=>r.vm_id==='y').result,null);
  const delta=calculate({op:'sub',left:'cpu',right:'memory'});
  assert.equal(delta.plan.description.unit,'points');
  assert.equal(delta.rows.find(r=>r.vm_id==='x').result,35);
  const total=calculate({op:'add',left:'cpu',right:'memory'});
  assert.equal(total.rows.find(r=>r.vm_id==='x').result,125);
  const ratio=calculate({op:'divide',left:'cpu',right:'memory'});
  assert.ok(Math.abs(ratio.rows.find(r=>r.vm_id==='x').result-80/45)<1e-10);
  const moving=calculate({op:'mean',arg:'cpu',n:3});
  assert.ok(Math.abs(moving.rows.find(r=>r.vm_id==='x').result-230/3)<1e-10);
  assert.equal(moving.drill(moving.rows.findIndex(r=>r.vm_id==='x')).length,3);
});

test('event half-open boundaries, adjacent migrations and missing after evidence',async t=>{
  const vm=vmData(),move=end-43200;
  const stay=vm.stays.find(r=>r[0]==='demo'&&r[1]==='x'&&r[2]==='h2');
  stay[4]=move+600;
  vm.stays.push(['demo','x','h3',move+600,move+1200],['demo','x','h2',move+1200,null]);
  for(const [delta,value] of [[-3601,1],[-3600,80],[599,60],[600,40],[1199,40]])
    vm.readings.push(['demo','x',move+delta,value,10]);
  const s=await open(t,vm);
  const q=runTime(s,cases.migration);
  assert.deepEqual(q.rows.map(r=>[r.cpu_before,r.cpu_after,r.cpu_improvement]),[[85,65,20],[65,40,25],[40,null,null]]);
  assert.equal(q.rows[0].window_end,move+600);
  assert.equal(q.rows[2].window_start,move+600);
  assert.equal(q.rows[1].loss_improvement,null);
  assert.equal(q.drill(2).find(r=>r.metric==='cpu'&&r.side==='after').samples,0);
  const short=runTime(s,{domain:'cloudops',temporal:{event:'migration',metrics:['cpu'],seconds:60}});
  assert.equal(short.rows[0].cpu_before,null);
  assert.equal(short.rows[0].cpu_after,70);
  assert.ok(!short.plan.steps.includes('net'));
});

test('strict grammar, time bounds, stale references and immutable inputs',async t=>{
  const s=await open(t);
  const base=structuredClone(cases.rising);
  const plan=x=>s.invoke({action:'plan',domain:'cloudops',temporal:{...base.temporal,...x}});
  assert.throws(()=>plan({periods:2}),/INSUFFICIENT_WINDOW/);
  assert.throws(()=>plan({periods:63}),/INVALID_WINDOW/);
  assert.throws(()=>plan({offset:-1}),/INVALID_WINDOW/);
  assert.throws(()=>plan({periods:NaN}),/INVALID_WINDOW/);
  assert.throws(()=>plan({formula:'capacity'}),/UNKNOWN_TIME_FIELD/);
  assert.throws(()=>plan({formula:gt('cpu',90,'count')}),/UNIT_MISMATCH/);
  assert.throws(()=>plan({formula:{op:'add',left:'cpu',right:gt('cpu',1)}}),/UNIT_MISMATCH/);
  assert.throws(()=>plan({formula:lag('cpu',0)}),/INVALID_WINDOW/);
  assert.throws(()=>plan({formula:{op:'sql',source:'raw'}}),/INVALID_OPERATOR/);
  assert.throws(()=>plan({formula:'cpu'}),/BOOLEAN_REQUIRED/);
  assert.throws(()=>plan({until:end-1}),/INVALID_TEMPORAL/);
  let depth='cpu';
  for(let i=0;i<12;i++)depth=lag(depth);
  assert.throws(()=>plan({formula:depth}),/FORMULA_LIMIT/);
  const {ref}=plan({});
  base.temporal.formula.value=1000;
  assert.equal(s.invoke({action:'check',ref}).description.request.formula.value,0);
  const receipt=s.invoke({action:'submit',ref});
  const replacement=runTime(s,cases.weekly);
  assert.throws(()=>s.invoke({action:'drill',ref:receipt.ref,goal:'temporal',row:0}),/INVALID_RESULT/);
  assert.equal(replacement.rows.length,7);
  const data=podData();
  data.capacity[0].ts++;
  const bad=await open(t,vmData(),data);
  assert.throws(()=>runTime(bad,cases.pressure),/MISALIGNED_TIME/);
});

test('independent scan oracle for gaps, ties and overlapping triples across 120 VMs',async t=>{
  const vm=vmData(),expected=[];
  vm.readings=[];
  let seed=25;
  const rnd=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>10)%n};
  for(let i=0;i<120;i++){
    const id='guest'+i;
    vm.vms.push(['demo',id,'h1','running',2,4]);
    vm.stays.push(['demo',id,'h1',end-7*day,null]);
    const series=[];
    for(let n=0;n<7;n++){
      const ts=end-(7-n)*day;
      const values=[];
      for(let j=rnd(4);j>0;j--){
        const value=rnd(6)*20;
        vm.readings.push(['demo',id,ts+j,value,20]);
        values.push(value);
      }
      series.push(values.length?values.reduce((a,b)=>a+b)/values.length:null);
      if(n>=2&&series.slice(-3).every(Number.isFinite)&&series[n-2]<series[n-1]&&series[n-1]<series[n])
        expected.push(id+'-'+ts);
    }
  }
  const session=await open(t,vm);
  const all=runTime(session,{...cases.rising,temporal:{...cases.rising.temporal,mode:'matches'}});
  assert.ok(expected.length>10);
  assert.deepEqual(all.rows.map(r=>r.vm_id+'-'+r.at_time).sort(),expected.sort());
});

test('DSH temporal discovery, checking and approval-gated drill',async t=>{
  const {installDomainTool}=await import('../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts');
  const session=await open(t);
  const who={};
  let permission='rejected',tool;
  installDomainTool({tools:{register(x){tool=x}},get:()=>({request:async()=>permission})},agent=>agent===who?session:null);
  const ask=args=>tool.execute(args,{agent:{session:who}});
  const info=await ask({action:'discover'});
  assert.equal(info.domains.find(x=>x.id==='kubernetes').temporal.series.cluster.step,300);
  const {ref}=await ask({action:'plan',...cases.migration});
  await ask({action:'check',ref});
  await assert.rejects(ask({action:'submit',ref}),/APPROVAL_REQUIRED/);
  permission='allowed-once';
  const result=await ask({action:'submit',ref});
  const point={action:'drill',ref:result.ref,goal:'temporal',row:0};
  permission='rejected';
  await assert.rejects(ask(point),/APPROVAL_REQUIRED/);
  permission='allowed-once';
  assert.equal((await ask(point)).members.length,4);
});

test('mobile report switches all four cases, opens sorted evidence and formula',async()=>{
  const {report}=await import('../scripts/time-report.mjs');
  const {createRequire}=await import('node:module');
  const {chromium}=createRequire(new URL('../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent(await report());
    for(const [id,n,content] of [['rising',3,'50%'],['weekly',7,'近期 14 次'],['pressure',3,'96%'],['migration',2,'0.667%']]){
      await page.click('button[data-key="'+id+'"]');
      const section=page.locator('#'+id);
      const first=section.locator('.point').first();
      await first.locator('summary').click();
      assert.equal(await first.locator('tbody tr:visible').count(),n);
      assert.ok((await first.innerText()).includes(content));
      await section.locator('.plan summary').click();
      assert.match(await section.locator('pre').innerText(),/series|event/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
  }finally{await browser.close()}
});
