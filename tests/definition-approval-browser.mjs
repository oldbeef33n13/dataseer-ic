import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';

// Mount the shipped DSH approval client in Chromium. Substitute the remote
// transport, slot host and visual primitives, retaining PendingApproval,
// ApprovalPanel, ApprovalCard, translations, and actual button handlers.
export async function approvalBrowser(t,modules){
  const ui=resolve('vendors/dataseer-ui');
  const fromUI=createRequire(join(ui,'package.json'));
  const {chromium}=fromUI('playwright');
  const browser=await chromium.launch({executablePath:process.env.DATASEER_UI_CHROME||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const bundle=fromUI('esbuild').buildSync({
    stdin:{resolveDir:ui,contents:`
      const React=require('react');
      const {createRoot}=require('react-dom/client');
      const root=createRoot(document.getElementById('app'));
      const libraries={
        'react':React,'react-dom':require('react-dom'),'react/jsx-runtime':require('react/jsx-runtime'),
        '@deepseek-ai/dsh-client-ui-primitives':{Button:'button',StateDot:()=>null}
      };
      window.__ModuleLoader__={load({factory}){
        const plugin=factory(id=>libraries[id]);
        let Card,Panel,remote,copy;
        const t=key=>copy[key];
        plugin.apply({
          effect:fn=>fn(),inject(){},locale:{register(_,dict){copy=dict.zh}},
          sessions:{scopeOf:()=> 'test'},
          uiSession:{registerPendingInteraction:()=>pending=>{
            root.render(React.createElement(Panel,{matched:pending,t,renderFactorySlot:(_,props)=>
              React.createElement(Card,{...props,t,renderSlot:()=>null})}));
            return ()=>root.render(null);
          }},
          slots:{registerFactory:(_,component)=>Card=component,inject:(_,fn)=>fn(),register:(_,component)=>Panel=component},
          remote:{$on:(name,listener)=>{if(name==='approval/request')remote=listener}}
        });
        window.ask=request=>{window.decision=remote.call({},request,()=>Promise.resolve('unavailable'))};
      }};
    `},write:false,bundle:true,define:{'process.env.NODE_ENV':'"production"'}
  });
  await page.setContent('<html lang="zh"><body><main id="app"></main></body></html>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.addScriptTag({path:join(modules,'dsh-client-ui-approval/lib/client.js')});
  return async({reason,toolName,callId},allow)=>{
    await page.evaluate(request=>window.ask(request),{reason,toolName,callId});
    const button=page.getByRole('button',{name:allow?'允许一次':'拒绝',exact:true});
    await button.waitFor();
    assert.ok((await page.locator('#app').textContent()).includes(reason));
    await button.click();
    const choice=await page.evaluate(()=>window.decision);
    await button.waitFor({state:'detached'});
    assert.equal(choice,allow?'allowed-once':'rejected');
    return choice;
  };
}
