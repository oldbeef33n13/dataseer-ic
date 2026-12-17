// Read-only reference and live interaction verification. Run while trial sessions are live.
import {connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {readFileSync,globSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import cases from './g34-cases.json' with {type:'json'};
const root=process.argv[2];
const offline=process.argv.includes('--archive');
let base,cookie;
if(!offline){
const address=new URL(readFileSync(root+'/token','utf8').trim());
assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname));
({base,cookie}=await connect(address));
}
const db=new DatabaseSync(root+'/db.sqlite',{readOnly:true});
const seen=new Set(),summary=[],child=Array(cases.length).fill(0);
for(const file of globSync(root+'/sessions/*/*/*.zstd')){
  const [header,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);

  const i=Number(header.cwd.split('-').at(-1));
  if(process.argv.includes('--with-distribution')&&i===10)continue;
  if(header.delegationDepth){
    for(const event of events)if(event.type==='assistant/message')child[i]+=event.data.usage.totalTokens;
    continue;
  }
  const [q,key]=cases[i];
  assert(!seen.has(i));seen.add(i);
  const card=events.find(e=>e.data?.source?.kind==='push-to-user');
  const ask=events.find(e=>e.type==='tool/call'&&e.data.name==='ask_user_question');
  const tokens=events.reduce((sum,e)=>sum+(e.type==='assistant/message'?e.data.usage.totalTokens:0),0);
  const request=events.find(e=>e.type==='user/message'&&e.data?.source?.kind==='user');
  assert.equal(request.data.content.map(b=>b.text).join(''),q);
  const start=events.find(e=>e.type==='turn/start').time;
  const elapsed=card||ask?(card??ask).time-start:null;
  const steps=events.filter(e=>e.type==='assistant/message');
  const record={key,tokens,firstMs:elapsed,endMs:card?events.find(e=>e.type==='turn/end').time-start:null,
    hit:!!card&&events.some(e=>e.type==='tool/result'&&e.data.message.content?.[0]?.text?.includes('Capability site_status_rank')),
    calls:steps.length,provider:steps[0].data.message.source.provider,model:steps[0].data.message.source.model,
    cacheRead:steps.reduce((n,e)=>n+e.data.usage.cacheReadTokens,0),tool:events.find(e=>e.type==='tool/call').data.name};
  summary[i]=record;
  if(key==='scope'||key==='health'){
    record.status=!card&&ask?.data.arguments.includes(key==='scope'?'租户':'健康')?'confirmed':'wrong-question';
    continue;
  }
  if(!card){record.status=ask?'unneeded-question':'interrupted';continue;}
  const {deliveryId,table}=JSON.parse(readFileSync(new URL(card.data.source.interaction.href)));
  const [joint,metrics,sort,sign,limit]={
    offline:[false,['total','offline','offline_rate'],'offline_rate',-1,5],
    normal:[false,['normal','normal_rate'],'normal_rate',1,5],
    top:[false,['offline','offline_rate'],'offline_rate',-1,5],
    share:[false,['normal_rate']],
    joint:[true,['clear_rate','alarm_rate']],
    drill:[false,['normal','normal_rate']],
    pair:[false,['rate','offline_rate']],
    hidden:[false,['total','alarm'],'alarm_rate',-1,3],
  }[key];
  const names={normal:'正常数',normal_rate:'正常率',offline:'离线数',offline_rate:'离线率',clear:'无告警数',clear_rate:'无告警率',
    combined:'离线或告警设备数',combined_rate:'离线或告警设备占比',total:'总数',online:'在线数',alarm:'告警设备数',rate:'在线率',alarm_rate:'告警率'};
  const expected=['站点 ID'+(!sort?' ↑':''),joint?'厂商':'站点名称',
    ...metrics.map(m=>names[m]+(m===sort?sign===1?' ↑':' ↓':''))];
  const nativeTop=key==='top'&&table.headers[0]==='站点';
  if(!nativeTop&&JSON.stringify(table.headers)!==JSON.stringify(expected)){
    record.status='wrong-columns';record.headers=table.headers;continue;
  }
  const groups=new Map();
  for(const row of db.prepare(`select distinct s.SITE_ID site,s.NAME name,d.manufacturer vendor,d.id id,d.unifiedStatus state
    from V_SITE s join V_TENANT t on t.REL_TENANT_ID=s.TENANT_ID
    left join EntNetworkElementView d on s.TENANT_ID=d.tenantId and s.SITE_ID=d.projectId where t.TENANT_NAME=?`).all(q.match(/^.+?有限公司/)[0])){
    if(joint&&row.id===null)continue;
    const second=joint?row.vendor:row.name;
    const id=JSON.stringify([row.site,second]);
    if(!groups.has(id))groups.set(id,{site:row.site,second,online:[],total:[],alarm:[],offline:[],clear:[],normal:[]});
    if(row.id===null)continue;
    const g=groups.get(id);g.total.push(row.id);
    if(['0','2'].includes(String(row.state)))g.online.push(row.id);
    if(String(row.state)==='2')g.alarm.push(row.id);
    else g.clear.push(row.id);
    if(['1','3'].includes(String(row.state)))g.offline.push(row.id);
    if(String(row.state)==='0')g.normal.push(row.id);
  }
  const numerator=metric=>metric==='rate'?'online':metric.slice(0,-5);
  const score=g=>g[numerator(sort)].length/g.total.length;
  const cmp=(a,b)=>a<b?-1:a>b?1:0;
  const ranked=[...groups.values()].filter(g=>!sort||g.total.length)
    .sort((a,b)=>(sort?sign*(score(a)-score(b)):0)||cmp(a.site,b.site)||cmp(a.second,b.second)).slice(0,limit);
  assert.equal(table.total,ranked.length);
  assert.equal(table.rows.length,ranked.length);
  if(nativeTop){
    // Equal values can be returned in any order for the native query.
    assert.equal(new Set(table.rows.map(r=>r[0])).size,limit);
    for(const [index,[name,n,percent,total]] of table.rows.entries()){
      const g=[...groups.values()].find(group=>group.second===name);
      assert.equal(g.total.length,+total);assert.equal(g.offline.length,+n);
      assert.equal(score(g),score(ranked[index]));
      assert(Math.abs(parseFloat(percent)-score(g)*100)<=0.05001);
    }
    Object.assign(record,{status:'correct',rows:limit});continue;
  }
  let clicks=0;
  for(const [index,g] of ranked.entries()){
    const row=table.rows[index];
    assert.deepEqual(row.slice(0,2),[g.site,g.second??'']);
    for(const [j,metric] of metrics.entries()){
      const column=j+2;
      if(metric.endsWith('rate')){
        const set=g[numerator(metric)];
        if(g.total.length)assert.ok(row[column].endsWith('%')&&Math.abs(parseFloat(row[column])-100*set.length/g.total.length)<=0.00501);
        else assert.equal(row[column],'');
        continue;
      }
      const set=g[metric];
      assert.equal(row[column],String(set.length));
      if(!['offline','drill'].includes(key))continue;
      let actionId=table.entities.find(e=>e.column===column)?.ids[index];
      if(!set.length){assert(!actionId);continue;}
      assert(actionId);
      if(offline)continue;
      const ids=[];
      while(actionId){
        const res=await fetch(base+'/api/dari/drill/'+header.id,{method:'POST',headers:{cookie,'x-dari-action':'drill','content-type':'application/json'},
        body:JSON.stringify({action:'profile',sessionId:header.id,version:1,chartId:table.id,deliveryId,actionId})});
        assert.equal(res.status,200);
        const detail=await res.json();
        ids.push(...detail.fields.map(f=>f.value.split(' · ')[0]));
        assert(detail.fields.length&&ids.length<=set.length);
        actionId=detail.links?.find(l=>l.label==='下一页')?.profileId;
      }
      assert.deepEqual(ids.sort(),set.sort());clicks++;
    }
  }
  Object.assign(record,{status:'correct',rows:ranked.length,clicks:offline?null:clicks});
}
db.close();assert.equal(seen.size,cases.length);
summary.forEach((r,i)=>{r.childTokens=child[i];r.tokens+=child[i];});
console.log(JSON.stringify(summary,null,2));
