// Read archived native drafts in place without starting DSH or calling a model.
import {globSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {proveCount} from '../vendors/dari/packages/dari-model/src/semantic-proof.ts';
import {icInventory} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/adapters/ic-inventory.ts';
import primary from './g26-cases.json' with {type:'json'};
import extra from './g26-holdout.json' with {type:'json'};
const root=process.argv[2],match=icInventory({},{});
for(const [port,i,expected] of [[18063,8,'MISMATCH'],[18065,8,'MISMATCH'],[18067,8,'PROVEN'],[18068,6,'PROVEN']]){
 const q=(i===8?primary:extra)[i][0],d=match(q);
 assert.ok(d?.proposal?.contract);
 const files=globSync(join(root,String(port),'dsh','trial-'+i,'*.dari'));
 assert.equal(files.length,1);
 const s=readFileSync(files[0],'utf8');
 const result=proveCount(d.proposal.contract,s);
 assert.equal(result.status,expected);
 console.log(port,i,result.status);
}
