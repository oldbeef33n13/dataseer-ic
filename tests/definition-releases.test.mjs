import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {changeRelease,validateBundle,releases,readRelease,releaseHead} from '../vendors/dari/packages/dari-model/src/definition-releases.ts';
import domain from '../vendors/lab-ontology/icloud_model/ledger.json' with {type:'json'};
import extension from '../examples/extensions/operations.json' with {type:'json'};
import fixture from '../examples/extensions/support.case.json' with {type:'json'};

const grant={tenant:fixture.tenant,data:fixture.data,bindings:{},permissions:[]};
function store(t){
  const path=mkdtempSync(join(tmpdir(),'release-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  return join(path,'release store.sqlite');
}
async function publish(file,expected,bundle){
  const {digest}=await validateBundle(bundle,grant);
  return changeRelease(file,domain.id,expected,{action:'publish',bundle,digest,grant});
}
test('administration via just, including review, publish, activate, rollback, history and disable',t=>{
  const file=store(t);
  const n='vendors/lab-ontology/icloud_model/ledger.json',x='examples/extensions/operations.json',g='examples/extensions/support.case.json';
  const cli=(...args)=>JSON.parse(execFileSync('just',['definitions',...args],{encoding:'utf8'}));
  const run=(action,...args)=>cli(action,file,domain.id,...args);
  const first=cli('check',n,'-',g);
  assert.equal(run('publish','0',first.digest,n,'-',g).generation,1);
  const next=cli('check',n,x,g);
  assert.ok(next.goals.includes('alarm_rate'));
  assert.equal(run('publish','1',next.digest,n,x,g).generation,2);
  assert.equal(run('rollback','2','1',g).digest,first.digest);
  assert.equal(run('activate','3','2',g).digest,next.digest);
  assert.equal(run('disable','4').digest,null);
  assert.throws(()=>releaseHead(file,domain.id),/DOMAIN_DISABLED/);
  assert.deepEqual(run('history').map(x=>x.generation),[5,4,3,2,1]);
  assert.equal(run('activate','5','1',g).generation,6);
  assert.equal(readFileSync(file).includes(Buffer.from('"tenant_id":"demo"')),false);
});
test('one winner for competing versions and no silent replacement after validation failure',async t=>{
  const file=store(t);
  const first=await publish(file,0,{domain});
  const [left,right]=await Promise.allSettled([publish(file,1,{domain,extension}),
    publish(file,1,{domain,extension:{...extension,version:'2'}})]);
  assert.equal([left,right].filter(x=>x.status==='fulfilled').length,1);
  assert.equal([left,right].find(x=>x.status==='rejected').reason.message,'RELEASE_CONFLICT');
  const prior=releaseHead(file,domain.id);
  await assert.rejects(changeRelease(file,domain.id,2,{action:'publish',bundle:{domain,extension},digest:first.digest,grant}),/UNREVIEWED_CONTENT/);
  await assert.rejects(publish(file,2,{domain,extension:{...extension,baseVersion:'unknown'}}),/EXTENSION_MISMATCH/);
  await assert.rejects(changeRelease(file,domain.id,2,{action:'rollback',generation:2,grant}),/INVALID_ROLLBACK/);
  await assert.rejects(changeRelease(file,domain.id,2,{action:'activate',generation:99,grant}),/UNKNOWN_RELEASE/);
  await assert.rejects(changeRelease(file,domain.id,2,{action:'activate',generation:2,grant}),/UNCHANGED_RELEASE/);
  assert.deepEqual(releaseHead(file,domain.id),prior);
  assert.equal(releases(file,domain.id).length,2);
  assert.throws(()=>readRelease(file,'different'),/UNKNOWN_RELEASE/);
});
test('reject corrupted history, incorrect tenant privileges and malformed data',async t=>{
  const file=store(t);
  await publish(file,0,{domain});
  await publish(file,1,{domain,extension});
  const db=new DatabaseSync(file);
  db.exec("update artifacts set body='{}' where digest=(select digest from releases where generation=1)");
  db.close();
  await assert.rejects(changeRelease(file,domain.id,2,{action:'rollback',generation:1,grant}),/CORRUPT_RELEASE/);
  assert.equal(readRelease(file,domain.id).release.generation,2);
  await assert.rejects(validateBundle({domain:{...domain,permissions:['private']}},grant),/MISSING_PERMISSION/);
  await assert.rejects(validateBundle({domain},{...grant,data:{devices:[{...grant.data.devices[0],status:'bad'}]}}),/UNKNOWN_ENUM/);
});
