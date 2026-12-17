// Resolve actions using the same two-stage model proof and SQLite replay as the worker.
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createIntegration } from '../vendors/dari/packages/dari-model/src/dari-integration.ts';
import { navigationQuery } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const temp = mkdtempSync(join(tmpdir(), 'ic-inventory-'));
const database = join(temp, 'inventory.sqlite');
const db = new DatabaseSync(database);
const display = { locale: 'zh-CN', context: { timeZone: 'Asia/Shanghai' }, clientTimeZoneStatus: 'resolved' };
let backend;
async function open(address) {
  backend.bridge.startProofs();
  let replay;
  try {
    const noReads = () => assert.fail('The preparation phase must not execute a query');
    const preparing = { ...backend, executor: { execute: noReads }, readOffset: noReads };
    assert.equal(navigationQuery(preparing, address, true, display), undefined);
    replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
    return navigationQuery(replay, address, false, display);
  } finally {
    backend.bridge.resetProofs();
    await replay?.close();
  }
}
const actions = (detail, domain) => detail.links.filter(l => l.target.domain === domain);
function target(detail, domain) {
  const links = actions(detail, domain);
  assert.ok(links.length, 'Missing action ' + domain + ' in ' + detail.title);
  return links[0].target;
}
const follow = (detail, domain) => open(target(detail, domain));
const values = detail => Object.fromEntries(detail.fields.map(({ label, value }) => [label, value]));
try {
  db.exec(`
    CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT,ipAddress TEXT,mac TEXT,sn TEXT,productName TEXT,
      unifiedStatus TEXT,manufacturer TEXT,classification TEXT,productModel TEXT,subClassName TEXT,
      tenantId TEXT,projectId TEXT,refParentSubnet TEXT,parentResId TEXT);
    CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT,TENANT_ID TEXT,SITE_TYPE TEXT,ALIAS TEXT);
    CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY,TENANT_NAME TEXT);
    CREATE TABLE T_CURRENT_ALARM(CSN INTEGER PRIMARY KEY,ALARMNAME TEXT,MENAME TEXT,MONAME TEXT,SEVERITY INTEGER,
      ACKED INTEGER,CLEARED INTEGER,OCCURUTC INTEGER,LATESTOCCURUTC INTEGER,MECATEGORY TEXT,LOCATION TEXT,
      PROBABLECAUSE TEXT,MEDN TEXT,TENANTID TEXT,STREXT13 TEXT);
    CREATE TABLE NetworkDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,cpuUsage REAL,memUsage REAL);
    INSERT INTO V_SITE VALUES('s1','同名站点','t1',NULL,'东区'), ('s2','同名站点','t2',NULL,'西区');
    INSERT INTO V_TENANT VALUES('t1','租户甲'), ('t2','租户乙');
    INSERT INTO EntNetworkElementView(id,name,tenantId,projectId) VALUES('other','同名设备','t2','s1');`);
  for (const table of ['PhysicalServerView','HuaweiStorageDevice','EntPonElement','FCSwitchDevice','EntCollaborationElement'])
    db.exec(`CREATE TABLE ${table} AS SELECT * FROM EntNetworkElementView WHERE 0`);
  const device = db.prepare(`INSERT INTO EntNetworkElementView(id,name,ipAddress,sn,tenantId,projectId)
    VALUES(?,'同名设备',?,?,'t1','s1')`);
  const alarm = db.prepare(`INSERT INTO T_CURRENT_ALARM(CSN,ALARMNAME,MENAME,SEVERITY,OCCURUTC,MECATEGORY,MEDN,TENANTID,STREXT13)
    VALUES(?,'链路质量下降','同名设备',2,1797072996000,'NetworkElement',?,?,'s1')`);
  // Tie on both name and time across page boundaries. Never use display text to resolve a record.
  for (let i = 26; i > 0; --i) {
    device.run('d' + String(i).padStart(2, '0'), '192.0.2.' + i, i < 25 ? 'sn-' + i : 'shared');
    alarm.run(i, i % 2 ? 'd01' : 'sn-1', 't1');
  }
  alarm.run(27, 'shared', 't1');
  alarm.run(28, 'd01', 't2');
  const metric = db.prepare("INSERT INTO NetworkDeviceKPI VALUES('d01',?,?,?,42)");
  for (let i = 0; i <= 13; ++i)
    metric.run(i === 13 ? 't2' : 't1', new Date(Date.UTC(2026,11,12,i)).toISOString(), i + 50);
  db.exec(`ALTER TABLE EntNetworkElementView ADD COLUMN location TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN version TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN neOsVersion TEXT;
    UPDATE EntNetworkElementView SET version='v1',neOsVersion='os-2',location='一层' WHERE id='d01';`);
  backend = await createIntegration({ model, database });

  const event = await open({ domain: 'alarm', id: '2' });
  assert.equal(values(event).流水号, '2');
  assert.equal(values(event).级别, '重要');
  assert.match(values(event).首次发生, /18:56:36 .*Asia\/Shanghai/);
  const origin = target(event, 'device');
  assert.equal(event.fields[actions(event, 'device')[0].fieldIndex].value, '同名设备');
  assert.deepEqual(origin, { domain: 'device', id: 'd01', kind: 'NetworkDevice', tenant: 't1' });
  assert.equal(target(event, 'site').id, 's1');
  assert.equal(target(event, 'tenant').id, 't1');
  assert.equal(actions(await open({ domain: 'alarm', id: '27' }), 'device').length, 0);
  const wrongTenant = await open({ domain: 'alarm', id: '28' });
  assert.equal(actions(wrongTenant, 'device').length, 0);
  assert.equal(actions(wrongTenant, 'site').length, 0);

  const trend = await open({domain:'network',id:origin.id,tenant:origin.tenant});
  assert.equal(values(trend).版本,'v1');
  assert.equal(values(trend).系统版本,'os-2');
  assert.equal(values(trend).位置,'一层');
  assert.equal(values(trend).所属租户,'租户甲');
  assert.ok(actions(trend,'topologyList').some(l=>l.target.kind==='ports'));
  const item = await open(origin);
  assert.equal(item.kind, 'NetworkDevice');
  assert.equal(values(item)['IP 地址'], '192.0.2.1');
  const site = await follow(item, 'site');
  assert.equal(values(site).别名, '东区');
  const tenant = await follow(site, 'tenant');
  assert.equal(tenant.title, '租户甲');
  assert.deepEqual(target(await follow(tenant, 'tenant-sites'), 'site'), target(event, 'site'));
  const sites = await follow(site, 'site-devices');
  assert.equal(actions(sites, 'device').length, 25);
  assert.deepEqual(target(sites, 'device'), origin);
  const devices = await follow(tenant, 'tenant-devices');
  assert.deepEqual(actions(sites, 'device'), actions(devices, 'device'));
  const lastPage = await follow(sites, 'site-devices');
  assert.deepEqual(actions(lastPage, 'device').map(l => l.target.id), ['d26']);
  assert.equal(values(await follow(lastPage, 'device'))['IP 地址'], '192.0.2.26');
  assert.deepEqual(await follow(lastPage, 'site-devices'), sites);

  const alarms = await follow(item, 'device-alarms');
  assert.equal(actions(alarms, 'alarm').length, 25);
  assert.match(alarms.links[0].label, /重要.*18:56:36 .*Asia\/Shanghai.*#26/);
  const oldest = await follow(alarms, 'device-alarms');
  assert.deepEqual(actions(oldest, 'alarm').map(l => l.target.id), ['1']);
  assert.equal(values(await follow(oldest, 'alarm')).流水号, '1');
  assert.equal(target(await follow(site, 'site-alarms'), 'alarm').id, '27');
  assert.equal(target(await follow(tenant, 'tenant-alarms'), 'alarm').id, '27');
  const summary = await open({ ...origin, site: true, tenantInfo: true, alarms: true });
  assert.equal(values(summary).所属站点, '同名站点');
  assert.equal(values(summary).所属租户, '租户甲');
  assert.equal(values(summary).当前告警总数, '26');
  assert.deepEqual(actions(summary,'alarm').map(l=>l.target.id), ['26','25','24']);
  assert.deepEqual(actions(summary,'alarm').map(l=>summary.fields[l.fieldIndex].label), ['最近告警 1','最近告警 2','最近告警 3']);
  assert.equal(values(await follow(summary,'alarm')).流水号,'26');
  const limited = await open({ ...origin, site: false, tenantInfo: false, alarms: false });
  assert.deepEqual(limited.links.filter(l => l.target.domain !== 'topologyList').map(l => l.target.domain), ['device-performance']);
  assert.ok(actions(limited,'topologyList').some(l=>l.target.kind==='ports'));

  const kpi = await follow(item, 'device-performance');
  assert.equal(kpi.fields.length, 12);
  assert.match(kpi.fields[0].label, /20:00:00 .*Asia\/Shanghai/);
  assert.match(kpi.fields[0].value, /62%.*42%/);
  const oldestKpi = await follow(kpi, 'device-performance');
  assert.equal(oldestKpi.fields.length, 1);
  assert.match(oldestKpi.fields[0].value, /50%/);
  await assert.rejects(open({ ...origin, tenant: 't2' }), /identity mismatch/);
  await assert.rejects(open({ ...origin, kind: 'Server' }), /No unique device|exceeds published row bound/);
  await assert.rejects(open({ ...target(event, 'site'), tenant: 't2' }), /No unique organization/);
  await assert.rejects(open({ ...origin, id: '同名设备' }), /No unique device|exceeds published row bound/);
  for (const extra of [{ offset: 1 }, { name: '同名设备' }, { site: 'false' }, { kind: '__proto__' }])
    await assert.rejects(open({ ...origin, ...extra }), /Invalid inventory address/);
  // The model declares globally unique IDs. An invalid collision must fail
  // closed on a collision, but an alarm proves both parts of the key.
  db.exec(`INSERT INTO PhysicalServerView(id,name,tenantId,projectId)
      VALUES ('d01','同一编号的服务器','t1','s1');
    INSERT INTO T_CURRENT_ALARM(CSN,ALARMNAME,OCCURUTC,MECATEGORY,MEDN,TENANTID,STREXT13)
      VALUES(29,'服务器告警',1797072996000,'PhysicalServer','d01','t1','s1');`);
  await assert.rejects(open({ domain: 'device', id: 'd01' }), /No unique device|exceeds published row bound/);
  assert.equal(values(await open({ ...origin, alarms: true })).当前告警总数, '26');
  const server = await follow(await open({ domain: 'alarm', id: '29' }), 'device');
  assert.equal(server.title, '同一编号的服务器');
  assert.deepEqual(actions(await follow(server, 'device-alarms'), 'alarm').map(l => l.target.id), ['29']);

  // Both storage classes use one physical KPI table. Only unambiguous samples
  // are usable. The passive splitter has an inventory record but no CPU.
  db.exec(`INSERT INTO HuaweiStorageDevice(id,name,tenantId) VALUES('array','存储','t1'),('shared','同键存储','t1');
    INSERT INTO HuaweiStorageDevice(id,name,tenantId) VALUES('fc','光纤交换','t1');
    INSERT INTO EntPonElement(id,name,tenantId,classification) VALUES
      ('pon','光接入','t1','ne.category.olt'),('split','分光器','t1','ne.category.pon.spl');
    INSERT INTO EntCollaborationElement(id,name,tenantId) VALUES('camera','摄像头','t1');
    CREATE TABLE ServerDeviceKPI AS SELECT * FROM NetworkDeviceKPI WHERE 0;
    CREATE TABLE PonDeviceKPI AS SELECT * FROM NetworkDeviceKPI WHERE 0;
    CREATE TABLE StorageDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,cpuusage REAL,memoryusage REAL);
    INSERT INTO ServerDeviceKPI VALUES('d01','t1','2026-12-12T00:00:00.000Z',11,10);
    INSERT INTO PonDeviceKPI VALUES('pon','t1','2026-12-12T00:00:00.000Z',12,10);
    INSERT INTO StorageDeviceKPI VALUES('array','t1','2026-12-12T00:00:00.000Z',13,10),
      ('array','t2','2026-12-12T00:00:00.000Z',90,90),('fc','t1','2026-12-12T00:00:00.000Z',14,10),
      ('shared','t2','2026-12-12T00:00:00.000Z',91,91);`);
  const profile = (id, kind) => open({ domain: 'device', id, kind, tenant: 't1' });
  const samples = async (id, kind) => follow(await profile(id, kind), 'device-performance');
  for (const [id, kind, cpu] of [['d01','Server',11], ['pon','PonElement',12], ['array','Storage',13], ['fc','Storage',14]]) {
    const result = await samples(id, kind);
    assert.equal(result.fields.length, 1);
    assert.equal(result.fields[0].value, 'CPU ' + cpu + '% · 内存 10%');
  }
  assert.match(values(await samples('shared','Storage')).结果, /暂无/);
  assert.equal(actions(await profile('split','PonElement'), 'device-performance').length, 0);
  assert.equal(actions(await profile('camera','Collaboration'), 'device-performance').length, 0);
  console.log('Inventory navigation passed: scoped identities, checked actions, organization, alarms and KPI pages');
} finally {
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(temp);
}
