import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cloudPublication} from './cloudops.mjs';
import {createDomainRegistry} from '../vendors/dari/packages/dari-model/src/domain-runtime.ts';
import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';

const pct=n=>n==null?'未知':(100*n).toFixed(2)+'%';
const labels=['未命中','命中'];
export async function report(){
  const registry=createDomainRegistry();
  registry.register(cloudPublication(synthetic(),end));
  const cloud=await registry.connect('demo',['cloudops']);
  try{
    const plan=cloud.invoke({action:'plan',domain:'cloudops',goals:['joint']});
    cloud.invoke({action:'check',ref:plan.ref});
    const {rows,ref}=cloud.invoke({action:'submit',ref:plan.ref});
    const cards=rows.joint.map((r,row)=>({...r,row})).sort((a,b)=>b.day.localeCompare(a.day)||a.cluster_id.localeCompare(b.cluster_id)).map(r=>{
      const {members}=cloud.invoke({action:'drill',ref,goal:'joint',row:r.row});
      members.sort((a,b)=>a.vm_id.localeCompare(b.vm_id));
      return `<details><summary>${r.day} · 集群 ${r.cluster_id} <b>${pct(r.share)}</b>
       <small>命中 ${r.hits} / ${r.total}　未知 ${r.unknown}</small></summary>
       <table><thead><tr><th>虚机</th><th>CPU 日均</th><th>最高网卡丢包率</th><th>判定</th></tr></thead>
       <tbody>${members.map(m=>`<tr><td>${m.vm_id}</td><td>${m.cpu}%</td><td>${pct(m.peak)}</td><td>${labels[m.hit]??'未知'}</td></tr>`).join('')}</tbody></table></details>`;
    });
    return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>CloudOps · 虚机网络运维</title><style>
    body{background:#f2f6f8;color:#173549;font:16px/1.6 system-ui;margin:4vw auto;width:min(92%,780px)}
    h1{font-size:clamp(22px,4vw,32px)}header,b{color:#006e63}details{background:white;border:1px solid #d3e4e8;border-radius:10px;margin:.6em 0;padding:1em}
    summary{cursor:pointer}b{margin-left:4%}small{float:right}table{margin-top:1em;width:100%;text-align:left;font-size:14px}td,th{padding:.5em;border-top:1px solid #ddd}
    @media(max-width:550px){small{float:none;display:block;margin-left:1.4em}td,th{padding:.25em}}
    </style><header>CloudOps　/　合成快照　·　UTC</header>
    <h1>高 CPU 且网卡高丢包的虚机占比</h1>
    <p>按采样时集群统计。CPU 日均 &gt; 80%，且任一网卡日丢包率 &gt; 1%。分母为有有效 CPU 采样的虚机，缺网卡证据计入未知。展开查看参与虚机。</p>
    ${cards.join('')}<footer>推理步骤　${plan.steps.join(' → ')}</footer></html>`;
  } finally {await cloud.close()}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))writeFileSync(process.argv[2],await report());
