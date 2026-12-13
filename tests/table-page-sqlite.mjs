// Exercise model proof replay and SQLite offsets across the DARI preview boundary.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const draft = `
data zone = TimeZone("Asia/Shanghai");
data page = query_remote! {
    let a = from(ic::CURRENT_ALARM);
    let active = a |> filter((a.alarm_cleared == ic::AlarmCleared::Uncleared) |> unwrap_or(False));
    let rows = active |> project({ hidden: a.alarm_csn, alarm: a.alarm_name,
        firstSeen: to_datetime_utc(a.alarm_occur_utc_raw), cleared: a.alarm_cleared });
    rows |> order_by(desc(rows.firstSeen)) |> truncate(110)
};
data statuses = [{value: ic::AlarmCleared::Uncleared, label: "未清除"}];
data format = { time_zone: zone, date_style: DateStyle::DateTime };
answer tree! { Answer [
    h1 [Lit(value = "当前告警")],
    Table(data = page, spec = {
        columns: [$.alarm, $.firstSeen, $.cleared],
        labels: { alarm: "告警名称", firstSeen: "首次发生", cleared: "状态" },
        formats: { firstSeen: format },
        value_labels: { cleared: $.cleared.lookup!(statuses) |> unwrap_or("未知") }
    })
] };`;

async function verify(database, source, expected) {
  const backend = await createIntegration({ model, database });
  let replay;
  try {
    const service = createServiceHandler(backend, undefined, planTablePage);
    const query = source => service({ method: 'resolve', source, contextContractId: backend.options.contextContractId });
    const { tableAction: plan, answer } = await query(source);
    assert.ok(plan && answer.includes(plan.original));
    assert.match(plan.original, /展示 110 条/);
    assert.ok(plan.total > 150);
    if (expected) {
      assert.equal(plan.total, expected.length);
      assert.equal((await query(source.replace('truncate(110)', 'top(110)'))).tableAction, undefined);
      // A leading snapshot must not hide either independently projected detail table.
      const mixed = source.replace('answer tree! { Answer [', `
data summary = table([{message: "已筛选"}]);
answer tree! { Answer [
    Table(data = summary),
    Table(data = page, spec = { columns: [$.alarm] }),`);
      const { tableBlocks: blocks, tableAction } = await query(mixed);
      assert.equal(tableAction, undefined);
      assert.deepEqual(blocks.map(b => [b.ordinal, Boolean(b.plan), b.total]), [
        [1, false, 1], [2, true, expected.length], [3, true, expected.length]
      ]);
      assert.deepEqual(blocks[0].preview.rows, [['已筛选']]);
      for (const [i, width] of [[1, 1], [2, 3]]) {
        const page = tableQuery(backend, mixed, blocks[i].plan, 5, false);
        assert.equal(page.headers.length, width);
        assert.ok(page.rows.every(row => row.length === width));
        assert.deepEqual(page.rows.map(row => row[0]), expected.slice(125, 150));
      }
    }

    backend.bridge.startProofs();
    assert.equal(tableQuery(backend, source, plan, 0, true), undefined);
    replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
    const read = page => tableQuery(replay, source, JSON.parse(JSON.stringify(plan)), page, false);
    const firstSix = Array.from({ length: 6 }, (_, page) => read(page));
    const rows = firstSix.flatMap(response => response.rows);
    assert.equal(rows.length, 150);
    assert.equal(new Set(rows.map(row => JSON.stringify(row))).size, 150);
    assert.deepEqual(read(4), firstSix[4]);
    const lastPage = Math.ceil(plan.total / 25) - 1;
    const last = read(lastPage);
    assert.equal(last.rows.length, plan.total - 25 * lastPage);
    for (const invalid of [-1, 0.5, '2', lastPage + 1, 1e10]) assert.throws(() => read(invalid), /Invalid table page/);
    if (expected) {
      assert.deepEqual(firstSix[0].headers, ['告警名称', '首次发生 ↓', '状态']);
      const all = [...rows, ...last.rows];
      assert.deepEqual(all.map(row => row[0]), expected);
      assert.ok(all.every(row => row.length === 3 && row[2] === '未清除' && row[1].includes('Asia/Shanghai')));
      assert.throws(() => tableQuery(replay, source, { ...plan, name: 'other' }, 0, false), /Table source changed/);
    }
    console.log('Table paging passed: total=%d, unique first six=150, previous=OK, last=%d', plan.total, last.rows.length);
  } finally {
    await replay?.close();
    await backend.close();
  }
}

// Optional read-only verification against an existing demo database and its Answer draft.
if (process.argv[3] && process.argv[4]) {
  await verify(process.argv[3], readFileSync(process.argv[4], 'utf8'));
} else {
  const temp = mkdtempSync(join(tmpdir(), 'ic-page-'));
  const database = join(temp, 'alarms.sqlite');
  const db = new DatabaseSync(database);
  try {
    // Reverse insert order and tie the timestamps across page boundaries. Cleared rows
    // are interspersed and must remain filtered even beyond the 110-row preview.
    db.exec('CREATE TABLE T_CURRENT_ALARM (CSN INTEGER NOT NULL, ALARMNAME TEXT, OCCURUTC INTEGER NOT NULL, CLEARED INTEGER)');
    const insert = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?, ?, ?, ?)');
    for (let i = 211; i > 0; i--) insert.run(i, '告警 ' + i, 1733011200000 + (i % 3) * 60000, Number(i % 4 === 0));
    const expected = db.prepare('SELECT ALARMNAME FROM T_CURRENT_ALARM WHERE CLEARED=0 ORDER BY OCCURUTC DESC, CSN ASC').all();
    await verify(database, draft, expected.map(row => row.ALARMNAME));
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
}
