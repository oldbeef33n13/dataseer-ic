// Exercise the same adjacent catalog, checked proofs and display path as DSH.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery } from '../../vendors/dari/packages/dari-model/src/index.ts';

const [wasm, catalog] = process.argv.slice(2);
if (!wasm || !catalog) throw Error('Expected model and compiled IC presentation catalog');
const { labels } = JSON.parse(readFileSync(catalog, 'utf8'));
const capacities = readFileSync(new URL('../../tests/fixtures/storage-presentation.dari', import.meta.url), 'utf8');
const source = `
data page = query_remote! {
    let a = from(ic::CurrentAlarm::SOURCE);
    let rows = a |> project({
        seq: a.alarm_csn, text: a.alarm_name, category: a.domain,
        priority: a.alarm_severity, resource: a.resource_kind, state: a.alarm_cleared
    });
    rows |> order_by(desc(rows.seq)) |> truncate(110)
};
answer tree! { Answer [Table(data = page, spec = {
    columns: [$.seq, $.text, $.category, $.priority, $.resource, $.state]
})] };`;

const temp = mkdtempSync(join(tmpdir(), 'ic-presentation-'));
const database = join(temp, 'sample.sqlite');
let db, backend, replay;
try {
  const model = join(temp, 'ic-model.wasm');
  copyFileSync(wasm, model);
  copyFileSync(catalog, join(temp, 'ic-model.presentation.json'));
  db = new DatabaseSync(database);
  db.exec(`CREATE TABLE T_CURRENT_ALARM (
    CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, DOMAIN TEXT, SEVERITY INTEGER, MECATEGORY TEXT, CLEARED INTEGER
  );
  WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i < 111)
  INSERT INTO T_CURRENT_ALARM SELECT i, 'Major', 'Server', 2, 'EntPonElement', 0 FROM ids;
  CREATE TABLE HuaweiStorageDevice (
    id TEXT PRIMARY KEY, name TEXT, unifiedStatus TEXT, usedCapacityRate REAL, usedCapacity REAL,
    unUsedCapacity REAL, totalCapacity REAL, createTime INTEGER
  );
  WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i < 113)
  INSERT INTO HuaweiStorageDevice SELECT 'storage-' || i, 'Array-' || i, '0', 0.5632,
    1234.56789, 230, 1500, 1797072996000 FROM ids;
  CREATE TABLE NetworkDeviceKPI (deviceName TEXT, cpuUsage REAL);
  INSERT INTO NetworkDeviceKPI VALUES ('CPU A',56.32);
  CREATE TABLE NetworkDeviceInterfaceKPI (interfaceName TEXT, ifHCInOctetsSpeed REAL);
  INSERT INTO NetworkDeviceInterfaceKPI VALUES ('Port A',125);`);
  backend = await createIntegration({ model, database });
  const request = locale => ({ method: 'resolve', source, locale, contextContractId: backend.options.contextContractId });
  backend.bridge.startProofs();
  const direct = createServiceHandler(backend, undefined, planTablePage);
  const original = await direct(request('zh-CN'));
  assert.ok(original.tableAction);
  tableQuery(backend, source, original.tableAction, 0, true);
  const storage = await direct({ ...request('zh-CN'), source: capacities });
  assert.ok(storage.tableAction);
  tableQuery(backend, capacities, storage.tableAction, 0, true);
  const proofs = structuredClone(backend.bridge.proofs());
  replay = await createIntegration({ database, proofs });
  const checked = replay.checker.displayLabels;
  assert.equal(checked.length, labels.length);
  const alarms = new Map(checked.filter(row => row.dataset === 'ic::CurrentAlarm::SOURCE').map(row => [row.member, row]));
  const originalAlarms = proofs.displayLabels?.filter(row => row.dataset === 'ic::CurrentAlarm::SOURCE');
  assert.ok(originalAlarms?.length >= 9, 'Expected IC model with alarm display labels');
  for (const base of originalAlarms) {
    const row = alarms.get(base.member);
    assert.ok(row, 'Missing alarm field ' + base.member);
    assert.equal(row.zh, base.zh, base.member);
    assert.equal(row.en, base.en, base.member);
    for (const entry of base.values ?? []) {
      assert.deepEqual(row.values?.find(item => item.value === entry.value), entry, base.member);
    }
  }

  const run = createServiceHandler(replay, undefined, planTablePage);
  const examples = [
    ['zh-CN', ['流水号 ↓', '告警名称', '领域', '级别', '资源类型', '状态'], ['重要', 'PON 网元', '未清除']],
    ['en-US', ['Serial number ↓', 'Alarm name', 'Domain', 'Severity', 'Resource type', 'Status'], ['Major', 'PON network element', 'Uncleared']],
  ];
  for (const [locale, headers, translated] of examples) {
    const { answer, tableAction } = await run(request(locale));
    assert.ok(answer.includes(headers.join(' | ')), locale + ' preview headers');
    // 'Major' and 'Server' in text columns are source data, even when they match enum names.
    const cells = ['Major', 'Server', ...translated];
    assert.ok(answer.includes(['111', ...cells].join(' | ')), locale + ' preview values');
    const tail = tableQuery(replay, source, tableAction, 4, false);
    assert.deepEqual(tail.headers, headers);
    assert.equal(tail.total, 111);
    assert.deepEqual(tail.rows.at(-1), ['1', ...cells]);
  }
  const catalogPage = await run({ ...request('zh-CN'), source: capacities });
  const last = tableQuery(replay, capacities, JSON.parse(JSON.stringify(catalogPage.tableAction)), 4, false);
  assert.equal(last.total, 113);
  assert.equal(last.rows.length, 13);
  assert.deepEqual(last.headers.slice(0, 4), ['设备名称', '设备状态', '容量利用率 ↓', '已用容量']);
  assert.deepEqual(last.localized['en-US'].headers.slice(0, 4), ['Device Name', 'Device Status', 'Capacity Usage ↓', 'Used Capacity']);
  assert.deepEqual(last.rows[0].slice(1, 4), ['正常', '56.320%', '1,234.567 MB']);
  assert.equal(last.localized['en-US'].rows[0][1], 'Normal');
  assert.match(last.rows[0].at(-1), /^2026-12-12 18:56:36 .*Asia\/Shanghai/);
  assert.ok(catalogPage.answer.includes('56.320% | 1,234.567 MB'));
  for (const [dataset, field, label, expected] of [
    ['NetworkDeviceKpi::SOURCE','device_cpu_sample','device_name','56.32%'],
    ['NetworkInterfaceKpi::SOURCE','if_hc_in_octets_speed','interface_name','1,000 bps'],
  ]) {
    const kpi = `data kpi = query_remote! { let d = from(ic::${dataset});
      let rows = d |> project({ x: d.${field}, device: d.${label} });
      rows |> order_by(desc(rows.x)) |> top(5) }; answer tree! { Answer [Table(data=kpi)] };`;
    const { answer } = await direct({ ...request('en-US'), source: kpi });
    assert.ok(answer.includes(expected), answer);
  }
  console.log('IC presentation passed: %d labels, previews, pagination, percent, ratio, MB, bps and time', checked.length);
} finally {
  await replay?.close();
  await backend?.close();
  db?.close();
  rmSync(temp, { recursive: true, force: true });
}
