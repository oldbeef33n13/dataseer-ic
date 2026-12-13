// Only loaded by the isolated trial command. Populate new, idle DSH sessions
// with real dari_submit deliveries. Never enqueue a user request to a model.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtures } from './fixtures.mjs';

export const inject=['sessionController','agents','tools','workspaceRegistry'];

export function apply(ctx) {
  const home=realpathSync(process.env.DSH_HOME);
  assert.equal(home,process.env.IC_TRIAL_HOME);
  const trial=mkdtempSync(join(home,'i-trial-'));
  const state=join(home,'trial-status.json');
  const run=trial.slice(-6);
  function status(stage,info={}) {
    writeFileSync(state+'.tmp',JSON.stringify({stage,run,...info}),'utf8');
    renameSync(state+'.tmp',state);
  }
  const controller=new AbortController();
  const {signal}=controller;
  async function load() {
    const dataFile=join(home,'db.sqlite'),model=join(home,'ic-model.wasm');
    const {groups,expected}=fixtures(dataFile);
    writeFileSync(join(trial,'dari.json'),JSON.stringify({version:1,domain:'ic',dataFile,model}),{flag:'wx'});
    const workspace=await ctx.workspaceRegistry.create(trial,'IC 交互试跑 '+run);
    const sessions={};
    const {sessionId}=await ctx.sessionController.create({workspaceId:workspace.id,agentPreset:'dari'});
    const agent=ctx.agents.get(sessionId);
    assert.equal(agent.session.header.cwd,trial);
    const title='IC 交互复核 · '+run;
    await ctx.sessionController.rename({sessionId,title});
    const submit=ctx.tools.executable('dari_submit',agent);
    const append=m=>agent.session.append('user/message',m,{surfaceOp:'append'});
    for(const [group,cases] of Object.entries(groups)) {
      signal.throwIfAborted();
      const results={};
      for(const [key,source] of Object.entries(cases)) {
        signal.throwIfAborted();
        assert.equal(agent.status,'idle');
        assert.equal(agent.inbox.nextStep.length,0);
        const name=group+'-'+key+'.dari';
        status('loading',{name});
        writeFileSync(join(trial,name),source,{flag:'wx'});
        append({role:'user',id:randomUUID(),source:{kind:'user'},content:[{type:'text',text:'合成数据基准稿 · '+name}]});
        await submit.execute({src_path:name},{agent,signal,callId:randomUUID()});
        const answer=agent.inbox.nextStep.find(m=>m.source?.label==='dari'&&m.source.kind==='push-to-user');
        assert.ok(answer);
        assert.equal(agent.inbox.remove(answer.id),true);
        append(answer);
        const {interaction,href}=answer.source;
        const body=readFileSync(fileURLToPath(href),'utf8');
        const json=interaction ? JSON.parse(readFileSync(fileURLToPath(interaction.href),'utf8')) : {};
        results[key]={kind:json.chart?'line':json.table?'table':'text',rows:json.chart?.rows.length,
          actions:(json.chart?.drills??(json.chart?.drill?[json.chart.drill]:[])).map(item=>item.target??'device'),
          ...(!interaction?{preview:body}:{})};
      }
      sessions[group]={title,results};
    }
    status('ready',{sessions,expected});
  }
  ctx.effect(()=>{
    const stop=ctx.get('appReady').onReady(()=>{void load().catch(e=>{
      status('failed',{error:String(e.message).replace(/token=\S+/g,'[redacted]').slice(0,180)});
    });});
    return ()=>{controller.abort();stop();};
  });
}
