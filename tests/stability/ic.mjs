import {corpus,filters,probeText} from './corpus.mjs';
import {verifyTable} from '../intent-integrity.mjs';
import assert from 'node:assert/strict';
import {distribution} from './metrics.mjs';

export async function checkIC(host){
  const {user,call,messages}=host;
  const samples=[],probes=[],stages=[];
  const timed=async (name,args)=>{
    const start=performance.now();
    try{return await call(name,args)}
    finally{stages.at(-1)[args.action??name]=+(performance.now()-start).toFixed(2)}
  };
  for(const q of corpus.filter(q=>q.domain==='ic')){
    user(q.text);
    const count=messages.length;
    stages.push({});
    const start=performance.now();
    const discovery=await timed('dari_capability',{action:'discover'});
    if(q.expected==='answer'){
      assert.equal(discovery.directoryScope,'choices');
      assert.equal(discovery.expectedIntent.online,'normal_alarm');
      const p=await timed('dari_capability',{action:'plan',tenant_name:'澄川科技有限公司',intent:discovery.expectedIntent});
      assert.equal(p.status,'Proven');
      const ref={plan_ref:p.plan_ref};
      await timed('dari_check',ref);
      await timed('dari_submit',ref);
      assert.equal(messages.length,count+1);
      samples.push(+(performance.now()-start).toFixed(2));
      await verifyTable(host);
    }else{
      assert.equal(discovery.expectedIntent,undefined);
      if(q.expected==='ask')assert.equal(discovery.code,'INTENT_DECISION');
      assert.equal(messages.length,count);
    }
  }
  for(const condition of filters.ic){
    const count=messages.length;
    user(probeText('ic',condition));
    const d=await call('dari_capability',{action:'discover'});
    assert.equal(d.code,'INTENT_DECISION');
    assert.equal(d.expectedIntent,undefined);
    assert.equal(messages.length,count);
    probes.push({condition,result:d.code});
  }
  console.log(JSON.stringify({icSubmitMs:distribution(samples),afterFirst:distribution(samples.slice(1)),samples,probes,stages:stages.slice(0,samples.length)}));
}
