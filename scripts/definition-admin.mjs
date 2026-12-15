import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {changeRelease,releases,validateBundle} from '../vendors/dari/packages/dari-model/src/definition-releases.ts';

function read(path){
  return JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
}
function grantFile(path){
  const {tenant,data,permissions=[],bindings={}}=read(path);
  return {tenant,data,permissions,bindings};
}
function number(value){
  if(!/^(0|[1-9]\d*)$/.test(value)||!Number.isSafeInteger(Number(value)))throw Error('INVALID_GENERATION');
  return Number(value);
}
function usage(){
  throw Error('USAGE: check N X|- grant | publish store id expected digest N X|- grant | history store id | activate|rollback store id expected generation grant | disable store id expected');
}
async function run([action,...args]){
  process.umask(0o077);
  const load=(n,x)=>({domain:read(n),...(x!=='-'&&{extension:read(x)})});
  if(action==='check'&&args.length===3)return validateBundle(load(args[0],args[1]),grantFile(args[2]));
  const [path,id,expected,arg,n,x,grant]=args;
  if(!path||!id)usage();
  const store=resolve(path);
  if(action==='history'&&args.length===2)return releases(store,id);
  if(action==='publish'&&args.length===7)return changeRelease(store,id,number(expected),
    {action,bundle:load(n,x),digest:arg,grant:grantFile(grant)});
  if((action==='rollback'||action==='activate')&&args.length===5)
    return changeRelease(store,id,number(expected),{action,generation:number(arg),grant:grantFile(n)});
  if(action==='disable'&&args.length===3)return changeRelease(store,id,number(expected),{action});
  usage();
}
try{console.log(JSON.stringify(await run(process.argv.slice(2)),null,2))}
catch(e){
  console.error(/^(?:[A-Z_]+|USAGE: .+)$/.test(e.message)?e.message:'DEFINITION_ADMIN_FAILED');
  process.exitCode=1;
}
