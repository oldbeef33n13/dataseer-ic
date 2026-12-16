import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readFileSync, statSync, chmodSync, lstatSync, readlinkSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const ontology = 'vendors/lab-ontology';
const dari = 'vendors/dari';
const ui = 'vendors/dataseer-ui';
const plugin = dari + '/packages/dsh';
const model = ontology + '/dist/ic-model.wasm';
const required = ['exam', dari, ui, ontology, 'vendors/telora',
  dari + '/editors/tree-sitter-dari', 'vendors/telora/tree-sitter-telora'];
const suites = {
  self: ['node', '--test', 'tests/baseline.test.mjs'],
  installEngine: ['npm','ci','--prefix',dari,'--ignore-scripts','--no-audit','--no-fund'],
  installPlugin: ['pnpm','--dir',plugin,'install','--frozen-lockfile','--ignore-scripts'],
  installUI: ['npm','ci','--prefix',ui,'--no-audit','--no-fund'],
  model: ['just','build-model'],
  ontology: ['just','--justfile',ontology+'/justfile','test-link','check-link','test-capability-contract','test-capabilities'],
  runtime: ['npm','--prefix',dari,'run','build'],
  engine: ['npm','--prefix',dari,'run','check'],
  plugin: ['pnpm','--dir',plugin+'/dsh-plugin-dari','run','check'],
  composition: ['just','test-composition'],
  cloudops: ['just','test-cloudops'],
  domains: ['just','test-domains'],
  semantic: ['just','test-semantic-plan'],
  expressions: ['just','test-expressions'],
  temporal: ['just','test-time-metrics'],
  governance: ['just','test-governance'],
  definitions: ['just','test-definition-packages'],
  releases: ['just','test-definition-releases'],
  interaction: ['just','test-interaction'],
  exam: ['just','test-exam-service'],
  agent: ['just','test-capability-agent'],
  drill: ['just','test-device-drill',model],
  presentation: ['just','test-presentation-runtime',model],
  live: ['just','test-capability-live'],
};
const evidence = {
  releases: /^tests\/definition-releases\.test\.mjs$/,
  definitions: /^tests\/definition-packages\.test\.mjs$/,
  governance: /^tests\/governance\.test\.mjs$/,
  temporal: /^tests\/time-metrics\.test\.mjs$/,
  expressions: /^tests\/expressions\.test\.mjs$/,
  semantic: /^tests\/semantic-plan\.test\.mjs$/,
  domains: /^tests\/(?:domain-runtime|evidence-binding|verified-answer|web-delivery|stability|request-coverage)\.test\.mjs$/,
  cloudops: /^tests\/cloudops\.test\.mjs$/,
  self: /^tests\/baseline\.test\.mjs$/,
  engine: /^vendors\/dari\/tests\/[^/]+-test\.ts$/,
  ontology: /^vendors\/lab-ontology\/scripts\/tests\/(capabilities|grouped)\.test\.mjs$/,
  interaction: /^tests\/interaction-browser\.test\.mjs$/,
  exam: /^tests\/exam-service\.mjs$/,
  drill: /^tests\/device-drill-sqlite\.mjs$/,
  presentation: /^scripts\/presentation\/check\.mjs$/,
  agent: /^tests\/capability-agent\.mjs$/,
  live: /^tests\/capability-agent\.mjs$/,
};

export function validate(rows, cwd) {
  if (!Array.isArray(rows)) throw Error('能力清单必须是数组');
  const errors = [], seen = new Set();
  for (const r of rows) {
    if (!r || ['id','layers','title','source','doc','test','suite','limit'].some(k =>
      typeof r[k] !== 'string' || !r[k].trim())) {
      errors.push('清单字段缺失');
      continue;
    }
    if (seen.has(r.id)) errors.push('重复能力 ' + r.id);
    seen.add(r.id);
    if (!/^(1|N|X|1\+N|1\+X|N\+X|1\+N\+X)$/.test(r.layers)) errors.push('归属错误 ' + r.id);
    if (!Object.hasOwn(evidence,r.suite) || !evidence[r.suite].test(r.test))
      errors.push('测试入口不匹配 ' + r.id);
    for (const f of [r.source,r.doc,r.test]) {
      if (!/^[\w./-]+$/.test(f) || f.startsWith('/') || f.split('/').includes('..') ||
          !statSync(join(cwd,f),{throwIfNoEntry:false})?.isFile()) errors.push(r.id + ' 引用无效 ' + f);
    }
  }
  for (const id of ['交互','语言','考官','导航','展示','G1-G9','G10','G11','G12','G13','G14','G15','G16','G17','G18','G19','G20','G21','G22', ...Array.from({length:26},(_,i)=>'P'+i)])
    if (!seen.has(id)) errors.push('缺少能力 ' + id);
  return errors;
}

