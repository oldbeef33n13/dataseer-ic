import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gate,inspect,runSteps,stagesFor,validate} from '../scripts/baseline.mjs';
import {rehearse} from '../scripts/baseline-copy.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const rows=JSON.parse(readFileSync(join(root,'doc/capability-inventory.json'),'utf8'));

test('release combines rebuild and assets, live is always explicit',()=>{
  assert.deepEqual(stagesFor('inventory'),[]);
  assert.deepEqual(stagesFor('strict'),[]);
  assert.deepEqual(stagesFor('release'),[...stagesFor('rebuild'),...stagesFor('assets')]);
  assert.ok(!stagesFor('test').includes('model'));
  assert.ok(stagesFor('test').includes('agent'));
  const stages=stagesFor('rebuild');
  assert.ok(stages.includes('runtime') && stages.indexOf('runtime')<stages.indexOf('engine'));
  assert.ok(!stagesFor('release').includes('live'));
  for (const r of rows.filter(r=>r.id!=='P16')) assert.ok(stagesFor('release').includes(r.suite));
});

test('all capability families point to existing evidence',()=>{
  assert.deepEqual(validate(rows,root),[]);
  assert.match(validate([...rows,rows[0]],root).join(),/重复能力/);
  assert.match(validate(rows.slice(1),root).join(),/缺少能力/);
  for (const edit of [{test:'README.md'},{source:'missing.file'},{doc:'../README.md'},{suite:'constructor'},{layers:'2'},{limit:''}])
    assert.ok(validate([{...rows[0],...edit},...rows.slice(1)],root).length);
});

test('a failing stage stops execution and retains the exit code',()=>{
  const steps=['first','second','third'].map(id=>({id,status:'not-run'}));
  assert.equal(runSteps(steps,s=>({status:s.id==='first'?0:7})),false);
  assert.deepEqual(steps.map(x=>x.status),['passed','failed','not-run']);
  assert.equal(steps[1].exit,7);
  assert.equal(runSteps([{}],()=>({status:null,error:Error('ENOENT')})),false);
});

test('inventory allows drift, strict requires pinned tools and clean repositories',()=>{
  const drift={errors:[],drift:['rust']};
  assert.deepEqual(gate(drift,false),[]);
  assert.deepEqual(gate(drift,true),['rust']);
  assert.deepEqual(gate({errors:['missing'],drift:[]},false),['missing']);
});

test('committed nested pins, untracked files, edits and missing checkout',t=>{
  const dir=mkdtempSync(join(tmpdir(),'baseline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgSign=false','-c','core.autocrlf=false',...args],{cwd,stdio:'pipe'});
  const init=cwd=>git(cwd,'init','-q');
  const save=(cwd,value)=>{
    writeFileSync(join(cwd,'source'),value);
    git(cwd,'add','source');
    git(cwd,'commit','-qm','fixture');
  };
  const child=join(dir,'child');
  init(dir);
  git(dir,'init','-q','child');
  save(child,'one');
  git(dir,'add','child');
  save(dir,'root');
  const inspectFixture=()=>inspect(dir,['child']);
  assert.deepEqual(gate(inspectFixture(),true),[]);
  writeFileSync(join(child,'new.ts'),'untracked');
  writeFileSync(join(child,'source'),'changed');
  const r=inspectFixture();
  assert.equal(r.repos[1].modified,1);
  assert.equal(r.repos[1].untracked,1);
  assert.ok(gate(r,true).length);
  const clean=rehearse(dir,'head',tmpdir());
  t.after(()=>rmSync(clean,{recursive:true,force:true}));
  assert.deepEqual(gate(inspect(clean,['child']),true),[]);
  assert.equal(readFileSync(join(clean,'child/source'),'utf8'),'one');
  const candidate=rehearse(dir,'candidate',tmpdir());
  t.after(()=>rmSync(candidate,{recursive:true,force:true}));
  assert.equal(readFileSync(join(candidate,'child/new.ts'),'utf8'),'untracked');
  assert.equal(readFileSync(join(candidate,'child/source'),'utf8'),'changed');
  assert.equal(inspectFixture().repos[1].untracked,1);
  save(child,'two');
  git(dir,'add','child');
  assert.match(inspectFixture().drift.join(),/指针偏移/);
  assert.throws(()=>rehearse(dir,'candidate'),/指针/);
  rmSync(child,{recursive:true,force:true});
  assert.match(inspectFixture().errors.join(),/未检出/);
});
