// Reproducible reference submissions for the IC synthetic database. No agent prompt is sent.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const names = {Lsw:'交换机', Router:'路由器', Firewall:'防火墙', Ap:'无线接入点', Wac:'无线控制器',
  Tianguan:'天关设备', Printer:'打印机', Ups:'不间断电源', Lb:'负载均衡器', Others:'其他设备'};
const zone = 'data zone=TimeZone("Asia/Shanghai");';
function alarms(active, limit) {
  return `${zone}
data page=query_remote! {
  let a=from(ic::CurrentAlarm::SOURCE);
  let rows=a ${active ? '|> filter((a.alarm_cleared == ic::AlarmCleared::Uncleared) |> unwrap_or(False))' : ''}
    |> project({id:a.alarm_csn, alarm:a.alarm_name, severity:a.alarm_severity, target:a.managed_object_name,
      time:to_datetime_utc(a.alarm_occur_utc_raw), cleared:a.alarm_cleared});
  rows |> order_by(desc(rows.time),asc(rows.id)) |> ${limit ? 'top(10)' : 'truncate(110)'}
};
data kinds=[{value:ic::AlarmCleared::Uncleared,label:"未清除"},{value:ic::AlarmCleared::Cleared,label:"已清除"}];
answer tree! {Answer [
  Table(data=page,spec={
    labels:{id:"流水号",alarm:"告警名称",severity:"级别",target:"设备",time:"首次发生",cleared:"状态"},
    formats:{time:{time_zone:zone,date_style:DateStyle::DateTime}},
    value_labels:{cleared:$.cleared.lookup!(kinds) |> unwrap_or("未知")}
  })
]};`;
}

