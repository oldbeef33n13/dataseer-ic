import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {installDefinitionHost} from '../vendors/dari/dist/dsh-plugin-dari/lib/index.mjs';
import domain from '../vendors/lab-ontology/wireless_model/manifest.json' with {type:'json'};
import campus from '../examples/extensions/campus.json' with {type:'json'};
import workloads from '../examples/extensions/workloads.json' with {type:'json'};
import kubernetes from '../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import {synthetic,end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';
const bundle=()=>createHash('sha256').update(readFileSync('vendors/dari/dist/dsh-plugin-dari/lib/index.mjs')).digest('hex');
const fixture={domain,bindings:{since:0,until:86400},permissions:[],data:{samples:[
  [-60,75],[-80,80],[-100,null],[-200,99],[-90,40],[-85,100]
].map(([power,latency],i)=>({tenant_id:i===5?'another':'customer',zone:'west',receiver:'r'+i,ts:1,power,latency}))}};
const podModel=kubernetes;
const permissions=['pod_identity','interval_delta'];
const podPack={domain:podModel,data:synthetic(),bindings:{since:end-86400,until:end,cpu:.8},permissions,extension:workloads};
const request={action:'plan',domain:domain.id,intent:'quality'};
const plan=goal=>({action:'plan',domain:domain.id,goals:[goal]});
function host(t){
  const session={},prompts=[],effects=[];
  let tool,approval=()=>Promise.resolve('allowed-once');
  const service=installDefinitionHost({tools:{register(d){tool=d}},effect(cb){effects.push(cb())},
    get:k=>k==='approval'?{request(input){prompts.push(input.reason);return approval(input)}}:undefined});
  t.after(async()=>{for(const dispose of effects)await dispose?.()});
  const run=args=>tool.execute(args,{agent:{session}});
  async function execute(p){
    assert.equal(p.status,'Planned',JSON.stringify(p));
    const {ref}=p;
    const check=await run({action:'check',ref});
    assert.equal(check.status,'Checked',JSON.stringify(check));
    return run({action:'submit',ref});
  }
  return {run,execute,prompts,attach:(p,tenant='customer',authority)=>service.attach(session,tenant,[p],authority),
    detach:()=>service.detach(session),setApproval:f=>{approval=f}};
}
test('one built plugin supports a new N, X-only metrics, thresholds and defaults, and a second domain',async t=>{
  const hash=bundle();
  const {run,attach,execute,prompts,detach,setApproval}=host(t);
  await attach(fixture);
  const info=(await run({action:'discover'})).domains[0];
  assert.equal(info.expressions.fields.signal.unit,'unit:dBm');
  assert.equal((await run(plan('weak'))).error,'INTENT_REQUIRED');
  const question=await run(request);
  assert.equal(question.status,'NeedsDecision');
  const choice={action:'decide',ref:question.ref,goal:'*'};
  setApproval(async()=> 'rejected');
  await assert.rejects(run(choice),/APPROVAL_REQUIRED/);
  assert.match(prompts.at(-1),/服务目标.*-70 dBm/);
  assert.match(prompts.at(-1),/保底目标.*-90 dBm/);
  setApproval(async()=> 'allowed-once');
  const result=await execute(await run(choice));
  assert.equal(result.rows.weak[0].share,.75);
  assert.equal(result.rows.severe[0].share,.25);
  const evidence=(ref,goal)=>run({action:'summarize',ref,cells:[{goal,row:0,field:'share'}]});
  assert.match((await evidence(result.ref,'weak')).summary,/3 \/ 4 = 75%/);
  const members=(ref,goal)=>run({action:'drill',ref,goal,row:0});
  assert.equal((await members(result.ref,'severe')).members.length,4);
  const active={...fixture,extension:campus};
  await attach(active);
  assert.equal((await members(result.ref,'weak')).error,'INVALID_RESULT');
  const extended=(await run({action:'discover'})).domains[0];
  assert.equal(extended.catalog.weak,campus.labels.weak);
  const preferred=await run(request);
  assert.equal(preferred.receipt.decision.source,'extension');
  assert.equal((await execute(preferred)).rows.weak[0].share,.75);
  const again=await run({...request,reconsider:true});
  assert.equal(again.status,'NeedsDecision');
  const override=await execute(await run({action:'decide',ref:again.ref,goal:'severe'}));
  assert.equal(override.rows.severe[0].share,.25);
  assert.equal((await run(request)).receipt.decision.source,'extension');
  const named=await execute(await run(plan('degraded')));
  assert.equal(named.rows.degraded[0].unknown,1);
  assert.deepEqual(named.receipt.coverage.degraded,{eligible:4,included:4,filtered:0});
  assert.equal(named.rows.degraded[0].share,.25);
  assert.equal((await members(named.ref,'degraded')).members.length,4);
  assert.match((await evidence(named.ref,'degraded')).summary,/未知 1/);
  const adHoc=await execute(await run({action:'plan',domain:domain.id,expression:campus.indicators.degraded.expression}));
  assert.deepEqual(adHoc.rows.expression,named.rows.degraded);
  const changed=structuredClone(active);
  changed.extension.version='2';
  changed.extension.defaults.quality='severe';
  changed.extension.indicators.degraded.expression.match.all[1].value=90;
  await attach(changed);
  assert.equal((await execute(await run(request))).rows.severe[0].share,.25);
  const revised=await execute(await run(plan('degraded')));
  assert.equal(revised.rows.degraded[0].share,0);
  assert.notEqual(revised.receipt.policy,named.receipt.policy);
  await attach(podPack,'demo');
  const pods=await execute(await run({action:'plan',domain:podModel.id,goals:['recurrent']}));
  const row=pods.rows.recurrent.findIndex(x=>x.cluster_id==='east'&&x.namespace==='pay');
  const point=pods.rows.recurrent[row];
  assert.deepEqual([point.hits,point.total,point.unknown],[2,4,1]);
  assert.equal((await run({action:'drill',ref:pods.ref,goal:'recurrent',row})).members.length,4);
  assert.equal(bundle(),hash);
  await detach();
  await assert.rejects(run(request),/DOMAIN_UNAUTHORIZED/);
});
test('fail closed on bad X, unavailable permission, conflicting names or incompatible units without replacing active session',async t=>{
  const {attach,run,execute}=host(t);
  await attach(fixture);
  const q=await run(request);
  for(const [patch,code] of [
    [{baseVersion:'9'},/EXTENSION_MISMATCH/],[{permissions:['anything']},/INVALID_DEFINITION/],
    [{bindings:{since:9}},/INVALID_DEFINITION/],[{defaults:{quality:'invented'}},/INVALID_DEFAULT/],
    [{labels:{bogus:'fake'}},/UNKNOWN_GOAL/],[{indicators:{weak:campus.indicators.degraded}},/DUPLICATE_INDICATOR/],
    [{indicators:{a:{sql:'select 1'}}},/INVALID_DEFINITION/],
  ])await assert.rejects(attach({...fixture,extension:{...campus,...patch}}),code);
  const bad=structuredClone(campus);
  bad.indicators.degraded.expression.match.all[0].unit='unit:ms';
  await assert.rejects(attach({...fixture,extension:bad}),/UNIT_MISMATCH/);
  await assert.rejects(attach({...podPack,permissions:[]},'demo'));
  const p=await run({action:'decide',ref:q.ref,goal:'weak'});
  assert.equal((await execute(p)).rows.weak[0].hits,3);
});
test('replacement invalidates in-flight approval and old plan even for the same session',async t=>{
  const {run,attach,setApproval}=host(t);
  await attach(fixture);
  const q=await run(request);
  setApproval(async()=>{await attach({...fixture,extension:campus});return 'allowed-once'});
  await assert.rejects(run({action:'decide',ref:q.ref,goal:'weak'}),/DOMAIN_UNAUTHORIZED/);
  const {ref}=await run(request);
  await attach(fixture);
  assert.equal((await run({action:'check',ref})).error,'INVALID_PLAN');
});

