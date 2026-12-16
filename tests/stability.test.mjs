import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {statusRequest} from '../vendors/dari/packages/dari-model/src/adapters/ic/status-request.ts';
import {corpus,expectedRows,webCases} from './stability/corpus.mjs';
import {register} from './stability/domains.mjs';
import {checkTable,distribution} from './stability/metrics.mjs';

async function setup(t,x){
  const c=await register(createDomainRegistry(),x);
  t.after(()=>c.close());
  const events=[],session={snapshotEvents:()=>events};
  const user=(text,kind='user')=>events.push({type:'user/message',data:{source:{kind,rpcId:String(events.length)},content:[{type:'text',text}]}});
  const resolve=()=>{
    const matches=[statusRequest(session,'ic'),c.inspectRequest(session)].filter(Boolean);
    assert.ok(matches.length<=1);
    return matches[0];
  };
  return {c,session,user,resolve};
}
test('three-domain corpus is balanced, unique and bound to a fixed web sample',()=>{
  assert.equal(new Set(corpus.map(q=>q.text)).size,60);
  assert.deepEqual(['answer','ask','outside'].map(k=>corpus.filter(q=>q.expected===k).length),[30,18,12]);
  assert.equal(webCases.length,24);
  assert.deepEqual(distribution([10,2,1,4]),{count:4,p50:2,p95:10});
  const rows=expectedRows('pod');
  assert.throws(()=>checkTable('pod',[...rows.slice(1),rows[1]]));
});
for(const domain of ['ic','vm','pod'])test(domain+' fixed recognition and independent evidence',async t=>{
  const {c,session,user,resolve}=await setup(t);
  const failures=[];
  for(const q of corpus.filter(q=>q.domain===domain)){
    user(q.text);
    try{
      const result=resolve();
      const actual=!result?'outside':result.question?'ask':'answer';
      assert.equal(actual,q.expected);
      if(actual==='outside')continue;
      if(actual==='ask'){assert.ok(result.question.includes(q.match),result.question);continue}
      if(domain==='ic'){
        assert.deepEqual(result.expectedIntent,{subject:'六域设备',groupBy:['site'],result:'share',
          statuses:['online','alarm'],denominator:'all',online:'normal_alarm',drill:['numerator','denominator']});
      }else{
        const r=c.prepareAnswer(session).finish();
        assert.equal(r.domain,domain==='vm'?'cloudops':'kubernetes');
        checkTable(domain,r.table.map(([, ...v])=>[...v.slice(0,-2),+(v.at(-1)*100).toFixed(2)]));
        assert.match(r.summary,/未知计入分母/);
      }
    }catch(e){failures.push([q.id,e.message.slice(0,112)])}
  }
  assert.deepEqual(failures,[]);
});
test('clarification, correction, domain switching and stale references in one session',async t=>{
  const {user,c,resolve,session}=await setup(t);
  const ask=id=>user(corpus.find(q=>q.id===id).text);
  ask('vm-11');assert.match(resolve().question,/丢包/);
  user('丢包率超过1%','push-to-user');user('继续');assert.match(resolve().question,/丢包/);
  user('改为丢包率超过1%');
  const result=c.prepareAnswer(session).finish();
  ask('pod-01');assert.equal(resolve().expectedPlan.domain,'kubernetes');
  assert.throws(()=>c.invoke({action:'drill',goal:'joint',row:6,ref:result.ref},session),/STALE_INTENT/);
  ask('ic-11');assert.match(resolve().question,/设备范围/);
  user('全部设备');assert.equal(resolve().expectedIntent.subject,'六域设备');
  user('改为网络设备');assert.equal(resolve().expectedIntent.subject,'网络设备');
  user('改成仅正常算在线');assert.equal(resolve().expectedIntent.online,'normal');
  ask('pod-12');assert.match(resolve().question,/80%/);
  user('改为超过80%');assert.equal(c.prepareAnswer(session).finish().domain,'kubernetes');
  user('换成上个月');assert.match(resolve().question,/无法确认/);
  ask('vm-02');assert.equal(resolve().expectedPlan.domain,'cloudops');
});
test('X aliases affect only the granted session, independently of the base publication',async t=>{
  const base=await setup(t),extended=await setup(t,{aliases:{subject:['云实例']}});
  const text=webCases[0].text.replace('虚机','云实例');
  for(const h of [base,extended])h.user(text);
  assert.equal(base.resolve(),undefined);
  assert.equal(extended.c.prepareAnswer(extended.session).finish().domain,'cloudops');
});

import edge from '../examples/edge/domain.json' with {type:'json'};
import extension from '../examples/edge/extension.json' with {type:'json'};
import {definitionPublication} from '../vendors/dari/packages/dari-model/src/definition-package.ts';
test('new N and X reuse existing compiler, typed evidence and drill with no domain adapter',async t=>{
  const gateways=['one','two','three','zero'].map(gateway=>({gateway,site:'north',tenant_id:'demo'}));
  const memory=gateways.map((g,i)=>({...g,ts:100,used:[95,90,98,1][i],capacity:i===3?0:100}));
  const lines=[0,0,1].map((i,j)=>({...gateways[i],ts:100,drops:1,link:'line'+j}));
  const pack={domain:edge,bindings:{since:0,until:86400,limit:.9},permissions:edge.permissions,data:{gateways,memory,lines}};
  for(const x of [undefined,extension]){
    const registry=createDomainRegistry();
    registry.register(definitionPublication({...pack,extension:x}));
    const c=await registry.connect('demo',['edge']);
    t.after(()=>c.close());
    const events=[],session={snapshotEvents:()=>events};
    const ask=text=>events.push({type:'user/message',data:{source:{kind:'user',rpcId:String(events.length)},content:[{type:'text',text}]}});
    ask('昨日各园区内存日均超过90%且有中断线路的边缘盒子占比，下钻明细');
    if(!x){
      assert.equal(c.inspectRequest(session),undefined);
      ask('昨日各站点内存日均超过90%且有掉线链路的边缘网关占比，下钻明细');
    }
    const r=c.prepareAnswer(session).finish();
    assert.deepEqual(r.table,[[0,'north','1970-01-01',1,3,1,1,1/3]]);
    const d=c.invoke({action:'drill',goal:r.goal,row:0,ref:r.ref},session);
    assert.deepEqual(Object.fromEntries(d.members.map(m=>[m.gateway,m.hit])),{one:1,two:0,three:null});
  }
});
