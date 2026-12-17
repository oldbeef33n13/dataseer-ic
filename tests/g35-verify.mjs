// Reconcile paid trial logs without credentials, prompts or session identifiers in the report.
import {globSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';
const [home,report,timeoutHome]=process.argv.slice(2);
const G35=JSON.parse(readFileSync(report));
assert.equal(G35.length,10);
function verify(path,index,reason){
  const db=new DatabaseSync(path+'/inference-budget.sqlite',{readOnly:true});
  const logs=globSync(path+'/sessions/*/*/*.zstd').map(file=>{
    const [header,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
    return {header,events};
  }).filter(x=>x.header.cwd.endsWith('/trial-'+index));
  const main=logs.find(x=>!x.header.delegationDepth);
  const id=main.header.id;
  const charges=db.prepare('SELECT * FROM charges WHERE root=? ORDER BY started').all(id);
  const stops=db.prepare('SELECT reason FROM stops WHERE root=?').all(id);
  db.close();
  assert.deepEqual(stops.map(x=>x.reason),reason?[reason]:[]);
  assert.deepEqual(new Set(charges.map(x=>x.session)),new Set(logs.map(x=>x.header.id)));
  for(const {header,events} of logs){
    const usage=events.filter(e=>e.type==='assistant/message').map(e=>e.data.usage.totalTokens);
    assert.deepEqual(charges.filter(x=>x.session===header.id&&x.status==='settled').map(x=>x.used),usage);
  }
  const timeout=reason==='IN_FLIGHT_TIMEOUT';
  assert(charges.every(x=>x.status===(timeout?'unconfirmed':'settled')));
  if(reason){
    const end=main.events.find(e=>e.type==='turn/end');
    assert.equal(end.data.reason.error.code,'ABORTED');
    assert(end.data.reason.error.message.includes(reason));
    assert(!main.events.some(e=>e.data?.source?.kind==='push-to-user'));
    if(timeout)assert.equal(charges.length,1);
  }
  const tokens=timeout?null:charges.reduce((s,x)=>s+x.used,0);
  if(!reason)assert.equal(tokens,G35[index].tokens);
  return {index,reason,sessions:logs.length,requests:charges.length,tokens,
    unconfirmedReserve:timeout?charges[0].reserved:0};
}
for(let i=0;i<10;i++)verify(home,i);
const native=verify(home,10,'TURN_LIMIT');
const timeout=verify(timeoutHome,4,'IN_FLIGHT_TIMEOUT');
console.log(JSON.stringify({G35,native,timeout},null,2));
