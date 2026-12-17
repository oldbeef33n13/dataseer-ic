import assert from 'node:assert/strict';
import {readFileSync,globSync} from 'node:fs';
import {join} from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
import {afterCheck,afterDelivery} from '../vendors/dari/packages/dsh/dsh-plugin-dari/src/history-projection.ts';
const home=process.argv[2];
for(const n of [1,14,16]){
 const {id}=JSON.parse(readFileSync(join(home,'issued-'+n+'.json')));
 const log=globSync(join(home,'sessions/*/'+id+'/*.zstd'))[0];
 const events=zstdDecompressSync(readFileSync(log)).toString().trim().split('\n').map(JSON.parse);
 const messages=[];
 for(const {type,data} of events){
   if(type==='user/message')messages.push(data);
   if(type==='assistant/message'||type==='tool/result')messages.push(data.message);
   const projection=type==='tool/result'?afterCheck(messages):type==='user/message'?afterDelivery(messages,data.id):undefined;
   if(projection){
     const preserved=messages.filter(m=>m.role==='user'||m.role==='system'||m.role==='developer'||m.isError);
     assert(preserved.every(m=>projection.messages.includes(m)));
     assert(projection.messages.includes(messages.at(-1)));
     console.log(n,type,projection.removed,projection.bytes);
   }
 }
}
