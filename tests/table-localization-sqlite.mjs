// Model -> Dari preview -> proof replay -> both sides of the page boundary.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const source = readFileSync(new URL('./fixtures/alarms-localized.dari', import.meta.url), 'utf8');
const temp = mkdtempSync(join(tmpdir(), 'ic-locale-'));
const database = join(temp, 'sample.sqlite');
const db = new DatabaseSync(database);
let backend, replay;
try {
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(`CREATE TABLE T_CURRENT_ALARM (
    CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, OCCURUTC INTEGER, LATESTOCCURUTC INTEGER,
    SEVERITY INTEGER, CLEARED INTEGER, MECATEGORY TEXT, MONAME TEXT, LOCATION TEXT
  )`);
  const insert = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?,?,?,?,?,?,?,?,?)');
  for (let i = 1; i <= 131; i++) {
    const time = 1733011200000 + i * 1000;
    insert.run(i, 'Major', time, time, i === 1 ? null : 2, i % 2, i === 1 ? 'Unexpected' : 'EntPonElement', 'ID-' + i, 'Server');
  }
  backend = await createIntegration({ model, database });
  const handler = createServiceHandler(backend, undefined, planTablePage);
  const run = (draft, locale) => handler({
    method: 'resolve', source: draft, locale, contextContractId: backend.options.contextContractId,
    context: { timeZone: 'America/New_York' }, clientTimeZoneStatus: 'resolved',
  });
  const { answer, tableAction: plan } = await run(source);
  const zh = ['告警名称', '级别', '资源类型', '设备/对象', '位置', '首次发生 ↓', '最近发生', '状态'];
  const en = ['Alarm name', 'Severity', 'Resource type', 'Device/object', 'Location', 'First occurrence ↓', 'Last occurrence', 'Status'];
  assert.ok(answer.includes(zh.join(' | ')));
  assert.ok(answer.includes('Major | 重要 | PON 网元 | ID-131 | Server'));
  assert.ok(!answer.includes('America/New_York'));
  const english = await run(source, 'en-US');
  assert.ok(english.answer.includes(en.join(' | ')));
  assert.ok((await run(source, 'zh-CN')).answer.includes(zh.join(' | ')));
  backend.bridge.startProofs();
  tableQuery(backend, source, plan, 0, true);
  const proofs = structuredClone(backend.bridge.proofs());
  const labels = proofs.displayLabels;
  assert.ok(labels?.some(item => item.member === 'resource_kind' && item.values?.length === 8));
  await assert.rejects(createIntegration({ database, proofs: { ...proofs, displayLabels: [...labels, labels[0]] } }),
    /duplicate display label member/);
  await assert.rejects(createIntegration({ database, proofs: { ...proofs, displayLabels: [
    { ...labels[0], member: 'not_a_member' },
  ] } }), /display label member/);
  replay = await createIntegration({ database, proofs });
  let reads = 0;
  const reader = { ...replay, readOffset(...args) { reads++; return replay.readOffset(...args); } };
  const page = (n, action = plan) => tableQuery(reader, source, JSON.parse(JSON.stringify(action)), n, false);
  const next = page(1);
  assert.equal(reads, 1);
  assert.deepEqual(next.headers, zh);
  assert.deepEqual(next.localized['en-US'].headers, en);
  assert.deepEqual(next.rows[0].slice(0, 5), ['Major', '重要', 'PON 网元', 'ID-106', 'Server']);
  assert.equal(next.rows[0][7], '未清除');
  assert.equal(next.localized['en-US'].rows[0][7], 'Uncleared');
  assert.ok(next.rows[0][5].endsWith('[Asia/Shanghai]'));
  const other = page(1, english.tableAction);
  assert.deepEqual(other.rows, next.localized['en-US'].rows);
  assert.deepEqual(other.localized['zh-CN'].rows, next.rows);
  const tail = page(5);
  assert.equal(tail.rows.length, 6);
  assert.equal(tail.rows.at(-1)[1], '');
  assert.equal(tail.rows.at(-1)[2], '未知');
  assert.equal(tail.localized['en-US'].rows.at(-1)[2], 'Unknown');
  const overrides = source.replace('answer tree!', 'data names = [{value: ic::AlarmSeverity::Major, label: "P2"}];\nanswer tree!')
    .replace('formats: {firstSeen: time_format, lastSeen: time_format}',
      'labels: {severity: "Priority", firstSeen: "T"}, value_labels: {severity: $.severity.lookup!(names) |> unwrap_or("N/A")}');
  const changed = await run(overrides);
  const rendered = tableQuery(backend, overrides, changed.tableAction, 1, false);
  for (const projection of [rendered, rendered.localized['en-US']]) {
    assert.equal(projection.headers[1], 'Priority');
    assert.equal(projection.headers[5], 'T ↓');
    assert.equal(projection.rows[0][1], 'P2');
    assert.ok(projection.rows[0][5].endsWith('[America/New_York]'));
  }
  assert.equal(rendered.localized['en-US'].rows[0][2], 'PON network element');
  const hidden = source.replace('$.alarm, $.severity, $.kind, $.target, $.site, ', '');
  const hiddenResult = tableQuery(backend, hidden, (await run(hidden)).tableAction, 0, false);
  assert.equal(hiddenResult.headers.length, 3);
  assert.ok(!JSON.stringify(hiddenResult).includes('ID-131'));
  assert.equal(hiddenResult.localized['en-US'].rows[0].length, 3);
  const frozen = await run(source.replace('truncate(110)', 'top(10)'), 'en-US');
  assert.equal(frozen.tableAction, undefined);
  assert.ok(frozen.answer.includes(en.join(' | ')));
  const noLabels = await createIntegration({ database, proofs: { ...proofs, displayLabels: undefined } });
  try {
    assert.equal(noLabels.checker.displayLabels, undefined);
  } finally {
    await noLabels.close();
  }
  // Change the final row after the first 500-row read. An entire scan must
  // use one snapshot, while the next action must see the committed update.
  db.exec('BEGIN');
  for (let i = 132; i <= 1013; i++) {
    const time = 1733011200000 + i * 1000;
    insert.run(i, 'Major', time, time, 2, 0, 'EntPonElement', 'ID-' + i, 'Server');
  }
  db.exec('COMMIT');
  const all = (await run(source)).tableAction;
  const offsets = [];
  const concurrent = { ...backend, scanOffsets(plan, params, consume) {
    return backend.scanOffsets(plan, params, read => consume((offset, count) => {
      const batch = read(offset, count);
      assert.equal(batch.max_rows, 500);
      offsets.push(offset);
      if (!offset) db.exec("UPDATE T_CURRENT_ALARM SET MONAME='Edited' WHERE CSN=1");
      return batch;
    }));
  }};
  // All primary sort keys tie. Verify that retaining the short end of a
  // deep sorted page preserves the original deterministic tie order.
  const sorted = { ...all, sort: [{ field:'column_1', direction:'asc' }] };
  const before = tableQuery(concurrent, source, sorted, 40, false);
  assert.deepEqual(offsets, [0, 500, 1000]);
  assert.deepEqual(before.rows.map(r=>r[3]), Array.from({length:13}, (_, i) => 'ID-' + (13-i)));
  assert.equal(tableQuery(backend, source, sorted, 40, false).rows.at(-1)[3], 'Edited');
  assert.equal(tableQuery(backend, source, { ...all, search:'Edited' }, 0, false).total, 1);
  console.log('IC localized table passed: bilingual preview, one read per page, visible columns and coherent bounded multi-batch scans');
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  rmSync(temp, { recursive: true, force: true });
}
