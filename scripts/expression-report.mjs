import {examples,expressions,execute} from './expression-examples.mjs';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const options={
  kubernetes:{title:'Kubernetes',subject:'Pod',extra:'重启合计',symbol:' 次',thresholds:[2,3,4],
    note:'按采样时刻的用量与 requests 之比求日均。只保留有明确非测试标签的 Pod，重启按所有容器当日新增次数求和。'},
  cloudops:{title:'CloudOps',subject:'虚机',extra:'最高网卡日丢包率',symbol:'%',thresholds:[0.5,1,2],
    note:'按采样时集群归属。先对每张网卡计算丢弃量之和与尝试量之和的比值，再取最高值。'}
};
// Each choice is executed by the actual host at generation time. The browser
// selects its checked result and contributors, without a second evaluator.
function variants(invoke,domain){
  const results={};
  for(const logic of ['any','all'])for(const threshold of options[domain].thresholds){
    const exp=structuredClone(expressions[domain]);
    exp.match.all[0]={[logic]:exp.match.all[0].any};
    exp.match.all[1].value=threshold;
    const {plan,rows,drill}=execute(invoke,domain,exp);
    const entries=rows.map((r,i)=>({...r,members:drill(i)}));
    entries.sort((a,b)=>b.day.localeCompare(a.day)||a.cluster_id.localeCompare(b.cluster_id)||
      (a.namespace??'').localeCompare(b.namespace??''));
    results[logic+threshold]={entries,steps:plan.steps,grammar:exp};
  }
  return results;
}
export async function report(){
  const session=await examples();
  try{
    const snapshots=Object.fromEntries(Object.keys(options).map(k=>[k,variants(session.invoke,k)]));
    const payload=JSON.stringify({snapshots,options}).replaceAll('<','\\u003c');
    return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>DataSeer · 条件组合验证</title>
    <style>
    *{box-sizing:border-box}body{margin:0;background:#f2f5f7;color:#17344a;font:16px/1.65 system-ui}
    main{width:min(94%,980px);margin:28px auto 70px}header{color:#22605c;letter-spacing:.08em;font-size:13px}
    h1{font-size:clamp(22px,4vw,32px);margin:.25em 0}h2{font-size:18px;margin:1em 0 .5em}
    button,select{font:inherit;cursor:pointer;padding:6px 14px;border:1px solid #bdd4d5;background:white;color:#155351;border-radius:8px}
    nav{display:flex;gap:8px;margin:18px 0}button[aria-pressed=true]{background:#145c59;color:white}
    article{border-top:4px solid #16827c;background:white;border-radius:12px;padding:18px}
    p{color:#536779;font-size:14px;margin:.6em 0}.rule{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-weight:600}
    select{font-weight:600;background:#eff9f6;padding:4px 8px}details{background:white;margin:.55em 0;border-radius:9px;padding:12px 14px}
    summary{cursor:pointer}summary b{color:#09685f;margin-left:5%}summary small{float:right;color:#516779}
    #proof{color:#145c59;background:#e3f1ef}pre{font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
    table{width:100%;border-collapse:collapse;text-align:left;margin-top:14px}td,th{border-top:1px solid #dde6eb;padding:7px 5px;font-size:14px}
    .s1{color:#a5322a;font-weight:700}.snull{color:#96631a}
    @media(max-width:620px){summary small{display:block;float:none;margin-left:1.4em}summary{font-size:14px}
    td,th{font-size:12px;padding:5px 2px;overflow-wrap:anywhere}th{max-width:54px}details{padding:10px}.rule{font-size:14px}article{padding:12px}}
    </style><main><header>DATASEER　/　P24　·　合成快照　·　UTC</header>
    <h1>资源超限与运维异常的联合占比</h1>
    <nav><button id="kubernetes">Kubernetes</button><button id="cloudops">CloudOps</button></nav>
    <article><div class="rule">CPU 日均 &gt; 80% <select id="logic" aria-label="资源条件"><option value="any">或</option><option value="all">且</option></select> 内存日均 &gt; 90%</div>
    <div class="rule" style="margin-top:12px">同时满足 <span id="extra"></span> &gt; <select id="limit" aria-label="异常阈值"></select></div>
    <p id="note"></p><p>分母取当天 CPU 或内存至少一项有效的主体。判定未知的成员保留在分母中。</p></article>
    <details id="proof"><summary>查看临时表达式和执行步骤</summary><pre></pre></details>
    <h2>2026 年 12 月 8 日至 14 日</h2>
    <p>展开查看每个成员。每项配置都已在生成报表时独立检查和执行，切换选项即可比较结果。</p>
    <div id="rows"></div></main>
    <script>
    const {snapshots,options}=${payload};
    const get=id=>document.getElementById(id);
    let active;
    const show=(v,unit)=>v==null?'未知':Number(v.toFixed(2))+unit;
    function render(){
      const opt=options[active],k=active==='kubernetes';
      const data=snapshots[active][get('logic').value+get('limit').value];
      document.querySelector('pre').textContent=JSON.stringify(data.grammar,null,2)+'\\n\\n'+data.steps.join(' → ');
      const rows=get('rows');
      rows.replaceChildren();
      for(const r of data.entries){
        const details=document.createElement('details');
        const summary=document.createElement('summary');
        summary.append(r.day+'　'+r.cluster_id+(k?' / '+r.namespace:''));
        const rate=document.createElement('b'),counter=document.createElement('small');
        rate.textContent=(r.share*100).toFixed(2)+'%';
        counter.textContent='命中 '+r.hits+' / '+r.total+'　未知 '+r.unknown;
        summary.append(rate,counter);
        details.append(summary);
        const table=document.createElement('table');
        const header=table.createTHead().insertRow();
        for(const title of [opt.subject,'CPU','内存',opt.extra,'判定']){
          const th=document.createElement('th');th.textContent=title;header.append(th);
        }
        const body=table.createTBody();
        for(const m of r.members){
          const tr=body.insertRow();
          for(const value of [m.uid??m.vm_id,show(m.cpu,'%'),show(m.memory,'%'),show(k?m.restarts:m.loss,opt.symbol)])
            tr.insertCell().textContent=value;
          const cell=tr.insertCell();cell.className='s'+m.hit;cell.textContent=['未命中','命中'][m.hit]??'未知';
        }
        details.append(table);rows.append(details);
      }
    }
    function choose(id){
      active=id;
      for(const key of Object.keys(options))get(key).setAttribute('aria-pressed',String(key===id));
      const opt=options[id];get('extra').textContent=opt.extra;get('note').textContent=opt.note;
      get('logic').value='any';
      get('limit').replaceChildren(...opt.thresholds.map(n=>new Option(n+opt.symbol,n)));
      get('limit').selectedIndex=1;render();
    }
    for(const key of Object.keys(options))get(key).onclick=()=>choose(key);
    get('limit').onchange=get('logic').onchange=render;
    choose('kubernetes');
    </script></html>`;
  }finally{await session.close()}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))writeFileSync(process.argv[2],await report());
