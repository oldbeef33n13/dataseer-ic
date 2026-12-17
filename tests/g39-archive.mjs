// Restore clipped draft text from successful tool events only. Never read paths supplied by a model.
import {globSync,readFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
export function recover(dir,evidence){
  const read=p=>JSON.parse(readFileSync(join(dir,p)));
  const target=new Set(Object.keys(evidence).filter(k=>evidence[k].source.at(-1)?.includes('审阅摘取')));
  const valid=new Set(read('audit/ledger.json').filter(r=>!r.invalid&&r.finish==='completed').map(r=>r.session+'/'+r.id+'_'+r.step));
  const sessions=new Map(read('exam-service/state.json').state.sessions);
  const drafts=new Map();
  for(const file of globSync(join(dir,'dsh/sessions/*/*/*.zstd'))){
    const [h,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
    if(!h.cwd||h.delegationDepth)continue;
    const name=basename(h.cwd),plan=sessions.get(name)?.plan;
    if(!plan?.some(q=>target.has(q.task_id+'_'+q.question_number)))continue;
    const files=new Map(),calls=new Map();
    let i=-1;
    for(const e of events){
      if(e.type==='turn/start')i++;
      if(e.type==='tool/call')calls.set(e.data.callId,e.data);
      if(e.type!=='tool/result'||e.data.message.isError)continue;
      const call=calls.get(e.data.message.toolCallId);
      if(!call||!['write','edit','dari_submit'].includes(call.name))continue;
      const a=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;
      const path=resolve(h.cwd,a.file_path||a.path||a.src_path||'');
      if(call.name==='write')files.set(path,a.content);
      else if(call.name==='edit'&&files.has(path)){
        const text=files.get(path);
        files.set(path,a.replace_all?text.replaceAll(a.old_string,()=>a.new_string):text.replace(a.old_string,()=>a.new_string));
      }else if(call.name==='dari_submit'&&plan[i]){
        const key=plan[i].task_id+'_'+plan[i].question_number;
        if(!target.has(key)||!valid.has(name+'/'+key))continue;
        const full=files.get(path),[prefix,suffix]=evidence[key].source.at(-1).split('\n[审阅摘取，略去中间段]\n');
        if(full?.startsWith(prefix)&&full.endsWith(suffix))drafts.set(key,full);
      }
    }
  }
  return drafts;
}
