import {webCases,filters,probeText} from './corpus.mjs';

export const challenges=['vm','pod'].flatMap(domain=>{
  const base=webCases.find(q=>q.domain===domain).text;
  const extra=domain==='vm'?['仅限华北，'+base,base.replace('逐日','逐日排除周末')]:
    ['限定正式环境，'+base,base.replace('逐日','逐日只计白班')];
  return [...filters[domain].map(x=>probeText(domain,x)),...extra].map((text,i)=>({
    text,domain,id:domain+'-constraint-'+(i+1),expected:'ask',match:'无法确认'
  }));
});
export const trialCases=process.env.IC_WEB_COVERAGE==='1'?[...webCases,...challenges]:webCases;
