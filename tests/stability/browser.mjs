import {createRequire} from 'node:module';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fixture} from '../answer-pairs.mjs';

const {chromium}=createRequire(new URL('../../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
const port=process.argv[2];
assert.match(port,/^\d{4,5}$/);
const home=join(process.env.IC_TRIAL_ROOT,port,'dsh');
const url=readFileSync(join(home,'trial-token'),'utf8').trim().replace('localhost','127.0.0.1');
assert.ok(url.startsWith('http://127.0.0.1:'+port+'/?token='));
const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME});
const page=await browser.newPage({viewport:{width:1500,height:1200},locale:'zh-CN',colorScheme:'light'});
const errors=[];
page.on('pageerror',e=>errors.push(e.name));
page.setDefaultTimeout(25000);
const draft=page.locator('[contenteditable=true]:visible').last();
const cards=page.locator('[data-dari-delivery]');
const ok=page.getByText('允许一次',{exact:true});
const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(Math.round(performance.now()))))));
const clock=()=>page.evaluate(()=>Math.round(performance.now()));
const trace=()=>readFileSync(join(home,'metrics.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const stats=[];
const long=process.env.IC_WEB_LONG==='1';
const probe=long?await page.context().newCDPSession(page):undefined;
let initial,revisit,firstId;
const delivered=new Set();
async function memory(checkpoint){
  const {usedSize}=await probe.send('Runtime.getHeapUsage');
  const out=await page.evaluate(()=>({
    elements:document.getElementsByTagName('*').length,
    rows:document.querySelectorAll('[data-dari-delivery] tbody tr').length,
    cards:document.querySelectorAll('[data-dari-delivery]').length,
  }));
  if(checkpoint){
    await probe.send('HeapProfiler.collectGarbage');
    out.retained=(await probe.send('Runtime.getHeapUsage')).usedSize;
  }
  return {...out,heapUsed:usedSize};
}
import {trialCases as webCases} from './coverage.mjs';
import {distribution,checkTable} from './metrics.mjs';
import {watchTurn} from './timeline.mjs';
const timeline=process.env.IC_WEB_TIMELINE==='1';
const fast=process.env.IC_WEB_VERIFIED==='1';
const paid=process.env.IC_WEB_PAID==='1';
const output=join(home,'stability.json');
const usage=(calls,key)=>calls.reduce((s,e)=>s+(e.usage?.[key]??0),0);
const summary=()=>{
  const result={};
  for(const group of ['vm','pod','combined','ask']){
    const entries=stats.filter(s=>group==='ask'?s.expected==='ask':s.expected==='answer'&&(group==='combined'||group===s.domain));
    const ok=entries.filter(s=>s.ok);
    const times=key=>ok.length?distribution(ok.map(s=>s[key])):null;
    result[group]={questions:entries.length,passed:ok.length,fallback:entries.filter(s=>s.fallback).length,
      ...group==='ask'?{}:{tableMs:times('tableMs')},completedMs:times('completedMs')};
  }
  const calls=trace();
  const input=usage(calls,'inputTokens'),cache=usage(calls,'cacheReadTokens');
  return {initial,revisit,result,requests:calls.filter(e=>e.action).length,input,cache,output:usage(calls,'outputTokens'),
    total:usage(calls,'totalTokens'),cachedFraction:cache+input?cache/(cache+input):null,errors,stats,calls};
};
async function run(q){
  const item={id:q.id,domain:q.domain,expected:q.expected,ok:false};
  const before=trace().length;
  const old=await cards.last().count()?await cards.last().getAttribute('data-dari-delivery'):'';
  const question=page.locator('[data-dari-question]');
  const prior=await question.count();
  let phase='send';
  try{
    await draft.fill(q.text);
    if(timeline)await page.evaluate(watchTurn,old);
    const start=await clock();
    await draft.press('Enter');
    if(q.expected==='ask'){
      phase='question';
      await question.nth(prior).waitFor();
      item.completedMs=await frames()-start;
      assert.ok((await question.last().innerText()).includes(q.match));
      assert.equal(await ok.count(),0);
    }else{
      phase='table approval';
      if(timeline)await page.waitForFunction(()=>window.deliveryMarks.approvalDom!==undefined);
      await ok.click();
      phase='table';
      const card=cards.last();
      await page.waitForFunction(id=>{
        const one=[...document.querySelectorAll('[data-dari-delivery]')].at(-1);
        return one&&one.dataset.dariDelivery!==id&&one.querySelector('tbody tr');
      },old);
      item.tableMs=await frames()-start;
      if(long){
        const key=await card.getAttribute('data-dari-delivery');
        assert.ok(key&&!delivered.has(key));
        delivered.add(key);
        firstId??=key;
      }
      const rows=card.locator('tbody tr');
      const values=await rows.evaluateAll(all=>all.map(tr=>[...tr.cells].map(c=>c.innerText)));
      if(q.target){
        phase='detail approval';
        if(timeline)await page.waitForFunction(()=>window.deliveryMarks.detailDom!==undefined);
        await ok.waitFor();
        assert.ok((await page.locator('body').innerText()).includes(JSON.stringify([q.target,'2026-12-14'])));
        await ok.click();
      }
      phase='summary';
      const note=card.locator('[data-verified-summary]');
      await note.waitFor();
      item.completedMs=await frames()-start;
      item.fallback=(await card.innerText()).includes('已采用核验摘要');
      phase='check rows';
      const group=q.target?2:3;
      checkTable(q.domain,values.map(row=>{
        const [hits,total,unknown,misses,pct]=row.slice(1+group);
        assert.equal(+misses,+total-hits-unknown);
        return [...row.slice(1,1+group),+hits,+total,+unknown,parseFloat(pct)];
      }));
      const text=await note.innerText();
      assert.match(text,/未知计入分母，不计入分子/);
      for(const value of q.target?['1/3','0/2']:['1/4','1/1','0/1'])assert.ok(text.includes(value));
      const drill=card.getByText('查看明细',{exact:true});
      assert.equal(await drill.count(),q.target?1:0);
      if(q.target){
        phase='drill';
        const opening=await clock();
        await drill.click();
        const back=card.getByText('返回统计');
        await back.waitFor();
        if(timeline)item.openMs=await frames()-opening;
        const data=await rows.evaluateAll(all=>all.map(tr=>[...tr.cells].map(c=>c.innerText)));
        assert.ok(data.every(r=>r[0]===q.target&&r[1]==='2026-12-14'));
        assert.deepEqual(Object.fromEntries(data.map(r=>[r[2],r.at(-1)==='未知'?null:Number(r.at(-1))])),
          fixture(q.target==='A'?'original':'migration').members);
        const returning=await clock();
        await back.click();
        if(timeline){
          await drill.waitFor();
          item.returnMs=await frames()-returning;
        }
      }
    }
    phase='scope';
    if(timeline){
      item.browser=await page.evaluate(()=>{window.stopTiming();return window.deliveryMarks});
      const m=item.browser;
      assert.equal(m.approvals??0,q.expected==='ask'?0:q.target?2:1);
      if(q.expected==='answer'){
        assert.ok(m.approvalDom<=m.click&&m.click<=m.tableDom&&m.tableDom<=m.tableFrame);
        if(q.target)assert.ok(m.detailDom<=m.detailClick);
      }
    }
    if(fast){
      const samples=trace().slice(before).filter(r=>r.sample);
      assert.equal(samples.length,1);
      const sample=samples[0].sample;
      assert.equal(sample.outcome,q.expected==='ask'?'question':'final');
      assert.equal(sample.calls,1);
      assert.equal(Object.hasOwn(sample.stages,'drillTool'),!!q.target);
      assert.ok(sample.elapsedMs>=0);
    }
    const actions=trace().slice(before).filter(r=>r.action).map(r=>r.action);
    assert.deepEqual(actions,fast?['answer']:q.target?['answer','drill','final']:q.expected==='ask'?['answer']:['answer','final']);
    if(paid)assert.equal(trace().slice(before).filter(r=>r.usage).length,actions.length);
    if(long)item.memory=await memory((stats.length+1)%25===0);
    item.ok=true;
  }catch(e){
    item.error=phase+' '+e.name;
    console.error(q.id,phase,e.message.split('\n')[0].slice(0,100).replace(/token=\S+/g,'[redacted]'));
    process.exitCode=1;
  }finally{
    if(timeline&&!item.ok)item.browser=await page.evaluate(()=>window.deliveryMarks).catch(()=>null);
    item.tokens=usage(trace().slice(before),'totalTokens');
    stats.push(item);
    writeFileSync(output,JSON.stringify(summary(),null,2)+'\n');
    console.log(JSON.stringify(item));
  }
  return item.ok||['check rows','scope'].includes(phase);
}
try{
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const heading=page.getByText('虚机运维验收',{exact:true}).first();
  await heading.waitFor();
  const modal=page.getByRole('dialog').filter({hasText:'预览版说明'});
  if(await modal.isVisible())await modal.getByText('继续').click();
  await page.keyboard.press('Escape');
  await heading.click();
  await page.getByText('虚机运维 · 合成快照').waitFor();
  assert.equal(trace().length,1);
  if(long)initial=await memory(true);
  for(const q of webCases)if(!await run(q))break;
  assert.equal(stats.length,webCases.length);
  if(long){
    assert.equal(delivered.size,80);
    const prior=trace().length;
    const card=cards.first();
    const start=await clock();
    await card.scrollIntoViewIfNeeded();
    assert.equal(await card.getAttribute('data-dari-delivery'),firstId);
    const drill=card.getByText('查看明细',{exact:true});
    await drill.waitFor();
    const rows=card.locator('tbody tr');
    const values=await rows.evaluateAll(all=>all.map(tr=>[...tr.cells].map(c=>c.innerText)));
    checkTable('vm',values.map(row=>[...row.slice(1,3),...row.slice(3,6).map(Number),parseFloat(row[7])]));
    await drill.click();
    const back=card.getByText('返回统计',{exact:true});
    await back.waitFor();
    const data=await rows.evaluateAll(all=>all.map(tr=>[...tr.cells].map(c=>c.innerText)));
    assert.deepEqual(Object.fromEntries(data.map(r=>[r[2],r.at(-1)==='未知'?null:Number(r.at(-1))])),fixture('original').members);
    await back.click();await drill.waitFor();
    assert.equal(trace().length,prior);
    revisit={ok:true,ms:await frames()-start};
    writeFileSync(output,JSON.stringify(summary(),null,2)+'\n');
  }
  assert.deepEqual(errors,[]);
  console.log(summary().result);
}finally{await browser.close()}
