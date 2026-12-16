import {writeFileSync} from 'node:fs';
import {longComparison} from './long-session.mjs';

const {pairs,before,after}=longComparison();
const labels={
  table:'首表核验',firstFrame:'首表双帧',complete:'整轮完成',open:'打开明细',back:'返回统计',
  begin:'宿主启动阶段',dispatch:'工具分发',answerTool:'查数工具',drillTool:'明细工具',model:'模型',prepare:'准备',approval:'首表审批',
  gate:'模型与审批并行等待',read:'读取',verify:'核验',publish:'发布',hostTable:'宿主首表',
  approvalDom:'审批出现',clickDelay:'自动点击等待',postClick:'点击至表格 DOM',render:'DOM 至双帧',
  detailApproval:'明细审批',detailClick:'明细自动点击等待',detailRead:'明细读取',elapsed:'宿主合计',
  tokens:'Token',elements:'DOM 元素',rows:'挂载行',cards:'保留表卡',heap:'页面 JS 堆',
  retained:'页面回收后堆',rss:'宿主 RSS',host:'宿主 JS 堆',external:'宿主外部内存',
};
writeFileSync(process.argv[2],`<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>G22 · 连续 100 轮</title>
<style>
body{font:16px/1.6 system-ui;margin:4vw auto;padding:0 4vw;max-width:1050px;color:#173349}
select,td,th{padding:.5em;border:0;border-bottom:1px solid #dae4ee;font:inherit}
table{width:100%;text-align:right;font-variant-numeric:tabular-nums}th{text-align:right;font-weight:bold}
header{position:sticky;top:0;background:white;padding:.5em 0}select{background:#f1f5fa}
svg{width:100%;background:#f6f9fb}small{color:#526771}tr:hover{background:#f1f5fa}
</style>
<h1>连续 100 轮 · DSH Web</h1>
<p>两组各通过 100 / 100 轮，80 次出表、40 次下钻、20 次澄清，均成功回访首轮。</p>
<p style="color:#925012">G21 · ${before.tokens} Token　首轮回访 ${before.historyMs} ms</p>
<p style="color:#006c76">G22 · ${after.tokens} Token　首轮回访 ${after.historyMs} ms</p>
<small>付费模型，合成快照，自动审批。耗时单位 ms，堆和 RSS 单位 MiB。每 25 轮额外采集页面回收后堆。宿主与浏览器计时有重叠。</small>
<header><select id="measure" aria-label="指标"></select>
<select id="group" aria-label="题型"><option value="">全部题型</option><option value="vm">虚机出表</option><option value="pod">Pod 出表</option><option value="ask">澄清</option></select></header>
<svg viewBox="0 0 1000 260" aria-label="逐轮数值折线"></svg>
<small>横轴为轮次 1–100，折线连接有观测值的轮次。下表仅统计所选指标有效样本。</small>
<div style="overflow:auto"><table><thead><tr><th>轮次</th><th>样本</th><th>G21 P50</th><th>G22 P50</th><th>G21 P95</th><th>G22 P95</th></tr></thead><tbody id="summary"></tbody></table></div>
<table><thead><tr><th>轮次及题号</th><th>G21</th><th>G22</th><th>变化量</th></tr></thead><tbody id="details"></tbody></table>
<script>
const pairs=${JSON.stringify(pairs).replaceAll('<','\\u003c')};
function distribution(values){
  values.sort((a,b)=>a-b);
  const rank=p=>values[Math.ceil(values.length*p)-1];
  return {p50:rank(.5),p95:rank(.95)};
}
const get=id=>document.getElementById(id), measure=get('measure'), group=get('group');
for(const [key,label] of Object.entries(${JSON.stringify(labels)}))measure.add(new Option(label,key));
const tr=values=>'<tr>'+values.map(v=>'<td>'+v+'</td>').join('')+'</tr>';
function draw(){
  const key=measure.value;
  const rows=pairs.map((p,i)=>({...p,i:i+1})).filter(p=>(!group.value||group.value===p.group)&&key in p.before);
  const peak=Math.max(1,...rows.flatMap(p=>[p.before[key],p.after[key]]));
  const lines=['before','after'].map((side,j)=>{
    const color=['#925012','#006c76'][j];
    const pts=rows.map(p=>[60+(p.i-1)*9.3,235-210*p[side][key]/peak]);
    return '<polyline fill="none" stroke="'+color+'" stroke-width="2" points="'+pts.join(' ')+'"/>'+
      pts.map(([x,y])=>'<circle r="3" fill="'+color+'" cx="'+x+'" cy="'+y+'"/>').join('');
  });
  document.querySelector('svg').innerHTML=rows.length?'<text x="4" y="23">'+peak+'</text><text x="4" y="235">0</text>'+lines.join(''):'<text x="60" y="100">该题型无此指标</text>';
  get('summary').innerHTML=[0,1,2,3,4].map(q=>{
    const batch=rows.filter(p=>!q||Math.ceil(p.i/25)===q);
    if(!batch.length)return '';
    const [a,b]=['before','after'].map(side=>distribution(batch.map(p=>p[side][key])));
    return tr([q?(25*q-24)+'–'+25*q:'全部',batch.length,a.p50,b.p50,a.p95,b.p95]);
  }).join('');
  get('details').innerHTML=rows.map(p=>tr([p.id,p.before[key],p.after[key],+(p.after[key]-p.before[key]).toFixed(2)])).join('');
}
measure.onchange=group.onchange=draw;draw();
</script></html>`);
