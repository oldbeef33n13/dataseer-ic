import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,grade} from './answer-pairs.mjs';
import {cloudPublication} from '../scripts/cloudops.mjs';
import {end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {verifiedTable} from '../vendors/dari/packages/dari-model/src/result-facts.ts';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';

async function host(t,opts={}){
  const {question,data}=fixture(opts.name??'original');
  const reg=createDomainRegistry();
  const publication=cloudPublication(data,end);
  let reads=0;
  reg.register({...publication,open(tenant){
    const p=publication.open(tenant);
    const compile=p.compile;
    p.compile=(...args)=>{
      const c=compile(...args);
      return {...c,run(){reads++;return c.run()}};
    };
    return p;
  }});
  const connection=await reg.connect('demo',['cloudops'],{preview:opts.preview});
  t.after(()=>connection.close());
  const events=[];
  const session={snapshotEvents:()=>events};
  const user=(text,kind='user')=>events.push({type:'user/message',data:{source:{kind,rpcId:String(events.length)},content:[{type:'text',text}]}});
  user(question);
  let tool,active=connection,approvals=0;
  const agent={session};
  installDomainTool({tools:{register(d){tool=d}},get:()=>({request:async req=>{
    approvals++;
    return opts.approve?.({req,user,detach:()=>active=undefined})??'allowed-once';
  }})},s=>s===session?active:undefined);
  const call=(action,args={},signal)=>tool.execute({action,...args},{agent,signal});
  return {call,user,agent,tool,connection,session,counts:()=>[approvals,reads]};
}

test('a single approval returns verified rows, traceable summary, original drill and manual controls',async t=>{
  const {call,counts}=await host(t);
  const r=await call('answer');
  assert.equal(r.status,'Verified');
  assert.deepEqual(counts(),[1,1]);
  assert.deepEqual(r.columns,['row','cluster_id','day','hits','total','unknown','misses','share']);
  assert.equal(r.table.length,14);
  const [row,...values]=r.table.find(v=>v[1]==='A'&&v[2]==='2026-12-14');
  assert.deepEqual(values,['A','2026-12-14',1,3,1,1,1/3]);
  assert.match(r.summary,/未知计入分母，不计入分子/);
  assert.ok(r.summary.includes('[row '+row+']')&&r.summary.includes('1/3')&&r.summary.includes('0/2'));
  assert.doesNotMatch(JSON.stringify(r),/SELECT |vm_id|tenant_id|operators/);
  const {ref,goal}=r;
  assert.equal((await call('drill',{ref,goal,row})).members.length,3);
  const fact=await call('summarize',{ref,cells:[{goal,row,field:'share'}]});
  assert.equal(fact.facts[0].value,1/3);
  assert.deepEqual(counts(),[3,1]);
  assert.equal((await call('summarize',{ref,cells:[{goal,row,field:'share',value:.99}]})).error,'INVALID_CLAIM');
  const other=await host(t);
  assert.equal((await other.call('drill',{ref,goal,row})).error,'STALE_INTENT');
});

test('incomplete or untrusted contract, unrecognized request and fabricated claims do not trigger reads',async t=>{
  const {call,counts,user}=await host(t,{name:'clarify'});
  user(fixture('original').question,'push-to-user');
  const clarification=await call('answer');
  assert.equal(clarification.code,'INTENT_DECISION');
  assert.match(clarification.instruction,/停止调用工具/);
  user('只查库存');
  assert.equal((await call('answer')).status,'Unsupported');
  user(fixture('original').question);
  for(const arg of [{goal:'other'},{cells:[]},{summary:'100%'},{ref:'old'},{domain:'cloudops'}])
    assert.equal((await call('answer',arg)).code,'INVALID_INPUT');
  assert.deepEqual(counts(),[0,0]);
});

test('denial, revocation, cancellation and editing the user request invalidate pending reads',async t=>{
  for(const [approve,reason] of [[()=> 'rejected',/APPROVAL_REQUIRED/],[({detach})=>detach(),/DOMAIN_UNAUTHORIZED/]]){
    const h=await host(t,{approve});
    await assert.rejects(h.call('answer'),reason);
    assert.deepEqual(h.counts(),[1,0]);
  }
  const ac=new AbortController();
  const h=await host(t,{approve:()=>ac.abort()});
  await assert.rejects(h.call('answer',{},ac.signal),/abort/i);
  assert.deepEqual(h.counts(),[1,0]);
  const revised=await host(t,{approve:({user})=>user('只查库存')&&'allowed-once'});
  assert.equal((await revised.call('answer')).error,'STALE_INTENT');
  assert.deepEqual(revised.counts(),[1,0]);
});

test('one shot references cannot be replayed or displace a newer plan on cancellation',async t=>{
  const {connection,session,counts}=await host(t);
  const first=connection.prepareAnswer(session),second=connection.prepareAnswer(session);
  assert.throws(()=>first.finish(),/INVALID_PLAN/);
  assert.equal(second.finish().status,'Verified');
  assert.throws(()=>second.finish(),/INVALID_PLAN/);
  assert.deepEqual(counts(),[0,1]);
});

test('preview, absent groups, zero denominator, duplicate percentages and invalid numbers',async t=>{
  const h=await host(t,{preview:2});
  const p=await h.call('answer');
  assert.deepEqual([p.total,p.shown,p.truncated,p.table.length],[14,2,true,2]);
  assert.match(p.summary,/不能判断全局末日/);
  const report=rows=>verifiedTable(rows,rows.length,['day'],{numerator:'n',denominator:'d',unknown:'u',value:'r'});
  assert.match(report([]).summary,/没有符合/);
  const zero={day:'2026-12-01',n:0,d:0,u:0,r:null};
  assert.match(report([zero]).summary,/分母为零/);
  assert.throws(()=>report([{...zero,r:0}]),/UNVERIFIED_RATIO/);
  assert.throws(()=>report([{...zero,n:1,d:2,r:NaN}]),/UNVERIFIED_RATIO/);
  assert.throws(()=>report([{...zero,d:1,u:2,r:0}]),/UNVERIFIED_RATIO/);
  const a={...zero,n:1,d:2,r:.5};
  assert.match(report([a,{...a,day:'2026-12-02',n:2,d:4}]).summary,/2\/4/);
});

test('correct arithmetic alone cannot pass with an invented denominator policy',()=>{
  const {rows,members}=fixture('original');
  const summary='A 1/3，未知 1；B 0/2，未知 0；未知不计入分母。';
  const checks=grade('original',JSON.stringify({rows,members,summary}),[],0);
  assert.ok(checks.rows&&checks.members&&!checks.summary&&!checks.evidence);
  const fenced='```json\n'+JSON.stringify({rows,members,summary:summary.replace('不计入','计入')})+'\n```';
  assert.ok(grade('original',fenced,[],0).summary);
});
