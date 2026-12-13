// Exercise the same parser as exam_enqueue_tasks without starting an LLM.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskPlan } from '../../vendors/dari/packages/dsh/dsh-plugin-exam/src/questions.ts';
import { volumes } from '../../exam/data/ic/exams/registry.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const section=(text,name)=>text.split('## '+name+'\n')[1]?.split('\n## ')[0].trim();

export function plan() {
  const items=[],tasks=[{name:'_OPENING',path:'exam/开场白.md'}];
  for(const v of volumes.filter(v=>/^I\d+$/.test(v.id))) {
    for(let n=1;n<=v.questionCount;n++) {
      const name=v.id+'-'+String(n).padStart(3,'0');
      const path='exam/questions/'+v.id+'/'+name+'.md';
      const raw=readFileSync(resolve(root,path),'utf8').replaceAll('\r','');
      const field=k=>new RegExp('^'+k+': (.+)$','m').exec(raw)?.[1];
      const title=field('title'), steps=Number(field('steps')), polarity=field('polarity');
      assert.ok(title && Number.isSafeInteger(steps) && steps>=0,name);
      assert.equal(polarity,[2,4].includes(n)?'negative':'positive',name);
      for(const key of ['任务','可澄清点','考核要点','交互复核']) assert.ok(section(raw,key),name+' 缺 '+key);
      items.push({name,title,path,steps,polarity});
      tasks.push({name,path});
    }
  }
  const dispatch=taskPlan(root,tasks);
  let index=1;
  for(const [i,item] of items.entries()) {
    const raw=readFileSync(resolve(root,item.path),'utf8').replaceAll('\r','');
    for(let q=0;q<=item.steps;q++) {
      const row=dispatch[index++];
      assert.equal(row.task_index,i+1);
      assert.equal(row.task_id,item.name);
      assert.equal(row.question_number,q);
      assert.equal(row.question_count,item.steps+1);
      // An exact allowlist catches accidentally concatenated grading notes too.
      const text=q?section(raw,'追问 '+q):'任务 '+item.name+'：'+section(raw,'任务')+
        (section(raw,'进入')?'\n\n'+section(raw,'进入'):'');
      assert.equal(row.text,text,item.name);
    }
  }
  assert.equal(index,dispatch.length);
  assert.equal(items.length,35);
  return {items,tasks,questions:index-1};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {items,tasks,questions}=plan();
  const session=process.argv[2];
  if(session) console.log(JSON.stringify({[session]:tasks},null,2));
  else console.log('I 系列试派通过，共 '+items.length+' 题、'+questions+' 问，其中反向题 '+items.filter(i=>i.polarity==='negative').length+' 道，开场白另计。');
}