import ledger from '../vendors/lab-ontology/icloud_model/ledger.json' with {type:'json'};
import operations from '../examples/extensions/operations.json' with {type:'json'};
test('N-only current membership, X-only online default and new alarm rate, including null states and duplicate facts',async t=>{
  const {attach,execute,run}=host(t);
  const devices=['Normal','Alarm','Offline','Unregistered',null].map((status,i)=>({
    site:'A',device:'d'+i,tenant_id:'customer',status}));
  devices.push({...devices[1]},{...devices[0],site:'B'},{...devices[2],tenant_id:'other'});
  const input={domain:ledger,permissions:[],bindings:{},data:{devices}};
  await attach(input);
  const q={action:'plan',domain:ledger.id,intent:'availability'};
  const ask=await run(q);
  assert.equal(ask.status,'NeedsDecision');
  const compare=await execute(await run({action:'decide',ref:ask.ref,goal:'*'}));
  const a=r=>r.site==='A';
  assert.equal(compare.rows.online_rate.find(a).share,2/5);
  assert.equal(compare.rows.strict_rate.find(a).share,1/5);
  assert.equal(compare.rows.strict_rate.find(r=>r.site==='B').share,1);
  await attach({...input,extension:operations});
  const approved=await execute(await run(q));
  assert.equal(approved.receipt.decision.source,'extension');
  assert.equal(approved.receipt.rules.time,'current');
  assert.equal(approved.rows.online_rate.find(a).unknown,0);
  const alarm=await execute(await run({action:'plan',domain:ledger.id,goals:['alarm_rate']}));
  const row=alarm.rows.alarm_rate.findIndex(a);
  const point={goal:'alarm_rate',row};
  assert.equal(alarm.rows.alarm_rate[row].share,.2);
  const {members}=await run({action:'drill',ref:alarm.ref,...point});
  assert.equal(members.length,5);
  assert.equal(members.find(m=>m.state===null).hit,0);
  assert.match((await run({action:'summarize',ref:alarm.ref,cells:[{...point,field:'share'}]})).summary,/1 \/ 5 = 20%/);
  const tamper=structuredClone(operations);
  tamper.indicators.alarm_rate.expression.match.all[1].value='invented';
  await assert.rejects(attach({...input,extension:tamper}),/INVALID_LITERAL/);
  await assert.rejects(attach({...input,bindings:{since:0,until:10}}),/INVALID_CURRENT/);
  await assert.rejects(attach({...input,data:{devices:[{...devices[0],status:'invented'}]}}),/UNKNOWN_ENUM/);
  await assert.rejects(attach({...input,data:{devices:[...devices,{...devices[1],status:'Normal'}]}}));
});

