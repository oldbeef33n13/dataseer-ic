import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {cloudPublication} from './cloudops.mjs';
import {kubernetesPublication} from './kubernetes.mjs';
import {synthetic as cloud} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {synthetic as pods,end} from '../vendors/lab-ontology/kubernetes_model/sample.mjs';

const pct=x=>x==null?'未知':(100*x).toFixed(2)+'%';
const labels={Window:'按采样时刻归属',Project:'投影驻留历史',mean:'样本均值',meanRatio:'比值的均值',
  ratioOfSums:'和的比值',max:'区间最大值',Exists:'按主体折叠',LeftWitness:'保留全部 CPU 成员',PopulationShare:'按组计算占比'};
const settings={
  kubernetes:{title:'Kubernetes',unit:'Pod',condition:'CPU 日均相对 requests 超过 80%，且有容器重启',extra:'最大新增重启次数',
    note:'先算每个时刻的用量与 requests 之比，再取平均。只统计 requests 为正且用量有效的采样。'},
  cloudops:{title:'CloudOps',unit:'虚机',condition:'CPU 日均超过 80%，且任一网卡日丢包率超过 1%',extra:'最高网卡丢包率',
    note:'按采样时集群归属。每张网卡分别累计丢弃量和发送尝试量，再计算比值。'},
};
function section(invoke,domain){
  const opt=settings[domain],k=domain==='kubernetes';
  const plan=invoke({action:'plan',domain,goals:['joint']});
  invoke({action:'check',ref:plan.ref});
  const {rows,ref}=invoke({action:'submit',ref:plan.ref});
  const steps=plan.operators.map(({id,derivation:d})=>`<li><b>${labels[d.operator]}</b> <code>${id}</code>
    <div>${d.inputs.join(' + ')} → ${d.keys.join(' · ')}</div>${(d.joins??[]).map(j=>'<div>'+j+'</div>').join('')}</li>`).join('');
  const cards=rows.joint.map((r,row)=>({...r,row})).sort((a,b)=>b.day.localeCompare(a.day)||a.row-b.row).map(r=>{
    const {members}=invoke({action:'drill',ref,goal:'joint',row:r.row});
    const lines=members.sort((a,b)=>(a.uid??a.vm_id).localeCompare(b.uid??b.vm_id)).map(m=>
      `<tr><td>${m.uid??m.vm_id}</td><td>${m.samples}</td><td>${pct(k?m.cpu:m.cpu/100)}</td>
       <td>${k?m.max_delta??'未知':pct(m.peak)}</td><td class="s${m.hit}">${['未命中','命中'][m.hit]??'未知'}</td></tr>`);
    return `<details class="point"><summary><strong>${r.day}　${r.cluster_id}${k?' / '+r.namespace:''}</strong>
      <b>${pct(r.share)}</b><span>命中 ${r.hits} / ${r.total}　未知 ${r.unknown}</span></summary>
      <table><thead><tr><th>${opt.unit} ID</th><th>采样数</th><th>CPU 日均</th><th>${opt.extra}</th><th>判定</th></tr></thead>
      <tbody>${lines.join('')}</tbody></table></details>`;
  });
  return `<section id="${domain}"><h2>${opt.title} <small>${cards.length} 组</small></h2>
    <h3>${opt.condition}</h3><p>${opt.note}</p>
    <details class="plan"><summary>查看生成的执行计划 · ${plan.steps.length} 步</summary><ol>${steps}</ol></details>
    ${cards.join('')}</section>`;
}
// Only the fixed synthetic fixtures above are embedded. No data is fetched on click.
export async function report(){
  const registry=createDomainRegistry();
  registry.register(cloudPublication(cloud(),end));
  registry.register(kubernetesPublication(pods(),end));
  const s=await registry.connect('demo',Object.keys(settings));
  try{
    return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>DataSeer · 语义算子验证</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f6f9;color:#19344a;font:16px/1.65 system-ui}
    main{max-width:980px;width:93%;margin:32px auto}header{letter-spacing:.12em;font-size:13px;color:#14635e}
    h1{font-size:clamp(22px,4vw,32px);margin:.4em 0}h3,p{margin:.45em 0}p,span,small{color:#526779}
    nav{display:flex;gap:12px;position:sticky;top:0;background:#f4f6f9;padding:12px 0}
    a{border-radius:8px;background:#19344a;color:white;text-decoration:none;padding:7px 18px}
    section{scroll-margin-top:74px;margin-bottom:34px}small{font-size:14px;font-weight:400}
    details{border-radius:10px;margin:.55em 0;background:white;border:1px solid #dce5ec;padding:13px}
    summary{cursor:pointer}summary b{color:#00665d;margin-left:6%}summary span{float:right;font-size:14px}
    .plan{background:#e5f3ef;color:#145953}li{margin:.6em}code,li div{font-size:13px;overflow-wrap:anywhere}
    table{margin-top:12px;width:100%;border-collapse:collapse;text-align:left}th,td{font-size:14px;border-top:1px solid #dde5eb;padding:8px}
    .s1{color:#a03327;font-weight:700}.snull{color:#986000}
    @media(max-width:630px){summary span{display:block;float:none;margin-left:1.3em}summary b{margin-left:2%}
    summary{font-size:14px}th,td{font-size:12px;padding:5px 2px}th{max-width:60px}details{padding:10px}}
    </style><main><header>DATASEER　/　P23　·　合成数据　·　UTC</header>
    <h1>高 CPU 与运维异常的联合占比</h1>
    <p>2026 年 12 月 8 日至 14 日。分母为有有效 CPU 采样的主体。缺少第二项证据时计入未知，保留在分母中。展开任一行可核对参与者。</p>
    <nav><a href="#kubernetes">Kubernetes</a><a href="#cloudops">CloudOps</a></nav>
    ${Object.keys(settings).map(d=>section(s.invoke,d)).join('')}</main></html>`;
  }finally{await s.close()}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))writeFileSync(process.argv[2],await report());
