// Local clone rehearsal. Never fetch, stage or commit the user's changes.
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspect} from './baseline.mjs';

function git(cwd,args,input) {
  return execFileSync('git',args,{cwd,input,maxBuffer:128*1024*1024,stdio:['pipe','pipe','pipe'],
    env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}});
}

function overlay(src,dst) {
  const patch=git(src,['diff','--no-ext-diff','--no-textconv','--binary','--ignore-submodules=all','HEAD']);
  if (patch.length) git(dst,['apply','--whitespace=nowarn','-'],patch);
  // Git may normalize mixed line endings on checkout. Preserve the exact edited bytes.
  const edited=git(src,['diff','--name-only','-z','--no-renames','--diff-filter=AM',
    '--ignore-submodules=all','HEAD']).toString().split('\0').filter(Boolean);
  for (const file of edited) {
    const source=join(src,file),target=join(dst,file);
    if (lstatSync(source).isFile() && lstatSync(target).isFile()) copyFileSync(source,target);
  }
  for (const file of git(src,['ls-files','-z','--others','--exclude-standard']).toString().split('\0').filter(Boolean)) {
    const source=join(src,file), target=join(dst,file);
    if (!/\.(md|mjs|ts|telora|dari|json)$/.test(file) || !lstatSync(source).isFile() ||
        file.split('/').some(name=>name.startsWith('.')) || existsSync(target))
      throw Error('请先核对未跟踪文件 '+file);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(source,target);
  }
}

export function rehearse(root,mode,parent=tmpdir()) {
  if (!['head','candidate'].includes(mode)) throw Error('请选择 head 或 candidate');
  const before=inspect(root,[]);
  if (before.errors.length || before.repos.some(r=>r.pin && r.pin!==r.head))
    throw Error('请先核对递归子模块是否已检出且与指针一致');
  const dst=mkdtempSync(join(parent,'dataseer-'+mode+'-'));
  console.error('本地隔离副本 '+dst);
  for (const {path,head} of before.repos) {
    const src=join(root,path), target=join(dst,path);
    git(root,['clone','--quiet','--no-hardlinks','--no-checkout',src,target]);
    git(target,['checkout','--quiet','--detach',head]);
    if (existsSync(join(target,'.gitmodules'))) git(target,['submodule','init']);
  }
  const clean=inspect(dst,[]);
  if (clean.errors.length || clean.drift.length || clean.repos.length!==before.repos.length)
    throw Error('隔离检出不完整或有改动');
  if (mode==='candidate') {
    for (const {path} of before.repos) overlay(join(root,path),join(dst,path));
    const after=inspect(dst,[]);
    if (after.errors.length || JSON.stringify(before.repos)!==JSON.stringify(after.repos))
      throw Error('候选副本与来源不一致，请检查未跟踪文件、换行符或并发修改');
  }
  return dst;
}

if (resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const root=fileURLToPath(new URL('../',import.meta.url));
  const mode=process.argv[2]??'head';
  const dir=rehearse(root,mode);
  const report=inspect(dir);
  console.log(JSON.stringify({mode,dir,...report,baseline:existsSync(join(dir,'scripts/baseline.mjs'))},null,2));
  if (report.errors.length) process.exitCode=1;
}
