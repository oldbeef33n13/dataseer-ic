import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {cases,timeSession,runTime} from './time-examples.mjs';

const stamp=t=>new Date(t*1000).toISOString().slice(5,16).replace('T',' ');
const show=(n,suffix='')=>n==null?'缺测':Number(n.toFixed(3))+suffix;
const table=(head,rows)=>`<table><thead><tr>${head.map(v=>'<th>'+v+'</th>').join('')}</tr></thead><tbody>
  ${rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table>`;
const card=(name,value,body)=>`<details class="point"><summary>${name}<b>${value}</b></summary>${body}</details>`;
function render(name,q){
  const titles={
    rising:['虚机 CPU 连续三天上升','最近 7 个完整日，连续两次日均值严格上升。按虚机去重，展开查看最近一次命中。'],
    weekly:['Pod 重启次数增长超过 50%','12 月 8 至 14 日与 12 月 1 至 7 日比较。缺日或前期为零时不判断增长。'],
    pressure:['集群连续三个周期资源不足','每 5 分钟观察一次。CPU 或内存超过对应可分配量的 90% 即记一次，缺采样中断。'],
    migration:['虚机迁移前后改善量','迁移前后各一小时。按全部有效网卡的发送尝试量加权计算丢包率。正值表示下降。'],
  };
  const entries=q.rows.map((r,i)=>({r,detail:q.drill(i)}));
  if(name==='weekly')entries.sort((a,b)=>(b.r.result??-1)-(a.r.result??-1));
  const fields=q.plan.description.steps;
  const calc=op=>Object.keys(fields).find(k=>fields[k].op===op);
  const cards=entries.map(({r,detail:d})=>{
    if(name==='rising')return card('虚机 '+r.vm_id,r.windows+' 个窗口',
      table(['日期','日均 CPU','有效样本'],d.map(x=>[stamp(x.at_time).slice(0,5),show(x.cpu,'%'),x.cpu_samples])));
    if(name==='pressure')return card('集群 '+r.cluster_id,stamp(r.at_time),
      table(['采样时间','CPU','内存'],d.map(x=>[stamp(x.at_time),show(x.cpu,'%'),show(x.memory,'%')])));
    if(name==='migration')return card('虚机 '+r.vm_id+'　'+r.old_host+' → '+r.new_host,stamp(r.at_time),
      table(['指标','迁移前','迁移后','改善（百分点）'],['cpu','loss'].map(k=>[
        k==='cpu'?'CPU':'丢包率',show(r[k+'_before'],'%'),show(r[k+'_after'],'%'),show(r[k+'_improvement'])]))+
      '<p>有效样本　'+d.map(x=>(x.side==='before'?'前':'后')+' '+(x.metric==='cpu'?'CPU':'网卡')+' '+x.samples).join(' · ')+'</p>');
    const last=d.at(-1);
    const status=r.reason==='ZERO_BASE'?'基期为零':r.reason?'观测缺失':show(last[calc('change')],'%')+(r.result?' · 命中':' · 未命中');
    return card(r.cluster_id+' / '+r.namespace+' / '+r.uid,status,
      '<p>前期 '+show(last[calc('lag')],' 次')+'　近期 '+show(last[calc('sum')],' 次')+'</p>'+
      table(['前期日期','重启','近期日期','重启'],d.slice(0,7).map((x,i)=>[
        stamp(x.at_time).slice(0,5),show(x.restarts),stamp(d[i+7].at_time).slice(0,5),show(d[i+7].restarts)])));
  });
  const summary=name==='weekly'?entries.filter(x=>x.r.result===1).length+' 个命中，'+entries.filter(x=>x.r.reason).length+' 个无法判断':
    name==='rising'?entries.length+' 台虚机，'+entries.reduce((n,x)=>n+x.r.windows,0)+' 个窗口':name==='pressure'?entries.length+' 个窗口':entries.length+' 次迁移';
  return `<section id="${name}"><h2>${titles[name][0]}</h2><p>${titles[name][1]}</p>
    <strong>${summary}</strong>${cards.join('')}
    <details class="plan"><summary>查看时间表达式与推理步骤</summary><pre>${JSON.stringify(q.plan.description.request,null,2)}</pre>
    <p>${q.plan.steps.join(' → ')}</p></details></section>`;
}
// Fixed, synthetic fixtures only. Collect authorized evidence before replacing
// the most recent result reference with the next query.
export async function report(){
  const s=await timeSession();
  try{
    const parts=Object.entries(cases).map(([k,v])=>render(k,runTime(s,v)));
    return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
      <title>DataSeer · 运维时间分析</title><style>
      *{box-sizing:border-box}body{margin:0;background:#f1f5f7;color:#1b344c;font:16px/1.65 system-ui}
      main{width:min(94%,930px);margin:28px auto 70px}header{font-size:13px;color:#13665b;letter-spacing:.1em}
      h1{font-size:clamp(23px,4vw,33px);margin:.35em 0}h2{font-size:21px;margin:0}
      nav{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0}
      button{font:inherit;padding:8px 16px;border:1px solid #ccdade;border-radius:8px;background:white;color:#18475b;cursor:pointer}
      button[aria-pressed=true]{background:#145e59;color:white}section{border-top:4px solid #197a6c;background:white;border-radius:14px;padding:22px}
      p{color:#516679;font-size:14px;margin:.5em 0 1em;overflow-wrap:anywhere}strong{color:#12665c}
      details{margin:12px 0 0;padding:14px;background:#f3f7fa;border-radius:9px}
      summary{cursor:pointer}summary b{float:right;color:#135e58}table{width:100%;border-collapse:collapse;margin-top:10px}
      td,th{padding:7px;text-align:left;border-top:1px solid #d5e2e5;font-size:14px}
      .plan{background:#e7f4f0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}
      @media(max-width:570px){section{padding:12px}button{font-size:14px;padding:7px 10px}summary{font-size:14px}
      summary b{float:none;display:block;margin-left:1.4em}td,th{padding:6px 2px;font-size:12px}details{padding:10px}}
      </style><main><header>DATASEER　/　P25　·　合成快照　·　UTC</header>
      <h1>运维时间分析</h1><p>截至 2026 年 12 月 15 日 00:00。选择案例，展开结果核对时间窗口与证据。</p>
      <nav>${['连续上升','周增长','集群负载','迁移对比'].map((title,i)=>'<button data-key="'+Object.keys(cases)[i]+'">'+title+'</button>').join('')}</nav>
      ${parts.join('')}</main><script>
      const tabs=document.querySelectorAll('button');
      function select(key){
        for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab.dataset.key===key));
        for(const panel of document.querySelectorAll('section'))panel.hidden=panel.id!==key;
      }
      for(const tab of tabs)tab.onclick=()=>select(tab.dataset.key);
      select('rising');
      </script></html>`;
  }finally{await s.close()}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))writeFileSync(process.argv[2],await report());