import {readdirSync} from 'node:fs';

// Business owners add a fixture alongside an extension. The same plugin and
// assertion logic run all cases, without per-domain code or model calls.
const folder='examples/extensions/';
for(const file of readdirSync(folder).filter(n=>n.endsWith('.case.json')).sort()){
  test('declarative contract '+file,async t=>{
    const {run,attach,execute}=host(t);
    const read=path=>JSON.parse(readFileSync(path,'utf8'));
    const c=read(folder+file);
    assert.match(c.ontology,/^[a-z0-9_]+\/[a-z0-9_-]+\.json$/);
    if(c.extension)assert.match(c.extension,/^[a-z0-9_-]+\.json$/);
    const n=read('vendors/lab-ontology/'+c.ontology);
    const x=c.extension&&read(folder+c.extension);
    const initial=bundle();
    await attach({domain:n,extension:x,data:c.data,permissions:c.permissions??[],bindings:c.bindings??{}},c.tenant);
    const published=(await run({action:'discover'})).domains[0];
    assert.ok(c.checks.length>0);
    for(const {intent,choice,goal,expected,coverage} of c.checks){
      assert.ok(Object.hasOwn(published.catalog,goal));
      let p=await run({action:'plan',domain:n.id,...(intent?{intent}:{goals:[goal]})});
      if(choice){
        assert.equal(p.status,'NeedsDecision');
        p=await run({action:'decide',goal:choice,ref:p.ref});
      }
      const answer=await execute(p);
      assert.deepEqual(answer.rows[goal],expected);
      if(coverage)assert.deepEqual(answer.receipt.coverage[goal],coverage);
      for(const [row,point] of expected.entries()){
        const cell={goal,row};
        const {facts}=await run({action:'summarize',ref:answer.ref,cells:[{...cell,field:'share'}]});
        assert.equal(facts[0].value,point.share);
        const {members}=await run({action:'drill',ref:answer.ref,...cell});
        assert.equal(members.length,point.total);
        assert.equal(members.filter(m=>m.hit===1).length,point.hits);
        assert.equal(members.filter(m=>m.hit===null).length,point.unknown);
      }
    }
    assert.equal(bundle(),initial);
  });
}
