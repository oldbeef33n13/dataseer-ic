import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {deliveryView} from '../examples/delivery/view.mjs';
import results from '../doc/g16-online.json' with {type:'json'};

export async function verifyBrowser(frames,name){
  const {chromium}=createRequire(resolve('vendors/dataseer-ui/package.json'))('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  try{
    const page=await browser.newPage();
    const template=readFileSync('examples/delivery/template.html','utf8');
    const view=template.replace('/*VIEW*/',deliveryView.toString());
    await page.setContent(view);
    await page.evaluate(()=>{window.receive=deliveryView(document.querySelector('main'),labels)});
    for(const frame of frames){
      await page.evaluate(f=>window.receive(f),frame);
      if(frame.kind==='table'){
        assert.equal(await page.locator('main tbody tr').count(),14);
        assert.equal(await page.locator('main button,main h3').count(),0);
      }
      if(frame.kind==='detail'){
        const button=page.locator('main button');
        await button.click({timeout:2000});
        assert.equal(await page.locator('article:visible tbody tr').count(),frame.detail.members.length);
        await button.click();
        assert.equal(await page.locator('article:visible').count(),0);
      }
      if(frame.kind==='final')assert.match(await page.locator('main section').last().innerText(),/未知计入分母/);
      if(frame.kind==='question')assert.equal(await page.locator('main').innerText(),frame.question);
    }
    if(name==='original'){
      const {timings}=results.result.samples.find(r=>r.name===name&&r.version==='G16');
      const data=frames.map((f,i)=>[timings[i].ms,f]);
      const html=view.replace('/*REPLAY*/', 'replay('+JSON.stringify(data).replaceAll('<','\\u003c')+')');
      await page.goto("about:blank");
      await page.setContent(html);
      await page.locator('main section h3').last().waitFor({timeout:5000});
      writeFileSync(process.env.IC_DELIVERY_DEMO,html);
    }
  }finally{await browser.close()}
}
