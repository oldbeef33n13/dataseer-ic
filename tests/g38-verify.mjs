// No live credentials or model calls are needed to replay these checks.
import {DatabaseSync} from 'node:sqlite';
import {globSync,readFileSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
import standard from './g38-cases.json' with {type:'json'};
import {check} from './g37-reference.mjs';
import history from './g38-history.json' with {type:'json'};
const [before,after]=process.argv.slice(2);
const cases=(after==='--history'?history:standard)[0];
const mean=a=>Math.round(a.reduce((s,n)=>s+n,0)/a.length*10)/10;
function report(home,compact){
  const db=new DatabaseSync(home+'/db.sqlite',{readOnly:true});
  const ledger=new DatabaseSync(home+'/inference-budget.sqlite',{readOnly:true});
  const mem=readFileSync(home+'/memory.jsonl','utf8').trim().split('\n').map(JSON.parse);
  const files=globSync(home+'/sessions/*/*/*.zstd');
  assert.equal(files.length,1);
  const [h,...events]=zstdDecompressSync(readFileSync(files[0])).toString().trim().split('\n').map(JSON.parse);
  const starts=events.flatMap((e,i)=>e.type==='turn/start'?[i]:[]);
  assert.equal(starts.length,cases.length);
  const turns=starts.map((k,j)=>{
    const q=cases[j],turn=events.slice(k,starts[j+1]),start=turn[0].time;
    const user=turn.find(e=>e.data?.source?.kind==='user');
    assert.equal(user.data.content.map(c=>c.text).join(''),q[0]);
    const end=turn.find(e=>e.type==='turn/end');
    const cards=turn.filter(e=>e.data?.source?.kind==='push-to-user');
    const asks=turn.filter(e=>e.type==='tool/call'&&e.data.name==='ask_user_question');
    const steps=turn.filter(e=>e.type==='assistant/message');
    const charges=ledger.prepare('select started,used,status from charges where root=? and turn=? order by started').all(h.id,turn[0].data.turn);
    assert(charges.length&&charges.every(c=>c.status==='settled'));
    assert.deepEqual(charges.map(c=>c.used),steps.map(e=>e.data.usage.totalTokens));
    assert(steps.every(e=>e.data.message.source.model==='deepseek-flash'));
    const elapsed=e=>e?e.time-start:null;
    const first=cards[0]??asks[0]??steps.at(-1);
    const samples=mem.filter(([ts])=>ts>=start&&ts<=(end??first).time).map(([,kb])=>kb/1024);
    assert(samples.length);
    const projections=compact?ledger.prepare('select removed,bytes from projections where root=? and turn=?').all(h.id,turn[0].data.turn):[];
    const r={turn:j+1,calls:charges.length,tokens:charges.reduce((s,c)=>s+c.used,0),
      cacheRead:steps.reduce((s,e)=>s+e.data.usage.cacheReadTokens,0),
      projectedRequests:projections.length,removed:projections.reduce((s,x)=>s+x.removed,0),
      removedJsonBytes:projections.reduce((s,x)=>s+x.bytes,0),rssPeakMiB:Math.round(Math.max(...samples)*10)/10,
      prepareMs:charges[0].started-start,model1Ms:steps[0].time-charges[0].started,
      firstMs:elapsed(first),endMs:elapsed(end),rows:0,hit:false};
    if(q[1]==='ask'){
      assert.equal(cards.length,0);
      const question=asks.length?JSON.parse(asks[0].data.arguments).questions[0].question:
        steps.at(-1).data.message.content.filter(x=>x.type==='text').map(x=>x.text).join('');
      assert((q[2]==='健康'?['健康','分母','时间','确认']:['范围','条件']).every(w=>question.includes(w))&&!/\d+%/.test(question));
      assert.equal(turn.filter(e=>e.type==='tool/call').length,asks.length);
      r.status='confirmed';
      r.channel=asks.length?'tool':'text';
    }else{
      assert.equal(cards.length,1);assert(!asks.length);assert.equal(end.data.reason.kind,'completed');
      const {table}=JSON.parse(readFileSync(new URL(cards[0].data.source.interaction.href)));
      check(db,table,q);
      const calls=turn.filter(e=>e.type==='tool/call');
      assert.equal(calls.length,1);
      const result=turn.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===calls[0].data.callId);
      r.hit=!result.data.message.isError&&result.data.message.content[0].text.includes('Capability site_status_rank');
      r.rows=table.rows.length;r.status='correct';
      r.toolMs=result.time-calls[0].time;
      r.deliveryMs=first.time-result.time;
      r.afterTableMs=end.time-first.time;
      r.model2Ms=steps[1]?steps[1].time-charges[1].started:null;
      if(compact&&!process.argv.includes('--pilot')){
        assert.equal(steps.length,1);
        assert(!steps[0].data.message.content.some(b=>b.type==='text'&&b.text.trim()));
        assert.equal(projections.length,j===0?0:1);
      }
    }
    return r;
  });
  const sum=k=>turns.reduce((s,t)=>s+t[k],0);
  assert.equal(ledger.prepare('select sum(used) n from charges').get().n,sum('tokens'));
  assert.equal(ledger.prepare('select count(*) n from stops').get().n,0);
  db.close();ledger.close();
  const tables=turns.filter(t=>t.rows);
  const avg=(key,ts=tables)=>{const a=ts.map(t=>t[key]).filter(Number.isFinite);return a.length?mean(a):null;};
  return {tokens:sum('tokens'),calls:sum('calls'),cacheRead:sum('cacheRead'),hit:sum('hit'),rows:sum('rows'),
    projectedRequests:sum('projectedRequests'),rssStartMiB:Math.round(mem[0][1]/1024),rssPeakMiB:Math.round(Math.max(...mem.map(m=>m[1]))/1024),
    rssEndMiB:Math.round(mem.at(-1)[1]/1024),first5Tokens:avg('tokens',tables.slice(0,5)),last5Tokens:avg('tokens',tables.slice(-5)),
    tableMeans:Object.fromEntries(['prepareMs','model1Ms','toolMs','deliveryMs','firstMs','model2Ms','afterTableMs','endMs'].map(k=>[k,avg(k)])),
    turns};
}
console.log(JSON.stringify(after==='--history'?report(before,true):{G37:report(before,false),G38:report(after,true)},null,2));
