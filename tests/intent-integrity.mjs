import assert from 'node:assert/strict';
import {statusRequest} from '../vendors/dari/packages/dari-model/src/adapters/ic/status-request.ts';
import {differences} from '../vendors/dari/packages/dari-model/src/intent-integrity.ts';

export const question='查澄川科技有限公司当前各站点的全部设备在线率和告警率，放在同一张表。正常和告警算在线，告警率只看当前状态为告警的设备，分母都是本站全部设备。能点击看分子和分母。';

export async function verifyTable({interaction,click,cell}){
  const pair=interaction();
  const rows=pair.table.typedRows;
  assert.equal(rows.length,3);
  for(const [i,site,online,total,alarm] of [[0,'A',6,7,1],[1,'B',1,5,1],[2,'C',0,0,0]]){
    const [id,,n,d,r,a,f]=rows[i];
    assert.deepEqual([id,n,d,a],[site,online,total,alarm]);
    if(total)assert.ok(Math.abs(r-online*100/total)<1e-10&&Math.abs(f-alarm*100/total)<1e-10);
    else assert.deepEqual([r,f],[null,null]);
    for(const [column,count] of [[2,n],[3,d],[4,d],[5,a],[6,d]]){
      const action=cell(pair,column,i);
      if(!count)assert.equal(action,null);
      else assert.equal((await click(pair,action)).fields.length,count);
    }
  }
  console.log('G12 verified dual rates, empty denominator and contributor clicks');
}
export async function runIntegrity(host){
  const {user,call,messages}=host;
  assert.deepEqual(differences({units:['a','b']},{units:['b','a']}),[]);
  assert.deepEqual(differences({units:['a']},{units:['b']}),[{field:'units',missing:['a'],unexpected:['b']}]);
  const base={action:'plan',tenant_name:'澄川科技有限公司'};
  const invoke=args=>call('dari_capability',args);
  const discover=()=>invoke({action:'discover'});
  const plan=(intent,extra)=>invoke({...base,intent,...extra});
  // A restored host can expose only a snapshot. Never use the tool's own text.
  const restored=(text,kind='user')=>({snapshotEvents:()=>[
    {type:'user/message',data:{source:{kind,rpcId:'r'},content:[{type:'text',text}]}}
  ]});
  const spec=statusRequest(restored(question),'ic');
  assert.throws(()=>spec.verifyRows([{site:'A',name:'同名',online:6,total:7,rate:6/7}]),/INTENT_MISMATCH/);
  assert.equal(statusRequest(restored(question),'other'),undefined);
  assert.equal(statusRequest({},'ic'),undefined);
  assert.equal(statusRequest(restored(question,'push-to-user'),'ic'),undefined);
  assert.equal(statusRequest(restored('各站点全部设备在线率和网络设备告警率'),'ic').expectedIntent,undefined);
  assert.equal(statusRequest(restored('各站点所有设备告警率与在线率同表，只有正常算在线'),'ic').expectedIntent.online,'normal');
  assert.equal(statusRequest(restored('各站点网络设备健康度由在线率和告警率组成'),'ic'),undefined);
  user(question);
  const {expectedIntent:intent}=await discover();
  assert.deepEqual(intent,{subject:'六域设备',groupBy:['site'],result:'share',statuses:['online','alarm'],
    online:'normal_alarm',denominator:'all',drill:['numerator','denominator']});
  user('继续');
  user('只看网络设备','push-to-user');
  for(const [patch,field] of [[{subject:'网络设备'},'dataset'],[{statuses:['online']},'alarm'],
    [{online:'normal'},'online'],[{drill:['numerator']},'actions']]){
    const r=await plan({...intent,...patch});
    assert.equal(r.code,'INTENT_MISMATCH',JSON.stringify(r));
    assert.ok(!r.plan_ref&&r.issues.some(i=>i.field===field));
    assert.deepEqual(r.expectedIntent,intent);
    assert.doesNotMatch(JSON.stringify(r),/ic::|network_device|澄川/);
  }
  assert.equal((await plan(intent,{tenant_name:'澄川建设有限公司'})).code,'INTENT_TENANT');
  assert.equal((await invoke({...base,goal:'online_rate'})).code,'INTENT_MISMATCH');
  assert.deepEqual((await plan({...intent,also:'alarm_rate'})).expectedIntent,intent);
  for(const tool of ['dari_check','dari_submit'])await assert.rejects(call(tool,{src_path:'other.dari'}),/INTENT_REQUIRED/);
  const checked=async()=>{
    const r=await plan(intent);
    assert.equal(r.status,'Proven',JSON.stringify(r));
    const ref={plan_ref:r.plan_ref};
    await call('dari_check',ref);
    return ref;
  };
  const old=await checked();
  const other={session:{id:'isolated',cwd:host.root,snapshotEvents:()=>[]}};
  await assert.rejects(call('dari_check',old,other),/STALE_PLAN/);
  user('改为网络设备');
  await assert.rejects(call('dari_submit',old),/STALE_INTENT/);
  assert.equal((await discover()).expectedIntent.subject,'网络设备');
  user('各站点设备告警率和在线率放同一张表');
  assert.equal((await plan(intent)).code,'INTENT_DECISION');
  user('全部设备');
  assert.equal((await discover()).expectedIntent.subject,'六域设备');
  assert.equal(messages.length,0);
  user(question);
  await call('dari_submit',await checked());
  assert.equal(messages.length,1);
  await verifyTable(host);
  user('只看各站点网络设备在线率');
  assert.equal((await discover()).expectedIntent,undefined);
}
