import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installWebDelivery} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/web-delivery.ts';
import {installDomainTool} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/domain-tool.ts';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {cloudPublication} from '../scripts/cloudops.mjs';
import {end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import scope from '../examples/extensions/cloudops-delivery.json' with {type:'json'};
import {fixture} from './answer-pairs.mjs';

async function web(t,name='original',options={}){
  const {question,data}=fixture(name);
  const registry=createDomainRegistry();
  registry.register(cloudPublication(data,end));
  const connection=await registry.connect('demo',['cloudops']);
  t.after(()=>connection.close());
  const events=[],rounds=[];
  const session={id:'demo',snapshotEvents:()=>events,append:(type,data)=>events.push({type,data})};
  const ask=text=>session.append('user/message',{source:{kind:'user',rpcId:String(events.length)},content:[{type:'text',text}]});
  const agent={session};
  let hook,tool,approvals=0;
  const ctx={
    on(name,fn){assert.equal(name,'llm/stream');hook=fn},
    agents:{get:id=>id===session.id?agent:undefined},
    get:()=>({request:async()=>{approvals++;return options.deny===approvals?'rejected':'allowed-once'}}),
    tools:{register(d){tool=d},async execute({calls:[call],agent}){
      const result=await tool.execute(JSON.parse(call.arguments),{agent});
      if(result.next&&options.forgeNext)result.next={...result.next,ref:'forged',row:0};
      if(result.final)options.onFinal?.(result,ask);
      return {results:[{result:{content:[{text:JSON.stringify(result)}]}}]};
    }},
    llm:{async *stream(opts){
      assert.equal(opts.purpose,'dari-delivery');
      rounds.push(structuredClone(opts.messages));
      const args=rounds.length===1?{action:'answer'}:JSON.parse(opts.messages.at(-1).content[0].text).next;
      const block=args?{type:'tool-call',name:'dari_domain',id:String(rounds.length),arguments:JSON.stringify(args)}:
        {type:'text',text:'不可信的模型回答'};
      yield {type:'block-end',block};
      yield {type:'usage',usage:{totalTokens:42}};
      yield {type:'finish',reason:{kind:args?'tool-calls':'stop'}};
    }}
  };
  const host=installDomainTool(ctx,s=>s===session?connection:undefined);
  installWebDelivery(ctx,host,id=>id===session.id?{scope,completion:options.completion}:undefined,options.observe);
  const run=(extra={})=>Array.fromAsync(hook({sessionId:session.id,...extra},async function*(){yield 'legacy'}));
  const frames=()=>events.flatMap(e=>e.data?.source?.verified?.frame??[]);
  session.append('turn/start',{turn:1});
  ask(question);
  return {events,session,ask,run,frames,rounds,approvals:()=>approvals};
}

test('web stream leaves auxiliary models, ungranted sessions, unrelated and stale requests alone',async t=>{
  const h=await web(t);
  assert.deepEqual(await h.run({purpose:'title'}),['legacy']);
  assert.deepEqual(await h.run({sessionId:'other'}),['legacy']);
  h.session.append('turn/start',{turn:2});
  assert.deepEqual(await h.run(),['legacy']);
  h.ask('其他问题');
  assert.deepEqual(await h.run(),['legacy']);
  assert.deepEqual(h.frames(),[]);
  assert.equal(h.approvals(),0);
});

test('verified session receives evidence while model and raw stream cannot see or overwrite it',async t=>{
  const h=await web(t);
  const stream=await h.run();
  assert.equal(stream.find(c=>c.type==='usage').usage.totalTokens,126);
  assert.equal(h.approvals(),2);
  assert.deepEqual(h.frames().map(f=>f.kind),['table','detail','final']);
  const [table,detail,final]=h.frames();
  assert.equal(table.table.ref,detail.ref);
  assert.equal(final.ref,detail.ref);
  assert.equal(table.table.table.length,14);
  assert.equal(detail.detail.members.length,3);
  assert.equal(final.fallback,true);
  assert.doesNotMatch(JSON.stringify(h.rounds),/vm_id|"members"|2026-12-14/);
  assert.doesNotMatch(JSON.stringify([h.frames(),stream]),/不可信的模型回答/);
});

test('web contract clarification requires no data or second model call',async t=>{
  const h=await web(t,'clarify');
  await h.run();
  assert.equal(h.approvals(),0);
  assert.equal(h.rounds.length,1);
  assert.deepEqual(h.frames().map(f=>f.kind),['question']);
});

test('interrupted delivery does not commit assistant text or verified frames',async t=>{
  const h=await web(t);
  const signal=AbortSignal.abort();
  await assert.rejects(h.run({signal}),/abort/i);
  assert.deepEqual(h.frames(),[]);
  assert.equal(h.approvals(),0);
});

test('verified completion preserves approvals, visibility and usage despite observer failure',async t=>{
  const events=[];
  const h=await web(t,'original',{completion:'verified',forgeNext:true,observe:s=>{events.push(s);throw Error('metrics unavailable')}});
  const stream=await h.run();
  assert.equal(h.rounds.length,1);
  assert.equal(h.approvals(),2);
  assert.deepEqual(h.frames().map(f=>f.kind),['table','detail','final']);
  assert.equal(h.frames().at(-1).fallback,false);
  assert.equal(stream.find(c=>c.type==='usage').usage.totalTokens,42);
  assert.equal(events.length,1);
  const [s]=events;
  assert.equal(s.outcome,'final');
  assert.equal(s.calls,1);
  assert.equal(s.tokens,42);
  assert.deepEqual(Object.keys(s).sort(),['calls','elapsedMs','outcome','stages','tokens']);
  assert.deepEqual(Object.keys(s.stages),['begin','answerModel','answerTool','drillTool','verify']);
  assert.ok(Object.values(s.stages).every(x=>Number.isFinite(x)&&x>=0));
  assert.doesNotMatch(JSON.stringify(events),/cluster|session|ref|CPU|2026/);
});

test('local completion cannot publish a stale turn or use a forged receipt',async t=>{
  const a=await web(t,'original',{completion:'verified',onFinal:r=>r.final.ref='wrong'});
  await a.run();
  assert.equal(a.frames().at(-1).fallback,true);
  assert.equal(a.frames().at(-1).ref,a.frames()[0].table.ref);
  const b=await web(t,'original',{completion:'verified',onFinal:(_,ask)=>ask('只统计甲组')});
  await b.run();
  assert.equal(b.frames().at(-1).kind,'failed');
  assert.ok(!b.frames().some(f=>f.kind==='final'));
  for(const deny of [1,2]){
    const h=await web(t,'original',{completion:'verified',deny});
    await h.run();
    assert.equal(h.approvals(),deny);
    assert.deepEqual(h.frames().map(f=>f.kind),deny===1?[]:['table','failed']);
  }
});
