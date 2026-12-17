// Read-only reference and live interaction verification. Run while trial sessions are live.
import {connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {readFileSync,globSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import cases from './g32-cases.json' with {type:'json'};
const root=process.argv[2];
const address=new URL(readFileSync(root+'/token','utf8').trim());
assert.ok(['127.0.0.1','localhost','[::1]'].includes(address.hostname));
const {base,cookie}=await connect(address);
const db=new DatabaseSync(root+'/db.sqlite',{readOnly:true});
const seen=new Set();
for(const file of globSync(root+'/sessions/*/*/*.zstd')){
  const [header,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
  if(header.delegationDepth)continue;
  const i=Number(header.cwd.split('-').at(-1));
  const [q,key]=cases[i];
  assert(!seen.has(i));seen.add(i);
  const card=events.find(e=>e.data?.source?.kind==='push-to-user');
  const ask=events.find(e=>e.type==='tool/call'&&e.data.name==='ask_user_question');
  const tokens=events.reduce((sum,e)=>sum+(e.type==='assistant/message'?e.data.usage.totalTokens:0),0);
  const start=events.find(e=>e.type==='turn/start').time;
  const elapsed=(card??ask).time-start;
  if(key==='scope'||key==='direction'){
    assert(!card&&ask.data.arguments.includes(key==='scope'?'租户':'方向'));
    console.log(key,tokens,elapsed);continue;
  }
  const {deliveryId,table}=JSON.parse(readFileSync(new URL(card.data.source.interaction.href)));
  const [joint,metrics,sort,sign,limit]={
    joint:[true,['total','online','rate'],'rate',1,6],
    hidden:[false,['alarm','total'],'rate',1,5],
    pair:[true,['rate','alarm_rate']],
    mix:[false,['alarm_rate','online']],
    original:[false,['total','online','alarm','rate','alarm_rate'],'rate',1,10],
    alarm:[true,['alarm'],'alarm',-1,3],
  }[key];
  const names={total:'总数',online:'在线数',alarm:'告警设备数',rate:'在线率',alarm_rate:'告警率'};
  const expected=['站点 ID'+(!sort?' ↑':''),joint?'厂商':'站点名称',
    ...metrics.map(m=>names[m]+(m===sort?sign===1?' ↑':' ↓':''))];
  assert.deepEqual(table.headers,expected);
  const groups=new Map();
  for(const row of db.prepare(`select distinct s.SITE_ID site,s.NAME name,d.manufacturer vendor,d.id id,d.unifiedStatus state
    from V_SITE s join V_TENANT t on t.REL_TENANT_ID=s.TENANT_ID
    left join EntNetworkElementView d on s.TENANT_ID=d.tenantId and s.SITE_ID=d.projectId where t.TENANT_NAME=?`).all(q.match(/^.+?有限公司/)[0])){
    if(joint&&row.id===null)continue;
    const second=joint?row.vendor:row.name;
    const id=JSON.stringify([row.site,second]);
    if(!groups.has(id))groups.set(id,{site:row.site,second,online:[],total:[],alarm:[]});
    if(row.id===null)continue;
    const g=groups.get(id);g.total.push(row.id);
    if(['0','2'].includes(String(row.state)))g.online.push(row.id);
    if(String(row.state)==='2')g.alarm.push(row.id);
  }
  const score=g=>sort==='rate'?g.online.length/g.total.length:g.alarm.length;
  const cmp=(a,b)=>a<b?-1:a>b?1:0;
  const ranked=[...groups.values()].filter(g=>sort!=='rate'||g.total.length)
    .sort((a,b)=>(sort?sign*(score(a)-score(b)):0)||cmp(a.site,b.site)||cmp(a.second,b.second)).slice(0,limit);
  assert.equal(table.total,ranked.length);
  assert.equal(table.rows.length,ranked.length);
  let clicks=0;
  for(const [index,g] of ranked.entries()){
    const row=table.rows[index];
    assert.deepEqual(row.slice(0,2),[g.site,g.second??'']);
    for(const [j,metric] of metrics.entries()){
      const column=j+2;
      if(metric.endsWith('rate')){
        const set=metric==='rate'?g.online:g.alarm;
        if(g.total.length)assert.ok(row[column].endsWith('%')&&Math.abs(parseFloat(row[column])-100*set.length/g.total.length)<=0.00501);
        else assert.equal(row[column],'');
        continue;
      }
      const set=g[metric];
      assert.equal(row[column],String(set.length));
      let actionId=table.entities.find(e=>e.column===column)?.ids[index];
      if(!set.length){assert(!actionId);continue;}
      assert(actionId);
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
  console.log(key,tokens,elapsed,ranked.length,clicks);
}
db.close();assert.equal(seen.size,cases.length);
