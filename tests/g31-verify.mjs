// Read-only reference and live interaction verification. Run while trial sessions are live.
import {connect} from '../vendors/dari/packages/dsh/dsh-plugin-exam/src/dsh-port.ts';
import {readFileSync,globSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import cases from './g31-cases.json' with {type:'json'};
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
  if(key==='confirm'){
    assert(!card&&ask.data.arguments.includes('租户'));
    console.log(key,tokens,elapsed);continue;
  }
  const {deliveryId,table}=JSON.parse(readFileSync(new URL(card.data.source.interaction.href)));
  const [metric,limit,sign]={asc:[4,10,1],alarm:[6,3,-1],count:[3,5,-1]}[key];
  const groups=new Map();
  for(const row of db.prepare(`select distinct s.SITE_ID site,s.NAME name,d.id id,d.unifiedStatus state
    from EntNetworkElementView d join V_TENANT t on t.REL_TENANT_ID=d.tenantId
    join V_SITE s on s.TENANT_ID=d.tenantId and s.SITE_ID=d.projectId where t.TENANT_NAME=?`).all(q.match(/^.+?有限公司/)[0])){
    if(!groups.has(row.site))groups.set(row.site,{site:row.site,name:row.name,online:[],total:[],alarm:[]});
    const g=groups.get(row.site);g.total.push(row.id);
    if(['0','2'].includes(String(row.state)))g.online.push(row.id);
    if(String(row.state)==='2')g.alarm.push(row.id);
  }
  const score=g=>metric===3?g.total.length:(metric===4?g.online:g.alarm).length/g.total.length;
  const ranked=[...groups.values()].sort((a,b)=>sign*(score(a)-score(b))||(a.site<b.site?-1:1)).slice(0,limit);
  assert.equal(table.total,ranked.length);
  // G32 preserves requested order. Compare by meaning for both builds.
  const labels=table.headers.map(h=>h.replace(/ [↑↓]$/,''));
  const positions=['站点 ID','站点名称','在线数','总数','在线率','告警设备数','告警率'].map(h=>labels.indexOf(h));
  assert.equal(labels.length,positions.length);
  assert(!positions.includes(-1));
  let clicks=0;
  for(const [index,g] of ranked.entries()){
    const row=positions.map(j=>table.rows[index][j]);
    assert.deepEqual(row.slice(0,4),[g.site,g.name,String(g.online.length),String(g.total.length)]);
    assert.equal(+row[5],g.alarm.length);
    for(const [column,set] of [[4,g.online],[6,g.alarm]])
      assert.ok(row[column].endsWith('%')&&Math.abs(parseFloat(row[column])-100*set.length/g.total.length)<=0.00501);
    for(const [column,set] of [[2,g.online],[3,g.total],[5,g.alarm]]){
      let actionId=table.entities.find(e=>e.column===positions[column])?.ids[index];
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
  console.log(key,tokens,elapsed,ranked.length,clicks,table.headers[positions[metric]]);
  assert(table.headers[positions[metric]].endsWith(sign===1?'↑':'↓'));
}
db.close();assert.equal(seen.size,cases.length);
