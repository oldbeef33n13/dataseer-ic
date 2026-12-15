import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery, snapshotProfiles } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
// 只交付名称与位置，显示列顺序与投影顺序不同。
const draft = `
data events = query_remote! {
 let a = from(ic::CurrentAlarm::SOURCE);
 let rows = a |> project({what:a.alarm_name, origin:a.alarm_source_name, place:a.location});
 rows |> order_by(asc(rows.place)) |> truncate(110)
};
answer tree! { Answer [Table(data=events, spec={columns:[$.origin, $.place, $.what]})] };`;
const directory = mkdtempSync(join(tmpdir(), 'ic-table-profiles-'));
const database = join(directory, 'events.sqlite');
const db = new DatabaseSync(database);
let backend, replay;
try {
  db.exec(`CREATE TABLE EntNetworkElementView (id TEXT PRIMARY KEY, tenantId TEXT, sn TEXT, name TEXT);
    CREATE TABLE PhysicalServerView AS SELECT * FROM EntNetworkElementView WHERE 0;
    CREATE TABLE HuaweiStorageDevice AS SELECT * FROM EntNetworkElementView WHERE 0;
    CREATE TABLE FCSwitchDevice AS SELECT * FROM EntNetworkElementView WHERE 0;
    CREATE TABLE EntPonElement AS SELECT * FROM EntNetworkElementView WHERE 0;
    CREATE TABLE EntCollaborationElement AS SELECT * FROM EntNetworkElementView WHERE 0;
    INSERT INTO EntNetworkElementView VALUES
      ('private-a','t1','serial-a','同名交换机'), ('private-b','t1','serial-b','同名交换机');
    INSERT INTO EntCollaborationElement VALUES
      ('private-c','t1','duplicate','同名终端'), ('private-d','t1','duplicate','同名终端');
    CREATE TABLE T_CURRENT_ALARM (CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, MENAME TEXT,
      LOCATION TEXT, MEDN TEXT, MECATEGORY TEXT, TENANTID TEXT);
    BEGIN`);
  const insert = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?,?,?,?,?,?,?)');
  const expected = [];
  for (let n = 128; n >= 1; n--) {
    const csn = 780000 + n;
    const device = n % 2 ? 'private-a' : 'private-b';
    const what = n % 3 ? '链路质量下降' : '端口断开';
    const place = '站点-' + String(n).padStart(3, '0');
    // 同名设备分别经 ID、序列号命中。跨租户、缺失引用、重复序列号均保留告警入口。
    const origin = n === 5 ? '同名终端' : '同名交换机';
    const reference = n === 4 ? null : n === 5 ? 'duplicate' : n % 2 ? device : 'serial-b';
    insert.run(csn, what, origin, place, reference, n === 5 ? 'CollaborationElement' : 'NetworkElement', n === 3 ? 't2' : 't1');
    expected.push({ cells: [origin, place, what], alarm: { id: String(csn) },
      device: [3, 4, 5].includes(n) ? null : { id: device } });
  }
  db.exec('COMMIT');
  expected.reverse();
  backend = await createIntegration({ model, database });
  const service = createServiceHandler(backend, undefined, planTablePage);
  const resolve = source => service({ method: 'resolve', source, contextContractId: backend.options.contextContractId });
  const { tableAction: plan } = await resolve(draft);
  assert.equal(plan.total, expected.length);
  const read = (opts = {}, page = 0) => tableQuery(backend, draft, { ...plan, ...opts, internalDevices: true }, page, false);
  function checkPage(page, selection) {
    assert.equal(page.internalProfileColumn, 0);
    assert.equal(page.internalAlarmColumn, 2);
    assert.deepEqual(page.rows, selection.map(row => row.cells));
    assert.deepEqual(page.internalDevices, selection.map(row => row.device));
    assert.deepEqual(page.internalAlarms, selection.map(row => row.alarm));
  }
  function checkPublic(page) {
    for (const key of ['internalEntities','internalDevices', 'internalProfileColumn', 'internalAlarms', 'internalAlarmColumn'])
      assert.ok(!Object.hasOwn(page, key), key);
    assert.doesNotMatch(JSON.stringify(page), /private-|serial-b|780\d{3}/);
  }
  const first = read();
  checkPage(first, expected.slice(0, 25));
  checkPage(read({}, 5), expected.slice(125));
  const visible = tableQuery(backend, draft, plan, 0, false);
  checkPublic(visible);
  assert.deepEqual(visible.rows, first.rows);
  assert.deepEqual(visible.columns, first.columns);
  const sorted = { sort: [{ field: 'column_2', direction: 'desc' }], size: 10,
    search: '链路', columnFilters: [{ field: 'column_1', op: 'eq', value: '同名交换机' }] };
  const matches = expected.filter(r => r.cells[0] === '同名交换机' && r.cells[2] === '链路质量下降').reverse();
  const filtered = read(sorted, 1);
  assert.equal(filtered.total, matches.length);
  checkPage(filtered, matches.slice(10, 20));
  checkPage(read({ search: '站点-128' }), expected.slice(-1));
  for (const search of ['private-b', '780128']) assert.equal(read({ search }).total, 0);
  const facet = read({ facet: { field: 'column_3', search: '端口' } });
  checkPublic(facet);
  assert.deepEqual(facet.facet.values, ['端口断开']);

  // 同一张表里的其他字符串列不能靠别名或标题获得实体入口。
  const misleading = draft.replace('what:a.alarm_name, origin:a.alarm_source_name', 'alarm_name:a.location, device_name:a.location')
    .replace('$.origin, $.place, $.what]', '$.device_name, $.place, $.alarm_name], labels:{device_name:"设备名称", alarm_name:"告警名称"}');
  const { tableAction: other } = await resolve(misleading);
  checkPublic(tableQuery(backend, misleading, { ...other, internalDevices: true }, 0, false));

  backend.bridge.startProofs();
  const prepared = { ...plan, ...sorted, internalDevices: true };
  tableQuery(backend, draft, prepared, 1, true);
  const top = draft.replace('truncate(110)', 'top(10)');
  const small = draft.replace('a |> project', 'a |> filter(a.alarm_csn <= 780010) |> project');
  const group = `data events=query_remote! {
    let a=from(ic::CurrentAlarm::SOURCE);
    let g=a |> group_by({name:a.alarm_name});
    let rows=g |> project({name:g.name,n:count()});
    rows |> order_by(desc(rows.n)) |> top(2)
  }; answer tree! {Answer [Table(data=events)]};`;
  const snapshots = b => createServiceHandler(b, undefined, planTablePage, undefined, undefined, snapshotProfiles);
  for (const source of [top, small, group]) await snapshots(backend)({method:'check',source});
  replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
  backend.bridge.resetProofs();
  assert.deepEqual(tableQuery(replay, draft, structuredClone(prepared), 1, false), filtered);
  for (const source of [top, small, group]) {
    const result = await snapshots(replay)({method:'resolve',source,contextContractId:replay.options.contextContractId});
    const [block] = result.tableBlocks;
    assert.equal(block.plan, undefined);
    assert.equal(result.queries, 1);
    assert.equal(result.answer, (await resolve(source)).answer);
    assert.doesNotMatch(JSON.stringify([block.preview, result.answer, result.dataDocument]), /private-|780\d{3}|__dari_/);
    if (source === group) assert.equal(block.profiles, undefined);
    else {
      const rows = expected.slice(0, 10);
      assert.deepEqual(block.preview.rows, rows.map(row => row.cells));
      assert.deepEqual(block.profiles.internalEntities, [
        {domain:'alarm', index:2, ids:rows.map(row => row.alarm.id)},
        {domain:'device', index:0, ids:rows.map(row => row.device?.id ?? null),
          kinds:rows.map(row => row.device ? 'NetworkDevice' : null)}
      ]);
    }
  }
  console.log('告警与设备名称跳转通过，覆盖同名、缺失身份、分页、排序、搜索、筛选和模型回放');
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(directory);
}
