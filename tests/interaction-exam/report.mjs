import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const groups=['展示选择','智能洞察','自动下钻','数据联动','交互追问','边界与降级','连续业务探索'];
const examples={'I2-001':'hidden','I4-003':'alarm','I6-005':'failed','I7-005':'rank'};

export function report({records,questions,anchor,sha256,errors},output) {
  const good=records.filter(r=>r.ok).length;
  const negative=records.filter(r=>r.polarity==='negative');
  const total=records.length;
  const render=r=>{
    const raw=readFileSync(new URL('../../'+r.path,import.meta.url),'utf8').replaceAll('\r','');
    const blocks=raw.split(/^## /m).slice(1).map(chunk=>{
      const [heading,...lines]=chunk.trim().split('\n');
      return '<h4>'+escape(heading)+'</h4><div class="copy">'+escape(lines.join('\n').trim())+'</div>';
    }).join('');
    const file=join(output,(examples[r.name]||'')+'.png');
    const shot=r.ok&&examples[r.name]&&existsSync(file)?'<img alt="本次试跑界面" src="data:image/png;base64,'+readFileSync(file).toString('base64')+'">':'';
    const kind=r.polarity==='negative'?'反向':r.name.endsWith('005')?'综合':'正向';
    return `<details data-volume="${r.name.split('-')[0]}" data-kind="${kind}" data-result="${r.ok?'通过':'待查'}">
      <summary><span class="id">${r.name}</span><span class="kind">${kind}</span>
      <span class="body"><b>${escape(r.title)}</b><span>${escape(r.evidence)}</span></span>
      <span class="${r.ok?'ok':'bad'}">${r.ok?'通过':'待查'}</span></summary>
      <article>${shot}${blocks}</article></details>`;
  };
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DataSeer IC · 交互能力复核</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f7fa;color:#192c40;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1120px;margin:auto;padding:36px 28px 80px}header{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid #d9e1e8;padding-bottom:14px}
small,.meta,.body span,footer{font-size:13px;color:#546980}header b{letter-spacing:1px;color:#3448b0}
h1{font-size:32px;margin:22px 0 0;letter-spacing:-.7px}h1+p{margin:5px 0 20px;color:#415673}
.stats{display:grid;grid-template-columns:repeat(4,1fr);border-radius:14px;background:#172c48;color:#e1ebff;padding:22px 4px}
.stats div{padding-left:24px;font-size:13px}.stats div+div{border-left:1px solid #416088}.stats b{display:block;font-size:27px;color:white;font-weight:600;font-variant-numeric:tabular-nums}
nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:26px 0 12px}
button,select,input{font:inherit;font-size:14px;color:inherit;min-height:38px;background:white;border:1px solid #d5ddea;border-radius:8px;padding:6px 12px}
button,summary,select{cursor:pointer}button:hover,summary:hover{background:#f0f5ff}button[aria-pressed=true]{background:#3048bd;border-color:#3048bd;color:white}
input{margin-left:auto;max-width:100%}details{background:white;border-bottom:1px solid #e3e8f0}details[open]{box-shadow:inset 3px 0 #5061bc}
summary{list-style:none;display:grid;grid-template-columns:68px 48px 1fr 60px;gap:10px;padding:17px;align-items:start}
.id,.kind,.ok,.bad{font-size:13px;line-height:24px}.id{font-family:ui-monospace,monospace;color:#526682}
.kind{color:#526682}details[data-kind=反向] .kind{color:#9c5004}.ok,.bad{text-align:right;color:#087356}.bad{color:#b33520}
.ok:after,.bad:after{content:' ＋';color:#72819e}details[open] summary>span:last-child:after{content:' −'}
.body b,.body span{display:block}.body span{margin-top:4px;overflow-wrap:anywhere;white-space:pre-wrap}
article{padding:1px 34px 25px 151px;font-size:14px;color:#384c68;border-top:1px dashed #e3eaf5}
h4{margin:16px 0 5px;color:#233c5c}.copy{white-space:pre-wrap}img{display:block;max-width:100%;margin:18px 0}
.meta{margin-bottom:10px}footer{margin-top:24px;overflow-wrap:anywhere}
@media(max-width:720px){main{padding:18px 12px}.stats{grid-template-columns:1fr 1fr;gap:10px}.stats div{padding-left:14px}
.stats b{font-size:23px}header{flex-wrap:wrap}input{margin:0;width:100%}summary{grid-template-columns:60px 1fr 58px;padding:13px}
.body{grid-row:2;grid-column:1/-1}article{padding:2px 15px 20px}h1{font-size:26px}}
</style><main>
<header><b>DataSeer IC　/　I 系列</b><small>考官复核用　·　合成数据截至 ${escape(new Date(anchor).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}))} 北京时间</small></header>
<h1>交互能力试跑</h1><p>用 15 份基准稿检查 DSH 的实际响应。未调用模型，回答质量、澄清过程和最终报告留待考官评分。</p>
<section class="stats"><div>浏览器检查通过<b>${good} / ${total}</b></div><div>反向检查通过<b>${negative.filter(r=>r.ok).length} / ${negative.length}</b></div><div>题库派发预检<b>${total} 题 · ${questions} 问</b></div><div>页面异常<b>${errors.length}</b></div></section>
${errors.length?'<p class="bad">'+errors.map(escape).join('<br>')+'</p>':''}
<nav>${['全部','反向','正向','综合','待查'].map((k,i)=>'<button aria-pressed="'+(i===0)+'">'+k+'</button>').join('')}
<select aria-label="选择考卷"><option value="">全部考卷</option>${groups.map((s,i)=>'<option value="I'+(i+1)+'">I'+(i+1)+' · '+s+'</option>').join('')}</select>
<input type="search" placeholder="搜索题号、场景或证据" aria-label="搜索"></nav>
<div class="meta" aria-live="polite"></div>
<section>${records.map(render).join('')}</section>
<footer>本次结果仅对应各行列出的浏览器检查。完整题面、可澄清点和复核要点仅供考官查看。<br>数据快照 SHA-256　${escape(sha256)}</footer>
</main>
<script>
const tabs=[...document.querySelectorAll('button')],select=document.querySelector('select'),search=document.querySelector('input');
function refresh(){
 let n=0;
 const kind=tabs.find(b=>b.getAttribute('aria-pressed')==='true').textContent;
 for(const row of document.querySelectorAll('details')){
  const d=row.dataset;
  row.hidden=!((kind==='全部'||kind===d.kind||kind===d.result)&&(!select.value||d.volume===select.value)&&row.textContent.toLowerCase().includes(search.value.trim().toLowerCase()));
  if(!row.hidden)n++;
 }
 document.querySelector('.meta').textContent='当前 '+n+' 项　·　展开可查看题面、考核要点和复核步骤';
}
for(const b of tabs)b.onclick=()=>{for(const t of tabs)t.setAttribute('aria-pressed',String(b===t));refresh()};
select.onchange=search.oninput=refresh;refresh();
</script></html>`;
}
