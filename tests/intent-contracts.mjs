import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {changeRelease,validateBundle,releaseHead} from '../vendors/dari/packages/dari-model/src/definition-releases.ts';
import {interpretRequest,compileRequest} from '../vendors/dari/packages/dari-model/src/request-contract.ts';
import domain from '../vendors/lab-ontology/icloud_model/ledger.json' with {type:'json'};
import extension from '../examples/extensions/status-terms.json' with {type:'json'};
import fixture from '../examples/extensions/support.case.json' with {type:'json'};
import {question,verifyTable} from './intent-integrity.mjs';

const grant={tenant:fixture.tenant,data:fixture.data,permissions:[],bindings:{}};
export async function prepare(root){
  const store=join(root,'requests.sqlite');
  const publish=async(expected,bundle)=>{
    const {digest,goals}=await validateBundle(bundle,grant);
    if(bundle.extension?.indicators)assert.ok(goals.includes('alarm_rate'));
    return changeRelease(store,domain.id,expected,{action:'publish',bundle,digest,grant});
  };
  await publish(0,{domain});
  const config={intentRelease:{domain:domain.id,store}};
  const file=join(root,'dari.json');
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file)),intentRelease:{store:'fake',domain:'other'}}));
  async function run(host){
    const {call,user,messages}=host;
    const invoke=args=>call('dari_capability',args);
    const discover=()=>invoke({action:'discover'});
    const plan=intent=>invoke({action:'plan',tenant_name:'澄川科技有限公司',intent});
    const checked=async intent=>{
      const p=await plan(intent);
      assert.equal(p.status,'Proven',JSON.stringify(p));
      const ref={plan_ref:p.plan_ref};
      await call('dari_check',ref);
      return ref;
    };
    user(question);
    const original=(await discover()).expectedIntent;
    assert.equal(original.subject,'六域设备');
    const old=await checked(original);
    const n=structuredClone(domain);
    n.requestContract.terms.grain.push('场站');
    n.requestContract.version='2';
    await publish(1,{domain:n});
    await assert.rejects(call('dari_submit',old),/STALE_PLAN/);
    user('各场站全部设备的在线率和告警率同表');
    assert.equal((await discover()).expectedIntent.subject,original.subject);
    const custom='查澄川科技有限公司各园区的在网率和异常占比同表，能点击看命中项和基数。';
    user(custom);
    assert.equal((await discover()).expectedIntent,undefined);
    await publish(2,{domain:n,extension});
    assert.match((await plan(original)).instruction,/设备范围/);
    user('全量资产');
    const ask=await plan(original);
    assert.equal(ask.code,'INTENT_DECISION');
    assert.deepEqual(ask.contract,{id:'status_pair',version:'2',release:'3'});
    assert.equal(ask.instruction,extension.requestExtension.questions.policy);
    user('继续');
    assert.equal((await discover()).code,'INTENT_DECISION');
    user('黄灯也算在线');
    const intent=(await discover()).expectedIntent;
    assert.deepEqual(intent,original);
    for(const patch of [{statuses:['online']},{subject:'网络设备'},{online:'normal'},{drill:[]}]){
      const r=await plan({...intent,...patch});
      assert.ok(!r.plan_ref&&r.status==='Blocked');
    }
    assert.equal(messages.length,0);
    await call('dari_submit',await checked(intent));
    assert.equal(messages.length,1);
    await verifyTable(host);
    user('改成仅绿灯在线');
    assert.equal((await discover()).expectedIntent.online,'normal');
    user('改为网通资产');
    assert.equal((await discover()).expectedIntent.subject,'网络设备');
    user('各园区全量资产在网率和异常占比，黄灯也算在线，仅绿灯在线');
    assert.equal((await discover()).code,'INTENT_DECISION');
    user(question);
    const stale=await checked(original);
    for(const patch of [{aliases:{network:['全量资产设备','全部设备组']}},{require:['fake']},{aliases:{all:['网络设备']}},{aliases:{sql:['SELECT']}},
      {aliases:{all:['']}},{questions:{scope:' ' }},{skip:['在线率']},{aliases:{all:['x'.repeat(300)]}}]){
      await assert.rejects(publish(3,{domain:n,extension:{...extension,requestExtension:patch}}),/INVALID_REQUEST/);
    }
    const partial=structuredClone(n);
    partial.requestContract.output.statuses.pop();
    await assert.rejects(publish(3,{domain:partial}),/INCOMPATIBLE_REQUEST/);
    const weak=structuredClone(n);
    weak.requestContract.slots.scope.required=false;
    await assert.rejects(publish(3,{domain:weak}),/INCOMPATIBLE_REQUEST/);
    assert.equal(releaseHead(store,n.id).generation,3);
    await changeRelease(store,n.id,3,{action:'rollback',generation:2,grant});
    await assert.rejects(call('dari_submit',stale),/STALE_PLAN/);
    user(custom);
    assert.equal((await discover()).expectedIntent,undefined);
    user(question);
    const before=await checked(original);
    await changeRelease(store,n.id,4,{action:'disable'});
    assert.equal((await discover()).status,'Blocked');
    await assert.rejects(call('dari_submit',before),/STALE_PLAN/);
    await changeRelease(store,n.id,5,{action:'activate',generation:3,grant});
    user(custom);
    assert.equal((await discover()).code,'INTENT_DECISION');
    const stricter=structuredClone(extension);
    stricter.version='2';
    stricter.requestExtension.requiredRoles=['numerator','denominator'];
    await publish(6,{domain:n,extension:stricter});
    user('各园区全量资产在网率和异常占比同表，黄灯也算在线');
    const enforced=(await discover()).expectedIntent;
    assert.deepEqual(enforced.drill,['numerator','denominator']);
    const {drill,...omitted}=enforced;
    assert.equal((await plan(omitted)).code,'INTENT_MISMATCH');
    // No IC terms or fixed choice names in the generic interpreter.
    const demo=compileRequest({id:'travel',version:'1',terms:{topic:['距离'],unit:['公里'],detail:['路段']},
      coverage:{syntax:['的'],follow:['仅看'],links:{topic:'distance',unit:'unit',detail:'detail'}},
      allOf:['topic'],slots:{units:{choices:['unit'],required:true,question:'单位？'}},actions:['展开'],
      roles:['detail'],skip:['历史'],block:['预计'],conflict:'范围？',retry:['继续'],prefixes:['改为']});
    const log=['距离，展开路段','公里'].map(text=>({type:'user/message',data:{source:{kind:'user',rpcId:text},content:[{type:'text',text}]}}));
    assert.equal(interpretRequest({snapshotEvents:()=>log},demo).choices.units,'unit');
    console.log('G13 passed N/X hot publication, two decisions, evidence, stale refs, rollback and disable');
  }
  return {config,run};
}
