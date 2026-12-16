import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {webCases} from './corpus.mjs';
import live from '../../doc/g18-online.json' with {type:'json'};
import offline from '../../doc/g18-web-offline.json' with {type:'json'};
import runtime from '../../doc/g18-runtime.json' with {type:'json'};
import ic from '../../doc/g18-ic.json' with {type:'json'};
for(const r of [live,offline])assert.deepEqual(r.stats.map(s=>s.id),webCases.map(q=>q.id));
assert.equal(live.total,live.stats.reduce((n,s)=>n+s.tokens,0));
assert.equal(live.requests,live.calls.filter(c=>c.usage).length);
assert.ok(live.requests<=60&&live.total>0);
const data=JSON.stringify({live,offline,runtime,ic,webCases}).replaceAll('<','\\u003c');
writeFileSync(process.argv[2],`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DataSeer · G18 稳定性验收</title>
<style>
body{background:#f4f6fa;color:#14293b;font:15px/1.65 system-ui,sans-serif;margin:0 auto;max-width:1080px;padding:3vw}
header{color:#086961;letter-spacing:.1em;font-weight:650}h1{margin:8px 0;font-size:30px}h2{font-size:19px}
section,details{padding:18px 24px;background:white;border:1px solid #e1e8f0;border-radius:12px;margin:14px 0}
details{border-left:4px solid #b15221}summary{cursor:pointer;font-weight:bold;color:#943b13}li{padding:4px}
.big{font-size:23px;font-weight:bold;line-height:1.5}#scores{display:flex;flex-wrap:wrap;justify-content:space-between;gap:16px}
p,small{color:#526579}select{padding:6px;color:inherit;border:1px solid #9caebe;border-radius:6px;background:white}
button{background:none;border:0;display:grid;grid-template-columns:85px 1fr 90px 72px;align-items:center;width:100%;text-align:right;
font:inherit;font-size:13px;padding:4px;cursor:pointer;color:inherit;border-radius:4px}
button:hover,button[aria-pressed=true]{background:#eaf3ff}b{text-align:left}
.bar{background:#94b7e7;height:13px;display:block;border-radius:3px}.bar i{height:100%;background:#0b8076;display:block;border-radius:3px}
#info{background:#eff6fb;padding:14px;border-radius:8px;margin-bottom:12px;min-height:55px}
</style>
<header>DATASEER　 /　 G18　 /　 2026.12.16</header><h1>问数稳定性验收</h1>
<p>隔离 DSH Web · DeepSeek Flash · 合成数据 · 同一会话交替切换虚机和 Pod</p>
<details open><summary id="warning"></summary><ol id="issues"></ol></details>
<section id="scores"></section><section><h2>逐题耗时</h2>
<select id="mode" aria-label="运行方式"><option>付费在线</option><option>离线回放</option></select>
<select id="domain" aria-label="业务域"><option value="">全部</option><option value="vm">虚机</option><option value="pod">Pod</option></select>
<p>绿色为首表时间，整条长度为交付时间。点选任意一行查看原题和处理结果。澄清题没有首表。</p>
<div id="info" aria-live="polite"></div><button disabled><b>题号</b><span></span><span>毫秒</span><span>Token</span></button><div id="list"></div></section>
<p id="footer"></p>
<script>
const {live,offline,runtime,ic,webCases}=${data};
const $=s=>document.getElementById(s);
const missed=runtime.probes.filter(p=>p.result.startsWith('unchanged'));
$('warning').textContent='暂缓扩大上线 · 12 道附加条件题中 '+missed.length+' 道沿用了原口径';
for(const q of missed){
  const item=document.createElement('li');
  item.textContent=q.text+'　'+(q.samePlan?'计划和结果未变':'意图与台账结果未变');
  $('issues').append(item);
}
function render(){
  const batch=$('mode').selectedIndex?offline:live;
  const rows=batch.stats.filter(r=>!$('domain').value||r.domain===$('domain').value);
  const r=batch.result[$('domain').value||'combined'];
  $('scores').replaceChildren();
  for(const [name,value] of [['查数交付',r.passed+' / '+r.questions],['宿主回退',r.fallback+' 次'],['首表 P50',r.tableMs.p50+' ms'],['交付 P95',r.completedMs.p95+' ms'],['含澄清总 Token',rows.reduce((n,s)=>n+s.tokens,0)]]){
    const box=document.createElement('div'),v=document.createElement('div');
    v.className='big';v.textContent=value;box.append(name,v);$('scores').append(box);
  }
  $('list').replaceChildren();
  for(const s of rows){
    const btn=document.createElement('button');
    const bar=document.createElement('span'),first=document.createElement('i');
    bar.className='bar';bar.style.width=(s.completedMs/30)+'%';first.style.width=(100*(s.tableMs||0)/s.completedMs)+'%';bar.append(first);
    const label=document.createElement('b');label.textContent=s.id+(s.fallback?' ↺':'');
    const time=document.createElement('span'),tokens=document.createElement('span');time.textContent=s.completedMs;tokens.textContent=s.tokens;
    btn.append(label,bar,time,tokens);
    btn.onclick=()=>{
      for(const other of $('list').children)other.setAttribute('aria-pressed',String(other===btn));
      $('info').textContent=webCases.find(q=>q.id===s.id).text+'　'+(s.tableMs?'首表 '+s.tableMs+' ms':'追问口径')+
        ' · '+(s.ok?'交付正确':'失败')+(s.fallback?' · 宿主使用核验摘要':'');
    };
    $('list').append(btn);
  }
  $('list').firstChild.click();
}
$('domain').onchange=$('mode').onchange=render;render();
$('footer').textContent='IC 合成台账独立测量，首题 '+ic.samples[0]+' ms，其余九次 P50 为 '+ic.afterFirst.p50+' ms。网页耗时包含自动审批和浏览器测试开销。离线回放使用故意错误的终稿。';
</script></html>`);
