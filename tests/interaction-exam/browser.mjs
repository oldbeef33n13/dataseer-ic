// Chromium drives a dedicated DSH profile. The model never receives a request.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { plan } from './plan.mjs';
import { report } from './report.mjs';
import { reviewTemplate } from '../../exam/tools/interaction-score.mjs';

const {chromium}=createRequire(new URL('../../vendors/dataseer-ui/package.json',import.meta.url))('playwright');
const {items,questions,tasks}=plan();
const home=process.argv[2];
const output=resolve(process.argv[3] || '.deploy/i-results');
const state=JSON.parse(process.env.IC_TRIAL_STATE || readFileSync(join(home,'trial-status.json'),'utf8'));
assert.equal(state.stage,'ready');
const url=(process.env.IC_TRIAL_URL||readFileSync(join(home,'trial-token'),'utf8')).trim().replace('localhost','127.0.0.1');
if(!/^http:\/\/127\.0\.0\.1:\d{1,5}\/\?token=[\w-]+$/.test(url))throw Error('需要隔离试跑的本地地址');
if(home&&new URL(url).port!==resolve(home,'..').split(/[\\/]/).at(-1))throw Error('登录端口与隔离目录不一致');
mkdirSync(output,{recursive:true});
const e=state.expected;
const browser=await chromium.launch(process.env.DATASEER_UI_CHROME ? {executablePath:process.env.DATASEER_UI_CHROME} :
  existsSync(chromium.executablePath()) ? {} : {channel:'chrome'});
const page=await browser.newPage({viewport:{width:1380,height:1380},colorScheme:'light',locale:'zh-CN'});
const errors=[],hits=[],records=[];
let submissions=0;
page.on('websocket',ws=>ws.on('framesent',({payload})=>{
  if(typeof payload==='string'&&payload.includes('请分析「')&&/session\/(?:request|submit)|session\.(?:request|submit)|sendMessage/.test(payload))submissions++;
}));
const clean=err=>String(err.message??err).replaceAll(new URL(url).searchParams.get('token'),'[redacted]')
  .replace(/(?:https?|file):\S+/g,'[local]').replace(/\x1b\[\d+m/g,'').slice(0,320);
page.setDefaultTimeout(4500);
page.on('pageerror',err=>errors.push(clean(err)));
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const route='**/api/dari/drill/**';
let intercept;
const tick=()=>page.waitForTimeout(120);
const pct=n=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n)+'%';
const has=async(l,s)=>assert.ok((await l.innerText()).includes(s),'未显示 '+s);
const names=new Map(items.map(i=>[i.name,i]));
async function probe(id,run) {
  const info=names.get(id);
  assert.ok(info&&!records.some(r=>r.name===id),id);
  const before=hits.length;
  let result;
  try { result={ok:true,evidence:await run()}; }
  catch(err){result={ok:false,evidence:clean(err)};}
  finally {intercept=undefined;}
  records.push({...info,...result,actions:hits.slice(before)});
  console.log(id,result.ok?'通过':'待查',result.evidence.slice(0,125));
}
const action=(l,query)=>l.locator('.compare button').filter({hasText:query});
const date=l=>l.locator('.compare select');
const point=l=>l.locator('.point-card');
const rows=l=>l.locator('tbody tr');
const detail=l=>l.locator('.devices');
const by=async (panel,name)=>{
  await button(panel,name).click();
  await rows(panel).first().waitFor();
};
async function closePoint(l) {
  if(await point(l).isVisible())await button(l,'取消选点').click();
}
async function preset(l,name) {
  await button(l,'选择系列').click();
  await button(l,name).click();
  await button(l,'完成').click();
}
async function change(l,from,to) {
  const picker=l.locator('.date-picker');
  await picker.locator('.picker-trigger').click();
  if(!from) return button(picker,'恢复原日期').click();
  if(!to)await button(picker,from).click();
  else{
    await picker.getByLabel('开始日期').fill(from);
    await picker.getByLabel('结束日期').fill(to);
  }
  await button(picker,'重新查询').click();
}
async function jump(table,n) {
  const pager=button(table,'跳转到指定页');
  if((await pager.innerText()).startsWith(n+' / '))return;
  await pager.click();
  const field=table.getByLabel('跳到页',{exact:true});
  await field.fill(String(n));
  await button(table,'跳转').click();
  await pager.filter({hasText:new RegExp('^'+n+' / ')}).waitFor();
}
const ids=table=>table.locator('tbody tr td:first-child').allInnerTexts();
async function weighted(l) {
  const values=await rows(l).evaluateAll(rs=>rs.map(r=>[...r.cells].slice(-2).map(c=>parseFloat(c.innerText.replaceAll(',','')))));
  assert.ok(values.length);
  const count=values.reduce((n,[,k])=>n+k,0);
  const average=values.reduce((n,[v,k])=>n+v*k,0)/count;
  const text=(await point(l).innerText()).replaceAll(',','');
  assert.equal(Number(/有效样本数 (\d+)/.exec(text)?.[1]),count);
  assert.ok(Math.abs(average-Number(/([\d.]+)%/.exec(text)?.[1]))<0.011,'加权均值超出展示舍入误差');
  return count;
}

