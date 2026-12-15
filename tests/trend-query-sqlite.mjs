import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check, resolve } from '../vendors/dari/packages/dari-core/src/index.ts';
import { createIntegration, preflightInteractions } from '../vendors/dari/packages/dari-model/src/index.ts';
import { planTrend, trendQuery } from '../vendors/dari/packages/dari-model/src/trend-query.ts';
import { seedTrends } from './fixtures/trend-data.mjs';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const source = readFileSync(new URL('fixtures/trend-comparison.dari', import.meta.url), 'utf8');
const temp = mkdtempSync(join(tmpdir(), 'ic-trend-query-'));
const database = join(temp, 'trends.sqlite');
const db = new DatabaseSync(database);
let backend;

// Derive a reference directly from the observations, independently of the
// model's buckets, timestamp groups, sample weighting and chart formatting.
function verify(records, result, { from, to, units }, startZone = '+08:00', endZone = startZone) {
  const hour = 3600000, day = 24 * hour;
  const start = Date.parse(from + 'T00:00:00' + startZone);
  const end = Date.parse(to + 'T00:00:00' + endZone) + day;
  const rows = records.filter(r => r.tenant === 'T1' && Date.parse(r.ts) >= start && Date.parse(r.ts) < end);
  for (const [unit, width] of [['hour', hour], ['day', day]]) {
    if (!units.includes(unit)) {
      assert.equal(result[unit], undefined);
      continue;
    }
    const bins = Array.from({ length: (end - start) / width }, () => []);
    for (const row of rows) bins[Math.floor((Date.parse(row.ts) - start) / width)].push(row);
    assert.equal(result[unit].length, bins.length);
    for (const [index, observations] of bins.entries()) {
      const point = result[unit][index];
      assert.equal(point.time, new Date(start + index * width).toISOString());
      for (const key of ['cpu', 'memory']) {
        const values = observations.map(row => row[key]).filter(value => value !== null);
        const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
        const label = point.time + ' ' + key;
        assert.equal(point[key + 'Samples'], values.length, label);
        assert.ok(Math.abs(point[key] - mean) < 1e-8, label + ' expected ' + mean + ', received ' + point[key]);
      }
    }
  }
}

function resolveLines(draft) {
  const program = check(draft, backend.checker, backend.options);
  if (draft === source) assert.match(preflightInteractions(program), /两图同步日期和独立采样/);
  const lines = [];
  const run = resolve(program, {}, {
    model: backend.executor, contextContractId: backend.options.contextContractId,
    onLineBlock: line => lines.push(line),
  });
  assert.equal(run.queries, 1);
  assert.equal(lines.length, 2);
  return lines;
}

async function replay(selection, draft = source) {
  // The execution worker receives the captured proofs and a cloned selection.
  backend.bridge.startProofs();
  let reader;
  try {
    assert.equal(trendQuery(backend, selection, true, draft), undefined);
    const proofs = structuredClone(backend.bridge.proofs());
    reader = await createIntegration({ database, proofs });
    return trendQuery(reader, structuredClone(selection), false, draft);
  } finally {
    backend.bridge.resetProofs();
    await reader?.close();
  }
}

try {
  const records = seedTrends(db);
  backend = await createIntegration({ model, database });
  const lines = resolveLines(source);
  const [cpu, memory] = lines.map(line => planTrend(line));
  assert.ok(cpu && memory);
  // Include dates on both sides of the original start date, with observations
  // outside the selection at both ends. Read 522 timestamp groups in two batches.
  const mixed = { plan: cpu, from: '2026-11-25', to: '2026-12-12', units: ['day', 'hour'], maxRows: 1000 };
  const result = await replay(mixed);
  verify(records, result, mixed);
  assert.equal(result.stats.queries, 1);
  assert.equal(result.stats.rows, 522);
  assert.equal(result.stats.batches, 2);

  const daily = { plan: memory, from: '2026-10-31', to: '2026-12-14', units: ['day'], maxRows: 45 };
  const days = await replay(daily);
  verify(records, days, daily);
  assert.equal(days.stats.rows, 45);
  assert.equal(days.stats.batches, 1);

  const hourly = { plan: cpu, from: '2026-12-10', to: '2026-12-10', units: ['hour'], maxRows: 100 };
  verify(records, await replay(hourly), hourly);
  await assert.rejects(replay({ ...hourly, maxRows: 12 }), error => {
    assert.equal(error.message, 'Trend row budget');
    assert.equal(error.stats.rows, 12);
    return true;
  });
  await assert.rejects(replay({ ...hourly, units: ['raw'] }), /Invalid trend units/);
  await assert.rejects(replay({ ...hourly, to: '2026-12-09' }), /Invalid range/);
  await assert.rejects(replay({ ...hourly, plan: { ...cpu, range: { ...cpu.range, zone: 'UTC' } } }), /Trend range changed/);

  // New York repeats 01:00 on November 1. Neither occurrence can overwrite the other.
  const fallback = source.replace('Asia/Shanghai', 'America/New_York')
    .replace('2026-12-07T16:00', '2026-11-01T04:00').replace('2026-12-14T16:00', '2026-11-02T05:00');
  const repeat = { ...hourly, plan: planTrend(resolveLines(fallback)[0]), from: '2026-11-01', to: '2026-11-01' };
  const hours = await replay(repeat, fallback);
  assert.equal(hours.hour.length, 25);
  verify(records, hours, repeat, '-04:00', '-05:00');

  // A hidden grouping key or another aggregate must not opt into automatic sampling.
  for (const draft of [
    source.replace('group_by({day:', 'group_by({tenant: k.device_kpi_tenant_id, day:'),
    source.replace('cpu: avg(k.device_cpu_sample)', 'cpu: max(k.device_cpu_sample)'),
  ]) {
    assert.equal(planTrend(resolveLines(draft)[0]), undefined);
  }
  console.log('IC trends passed for day/hour, sample-weighted means, scoped dates, two batches, budget and unsupported shapes');
} finally {
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(temp);
}
