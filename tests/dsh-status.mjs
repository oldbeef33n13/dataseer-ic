import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {summarize} from '../scripts/dsh-status.mjs';

const start={time:1,type:'turn/start',data:{turn:1}};
const card={time:8,type:'user/message',data:{id:'ok',source:{kind:'push-to-user',label:'dari'}}};
const call={time:3,type:'tool/call',data:{name:'dari_answer',callId:'a'}};
const result={time:6,type:'tool/result',data:{message:{toolCallId:'a',content:[{text:'- answer message: ok\nCapability sample/count\n'}]}}};
const step={time:2,type:'assistant/message',data:{usage:{totalTokens:21,cacheReadTokens:17}}};
const end={time:11,type:'turn/end',data:{reason:{kind:'completed'}}};
test('delivery requires matching card, successful result and managed tool',()=>{
  for(const events of [[call,result],[call,card],[call,result,{...card,data:{...card.data,id:'another'}}],
    [call,{...result,data:{message:{...result.data.message,isError:true}}},card],
    [{...call,data:{...call.data,name:'dari_submit'}},result,card]]){
    assert.notEqual(summarize([start,...events,end]).route,'受管命中');
  }
});
test('measure delivery independently from turn end and sum logged usage',()=>{
  assert.deepEqual(summarize([start,step,call,result,card,{...step,time:9},end]),{
    at:1,turn:1,route:'受管命中',capability:'sample/count',requests:2,tokens:42,cache:34,
    toolMs:3,firstMs:7,elapsed:10,delivery:'已配对',state:'完成'
  });
  assert.equal(summarize([start,call]).elapsed,null);
});
test('native handoff and submission remain distinct from confirmed capability hits',()=>{
  const action=name=>({...call,data:{name,callId:name}});
  assert.equal(summarize([start,call,action('dari_kg_discover'),end]).route,'已回退原生');
  assert.equal(summarize([start,call,action('dari_submit'),end]).route,'回退后提交');
  assert.equal(summarize([start,action('dari_submit'),end]).route,'原生提交');
});
test('a successful card and an interrupted turn are independent facts',()=>{
  const native={...call,data:{...call.data,name:'dari_submit'}};
  const row=summarize([start,native,result,card,{...end,data:{reason:{kind:'error'}}}]);
  assert.equal(row.delivery,'已配对');
  assert.equal(row.state,'未完成');
  assert.equal(summarize([start,native,card,end]).delivery,'未配对');
});
