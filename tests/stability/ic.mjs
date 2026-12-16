import {isDeepStrictEqual as equal} from 'node:util';
import {corpus,filters,probeText} from './corpus.mjs';
import {verifyTable} from '../intent-integrity.mjs';
import assert from 'node:assert/strict';
import {distribution} from './metrics.mjs';

export async function checkIC(host){
  const {user,call,messages}=host;
  const samples=[],probes=[];
  let original;
  for(const q of corpus.filter(q=>q.domain==='ic')){
    user(q.text);
    const count=messages.length;
    const start=performance.now();
    const discovery=await call('dari_capability',{action:'discover'});
    if(q.expected==='answer'){
      assert.equal(discovery.expectedIntent.online,'normal_alarm');
      const p=await call('dari_capability',{action:'plan',tenant_name:'澄川科技有限公司',intent:discovery.expectedIntent});
      assert.equal(p.status,'Proven');
      const ref={plan_ref:p.plan_ref};
      await call('dari_check',ref);
      await call('dari_submit',ref);
      assert.equal(messages.length,count+1);
      samples.push(+(performance.now()-start).toFixed(2));
      await verifyTable(host);
      original??=structuredClone(host.interaction().table.typedRows);
    }else{
      assert.equal(discovery.expectedIntent,undefined);
      if(q.expected==='ask')assert.equal(discovery.code,'INTENT_DECISION');
      assert.equal(messages.length,count);
    }
  }
  for(const condition of filters.ic){
    user(probeText('ic',condition));
    const d=await call('dari_capability',{action:'discover'});
    if(!d.expectedIntent){probes.push({condition,result:d.code??'outside'});continue}
    const p=await call('dari_capability',{action:'plan',tenant_name:'澄川科技有限公司',intent:d.expectedIntent});
    const ref={plan_ref:p.plan_ref};
    await call('dari_check',ref);
    await call('dari_submit',ref);
    probes.push({condition,sameRows:equal(host.interaction().table.typedRows,original)});
  }
  console.log(JSON.stringify({icSubmitMs:distribution(samples),afterFirst:distribution(samples.slice(1)),samples,probes}));
}