function git(cwd,...args) {
  return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    maxBuffer:32*1024*1024,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trimEnd();
}

// Read committed gitlinks, not only submodules present in the local index.
export function inspect(cwd, expected=required) {
  const repos=[], errors=[], drift=[];
  function visit(path,pin) {
    const dir=join(cwd,path);
    if (!existsSync(join(dir,'.git'))) {
      errors.push('未检出 '+path);
      return;
    }
    const head=git(dir,'rev-parse','HEAD');
    const changes=git(dir,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all',
      '--ignore-submodules=dirty').split('\0').filter(Boolean);
    const untracked=changes.filter(x=>x.startsWith('??')).length;
    const hash=createHash('sha256').update(head);
    for (const change of changes.sort()) {
      const name=change.slice(3), file=join(dir,name);
      const stat=lstatSync(file,{throwIfNoEntry:false});
      hash.update('\0'+name+'\0');
      if (stat?.isFile()) hash.update(createHash('sha256').update(readFileSync(file)).digest());
      else if (stat?.isSymbolicLink()) hash.update(readlinkSync(file));
      else hash.update(stat?'module':'deleted');
    }
    repos.push({path,pin,head,modified:changes.length-untracked,untracked,sourceSha256:hash.digest('hex')});
    if (pin && pin!==head) drift.push('指针偏移 '+path);
    if (changes.length) drift.push('工作区有改动 '+path);
    for (const entry of git(dir,'ls-tree','-rz','HEAD').split('\0')) {
      const m=/^160000 commit ([a-f0-9]+)\t(.+)$/.exec(entry);
      if (m) visit(path==='.'?m[2]:path+'/'+m[2],m[1]);
    }
  }
  visit('.',null);
  for (const name of expected) if (!repos.some(r=>r.path===name)) errors.push('缺少锁定模块 '+name);
  return {repos,errors,drift};
}

function versions() {
  const config=readFileSync(join(root,'mise.toml'),'utf8');
  return ['node','pnpm','rust','just','watchexec'].map(name=>{
    const expected=config.match(new RegExp('^'+name+'\\s*=\\s*"([^"]+)"','m'))?.[1];
    if (!expected) throw Error('未锁定工具 '+name);
    const exe=name==='rust'?'rustc':name==='node'?process.execPath:name;
    const winPnpm=process.platform==='win32' && name==='pnpm';
    const r=spawnSync(winPnpm?'cmd.exe':exe,winPnpm?['/d','/c','pnpm.cmd --version']:['--version'],
      {encoding:'utf8',timeout:15000});
    const actual=r.status===0 ? r.stdout.match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0]??null : null;
    return {name,expected,actual};
  });
}

export function runSteps(steps, run) {
  for (const step of steps) {
    const start=Date.now();
    const result=run(step);
    step.ms=Date.now()-start;
    step.exit=result.status;
    step.status=result.status===0?'passed':'failed';
    if (result.error || result.signal) step.reason=result.error?.message ?? result.signal;
    if (step.status==='failed') return false;
  }
  return true;
}

export function gate(report,strict) {
  return [...report.errors,...(strict ? report.drift : [])];
}

export function stagesFor(mode) {
  return Object.keys(suites).filter(id=>{
    if (id==='live') return false;
    if (mode==='release') return true;
    const asset=id==='drill'||id==='presentation';
    if (mode==='assets') return asset;
    if (asset) return false;
    if (mode==='rebuild') return true;
    return mode==='test' && !id.startsWith('install') && id!=='model';
  });
}

