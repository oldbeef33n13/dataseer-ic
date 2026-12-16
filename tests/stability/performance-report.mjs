// Build a local report from numeric timings only. No question, session or model text.
import {readFileSync,writeFileSync} from 'node:fs';
import {comparison} from './first-table.mjs';
const timeline=process.argv.includes('--first-table');
const labels={table:'首表',complete:'完成',tokens:'Token',firstFrame:'按键至双帧',model:'模型',prepare:'计划检查',
  approval:'统计审批',gate:'模型与审批等待',read:'查数与核验',publish:'表格发布',hostTable:'宿主首表',
  approvalDom:'按键至审批出现',clickDelay:'审批出现至点击',postClick:'点击至表格 DOM',render:'表格 DOM 至双帧',
  detailApproval:'明细审批',detailRead:'明细读取',verify:'终稿核验',open:'打开明细',back:'返回统计'};
const pickMetrics=m=>Object.keys(labels).map(k=>m[k]??null);
const data=timeline?null:['before','after'].map(name=>JSON.parse(readFileSync(new URL('../../doc/g20-'+name+'.json',import.meta.url))));
const rows=timeline?comparison().pairs.map(({id,group,before,after})=>
  [id,{vm:'虚机',pod:'Pod',ask:'追问'}[group],pickMetrics(before),pickMetrics(after)]):data[0].stats.map((s,i)=>{
  const b=data[1].stats[i];
  const pick=r=>[r.completedMs,r.tableMs??null,r.tokens];
  return [s.id,s.expected==='ask'?'追问':s.domain==='vm'?'虚机':'Pod',pick(s),pick(b)];
});
const safe=JSON.stringify(rows).replaceAll('<','\\u003c');
writeFileSync(process.argv[2],`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${timeline?'G21':'G20'} 同题验收</title><style>
body{max-width:980px;margin:auto;padding:3vw;font:16px/1.65 system-ui,sans-serif;color:#14283a;background:#f5f7fa}
header{font-weight:650;color:#096b64;letter-spacing:.12em}h1{font-size:28px;margin:.35em 0}p{color:#415467}
select{font:inherit;padding:5px;border-radius:6px;margin-right:12px}table{width:100%;background:white;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:6px;text-align:right;border-bottom:1px solid #e3e8ef}th{position:sticky;top:0;background:#ecf1f6}
td:first-child,th:first-child{text-align:left}td:last-child{width:35%}i{display:block;height:7px;margin:3px 0;background:#8196ad}i+i{background:#05827a}
.bad{color:#9f4512;font-weight:650}article{padding:12px 0;font-weight:600}
@media(max-width:580px){body{font-size:13px}td:last-child{width:18%}select{margin-right:3px}}
</style><header>DATASEER / ${timeline?"G21":"G20"}</header><h1>同一组问题，优化前后各跑一次</h1>
<p>DSH Web · DeepSeek Flash · 合成快照。两轮各通过 36 题，包含 10 次虚机下钻和 16 次追问。图中只比较两次完整运行。${timeline?'并行阶段存在重叠，不能直接相加。中间版本另见<a href="g21-first-table.md">验收说明</a>。':'另有一轮在第 13 题明细审批前中断，详见<a href="g20-performance.md">验收说明</a>。'}</p>
<label>指标 <select id="measure">${timeline?Object.values(labels).map(l=>'<option>'+l+(l==='Token'?'':' (ms)')+'</option>').join(''):'<option>完成耗时 (ms)</option><option>首表耗时 (ms)</option><option>Token</option>'}</select></label>
<label>范围 <select id="group"><option>全部</option><option>虚机</option><option>Pod</option><option>追问</option></select></label>
<label><input type="checkbox" id="slow">仅看增加项</label>
<article aria-live="polite" id="note"></article>
<table><thead><tr><th>题号</th><th>优化前</th><th>优化后</th><th>变化</th><th>上灰为前，下绿为后</th></tr></thead><tbody></tbody></table>
<script>
const rows=${safe};
const el=id=>document.getElementById(id);
function render(){
  const k=el('measure').selectedIndex,g=el('group').value;
  const pairs=rows.filter(r=>(g==='全部'||g===r[1])&&r[2][k]!=null).map(r=>[r[0],r[2][k],r[3][k]]);
  const list=pairs.filter(([,a,b])=>!el('slow').checked||b>a);
  const max=Math.max(1,...pairs.flatMap(r=>r.slice(1)));
  const stats=i=>{
    const v=list.map(r=>r[i]).sort((a,b)=>a-b);
    return k===2?v.reduce((a,b)=>a+b,0):v[Math.ceil(v.length*.5)-1]+' / '+v[Math.ceil(v.length*.95)-1];
  };
  el('note').textContent=list.length?list.length+' 题 · '+(k===2?'合计':'P50 / P95')+'　'+stats(1)+' → '+stats(2):'此范围内没有对应数据';
  const body=document.querySelector('tbody');body.replaceChildren();
  for(const [name,a,b] of list){
    const row=body.insertRow();
    for(const value of [name,a,b,(b>a?'+':'')+(Math.round((b-a)*100)/100)])row.insertCell().textContent=value;
    if(b>a)row.cells[3].className='bad';
    const bar=row.insertCell();
    for(const n of [a,b]){const line=document.createElement('i');line.style.width=(100*n/max)+'%';bar.append(line)}
  }
}
document.addEventListener('change',render);render();
</script></html>\n`);
