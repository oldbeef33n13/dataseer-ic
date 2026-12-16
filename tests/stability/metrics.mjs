import assert from 'node:assert/strict';
import {expectedRows} from './corpus.mjs';
export function distribution(values){
  assert.ok(values.length&&values.every(v=>Number.isFinite(v)&&v>=0));
  const sorted=[...values].sort((a,b)=>a-b);
  const q=p=>sorted[Math.ceil(values.length*p)-1];
  return {count:values.length,p50:q(.5),p95:q(.95)};
}
export function checkTable(domain,rows){
  const ordered=data=>data.map(r=>JSON.stringify(r)).sort();
  assert.deepEqual(ordered(rows),ordered(expectedRows(domain)));
}
