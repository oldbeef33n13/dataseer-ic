import {webCases,filters,probeText} from './corpus.mjs';

export const challenges=['vm','pod'].flatMap(domain=>{
  const base=webCases.find(q=>q.domain===domain).text;
  const extra=domain==='vm'?['仅限华北，'+base,base.replace('逐日','逐日排除周末')]:
    ['限定正式环境，'+base,base.replace('逐日','逐日只计白班')];
  return [...filters[domain].map(x=>probeText(domain,x)),...extra].map((text,i)=>({
    text,domain,id:domain+'-constraint-'+(i+1),expected:'ask',match:'无法确认'
  }));
});
const standardCases=process.env.IC_WEB_COVERAGE==='1'?[...webCases,...challenges]:webCases;

// Preserve the complete-question order in each quartile, vary the constraints.
const answered=webCases.filter(q=>q.expected==='answer');
const decisions=[...webCases.filter(q=>q.expected==='ask'),...challenges];
export const longCases=Array.from({length:100},(_,i)=>{
  const j=i%25,block=Math.floor(i/25);
  const q=j%5===4?decisions[(block*5+Math.floor(j/5))%decisions.length]:answered[j-Math.floor(j/5)];
  return {...q,id:String(i+1).padStart(3,'0')+'-'+q.id};
});
export const trialCases=process.env.IC_WEB_LONG==='1'?longCases:standardCases;
