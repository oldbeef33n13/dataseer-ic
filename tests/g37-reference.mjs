import assert from 'node:assert/strict';
const tenant={a:'江州市澄川精密制造有限公司',b:'江南云栖数字科技有限公司'};
const labels={total:'总数',offline:'离线数',rate:'在线率',offline_rate:'离线率',alarm_rate:'告警率'};
export function check(db,table,[,scope,keys,order,filter]){
  const metrics=keys.split(',');
  const rows=db.prepare(`select s.SITE_ID site,s.NAME name,count(distinct d.id) total,
    count(distinct case when d.unifiedStatus in ('0','2') then d.id end) online,
    count(distinct case when d.unifiedStatus='2' then d.id end) alarm,
    count(distinct case when d.unifiedStatus in ('1','3') then d.id end) offline
    from V_TENANT t join V_SITE s on t.REL_TENANT_ID=s.TENANT_ID
    left join EntNetworkElementView d on d.tenantId=s.TENANT_ID and d.projectId=s.SITE_ID
    where t.TENANT_NAME=? group by s.SITE_ID,s.NAME order by s.SITE_ID`).all(tenant[scope]);
  for(const r of rows)Object.assign(r,{rate:r.online/r.total,alarm_rate:r.alarm/r.total,offline_rate:r.offline/r.total});
  const expected=rows.filter(r=>(!filter||r[filter]>0)&&(!order||r.total));
  if(order)expected.sort((a,b)=>b[order]-a[order]).splice(3);
  assert.deepEqual(table.headers,[order?'站点 ID':'站点 ID ↑','站点名称',...metrics.map(k=>labels[k]+(k===order?' ↓':''))]);
  assert.equal(table.total,expected.length);
  assert.equal(table.rows.length,expected.length);
  expected.forEach((r,i)=>{
    const row=table.rows[i];
    assert.deepEqual(row.slice(0,2),[r.site,r.name]);
    metrics.forEach((k,j)=>{
      const v=row[j+2];
      if(k.endsWith('rate')&&r.total)assert(v.endsWith('%')&&Math.abs(Number(v.slice(0,-1))-100*r[k])<=0.00501);
      else assert.equal(v,k.endsWith('rate')?'':String(r[k]));
    });
  });
}
