import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

// Mount the actual table with a delivery from the isolated plugin. Every click
// goes to its session route, with the normal opaque action ID.
export async function verifyClicks(payload,click,metric='online'){
  const ui=resolve('vendors/dataseer-ui');
  const require=createRequire(resolve(ui,'package.json'));
  const {chromium}=require('playwright');
  const {outputFiles}=await require('esbuild').build({
    entryPoints:[resolve(ui,'apps/dsh/table.mjs')],bundle:true,write:false,
    loader:{'.css':'text'},format:'esm',
  });
  const executablePath=process.env.DATASEER_UI_CHROME;
  const browser=await chromium.launch(executablePath?{executablePath}:
    existsSync(chromium.executablePath())?{}:{channel:'chrome'});
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.exposeFunction('openGroup',click);
    await page.route('**/*',route=>route.request().url()==='https://dsh.test/'?
      route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><main></main>'}):
      route.request().url()==='https://dsh.test/table.mjs'?
      route.fulfill({contentType:'text/javascript',body:outputFiles[0].text}):route.abort());
    await page.goto('https://dsh.test/');
    await page.evaluate(async data=>{
      const {mountTable}=await import('/table.mjs');
      mountTable(document.querySelector('main'),data,()=>{},undefined,{},undefined,id=>window.openGroup(id));
    },payload);
    const button=name=>page.getByRole('button',{name,exact:true}).click();
    if(metric==='score'){
      await page.getByRole('button',{name:/排序 日期/}).click();
      await page.getByTitle(/查看分数构成 · 69\.16/).click();
      const panel=page.getByRole('dialog');
      await panel.getByText(/75%.*3\/4.*22\.5 分/).waitFor();
      await panel.getByRole('button',{name:/CPU 达标率/}).click();
      await page.getByRole('dialog').getByText('日均80% · 1 个有效采样 · 计入',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: sorted score to weighted inputs and CPU denominator.');
      return;
    }
    if(metric==='slot-pair'){
      await page.getByRole('button',{name:/排序 网络设备 ID/}).click();
      await page.getByTitle('查看插槽部件温度贡献网络插槽 · 50').click();
      const panel=page.getByRole('dialog',{name:'查看插槽部件温度贡献网络插槽 · A · 2026-12-08 · p'});
      await panel.getByText('s1 · 均值 40°C · 2 个有效采样',{exact:true}).waitFor();
      await panel.getByText('s2 · 均值 60°C · 1 个有效采样',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: sorted slot comparison with alternate identities.');
      return;
    }
    if(metric==='ports-by-device'){
      await page.getByRole('button',{name:/排序 网络设备 ID/}).click();
      await page.getByTitle(/查看接口流入带宽利用率贡献(网络)?端口 · 50%/).click();
      const panel=page.getByRole('dialog',{name:/查看接口流入带宽利用率贡献(网络)?端口 · A · 2026-12-08 · p/});
      await panel.getByText('in1 · 均值 20% · 3 个有效采样',{exact:true}).waitFor();
      await panel.getByText('in2 · 均值 80% · 1 个有效采样',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: aligned site, day and device after sorting, two contributing ports.');
      return;
    }
    if(metric==='memory'){
      await page.getByRole('button',{name:/排序 日期/}).click();
      await page.getByTitle('查看有效网络设备 · 50%').click();
      const panel=page.getByRole('dialog',{name:'查看有效网络设备 · A · 2026-12-08'});
      await panel.getByText('y · 均值 30% · 1 个有效采样 · 未低于阈值',{exact:true}).waitFor();
      await panel.getByText('x · 均值 20% · 3 个有效采样 · 低于阈值',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: strict low-memory comparison after date sorting.');
      return;
    }
    if(metric==='threshold'){
      await page.getByRole('button',{name:/排序 日期/}).click();
      await page.getByTitle('查看有效网络设备 · 25%').click();
      const panel=page.getByRole('dialog',{name:'查看有效网络设备 · A · 2026-12-08'});
      await panel.getByText('y · 均值 80% · 1 个有效采样 · 未超阈值',{exact:true}).waitFor();
      await panel.getByText('q · 均值 70% · 2 个有效采样 · 未超阈值',{exact:true}).waitFor();
      await button('关闭详情');
      await page.getByTitle('查看超阈值网络设备 · 1').click();
      await page.getByRole('dialog').getByText('p · 均值 100% · 1 个有效采样 · 超阈值',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: sorted threshold numerator and denominator.');
      return;
    }
    if(metric==='port'||metric==='temperature'){
      const [subject,unit]=metric==='port'?['网络端口','%']:['网络插槽','°C'];
      await page.getByRole('button',{name:/排序 日期/}).click();
      await page.getByTitle('查看贡献'+subject+' · 35'+(unit==='%'?'%':'')).click();
      const panel=page.getByRole('dialog',{name:'查看贡献'+subject+' · A · 2026-12-08'});
      await panel.getByText('x · 均值 20'+unit+' · 3 个有效采样',{exact:true}).waitFor();
      await panel.getByText('y · 均值 80'+unit+' · 1 个有效采样',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log('Chrome passed: date sorting and contributors with sample counts',metric);
      return;
    }
    const row=site=>page.locator('tbody tr').filter({has:page.getByText(site,{exact:true})});
    await button('排序 在线率');
    await row('A').getByTitle('查看在线率分母设备 · 85.71%').click();
    await page.getByRole('dialog',{name:'查看在线率分母设备 · A'}).getByText(/共 7 台/).waitFor();
    await button('关闭详情');
    await row('B').getByTitle('查看在线设备 · 1').click();
    await page.getByRole('dialog',{name:'查看在线设备 · B'}).getByText('2 · 计入在线',{exact:true}).waitFor();
    await button('关闭详情');
    assert.equal(await row('C').getByTitle(/查看/).count(),0);
    assert.deepEqual(errors,[]);
    console.log('Chrome passed: sorted rate and online count, duplicate site names and empty site.');
  }finally{await browser.close();}
}