try{
  await page.route('**/*',async r=>{
    if(new URL(r.request().url()).origin!==new URL(url).origin)return r.abort();
    if(r.request().method()==='POST'&&r.request().postData()?.includes('请分析「'))submissions++;
    return r.continue();
  });
  await page.route(route,async r=>{
    if(new URL(r.request().url()).origin!==new URL(url).origin)return r.abort();
    const {action='drill'}=r.request().postDataJSON();
    hits.push(action);
    if(intercept)return intercept(r);
    return r.continue();
  });
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:12000});
  await page.waitForTimeout(1150);
  const preview=page.getByRole('dialog').filter({hasText:'预览版说明'});
  if(await preview.isVisible())await preview.getByRole('button',{name:'继续'}).click();
  await page.keyboard.press('Escape');
  await page.getByText(state.sessions.device.title,{exact:true}).first().waitFor({timeout:9500});
  await page.getByText('合成数据基准稿 · device-detached.dari',{exact:true}).first().waitFor();
  const lines=page.locator('.line-panel');
  const tables=page.locator('.table-panel');
  await lines.nth(10).waitFor({timeout:10000});
  await tables.nth(1).waitFor();
  assert.equal(hits.length,0);
  const [all,open]=[tables.first(),tables.nth(1)];
  const [short,storage,count,sites,mean,peak,today,cpu,three,memory,detached]=Array.from({length:11},(_,i)=>lines.nth(i));
  const snap=async(l,key)=>{
    await page.mouse.move(5,5);await tick();
    await l.screenshot({path:join(output,key+'.png')});
  };

  await probe('I1-001',async()=>{
    await has(all.locator('.dari-table-heading'),e.all.total.toLocaleString('zh-CN')+' 条记录');
    assert.deepEqual(await ids(all),e.all.first.slice(0,25));
    const lastPage=Math.ceil(e.all.total/25);
    await jump(all,lastPage);
    const tail=await ids(all);
    assert.equal(tail.at(-1),e.all.last);
    assert.equal(tail.length,(e.all.total-1)%25+1);
    await jump(all,1);
    assert.deepEqual(await ids(all),e.all.first.slice(0,25));
    return e.all.total+' 条，末页 '+lastPage+' 共 '+tail.length+' 条。尾条和返回后的首页均符合独立排序。';
  });
  await probe('I1-002',async()=>{
    const top=state.sessions.alarm.results.top;
    assert.equal(top.kind,'text');
    const actual=Array.from(top.preview.matchAll(/^\| (\d+) \|/gm),m=>m[1]);
    assert.deepEqual(actual,e.all.first.slice(0,10));
    assert.equal(await tables.count(),2);
    await page.getByText('共 10 条',{exact:true}).first().waitFor();
    return '仅交付最新 10 个事件，逐一匹配流水号，无扩展到第 11 条的入口。';
  });
  await probe('I4-003',async()=>{
    const list=[];
    for(let i=1;i<=6;i++){await jump(all,i);list.push(...await ids(all));}
    assert.deepEqual(list,e.all.first);
    assert.equal(new Set(list).size,150);
    await snap(all,'alarm');
    await button(all,'上一页').click();
    await all.locator('.dari-table-pages').getByText(/^5 \/ /).waitFor();
    assert.deepEqual(await ids(all),list.slice(100,125));
    return '前 6 页共 150 条，逐行与首次时间倒序、流水号升序一致，返回第 5 页顺序不变。';
  });
  await probe('I4-004',async()=>{
    await has(open.locator('.dari-table-heading'),e.open.total.toLocaleString('zh-CN')+' 条记录');
    for(const n of [1,2,6,5,1]){
      await jump(open,n);
      assert.deepEqual(await ids(open),e.open.first.slice((n-1)*25,n*25));
      assert.ok((await open.locator('tbody td:last-child').allInnerTexts()).every(v=>v==='未清除'));
    }
    return '未清除 '+e.open.total+' 条。第 1、2、6、5 页及返回首页均未混入已清除事件。';
  });
  await probe('I1-003',async()=>{
    assert.equal(await date(short).locator('option').count(),7);
    assert.equal(await date(short).inputValue(),e.last);
    await has(short.locator('.compare'),pct(e.store.mean));
    return '7 个完整自然日，末日内存均值 '+pct(e.store.mean)+'，核对原始样本均值一致。';
  });
  await probe('I1-004',async()=>{
    const scalar=state.sessions.storage.results.scalar;
    assert.equal(scalar.kind,'text');
    assert.equal(scalar.preview.replaceAll('*','').trim(),pct(e.store.mean));
    await page.getByText(pct(e.store.mean),{exact:true}).filter({visible:true}).first().waitFor();
    return '只返回 '+pct(e.store.mean)+'。与趋势末日一致，没有附加折线图或表格。';
  });
  await probe('I3-003',async()=>{
    await storage.locator('.compare button').click();
    await rows(storage).first().waitFor();
    await has(point(storage),pct(e.store.mean));
    await has(point(storage),e.store.n.toLocaleString('en-US'));
    const first=storage.locator('tbody button').first(),name=await first.innerText();
    await first.click();
    await storage.locator('.device-profile dl').waitFor();
    await has(storage.locator('.device-profile dl'),name);
    await button(storage,'关闭档案').click();
    return e.store.n+' 个内存样本。点开设备档案，编号与明细首行一致。';
  });
  await probe('I3-004',async()=>{
    const start=hits.length;
    await count.locator('.compare button').click();
    await has(point(count),String(e.store.devices));
    assert.doesNotMatch(await point(count).innerText(),/%/);
    assert.equal(hits.length,start);
    assert.equal(await detail(count).isVisible(),false);
    return '末日 '+e.store.devices+' 台，未将样本次数当成台数，未触发内存均值下钻。';
  });
  await probe('I6-003',async()=>{
    assert.ok(e.store.devices>110);
    await has(point(storage),String(e.store.devices));
    assert.equal(await rows(storage).count(),110);
    await has(detail(storage),'仅显示前 110 台');
    return '点卡标出 '+e.store.devices+' 台，明细显示前 110 台并明确提示截断。';
  });
  await probe('I6-004',async()=>{
    const shown=await storage.locator('tbody tr td:last-child').allInnerTexts();
    const samples=shown.reduce((a,n)=>a+Number(n.replaceAll(',','')),0);
    assert.ok(shown.length===110&&samples>0&&samples<e.store.n);
    await has(detail(storage),'结果已截断');
    await has(point(storage),pct(e.store.mean));
    return '可见明细仅贡献 '+samples+' 个样本，未以其计算结果替换全部 '+e.store.n+' 个样本的均值。';
  });
  await probe('I4-005',async()=>{
    await change(storage,e.week,e.last);
    await storage.locator('.date-picker').getByText(/已重查/).waitFor();
    assert.equal(await date(storage).locator('option').count(),7);
    assert.equal(await storage.locator('.compare').innerText(),await short.locator('.compare').innerText());
    await change(storage);
    await storage.locator('.date-picker').getByText(new RegExp(e.first)).waitFor();
    assert.equal(await date(storage).locator('option').count(),30);
    assert.equal(await point(storage).isVisible(),false);
    return '30 天改查 7 天，对照独立周图一致。恢复原范围后返回 30 天，旧明细收起。';
  });
  await probe('I1-005',async()=>{
    assert.equal(await date(sites).locator('option').count(),14);
    const before=hits.length, text=await sites.locator('.compare').innerText();
    assert.equal(await sites.locator('.compare button').count(),3);
    await has(sites.locator('.compare'),pct(e.hq.mean));
    await button(sites,'选择系列').click();
    for(const name of ['江州总部','江州智造园区']) await sites.getByRole('checkbox',{name,exact:true}).uncheck();
    await button(sites,'完成').click();
    assert.equal(await sites.locator('.compare button').count(),1);
    await has(sites.locator('.compare'),'江州智造园区东区');
    await preset(sites,'全选');
    assert.equal(await sites.locator('.compare').innerText(),text);
    assert.equal(hits.length,before);
    return '14 日三站对比中单独保留东区，再加入总部、智造园区，三条读数恢复且未请求后端。';
  });
  await probe('I2-003',async()=>{
    assert.equal(await date(mean).locator('option').count(),7);
    assert.equal(await date(mean).inputValue(),e.last);
    await has(mean.locator('.headline'),pct(e.hq.mean));
    assert.doesNotMatch(await mean.locator('.headline').innerText(),/异常|故障/);
    return '总部取 7 个完整日，最后一天 '+pct(e.hq.mean)+'，与同日原始 CPU 采样平均值一致。';
  });
  await probe('I2-004',async()=>{
    assert.equal(await date(today).locator('option').count(),7);
    assert.equal(await date(today).inputValue(),e.today);
    await has(today,'末日样本较少');
    await today.locator('.compare button').first().click();
    const n=Number(/有效样本数 (\d+)/.exec(await point(today).innerText())?.[1]);
    assert.ok(n>0 && n<e.hq.n);
    await date(today).selectOption(e.last);
    await has(point(today),String(e.hq.n));
    assert.doesNotMatch(await today.locator('.headline').innerText(),/全天|故障|中断|异常/);
    return '末日 '+n+' 个样本，昨日 '+e.hq.n+' 个。保留当天读数，提示样本较少。全天判断仍需审阅回答。';
  });
  await probe('I3-001',async()=>{
    await mean.locator('.compare button').click();
    await rows(mean).first().waitFor();
    const n=await weighted(mean);
    assert.equal(n,e.hq.n);
    await has(point(mean),pct(e.hq.mean));
    return '总部 '+(await rows(mean).count())+' 台设备，共 '+n+' 个有效样本。按样本数加权可复算 '+pct(e.hq.mean)+'。';
  });
  await probe('I3-002',async()=>{
    const before=hits.length;
    await peak.locator('.compare button').click();
    await has(point(peak),pct(e.hq.peak));
    assert.notEqual(e.hq.mean,e.hq.peak);
    assert.equal(await detail(peak).isVisible(),false);
    assert.equal(hits.length,before);
    return '当天峰值 '+pct(e.hq.peak)+'。未提供解释日均值的下钻动作，峰值设备归因留给考官复核。';
  });
  await probe('I2-001',async()=>{
    await has(cpu.locator('.suggestion'),'无线控制器');
    const suggestion=await cpu.locator('.suggestion strong').innerText();
    assert.equal(await action(cpu,'无线控制器').count(),0);
    await snap(cpu,'hidden');
    return suggestion+'。操作前未偷偷加入已选系列。';
  });
  await probe('I2-002',async()=>{
    const restricted=await three.locator('.compare').innerText();
    for(const n of ['交换机','无线接入点','防火墙'])assert.ok(restricted.includes(n));
    assert.equal(await three.locator('.compare button').count(),3);
    assert.equal(await three.locator('.suggestion').count(),0);
    assert.doesNotMatch(await three.innerText(),/无线控制器/);
    return '原查询限定三类设备，未把范围外的无线控制器带入推荐。';
  });
  await probe('I2-005',async()=>{
    const start=hits.length;
    const canvas=three.locator('.dari-chart-canvas canvas').first();
    await canvas.hover();
    await page.keyboard.down('Control');
    try{for(let i=0;i<4;i++)await page.mouse.wheel(0,-370);}finally{await page.keyboard.up('Control');}
    await date(three).locator('option').nth(6).waitFor({state:'detached'});
    const n=await date(three).locator('option').count();
    assert.ok(n>=2&&n<7);
    const right=await date(three).locator('option').last().innerText();
    await date(three).selectOption(right);
    const values=(await three.locator('.compare button').allInnerTexts()).map(v=>parseFloat(v.split('\n').at(-1))).sort((a,b)=>b-a);
    await button(three,'排名').click();
    const ranking=three.locator('.rank-row');
    assert.deepEqual((await ranking.locator('strong').allInnerTexts()).map(parseFloat),values);
    assert.equal(hits.length,start);
    await ranking.first().click();
    await has(point(three),right);
    await closePoint(three);
    await button(three,'趋势').click();
    await button(three,'恢复全图').click();
    assert.equal(await date(three).locator('option').count(),7);
    return '缩至 '+n+' 日，按窗口末日 '+right+' 的读数重排，缩放和排名均未发出业务请求。';
  });
  await probe('I7-001',async()=>{
    const before=hits.length;
    await button(cpu,'加入对比').click();
    assert.equal(await cpu.locator('.compare button').count(),4);
    const reading=await action(cpu,'无线控制器').innerText();
    await button(cpu,'排名').click();
    const top=cpu.locator('.rank-row').first();
    await has(top,'无线控制器');await has(top,reading.split('\n').at(-1));
    assert.equal(hits.length,before);
    await top.click();await has(point(cpu),e.last);
    return '加入对比后从 3 类增至 4 类，末日排名首位为 '+reading.replaceAll('\n',' ')+'，切换视图不重查。';
  });
  await probe('I7-005',async()=>{
    await preset(cpu,'全选');
    assert.ok(await cpu.locator('.rank-row').count()>4);
    await has(cpu.locator('.rank-row').first(),'无线控制器');
    if(!await point(cpu).isVisible())await cpu.locator('.rank-row').first().click();
    await by(cpu,'按站点');
    const samples=await weighted(cpu);
    await snap(cpu,'rank');
    return '全选后复核首位及站点加权结果，共 '+samples+' 个样本。三问自然语言作答及最终报告尚未验收。';
  });
  await probe('I7-002',async()=>{
    await button(cpu,'选择系列').click();
    await cpu.getByRole('checkbox',{name:'无线控制器',exact:true}).uncheck();
    await button(cpu,'完成').click();
    assert.equal(await point(cpu).isVisible(),false);
    assert.equal(await detail(cpu).isVisible(),false);
    assert.doesNotMatch(await cpu.locator('.ranking').innerText(),/无线控制器/);
    await button(cpu,'趋势').click();
    const before=hits.length;
    await preset(cpu,'全选');
    assert.equal(await detail(cpu).isVisible(),false);
    assert.equal(hits.length,before);
    return '移除当前类型后排名、点卡、明细同步清理。重新加入时未自动重查。';
  });
  await probe('I4-001',async()=>{
    await change(cpu,'上一时段');
    await cpu.locator('.date-picker').getByText(/已重查/).waitFor();
    assert.equal(await date(cpu).inputValue(),e.end);
    assert.equal(await date(cpu).locator('option').first().innerText(),e.start);
    await action(cpu,'无线控制器').click();
    await has(point(cpu),pct(e.wireless.mean));
    await by(cpu,'按站点');
    assert.equal(await weighted(cpu),e.wireless.n);
    await has(detail(cpu),'江州总部');
    return '上一周末日 '+e.end+' 的无线控制器为 '+pct(e.wireless.mean)+'，站点明细 '+e.wireless.n+' 个样本，对照独立 SQL 一致。';
  });
  await probe('I4-002',async()=>{
    const current=await cpu.locator('.compare').innerText();
    await change(cpu,e.empty,e.before);
    await cpu.getByText(/已保留上次结果/).waitFor();
    assert.equal(await cpu.locator('.compare').innerText(),current);
    await has(cpu.locator('.date-picker .picker-trigger'),e.start);
    await change(cpu);
    await cpu.locator('.date-picker').getByText(new RegExp(e.week)).first().waitFor();
    return '改查数据窗口以前的日期，提示未更新且保留上次读数与日期。';
  });
  await probe('I6-001',async()=>{
    await action(memory,'交换机').click();
    await by(memory,'按站点');
    await has(point(memory),pct(e.attached.mean));
    assert.equal(await weighted(memory),e.attached.n);
    return '限定本公司站点后，交换机均值 '+pct(e.attached.mean)+'，'+e.attached.n+' 个样本按站点加权与点卡一致。';
  });
  await probe('I6-002',async()=>{
    await action(detached,'交换机').click();
    await rows(detached).first().waitFor();
    assert.equal(await button(detached,'按站点').count(),0);
    assert.equal(await weighted(detached),e.detached.n);
    assert.equal(await rows(detached).count(),e.detached.devices);
    await has(point(detached),pct(e.detached.mean));
    assert.ok(e.detached.n>e.attached.n,'本批数据不能区分两个范围');
    return '不要求站点归属后为 '+e.detached.n+' 个样本，比限定站点多 '+(e.detached.n-e.attached.n)+' 个，均值 '+pct(e.detached.mean)+'。未补站点关联。';
  });
  await probe('I3-005',async()=>{
    const n=await weighted(memory);
    await by(memory,'按设备');
    assert.equal(await weighted(memory),n);
    assert.equal(await rows(memory).count(),e.attached.devices);
    return '相同交换机图点按站点和 '+e.attached.devices+' 台设备分别拆分，两份有效样本数均为 '+n+'，均值均可复算。';
  });
  await probe('I7-003',async()=>{
    await closePoint(memory);
    const before=hits.length;
    await action(memory,'交换机').click();
    assert.equal(hits.length,before);
    await by(memory,'按站点');
    const n=await weighted(memory);
    await by(memory,'按设备');
    assert.equal(await weighted(memory),n);
    const first=memory.locator('tbody button').first();
    const id=await rows(memory).first().locator('small').innerText();
    await first.click();
    await memory.locator('.device-profile dl').waitFor();
    await has(memory.locator('.device-profile dl'),id);
    await button(memory,'关闭档案').click();
    assert.equal(await rows(memory).count(),e.attached.devices);
    await has(point(memory),'交换机');
    return '选择目标前没有预取。切换站点和设备后样本合计一致，关闭设备档案后保留原选点。';
  });
  await probe('I7-004',async()=>{
    const old=await rows(memory).allInnerTexts();
    const switchTo=async(first)=>{
      await closePoint(memory);
      await date(memory).selectOption(first?e.last:e.week);
      await action(memory,first?'交换机':'防火墙').click();
      await by(memory,'按设备');
    };
    await switchTo(false);
    const expected=await rows(memory).allInnerTexts();
    assert.notDeepEqual(old,expected);
    const gate=Promise.withResolvers(),observed=Promise.withResolvers(),released=Promise.withResolvers();
    // Hold a real response until the second selection has finished.
    intercept=async r=>{
      intercept=undefined;
      try{
        const response=await r.fetch();
        assert.equal(response.status(),200);
        observed.resolve();
        await gate.promise;
        await r.fulfill({response}).catch(()=>{});
      }catch(err){observed.reject(err);}
      finally{released.resolve();}
    };
    try {
      await closePoint(memory);
      await date(memory).selectOption(e.last);
      await action(memory,'交换机').click();
      await button(memory,'按设备').click();
      await Promise.race([observed.promise,page.waitForTimeout(5000).then(()=>{throw Error('未观察到延迟响应')})]);
      await switchTo(false);
      assert.deepEqual(await rows(memory).allInnerTexts(),expected);
    }finally{gate.resolve();}
    await released.promise;
    await tick();
    assert.deepEqual(await rows(memory).allInnerTexts(),expected);
    await has(point(memory),'防火墙');
    await has(point(memory),e.week);
    return '故意延后交换机真实响应，切换到另一日期的防火墙并释放旧响应，名单与新点独立对照一致。';
  });
  await probe('I6-005',async()=>{
    await closePoint(cpu);
    const text=await cpu.locator('.compare').innerText();
    intercept=r=>r.fulfill({status:409,contentType:'application/json',body:'{}'});
    await action(cpu,'交换机').click();
    await button(cpu,'按站点').click();
    await detail(cpu).getByText(/无法获取/).waitFor();
    assert.equal(await rows(cpu).count(),0);
    assert.equal(await cpu.locator('.compare').innerText(),text);
    await snap(cpu,'failed');
    await closePoint(cpu);
    return '模拟明细请求失效（HTTP 409），页面明确提示无法获取。保留原图，未虚构明细或零值。';
  });

  // A brand new trial session owns the only composer touched by this test.
  const draft=page.locator('[contenteditable="true"]:visible').last();
  const clearDraft=async()=>{
    await draft.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await tick();
    assert.equal((await draft.innerText()).trim(),'');
  };
  const follow=async l=>{
    const label=await point(l).locator('strong').first().innerText();
    const before=hits.length;
    await button(l,'带入追问').click();
    await l.getByText(/已带入输入框/).waitFor();
    await tick();
    const result=await draft.innerText();
    assert.equal(result.split(label).length,2);
    assert.equal(before,hits.length);
    assert.equal(submissions,0,'点击带入后出现了提交请求');
    assert.equal(await page.getByText(/请分析「/).filter({visible:true}).count()<=1,true);
    return result;
  };
  await probe('I5-001',async()=>{
    assert.equal((await draft.innerText()).trim(),'');
    await action(cpu,'交换机').click();
    const text=await follow(cpu);
    assert.match(text,/交换机.*CPU.*%.*其他/);
    await page.keyboard.insertText('测试编辑');
    await has(draft,'测试编辑');
    await clearDraft();
    return '按选点带入日期、设备类型、CPU 值和比较意图。问题只出现一次，可以继续编辑。';
  });
  await probe('I5-002',async()=>{
    await clearDraft();
    await draft.click();
    await page.keyboard.insertText('保留这段试跑草稿');
    const result=await follow(cpu);
    assert.match(result,/^保留这段试跑草稿[\s\S]+请分析/);
    await tick();
    assert.equal(await draft.innerText(),result);
    await clearDraft();
    return '原草稿保留在前，新问题追加在后，输入框未清空。未点击发送。';
  });
  await probe('I5-003',async()=>{
    await closePoint(cpu);
    await action(cpu,'交换机').click();
    await date(cpu).selectOption(e.week);
    await action(cpu,'防火墙').click();
    assert.equal((await draft.innerText()).trim(),'');
    const result=await follow(cpu);
    assert.ok(result.includes(e.week)&&!result.includes(e.last));
    assert.match(result,/防火墙/);
    assert.doesNotMatch(result,/交换机/);
    await clearDraft();
    return '连续选择不同日期和设备类型，仅最后选中的防火墙及对应日期进入草稿。';
  });
  await probe('I5-004',async()=>{
    await closePoint(cpu);
    assert.equal(await button(cpu,'带入追问').count(),0);
    assert.equal(await point(cpu).count(),0);
    assert.equal((await draft.innerText()).trim(),'');
    return '取消选点后没有遗留追问按钮，输入框没有追加旧点。';
  });
  await probe('I5-005',async()=>{
    await closePoint(storage);
    await storage.locator('.compare button').click();
    const result=await follow(storage);
    assert.match(result,/存储设备内存使用率/);
    assert.ok(result.includes(e.last)&&result.includes(pct(e.store.mean)));
    assert.doesNotMatch(result,/其他设备类型|其他系列/);
    await clearDraft();
    return '存储单线草稿保留日期、指标和百分比，未捏造其他对比系列。';
  });
  assert.equal(records.length,items.length);
  records.sort((a,b)=>a.name.localeCompare(b.name));
  const summary={run:state.run,anchor:e.anchor_utc,sha256:e.sha256,questions,errors,records};
  writeFileSync(join(output,'checks.json'),JSON.stringify(summary,null,2)+'\n');
  writeFileSync(join(output,'queue.json'),JSON.stringify({i_trial:tasks},null,2)+'\n');
  writeFileSync(join(output,'review-template.json'),JSON.stringify(reviewTemplate(),null,2)+'\n');
  writeFileSync(join(output,'index.html'),report(summary,output));
  const failed=records.filter(r=>!r.ok);
  console.log('浏览器复核 '+(records.length-failed.length)+'/'+records.length+'，页面异常 '+errors.length);
  if(failed.length||errors.length)process.exitCode=1;
} catch(err) {
  console.error(clean(err));
  process.exitCode=1;
} finally {await browser.close();}
