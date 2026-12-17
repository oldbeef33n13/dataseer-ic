// Read-only sidecar. No prompts, response bodies, session IDs or credentials leave the process.
import {createServer} from 'node:http';
import {readFileSync,globSync,statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const read=p=>readFileSync(p,'utf8').trim();
const managed=new Set(['dari_answer','dari_plan_count','dari_plan_metrics']);
export function summarize(events){
  const start=events[0], end=events.find(x=>x.type==='turn/end');
  const steps=events.filter(x=>x.type==='assistant/message'&&x.data.usage);
  const calls=events.filter(x=>x.type==='tool/call');
  const results=new Map(events.filter(x=>x.type==='tool/result').map(x=>[x.data.message.toolCallId,x]));
  const cards=events.filter(x=>x.type==='user/message'&&x.data.source?.kind==='push-to-user'&&x.data.source.label==='dari');
  let route=calls.some(x=>x.data.name==='ask_user_question')?'请求确认':
    calls.some(x=>x.data.name==='dari_submit')?'原生提交':
    calls.some(x=>managed.has(x.data.name))?'受管未证实':'其他';
  let capability='',toolMs=0,delivered=false;
  for(const {data,time} of calls){
    const result=results.get(data.callId);
    if(!result)continue;
    toolMs+=result.time-time;
    const message=result.data.message;
    if(!(managed.has(data.name)||data.name==='dari_submit')||message.isError)continue;
    const receipt=message.content?.[0]?.text??'';
    const answer=receipt.match(/^- answer message: ([\w-]+)$/m)?.[1];
    if(!answer||!cards.some(x=>x.data.id===answer))continue;
    delivered=true;
    if(data.name==='dari_submit')continue;
    route='受管命中';
    capability=receipt.match(/^Capability ([a-zA-Z0-9_./:-]+)/m)?.[1]??data.name;
  }
  if(route==='受管未证实'||route==='原生提交'){
    const attempt=calls.findIndex(x=>managed.has(x.data.name));
    if(attempt>=0&&calls.slice(attempt+1).some(x=>['skill','dari_kg_discover','dari_check','dari_submit'].includes(x.data.name)))
      route=route==='原生提交'?'回退后提交':'已回退原生';
  }
  if(route==='其他'&&calls.some(x=>['dari_kg_discover','dari_kg_info','dari_check'].includes(x.data.name)))route='原生探索';
  const total=k=>steps.reduce((n,x)=>n+(x.data.usage[k]??0),0);
  return {at:start.time,turn:start.data.turn,route,capability,requests:steps.length,
    tokens:total('totalTokens'),cache:total('cacheReadTokens'),toolMs,
    firstMs:cards.length?cards[0].time-start.time:null,elapsed:end?end.time-start.time:null,
    delivery:delivered?'已配对':cards.length?'未配对':'未交付',state:!end?'进行中':end.data.reason?.kind==='completed'?'完成':'未完成'};
}

const cache=new Map();
function recent(home,epoch,db){
  const files=globSync(join(home,'sessions/*/session-*/*.zstd'))
    .filter(p=>!p.includes('/session-va-')).map(p=>[p,statSync(p).mtimeMs])
    .sort((a,b)=>b[1]-a[1]).slice(0,32);
  const rows=[];
  let incomplete=0;
  for(const [path,stamp] of files){
    try{
      if(cache.get(path)?.stamp!==stamp){
        const events=zstdDecompressSync(readFileSync(path)).toString().trim().split('\n').map(JSON.parse);
        const turns=[];
        const id=events[0].id;
        for(const e of events){
          if(e.type==='turn/start')turns.push([]);
          turns.at(-1)?.push(e);
        }
        const items=turns.filter(t=>t.some(e=>e.data?.source?.rpcId)).slice(-24).map(t=>{
          const row=summarize(t);
          const stop=db.prepare('SELECT reason FROM stops WHERE root=? AND turn=? ORDER BY at DESC LIMIT 1').get(id,row.turn);
          if(stop&&/^[A-Z_]+$/.test(stop.reason))row.stop=stop.reason;
          const billing=db.prepare('select count(*) n, sum(used) used from charges where root=? and turn=?').get(id,row.turn);
          if(billing.n)Object.assign(row,{chargedRequests:billing.n,chargedTokens:billing.used});
          return row;
        });
        cache.set(path,{stamp,items});
      }
      rows.push(...cache.get(path).items);
    }catch{incomplete++}
  }
  for(const p of cache.keys())if(!files.some(([file])=>file===p))cache.delete(p);
  return {incomplete,rows:rows.sort((a,b)=>b.at-a.at).slice(0,24)
    .map(r=>({...r,period:r.at<epoch?'升级前':'升级后'}))};
}

function snapshot(home,dir,service){
  const manifest=join(dir,'live.sha256');
  const hash=read(manifest).split(' ')[0].slice(0,12);
  let verified=false;
  const pid=Number(execFileSync('systemctl',['--user','show',service,'-p','MainPID','--value']));
  try{
    execFileSync('sha256sum',['-c','--status',manifest],{cwd:home,stdio:'ignore'});
    verified=pid>0&&read('/proc/'+pid+'/environ').split('\0').includes('DSH_HOME='+home);
  }catch{}
  const policy=JSON.parse(read(join(home,'inference-budget.json')));
  const db=new DatabaseSync(join(home,'inference-budget.sqlite'),{readOnly:true});
  try{
    const used=db.prepare('select coalesce(sum(coalesce(used,reserved)),0) n from charges where batch=?').get(policy.batchId).n;
    const stops=db.prepare('select count(*) n from stops where batch=?').get(policy.batchId).n;
    const recentTurns=recent(home,Number(read(join(dir,'epoch'))),db);
    const fallback=globSync(join(home,'native-on-miss.enabled')).length>0;
    return {version:verified?'G38 · 校验通过':'服务或构建待核验',hash,pid,used,limit:policy.batch,stops,
      ...recentTurns,requestLimit:policy.requests,sessionLimit:policy.session,turnLimit:policy.turn,fallback};
  }finally{db.close()}
}
function html(s){
  const limit=n=>n===null?'不限':fmt(n);
  const fmt=n=>n==null?'—':n.toLocaleString('en-US');
  return `<!doctype html><html lang="zh"><meta charset=utf-8><meta http-equiv=refresh content=5>
  <meta name=viewport content="width=device-width,initial-scale=1"><title>DSH 运行观测</title>
  <style>body{font:15px/1.65 system-ui;color:#163344;background:#f4f7fa;margin:4%}table{background:white;width:100%;white-space:nowrap;border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{padding:10px;border-bottom:1px solid #dbe5ea;text-align:right}th{background:#173c51;color:white}b{color:#007668}small{color:#476274}div{overflow:auto}</style>
  <h2>DSH · 17990　${s.version}</h2>
  <p>目标插件 ${s.hash}　PID ${s.pid}　批次已结算及预留 ${fmt(s.used)} / ${limit(s.limit)} Token　预算拦截记录 ${s.stops}</p>
  <p>单轮请求 ${limit(s.requestLimit)}　单轮 Token ${limit(s.turnLimit)}　会话 Token ${limit(s.sessionLimit)}　未匹配时原生回退 ${s.fallback?'开启':'默认'}</p>
  <div><table><tr>${'本地时间 阶段 轮 路径 能力 卡片 状态 主请求 总请求 首卡ms 整轮ms 工具累计ms 主Token 缓存读取 总Token'.split(' ').map(x=>'<th>'+x+'</th>').join('')}</tr>
  ${s.rows.map(r=>'<tr>'+[new Date(r.at).toLocaleString('zh-CN',{hour12:false}),r.period,Number(r.turn),r.route,r.capability||'—',r.delivery,r.stop||r.state,...[r.requests,r.chargedRequests,r.firstMs,r.elapsed,r.toolMs,r.tokens,r.cache,r.chargedTokens].map(fmt)].map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')}</table></div>
  <p><small>每 5 秒刷新 · 最近主会话，按时间倒序 · 总请求及总 Token 取预算账本，含子会话，缺失显示 — · 命中需受管调用成功且交付 ID 一致，正确性另验 · 并行工具耗时可重叠 · 暂未读出 ${s.incomplete} 个日志</small></p></html>`;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [home,dir,service]=process.argv.slice(2);
  let last=0,data;
  createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    if(req.method!=='GET'||!['127.0.0.1:17993','localhost:17993'].includes(req.headers.host)||
      !['/','/status.json'].includes(req.url)){res.writeHead(404);return res.end()}
    try{
      if(Date.now()-last>3000){data=snapshot(home,dir,service);last=Date.now()}
      const json=req.url==='/status.json';
      res.setHeader('Content-Type',(json?'application/json':'text/html')+'; charset=utf-8');
      res.end(json?JSON.stringify(data):html(data));
    }catch{res.writeHead(503);res.end('Status unavailable')}
  }).listen(17993,'127.0.0.1');
}
