// Offline compatibility check. Never sends a prompt or executes a data query.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import {proveQuery} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
const old=JSON.parse(readFileSync(new URL('../doc/g29-online.json',import.meta.url)));
const match=icInventory({},{});
let proofs=0,choices=0;
for(const group of [old.primary,old.holdout,old.extra]){
  for(const row of group.after.measurements){
    const route=match(row.question);
    if(row.needsChoice){
      assert.equal(route?.kind,'confirm',row.question);
      choices++;
      continue;
    }
    const plan=row.assisted?route?.proposal?.accept(row.candidates.at(-1)):route;
    assert.equal(plan?.kind,'query',row.question);
    const proof=proveQuery(plan.contract,plan.source);
    assert.equal(proof.status,'PROVEN');
    assert.equal(proof.fingerprint,row.proof,row.question);
    proofs++;
  }
}
assert.deepEqual([proofs,choices],[33,7]);
console.log('G29 replay passed', {proofs,choices});