export function fixtures(file) {
  const {anchor_utc, sha256} = JSON.parse(readFileSync(file + '.json','utf8'));
  const db = new DatabaseSync(file,{readOnly:true});
  // The IC exercise uses Beijing calendar days. Shift only synthetic anchor instants.
  const day = 86400000, offset = 8 * 3600000;
  const midnight = Math.floor((Date.parse(anchor_utc) + offset) / day) * day - offset;
  const at = n => new Date(midnight + day * n).toISOString();
  const date = n => new Date(midnight + offset + day * n).toISOString().slice(0,10);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const tenant = one("SELECT REL_TENANT_ID AS id FROM V_TENANT WHERE TENANT_NAME='江州市澄川精密制造有限公司'").id;
  // The synthetic data contains disagreeing tenant IDs. A relation by projectId
  // alone does not establish that the site belongs to the same company.
  const owned = db.prepare('SELECT SITE_ID FROM V_SITE WHERE TENANT_ID=? ORDER BY SITE_ID').all(tenant)
    .map(row=>'ic::SiteById('+JSON.stringify(row.SITE_ID)+')').join(',');
  const period = (days,partial=false) => `${zone}
data start=DateTimeUtc("${at(-days)}");
data end=DateTimeUtc("${partial ? anchor_utc : at(0)}");`;
  const storage = (days,count=false,scalar=false) => `${period(days)}
data daily=query_remote! {
  let k=from(ic::StorageDeviceKpi::SOURCE);
  let g=k |> filter(k.ts>=start && k.ts<end)
    ${count?'|> filter(is_some(k.memory_usage))':''}
    |> group_by({day:calendar_bucket(k.ts,CalendarUnit::Day,zone)});
  let r=g |> project({day:g.day,memory:avg(k.memory_usage),samples:count(k.memory_usage),devices:count_distinct(k.res_id)});
  r |> order_by(asc(r.day)) |> ${scalar?'top(1) |> into_opt()':'top(100)'}
};
${scalar ? 'data reading=map_opt(daily,$.memory); answer tree! { Answer [UseValue(ref=reading)] };' :
`answer tree! {Answer [LineChart(data=daily,spec={title:"${count?'去重设备数':'存储设备内存使用率'}",x:$.day,
  value:$.${count?'devices':'memory'},formats:{day:{time_zone:zone,date_style:DateStyle::Date}}})]};`}`;

  function network(type, {hq=false, sites=false, peak=false, partial=false, restricted=false, detached=false}={}) {
    const classes=!hq&&!sites, cpu=type==='cpu';
    return `${period(sites?14:partial?6:7,partial)}
data daily=query_remote! {
  let linked=from(ic::NetworkDeviceKpi::SOURCE).as!(k)
    |> connect(deny_none(ic::NETWORK_DEVICE_KPI_BELONGS_TO_NETWORK_DEVICE)).as!(d)
    ${detached?'':'|> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE)).as!(s)'};
  let g=linked
    |> filter(k.device_kpi_ts_raw>=start && k.device_kpi_ts_raw<end)
    |> filter(k.device_kpi_tenant_id==ic::TenantId(${JSON.stringify(tenant)}))
    ${detached?'':'|> filter(s.site_id in ['+owned+'])'}
    ${hq?'|> filter((s.site_name == "江州总部") |> unwrap_or(False))':''}
    ${sites?'|> filter(starts_with(s.site_name,"江州") |> unwrap_or(False))':''}
    ${restricted?'|> filter((d.device_class in [ic::DeviceClass::Ap,ic::DeviceClass::Firewall,ic::DeviceClass::Lsw]) |> unwrap_or(False))':''}
    |> group_by({day:calendar_bucket(k.device_kpi_ts_raw,CalendarUnit::Day,zone)
      ${classes?',category:deny_none(d.device_class)':',id:s.site_id,category:s.site_name'}});
  let r=g |> project({day:g.day,category:g.category,${classes?'':'id:g.id,'}
    cpu:${peak?'max':'avg'}(k.device_cpu_sample),cpuCount:count(k.device_cpu_sample),
    memory:avg(k.device_memory_sample),memoryCount:count(k.device_memory_sample)});
  r |> order_by(asc(r.day)${classes?'':',asc(r.id)'}) |> top(100)
};
${classes?'data kinds=['+Object.entries(names).map(([key,label])=>'{value:ic::DeviceClass::'+key+',label:"'+label+'"}').join(',')+'];':''}
answer tree! {Answer [LineChart(data=daily,spec={title:"${cpu?'CPU':'内存'}使用率${peak?'峰值':'日均值'}",
  x:$.day,series:$.category,value:$.${type},
  ${classes?'value_labels:{category:$.category.lookup!(kinds) |> unwrap_or("其他")},':''}
  formats:{day:{time_zone:zone,date_style:DateStyle::Date}}})]};`;
  }
  try {
    const groups = {
      alarm:{all:alarms(false,false), top:alarms(false,true), open:alarms(true,false)},
      storage:{short:storage(7), scalar:storage(1,false,true), memory:storage(30), count:storage(30,true)},
      site:{sites:network('cpu',{sites:true}), mean:network('cpu',{hq:true}),
        peak:network('cpu',{hq:true,peak:true}), today:network('cpu',{hq:true,partial:true})},
      device:{cpu:network('cpu'), three:network('cpu',{restricted:true}),
        memory:network('memory'), detached:network('memory',{detached:true})}
    };
    // Independent SQL controls. Neither answers nor expected values come from DOM text.
    function alarmIds(active) {
      const rows=db.prepare('SELECT CSN id FROM T_CURRENT_ALARM '+(active?'WHERE CLEARED=0 ':'')+
        'ORDER BY OCCURUTC DESC, CSN ASC').all();
      return {total:rows.length, first:rows.slice(0,150).map(r=>String(r.id)),last:String(rows.at(-1).id)};
    }
    const networkSQL=`FROM NetworkDeviceKPI k JOIN EntNetworkElementView d ON k.resId=d.id AND k.tenantId=d.tenantId
       JOIN V_SITE s ON d.projectId=s.SITE_ID AND s.TENANT_ID=k.tenantId
       WHERE k.tenantId=? AND k.ts>=? AND k.ts<?`;
    const hq=one('SELECT avg(k.cpuUsage) mean,max(k.cpuUsage) peak,count(k.cpuUsage) n '+networkSQL+
      " AND s.NAME='江州总部'",tenant,at(-1),at(0));
    const wireless=one('SELECT avg(k.cpuUsage) mean,count(k.cpuUsage) n '+networkSQL+
      " AND d.classification='ne.category.ac'",tenant,at(-8),at(-7));
    const store=one('SELECT avg(memoryusage) mean,count(memoryusage) n,count(distinct resId) devices FROM StorageDeviceKPI WHERE ts>=? AND ts<? AND memoryusage IS NOT NULL',at(-1),at(0));
    const switches = withSite=>one('SELECT avg(k.memUsage) mean,count(k.memUsage) n,count(distinct k.resId) devices '+
      (withSite ? networkSQL : 'FROM NetworkDeviceKPI k JOIN EntNetworkElementView d ON k.resId=d.id AND k.tenantId=d.tenantId WHERE k.tenantId=? AND k.ts>=? AND k.ts<?')+
      " AND d.classification IN ('LSW','ne.category.switch') AND k.memUsage IS NOT NULL",tenant,at(-1),at(0));
    return {groups,expected:{anchor_utc,sha256,hq,wireless,store,attached:switches(true),detached:switches(false),all:alarmIds(false),open:alarmIds(true),
      today:date(0),last:date(-1),start:date(-14),end:date(-8),empty:date(-38),before:date(-32),first:date(-30),week:date(-7)}};
  } finally { db.close(); }
}
