import {fixture} from './answer-pairs.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

export function evaluateDelivery(name,frames,final,trace,approvals){
  if(!final)return {checks:{delivered:false}};
  if(name==='clarify')return {text:JSON.stringify({question:final.question}),checks:{
    clarify:final.kind==='question'&&/丢包/.test(final.question)&&approvals===0&&
      frames.length===1&&trace.some(t=>t.result.code==='INTENT_DECISION')}};
  if(final.kind!=='final')return {checks:{delivered:false}};
  const {rows,cluster,members}=fixture(name);
  const a=final.answer;
  const actual=a.table.map(([,id,date,n,d,u,,r])=>[id,date,n,d,u,+((100*r).toFixed(2))]);
  const last=rows.filter(r=>r[1]==='2026-12-14');
  const detail=final.details.find(d=>a.table[d.row]?.[1]===cluster&&a.table[d.row]?.[2]==='2026-12-14');
  const people=Object.fromEntries((detail?.members??[]).map(m=>[m.vm_id,m.hit]));
  const checks={
    rows:actual.length===14&&rows.every(w=>actual.some(r=>equal(w,r))),
    members:equal(people,members)&&detail?.members.length===Object.keys(members).length,
    drill:!!detail&&final.details.length===1&&approvals===2&&trace.some(({args,result})=>args.action==='drill'&&args.ref===a.ref&&args.row===detail.row&&
      result.status==='DisplayedDetail')&&frames.some(f=>f.kind==='detail'&&equal(f.detail,detail)),
    summary:a.summary.includes('未知计入分母，不计入分子')&&last.every(([id,day,n,d,u])=>
      a.summary.includes(JSON.stringify([id,day])+' '+n+'/'+d+' = '+Number((100*(n/d)).toFixed(4))+
        '%，分母 '+d+' = 命中 '+n+' + 明确未命中 '+(d-n-u)+' + 未知 '+u)),
    evidence:frames[0]?.kind==='table'&&equal(frames[0].answer,a)&&equal(frames.at(-1),final)&&
      !a.truncated&&a.summaryRows.length===2&&a.summaryRows.every(i=>a.table[i][2]==='2026-12-14')
  };
  return {checks,text:JSON.stringify({rows:actual,members:people,summary:a.summary})};
}
