// Offline scoring against fresh SQLite aggregates and settled provider logs.
import {DatabaseSync} from 'node:sqlite';
import {globSync,readFileSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
import standard from './g37-cases.json' with {type:'json'};
import chain from './g37-chain.json' with {type:'json'};
const cases=process.argv.includes('--chain')?chain:standard;
import {check} from './g37-reference.mjs';
function report(home){
  const db=new DatabaseSync(home+'/db.sqlite',{readOnly:true});
  const ledger=new DatabaseSync(home+'/inference-budget.sqlite',{readOnly:true});
  const files=globSync(home+'/sessions/*/*/*.zstd');
  const result=[];
  for(const file of files){
    const [h,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
    if(h.delegationDepth)continue;
    const i=Number(h.cwd.split('-').at(-1));
    const starts=events.flatMap((e,k)=>e.type==='turn/start'?[k]:[]);
    assert.equal(starts.length,cases[i].length);
    starts.forEach((k,j)=>{
      const q=cases[i][j],turn=events.slice(k,starts[j+1]);
      assert.equal(turn.find(e=>e.data?.source?.kind==='user').data.content.map(c=>c.text).join(''),q[0]);
      const end=turn.find(e=>e.type==='turn/end'),cards=turn.filter(e=>e.data?.source?.kind==='push-to-user');
      const ask=turn.find(e=>e.type==='tool/call'&&e.data.name==='ask_user_question');
      const steps=turn.filter(e=>e.type==='assistant/message');
      const charges=ledger.prepare('select used,status from charges where root=? and turn=? order by started').all(h.id,turn[0].data.turn);
      assert(charges.every(c=>c.status==='settled'));
      const tokens=charges.reduce((s,c)=>s+c.used,0);
      assert.equal(tokens,steps.reduce((s,e)=>s+e.data.usage.totalTokens,0));
      const elapsed=e=>e?e.time-turn[0].time:null;
      const r={session:i,turn:j+1,model:steps[0].data.message.source.model,calls:charges.length,tokens,
        firstMs:elapsed(cards[0]??ask),endMs:elapsed(end),hit:false,rows:0,status:'missing'};
      if(cards.length){
        assert.equal(cards.length,1);assert(!ask);assert.equal(end.data.reason.kind,'completed');
        const {table}=JSON.parse(readFileSync(new URL(cards[0].data.source.interaction.href)));
        check(db,table,q);
        r.rows=table.rows.length;r.status='correct';
        r.hit=turn.some(e=>e.type==='tool/result'&&e.data.message.content[0]?.text?.includes('Capability site_status_rank'));
      }else if(ask){
        const question=JSON.parse(ask.data.arguments).questions[0].question;
        r.status=q[1]!=='ask'?'unnecessary':question.includes(q[2])?'confirmed':'wrong-question';
      }else if(end?.data.reason.error?.message.includes('TURN_LIMIT'))r.status='turn-limit';
      result.push(r);
    });
  }
  assert.equal(new Set(result.map(r=>r.session)).size,cases.length);
  assert.equal(ledger.prepare('select sum(used) n from charges').get().n,result.reduce((s,r)=>s+r.tokens,0));
  db.close();ledger.close();
  return result.sort((a,b)=>a.session-b.session||a.turn-b.turn);
}
const [before,after]=process.argv.slice(2);
console.log(JSON.stringify(cases===chain?report(before):{G36:report(before),G37:report(after)},null,2));