function main(mode, format) {
  const modes=['inventory','strict','test','assets','rebuild','release'];
  if (!modes.includes(mode) || !['text','json'].includes(format)) throw Error('baseline '+modes.join('|')+' [text|json]');
  const strict=['strict','release'].includes(mode);
  const build=['rebuild','release'].includes(mode);
  const report={version:1,mode,at:new Date().toISOString(),...inspect(root),tools:versions()};
  const target='wasm32-unknown-unknown';
  const lib=spawnSync('rustc',['--print','target-libdir','--target',target],{encoding:'utf8'});
  const libdir=lib.stdout?.trim();
  report.wasmTarget=Boolean(lib.status===0 && libdir && existsSync(libdir) &&
    readdirSync(libdir).some(name=>/^libstd-.*\.rlib$/.test(name)));
  if (!report.wasmTarget) {
    const message='Rust 缺少目标库，请安装 '+target;
    (build?report.errors:report.drift).push(message);
  }
  for (const t of report.tools) if (t.actual!==t.expected)
    report.drift.push(t.name+' 需要 '+t.expected+'，当前 '+(t.actual??'不可用'));
  const rows=JSON.parse(readFileSync(join(root,'doc/capability-inventory.json'),'utf8'));
  report.errors.push(...validate(rows,root));
  const justfile=readFileSync(join(root,'justfile'),'utf8');
  for (const cmd of Object.values(suites)) if (cmd[0]==='just' && cmd[1]!=='--justfile' &&
    !new RegExp('^'+cmd[1]+'(?: |:)','m').test(justfile)) report.errors.push('缺少 just '+cmd[1]);
  const steps=report.steps=Object.entries(suites).map(([id,command])=>({id,command,status:'not-run'}));
  const ids=stagesFor(mode);
  const selected=steps.filter(s=>ids.includes(s.id));
  const path=join(root,model);
  if (['test','assets'].includes(mode) && !existsSync(path)) report.errors.push('缺少 IC 模型，请先在新工作副本执行 rebuild');
  const env={...process.env,TMPDIR:tmpdir(),IC_MODEL:path,IC_MODEL_FILE:path,
    IC_AGENT_BROWSER:'1',TELORA_BIN:join(root,'vendors/telora/target/release/telora')};
  delete env.DARI_REPO;
  delete env.CARGO_TARGET_DIR;
  const failed=gate(report,strict);
  if (!failed.length) {
    runSteps(selected,({id,command:[exe,...args]})=>{
      console.error('[baseline] '+id);
      // npm links the UI workspace executable and sets its execute bit on Linux.
      const bin=join(root,ui,'tools/cli/bin/dari-deliver.mjs');
      const modeBefore=id==='installUI' ? statSync(bin).mode & 0o777 : undefined;
      const result=spawnSync(exe,args,{cwd:root,env,stdio:['ignore',2,2]});
      if (modeBefore!==undefined && existsSync(bin)) chmodSync(bin,modeBefore);
      return result;
    });
    const failure=selected.find(s=>s.status==='failed');
    if (failure) failed.push('阶段失败 '+failure.id);
    if (selected.length && existsSync(path))
      report.modelSha256=createHash('sha256').update(readFileSync(path)).digest('hex');
    if (selected.length && !failure) {
      const after=inspect(root);
      failed.push(...after.errors);
      if (JSON.stringify(after.repos)!==JSON.stringify(report.repos)) failed.push('验收期间源码发生变化');
    }
  }
  report.capabilities=rows.map(r=>({...r,status:steps.find(s=>s.id===r?.suite)?.status??'not-run'}));
  report.failures=failed;
  report.ok=!failed.length;
  if (format==='json') console.log(JSON.stringify(report,null,2));
  else {
    for (const r of report.repos) console.log(r.head.slice(0,12),r.path,'变更',r.modified,'未跟踪',r.untracked);
    for (const r of report.capabilities) console.log(r.id,r.layers,r.title,r.suite,r.status);
    for (const warning of new Set([...report.drift,...failed])) console.log('· '+warning);
    console.log(mode,report.ok?'PASS':'FAIL','|',rows.length,'项能力 |',steps.filter(s=>s.status==='passed').length,'个阶段通过 | live 未运行');
  }
  if (!report.ok) process.exitCode=1;
}

if (resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main(process.argv[2]??'inventory',process.argv[3]??'text');
