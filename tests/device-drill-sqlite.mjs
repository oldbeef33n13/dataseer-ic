// Exercise the IC model and its SQLite bindings without touching a deployed database.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seedDevices } from './fixtures/device-samples.mjs';
import { check, resolve } from '../vendors/dari/packages/dari-core/src/index.ts';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, deviceQuery, planDeviceDrill, profileQuery } from '../vendors/dari/packages/dari-model/src/index.ts';
import { bindRange, dateRange, rebindDates } from '../vendors/dari/packages/dari-model/src/view-actions.ts';
import { inspectDrill, rulesFor } from '../vendors/dari/packages/dari-model/src/device-query.ts';
import { preflightInteractions } from '../vendors/dari/packages/dari-model/src/interaction-preflight.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
// Multiline substitutions below must also match fixtures checked out with CRLF.
const fixture = name => readFileSync(new URL('fixtures/' + name + '.dari', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const draft = fixture('site-cpu');
const memoryDraft = fixture('site-memory');
const storageDraft = fixture('storage-memory');
const deviceMeansDraft = fixture('storage-device-means');
const classDraft = fixture('class-memory');
const multiDraft = fixture('class-site-memory');
const temp = mkdtempSync(join(tmpdir(), 'ic-device-drill-'));
const database = join(temp, 'samples.sqlite');
const db = new DatabaseSync(database);
let integration;

function query(source, rebind) {
  const program = check(source, integration.checker, integration.options);
  let plan, range;
  const result = resolve(program, {}, {
    model: integration.executor, contextContractId: integration.options.contextContractId,
    context: { epochMillis: Date.parse('2026-12-05T08:00:00.000Z') },
    bindParameters: rebind && rebindDates(rebind),
    onLine: line => { plan = planDeviceDrill(line); range = dateRange(line); },
  });
  assert.equal(result.queries, 1);
  return { chart: result.interactionChart, plan, range, source };
}
function click({ plan, source }, index, target = plan.targets.length === 1 ? plan.targets[0] : undefined) {
  const { points, targets, ...rest } = plan;
  return deviceQuery(integration, source, { ...rest, point: points[index], target }, false);
}
function inspect(source, axes = { x: 'day', series: 'category', value: 'memory' }, view = 'chart_1') {
  const program = check(source, integration.checker, integration.options);
  return inspectDrill(program.bindings.get('daily'), axes, rulesFor(program.interactions, 'daily', axes.value, view));
}
// Match DSH's split execution. Re-check the selection with the worker proofs
// only, including the extra predicates bound for a second-level lookup.
async function replayClick(source, selection) {
  integration.bridge.startProofs();
  let replay;
  try {
    deviceQuery(integration, source, selection, true);
    replay = await createIntegration({ database, proofs: structuredClone(integration.bridge.proofs()) });
    return deviceQuery(replay, source, structuredClone(selection), false);
  } finally {
    integration.bridge.resetProofs();
    await replay?.close();
  }
}
function near(value, expected) {
  assert.ok(Math.abs(value - expected) < 1e-9, value + ' vs ' + expected);
}
function direct(source) {
  return source.replace(/\n +\|> connect[^\n]+/g, '').replace('.as!(k)', '.as!(k);')
    .replace('id: s.site_id, site: s.site_name', 'site: k.project_id')
    .replace('id: keyed.id, ', '').replace('asc(g.id)', 'asc(g.site)');
}
function verifyPoints(result, metric, expected, points = 10, target = 'device') {
  assert.equal(result.plan.metric, metric);
  assert.equal(result.chart.rows.length, points);
  for (const [index, row] of result.chart.rows.entries()) {
    const point = result.plan.points[index];
    if (row.value === null) {
      assert.equal(point, null);
      continue;
    }
    const page = click(result, index, target);
    const entries = target === 'site' ? page.sites : page.devices;
    const checkRows = expected.all(point.group, row.category);
    assert.equal(page.truncated, false);
    assert.equal(entries.length, checkRows.length);
    let samples = 0, sum = 0;
    for (const [n, entry] of entries.entries()) {
      const ref = checkRows[n];
      assert.equal(entry.id, ref.id);
      if (ref.name) assert.equal(entry.name, ref.name);
      near(entry.mean, ref.mean);
      assert.equal(entry.samples, ref.samples);
      sum += entry.samples * entry.mean;
      samples += entry.samples;
    }
    assert.equal(samples, point.samples);
    near(sum / samples, row.value);
  }
}

try {
  const { device, sample } = seedDevices(db);
  db.exec(`
    CREATE TABLE StorageDeviceKPI(resId TEXT, tenantId TEXT, ts TEXT, cpuusage REAL, memoryusage REAL,
      projectId TEXT, parentId TEXT, PRIMARY KEY(resId, tenantId, ts));
    INSERT INTO StorageDeviceKPI(resId, tenantId, ts, cpuusage, memoryusage) VALUES
      ('HuaweiStorageDevice-1','T1','2026-12-03T15:59:59.000Z',80,60),
      ('HuaweiStorageDevice-1','T1','2026-12-03T16:00:00.000Z',10,75),
      ('HuaweiStorageDevice-1','T1','2026-12-04T08:00:00.000Z',20,90),
      ('FCSwitchDevice-2','T2','2026-12-04T01:00:00.000Z',NULL,0),
      ('HuaweiStorageDevice-3','T1','2026-12-04T03:00:00.000Z',90,NULL),
      ('HuaweiStorageDevice-1','T1','2026-12-04T16:00:00.000Z',99,99);
  `);
  integration = await createIntegration({ model, database });
  // No series dimension. Retain FC samples and keep their tenant attached
  // to the correct device even when sort order and the selected metric change.
  const storage = query(storageDraft);
  assert.equal(storage.plan.domain, 'storage');
  assert.equal(storage.plan.metric, 'memory');
  assert.deepEqual(storage.plan.targets, ['device']);
  assert.deepEqual(storage.chart.rows.map(r => [r.category, r.value]), [['2026-12-03', 60], ['2026-12-04', 55]]);
  assert.deepEqual(storage.plan.evidence[1], { samples: 3, related: [{ label: '去重设备', unit: '台', value: 3 }] });
  assert.equal(storage.range.to, '2026-12-04');
  const storageDay = storage.chart.rows[1].category;
  const storageView = query(storageDraft, bindRange(storage.range, { from: storageDay, to: storageDay }));
  assert.deepEqual(storageView.chart.rows, [storage.chart.rows[1]]);
  assert.deepEqual(click(storageView, 0), click(storage, 1));
  assert.equal(storage.plan.points[1].start, '2026-12-03T16:00:00.000Z');
  const pageForStorage = click(storage, 1);
  assert.deepEqual(pageForStorage.devices, [
    { id: 'HuaweiStorageDevice-1', mean: 82.5, samples: 2 },
    { id: 'FCSwitchDevice-2', mean: 0, samples: 1 },
  ]);
  assert.deepEqual(pageForStorage.internalTenants, ['T1','T2']);
  assert.throws(() => click({ ...storage, plan: { ...storage.plan, domain: 'network' } }, 1), /Device source changed/);
  const storageCpu = query(storageDraft.replaceAll('k.memory_usage','k.cpu_usage'));
  assert.equal(storageCpu.plan.metric, 'cpu');
  assert.deepEqual(click(storageCpu, 1).devices, [
    { id: 'HuaweiStorageDevice-3', mean: 90, samples: 1 },
    { id: 'HuaweiStorageDevice-1', mean: 15, samples: 2 },
  ]);
  const misleading = query(storageDraft.replace('count(k.memory_usage)', 'count(k.cpu_usage)')
    .replace('count_distinct(k.res_id)', 'count_distinct(k.tenant_id)'));
  assert.equal(misleading.plan.evidence[1], null);
  assert.equal(misleading.plan.points[1].samples, undefined);
  // A single plotted series does not prove a day-only grain. A hidden group
  // must never be dropped, even on a date where it happens to have one value.
  const hiddenGroup = storageDraft.replace('windows[29]', 'windows[28]')
    .replace('group_by({day:', 'group_by({tenant: k.tenant_id, day:');
  assert.equal(query(hiddenGroup).plan, undefined);
  const singleDraft = storageDraft.replace('ic::StorageDeviceKpi::SOURCE', 'ic::NetworkDeviceKpi::SOURCE')
    .replaceAll('k.memory_usage', 'k.device_memory_sample').replaceAll('k.ts', 'k.device_kpi_ts_raw')
    .replace('k.res_id', 'k.device_kpi_res_id')
    .replace('windowed |> group_by', 'windowed |> filter(k.device_kpi_tenant_id == ic::TenantId("T1")) |> group_by');
  const single = query(singleDraft);
  assert.equal(single.plan.domain, 'network');
  assert.equal(single.plan.points.length, 5);
  assert.equal(single.plan.points[4].group, undefined);
  assert.equal(single.plan.evidence[4].samples, 11);
  assert.deepEqual(click(single, 4).devices.map(r => r.id), ['D05', 'D01', 'D06', 'D03', 'D07', 'D04']);
  const singleCpu = query(singleDraft.replaceAll('k.device_memory_sample', 'k.device_cpu_sample'));
  assert.equal(singleCpu.plan.metric, 'cpu');
  assert.deepEqual(click(singleCpu, 4).devices.map(r => r.id), ['D01', 'D02', 'D03', 'D07', 'D06', 'D04']);
  const expected = db.prepare(`SELECT resId AS id, avg(cpuUsage) AS mean, count(cpuUsage) AS samples
    FROM NetworkDeviceKPI WHERE projectId=? AND date(ts,'+8 hours')=? AND cpuUsage IS NOT NULL
    GROUP BY tenantId, resId ORDER BY mean DESC, id`);
  for (const source of [draft, direct(draft)]) {
    const result = query(source);
    verifyPoints(result, 'cpu', expected);
    assert.equal(result.chart.rows[8].value, 84.18);
    const { devices } = click(result, 8);
    assert.deepEqual(devices.map(d => d.samples), [1, 3, 4, 1]);
    assert.equal(devices.at(-1).mean, 0);
    if (source === draft) assert.equal(devices[0].name, '接入交换机一');
  }

  const memoryExpected = db.prepare(`SELECT resId AS id, avg(memUsage) AS mean, count(memUsage) AS samples
    FROM NetworkDeviceKPI WHERE projectId=? AND date(ts,'+8 hours')=? AND tenantId='T1' AND memUsage IS NOT NULL
    GROUP BY tenantId, resId ORDER BY mean DESC, id`);
  const memory = query(memoryDraft);
  assert.deepEqual(memory.plan.evidence[8], { samples: 8, related: [{ label: 'CPU 均值', unit: '%', value: 84.18 }] });
  for (const result of [memory, query(direct(memoryDraft))]) {
    verifyPoints(result, 'memory', memoryExpected);
    assert.equal(result.chart.rows[8].value, 60);
    const { devices } = click(result, 8);
    assert.deepEqual(devices.map(d => [d.id, d.mean, d.samples]),
      [['D05', 90, 2], ['D01', 75, 2], ['D03', 50, 3], ['D04', 0, 1]]);
  }
  const partialMemory = query(memoryDraft.replace('29T16:00', '29T18:00'));
  assert.equal(click(partialMemory, 0).devices.reduce((n, d) => n + d.samples, 0), 4);
  // Switch a single projection, keeping the same title, filters and both pairs of aggregates.
  const paired = query(memoryDraft.replace('value: $.reading', 'value: $.cpu'));
  const intervals = plan => plan.points.map(({group, start, end}) => [group, start, end]);
  assert.deepEqual(intervals(paired.plan), intervals(memory.plan));
  assert.equal(paired.plan.metric, 'cpu');
  assert.deepEqual(paired.plan.evidence[8], { samples: 9, related: [{ label: '内存均值', unit: '%', value: 60 }] });
  assert.equal(paired.plan.points[8].samples, 9);
  assert.equal(click(paired, 8).devices[0].id, 'D01');
  paired.plan.metric = 'memory';
  assert.throws(() => click(paired, 8), /Device source changed/);
  const uncounted = query(memoryDraft.replace(', valid: count(k.device_memory_sample)', ''));
  assert.equal(uncounted.plan.points[8].samples, undefined);
  assert.equal(click(uncounted, 8).devices[0].id, 'D05');
  assert.equal(query(memoryDraft.replace('avg(k.device_memory_sample)', 'max(k.device_memory_sample)')).plan, undefined);

  // The same three local days and population are used for both metrics. Each
  // class may cover multiple source codes and devices from different sites.
  const classes = { Lsw: '交换机', Router: '路由器', Firewall: '防火墙', Ap: '无线接入点' };
  const daily = query(classDraft);
  const dailyCpu = query(classDraft.replace('value: $.memory', 'value: $.cpu'));
  const classComparison = (field, bySite = false) => db.prepare(`
      SELECT ${bySite ? 's.SITE_ID AS id, s.NAME AS name' : 'k.resId AS id'},
             avg(k.${field}) AS mean, count(k.${field}) AS samples
      FROM NetworkDeviceKPI k JOIN EntNetworkElementView d ON k.resId=d.id
      ${bySite ? 'JOIN V_SITE s ON d.projectId=s.SITE_ID' : ''}
      WHERE (CASE WHEN d.classification IN ('LSW','ne.category.switch') THEN 'Lsw'
                  WHEN d.classification IN ('AR','ne.category.router') THEN 'Router'
                  WHEN d.classification='AP' THEN 'Ap' WHEN d.classification='FW' THEN 'Firewall' END)=?
        AND date(k.ts,'+8 hours')=? AND k.tenantId='T1' AND k.${field} IS NOT NULL
      GROUP BY k.tenantId, ${bySite ? 's.SITE_ID, s.NAME' : 'k.resId'} ORDER BY mean DESC, id`);
  for (const [result, metric, field] of [[daily, 'memory', 'memUsage'], [dailyCpu, 'cpu', 'cpuUsage']]) {
    verifyPoints(result, metric, classComparison(field), 12);
    for (const [i, row] of result.chart.rows.entries()) {
      const point = result.plan.points[i];
      if (metric === 'cpu' && row.series === '无线接入点') {
        assert.equal(row.value, null);
        assert.equal(point, null);
        continue;
      }
      assert.equal(row.series, classes[point.group]);
      assert.ok(['2026-12-02', '2026-12-03', '2026-12-04'].includes(row.category));
      assert.equal(Date.parse(point.start), Date.parse(row.category + 'T00:00:00+08:00'));
      assert.equal(Date.parse(point.end) - Date.parse(point.start), 24 * 3600000);
    }
  }
  const switches = dailyCpu.chart.rows.findIndex(r => r.category === '2026-12-04' && r.series === '交换机');
  // Calendar day labels inherit the checked bucket's parameter, even when
  // the displayed projection is renamed. Do not alter the raw instant used
  // by drill tickets or override a requested format.
  const implicitDay = multiDraft.replace(/,\s*formats: \{day: \{time_zone: zone, date_style: DateStyle::Date\}\}/, '')
    .replace('day: keyed.day','shownDay: keyed.day').replace('g.day','g.shownDay').replace('x: $.day','x: $.shownDay');
  function renderDates(source, timeZone) {
    const program = check(source, integration.checker, integration.options);
    let line;
    const result = resolve(program, {}, {
      model: integration.executor, contextContractId: integration.options.contextContractId, clientTimeZoneStatus: 'resolved',
      context: { epochMillis: Date.parse('2026-12-05T08:00:00.000Z'), timeZone },
      onLine: value => { line = value; },
    });
    assert.equal(result.queries, 1);
    return { result, line, source, plan: line && planDeviceDrill(line) };
  }
  const zonedSource = implicitDay.replace('data zone = TimeZone("Asia/Shanghai");','data ctx = context! { tz: Context::ClientTz };')
    .replace('CalendarUnit::Day, zone','CalendarUnit::Day, ctx.tz');
  const zoned = renderDates(zonedSource, 'Asia/Shanghai');
  assert.equal(zoned.line.chart.rows[switches].category, '2026-12-04');
  assert.equal(zoned.line.rows[switches].shownDay, '2026-12-03T16:00:00.000Z');
  assert.equal(zoned.line.spec.formats, undefined);
  assert.equal(zoned.plan.points[switches].start, '2026-12-03T16:00:00.000Z');
  assert.equal(dateRange(zoned.line).to, '2026-12-04');
  assert.match(zoned.result.dataDocument, /2026-12-04,/);
  assert.match(zoned.result.artifacts['chart_1.svg'], />2026-12-0[234]<\/text>/);
  assert.deepEqual(click(zoned, switches).sites.map(s => [s.id, s.samples]), [['S1',2],['S2',1]]);
  const fixedZone = renderDates(implicitDay, 'America/New_York');
  assert.deepEqual(fixedZone.line.chart.rows, zoned.line.chart.rows);
  const explicitUTC = renderDates('data utc = TimeZone("UTC");\n' + implicitDay.replace('x: $.shownDay',
    'formats: {shownDay: {time_zone: utc, date_style: DateStyle::Date}}, x: $.shownDay'), 'Asia/Shanghai');
  assert.equal(explicitUTC.line.chart.rows[switches].category, '2026-12-03');
  assert.deepEqual(explicitUTC.plan.points, zoned.plan.points);
  const timestamp = renderDates(implicitDay.replace(
    'calendar_bucket(k.device_kpi_ts_raw, CalendarUnit::Day, zone)', 'k.device_kpi_ts_raw'), 'Asia/Shanghai');
  assert.match(timestamp.result.dataDocument, /\d\d:\d\d:\d\d.*\[UTC\]/);
  assert.deepEqual(click(dailyCpu, switches).devices.map(d => d.id).sort(), ['D01', 'D02', 'D07']);
  assert.deepEqual(click(daily, switches).devices.map(d => d.id).sort(), ['D01', 'D07']);
  assert.equal(dailyCpu.plan.points.filter(Boolean).length, 9);
  assert.equal(daily.plan.points.filter(Boolean).length, 12);
  const raw = classDraft.replace('d.device_class)', 'd.device_class_raw)').replace(/^ +value_labels:.*$/m, '');
  assert.equal(query(raw).plan, undefined);

  // A class/day that traverses both device and site has two valid breakdowns.
  // Preferences narrow the choices without changing the original line or its filters.
  const automatic = query(multiDraft.replace(/interaction![\s\S]*?answer tree!/, 'answer tree!'));
  const sites = query(multiDraft);
  const devices = query(multiDraft.replace('by: ic::Site::SOURCE', 'by: ic::NetworkDevice::SOURCE'));
  assert.deepEqual(automatic.plan.targets, ['device', 'site']);
  assert.deepEqual(sites.plan.targets, ['site']);
  assert.deepEqual(devices.plan.targets, ['device']);
  assert.deepEqual(automatic.chart.rows, daily.chart.rows);
  assert.deepEqual(sites.chart.rows, automatic.chart.rows);
  assert.deepEqual(devices.chart.rows, automatic.chart.rows);
  assert.throws(() => click(automatic, switches), /Invalid drill target/);
  assert.throws(() => click(automatic, switches, 'other'), /Invalid drill target/);
  assert.throws(() => click(sites, switches, 'device'), /Invalid drill target/);
  assert.throws(() => click(devices, switches, 'site'), /Invalid drill target/);
  assert.deepEqual(click(automatic, switches, 'device'), click(devices, switches));
  assert.deepEqual(click(automatic, switches, 'site'), click(sites, switches));
  verifyPoints(sites, 'memory', classComparison('memUsage', true), 12, 'site');
  verifyPoints(devices, 'memory', classComparison('memUsage'), 12);
  assert.deepEqual(click(sites, switches).sites.map(s => [s.id, s.mean, s.samples]),
    [['S1', 75, 2], ['S2', 44, 1]]);
  const preferSites = query(multiDraft.replace('by: ic::Site::SOURCE', 'by: ic::Site::SOURCE, mode: prefer'));
  assert.deepEqual(preferSites.plan.targets, ['site', 'device']);
  assert.equal(preferSites.plan.preferred, true);
  assert.deepEqual(click(preferSites, switches, 'device'), click(devices, switches));
  assert.equal(query(multiDraft.replace('by: ic::Site::SOURCE', 'by: ic::Site::SOURCE, mode: off')).plan, undefined);
  const pathDraft = multiDraft.replace('drill_down(by: ic::Site::SOURCE)', 'drill_path(by: [ic::Site::SOURCE, ic::NetworkDevice::SOURCE])');
  const path = query(pathDraft);
  assert.equal(path.plan.path, true);
  assert.deepEqual(path.plan.targets, ['site']);
  assert.throws(() => click(path, switches, 'device'), /Invalid drill target/);
  const parentPage = click(path, switches);
  assert.deepEqual(parentPage.sites, click(sites, switches).sites);
  assert.equal(parentPage.internalSelections.length, 2);
  assert.ok(!click(sites, switches).internalSelections);
  const [firstSite, secondSite] = parentPage.internalSelections;
  assert.deepEqual(firstSite.parentSite, { id: 'S1', tenant: 'T1' });
  assert.deepEqual(secondSite.parentSite, { id: 'S2', tenant: 'T1' });
  assert.deepEqual(firstSite.point, { ...path.plan.points[switches], mean: 75, samples: 2 });
  assert.deepEqual(deviceQuery(integration, pathDraft, firstSite, false).devices.map(d => [d.id, d.mean, d.samples]),
    [['D01', 75, 2]]);
  assert.deepEqual(deviceQuery(integration, pathDraft, secondSite, false).devices.map(d => d.id), ['D07']);
  assert.deepEqual(await replayClick(pathDraft, firstSite), deviceQuery(integration, pathDraft, firstSite, false));
  assert.throws(() => deviceQuery(integration, multiDraft, firstSite, false), /Invalid drill target/);
  assert.throws(() => deviceQuery(integration, pathDraft, { ...firstSite, target: 'site' }, false), /Invalid drill target/);
  for (const parentSite of [secondSite.parentSite, { ...firstSite.parentSite, tenant: 'T2' }]) {
    assert.throws(() => deviceQuery(integration, pathDraft, { ...firstSite, parentSite }, false), /match the selected aggregate/);
  }
  assert.equal(query(pathDraft.replace('ic::Site::SOURCE, ic::NetworkDevice::SOURCE', 'ic::NetworkDevice::SOURCE, ic::Site::SOURCE')).plan, undefined);
  const cpuSites = query(multiDraft.replace('on daily.memory', 'on daily.cpu')
    .replace('value: $.memory', 'value: $.cpu'));
  verifyPoints(cpuSites, 'cpu', classComparison('cpuUsage', true), 12, 'site');
  assert.equal(cpuSites.plan.points.filter(Boolean).length, 9);
  assert.deepEqual(click(cpuSites, switches).sites.map(s => [s.id, s.samples]), [['S1', 4], ['S2', 1]]);

  // Preflight must go through the real checker without reading a detail page.
  const checkOnly = { ...integration, executor: { ...integration.executor, execute() { assert.fail('unexpected detail read'); } } };
  for (const target of automatic.plan.targets) {
    const { points, targets, ...rest } = automatic.plan;
    assert.equal(deviceQuery(checkOnly, automatic.source, { ...rest, target, point: points[switches] }, true), undefined);
  }

  // The first line uses CPU from the same binding. The declaration selects the second line.
  const twoLines = multiDraft.replace(/LineChart\([\s\S]*?\n    }\)/, line =>
    line.replace('内存', 'CPU').replace('value: $.memory', 'value: $.cpu') + ',\n    ' + line);
  const second = query(twoLines);
  assert.equal(second.chart.id, 'chart_2');
  assert.deepEqual(second.chart.rows, sites.chart.rows);
  assert.deepEqual(second.plan.targets, ['site']);
  assert.deepEqual(click(second, switches), click(sites, switches));

  // Check the service receipt as well as the planner. Each warning must point to
  // the rejected token, including targets in the model that cannot refine the line.
  const handle = createServiceHandler(integration, planDeviceDrill);
  const submit = source => handle({ method: 'resolve', source, contextContractId: integration.options.contextContractId });
  const selected = await submit(twoLines);
  assert.deepEqual(selected.chartBlocks.map(({chart, plan}) => [chart.id, plan?.metric]),
    [['chart_1', 'cpu'], ['chart_2', 'memory']]);
  assert.deepEqual(selected.chartBlocks.map(b => b.plan.targets), [['device', 'site'], ['site']]);
  const views = twoLines.replace('on daily.memory', 'on daily.memory in detailed')
    .replace('value: $.cpu', 'value: $.memory')
    .replace('LineChart(data=daily', 'LineChart(view="both", data=daily')
    .replace('LineChart(data=daily', 'LineChart(view="detailed", data=daily');
  const scoped = await submit(views);
  assert.deepEqual(scoped.chartBlocks.map(({plan}) => [plan.view, plan.targets]), [
    ['both', ['device', 'site']], ['detailed', ['site']],
  ]);
  const [both, detailed] = scoped.chartBlocks.map(block => ({ ...block, source: views }));
  assert.deepEqual(click(both, switches, 'device'), click(devices, switches));
  assert.throws(() => click(detailed, switches, 'device'), /Invalid drill target/);
  assert.deepEqual(click(detailed, switches), click(sites, switches));
  const noDeclaration = twoLines.replace(/interaction![\s\S]*?(?=answer tree!)/, '');
  assert.equal(query(noDeclaration).plan.metric, 'cpu'); // Legacy single-line callback follows the primary chart.
  const independent = await submit(noDeclaration);
  assert.equal(independent.queries, 1);
  assert.deepEqual(independent.chartBlocks.map(({chart, plan}) => [chart.id, plan?.metric]),
    [['chart_1', 'cpu'], ['chart_2', 'memory']]);
  for (const {chart, plan} of independent.chartBlocks) {
    assert.deepEqual(plan.targets, ['device', 'site']);
    assert.equal(Number(plan.points[switches].mean.toPrecision(12)), chart.rows[switches].value);
  }
  for (const { source, plan } of [automatic, sites, devices, second]) {
    const receipt = await submit(source);
    assert.equal(receipt.queries, 1);
    assert.equal(receipt.warnings, undefined);
    assert.deepEqual(receipt.lineAction.targets, plan.targets);
  }
  for (const [source, token, unrelated] of [
    [multiDraft.replace('by: ic::Site::SOURCE', 'by: ic::NetworkDeviceKpi::SOURCE'), 'ic::NetworkDeviceKpi::SOURCE'],
    [multiDraft.replace('by: ic::Site::SOURCE', 'by: ic::MISSING'), 'ic::MISSING'],
    [multiDraft.replace('on daily.memory', 'on daily.unknown'), 'unknown', true],
    [multiDraft.replace('on daily.memory', 'on daily.cpu'), 'cpu', true],
    [multiDraft.replace('on daily.memory', 'on daily.memory { drill_down(by: ic::NetworkDevice::SOURCE); } on daily.memory'), 'ic::Site::SOURCE'],
    [multiDraft.replace(/\.as!\(d\)\s+\|> connect[^\n]+/, '.as!(d);'), 'ic::Site::SOURCE'],
  ]) {
    const receipt = await submit(source);
    assert.equal(receipt.queries, 1);
    assert.deepEqual(receipt.interactionChart.rows, automatic.chart.rows);
    if (unrelated) assert.deepEqual(receipt.lineAction.targets, ['device', 'site']);
    else assert.equal(receipt.lineAction, undefined);
    const location = /- L(\d+):(\d+)/.exec(receipt.warnings);
    assert.ok(location, receipt.warnings);
    const [, line, column] = location;
    const at = source.split('\n').slice(0, line - 1).join('\n').length + Number(column);
    assert.ok(at > source.indexOf('interaction!') && at < source.indexOf('answer tree!'), receipt.warnings);
    assert.ok(source.startsWith(token, at), receipt.warnings);
    if (!unrelated) assert.throws(() => click({ ...sites, source }, switches), /Invalid drill target/);
  }

  const partial = query(draft.replace('29T16:00', '29T18:00'));
  assert.equal(click(partial, 0).devices.reduce((n,d) => n + d.samples, 0), 5);
  const omitted = query(draft.replace(', samples: count(k.device_cpu_sample)', ''));
  assert.equal(click(omitted, 8).devices.length, 4);
  const stale = query(draft);
  stale.plan.points[8].samples++;
  assert.throws(() => click(stale, 8), /match the selected aggregate/);
  assert.equal(query(draft.replace('avg(k.device_cpu_sample)', 'max(k.device_cpu_sample)')).plan, undefined);
  assert.equal(query(draft.replace('id: s.site_id, ', '').replace('id: keyed.id, ', '')
    .replace('asc(g.id)', 'asc(g.site)')).plan, undefined);

  // Only one point, spanning a 23-hour day in the source time zone.
  sample.run('D01', 'T1', '2026-03-08T12:00:00.000Z', 25, null, 'S1', '接入交换机一');
  const march = query(draft.replace('Asia/Shanghai', 'America/New_York')
    .replace('2026-11-29T16', '2026-03-08T05').replace('2026-12-04T16', '2026-03-09T04'));
  const day = march.plan.points[0];
  assert.equal(Date.parse(day.end) - Date.parse(day.start), 23 * 3600000);
  assert.equal(click(march, 0).devices[0].mean, 25);

  // Tenant constraints are independent of each other and of the site lookup.
  // A T1 device at someone else's site must survive the device-only scope.
  // A T2 device at our site must not survive either tenant check on the device.
  db.exec(`
    CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY, TENANT_NAME TEXT);
    INSERT INTO V_TENANT VALUES ('T1','一号租户'), ('T2','二号租户');
    INSERT INTO V_SITE VALUES ('S3','外部站点','T2');
  `);
  for (const [id,tenant,site,values] of [
    ['A11','T1','S1',[20,40]], ['A12','T1','S2',[60]], ['A13','T1','S3',[0]], ['A14','T2','S1',[99]]
  ]) {
    device.run(id, id, tenant, site, 'LSW');
    for (const [hour, reading] of values.entries()) {
      sample.run(id, tenant, '2026-02-02T0' + hour + ':00:00.000Z', reading, reading, site, id);
    }
  }
  sample.run('A11','T1','2026-02-01T00:00:00.000Z',12,12,'S1','A11');
  sample.run('A14','T2','2026-02-01T00:00:00.000Z',89,89,'S1','A14');
  const siteJoin = '|> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE)).as!(s)';
  const siteTenant = siteJoin + `
        |> connect(deny_none(ic::SITE_BELONGS_TO_TENANT)).as!(t)
        |> filter((contains(t.tenant_name, "一号租户")) |> unwrap_or(False))`;
  const owns = '|> filter(exists(ic::NETWORK_DEVICE_BELONGS_TO_TENANT, d, dt, (dt.tenant_name == "一号租户") |> unwrap_or(False)))';
  const byClass = multiDraft.replace('2026-12-01T16', '2026-01-31T16').replace('2026-12-04T16', '2026-02-02T16')
    .replace('let linked', 'let dt = from(ic::Tenant::SOURCE);\n    let linked')
    .replace('|> filter(k.device_kpi_tenant_id == ic::TenantId("T1"))', '|> filter(is_some(k.device_memory_sample))');
  const bothTenants = byClass.replace(siteJoin, siteTenant + '\n        ' + owns)
    .replace('on daily.memory', 'on daily.memory in trend').replace('LineChart(', 'LineChart(view="trend", ');
  assert.deepEqual(inspect(bothTenants, undefined, 'trend'), { targets: ['site'] });
  const ownedSites = query(bothTenants);
  assert.deepEqual(ownedSites.chart.rows.map(r => r.value), [12,40]);
  assert.deepEqual(ownedSites.plan.targets, ['site']);
  const ownedRows = click(ownedSites, 1).sites;
  assert.deepEqual(ownedRows.map(r => [r.id,r.mean,r.samples]), [['S2',60,1],['S1',30,2]]);
  const alone = query(bothTenants, bindRange(ownedSites.range, { from:'2026-02-01', to:'2026-02-01' }));
  assert.equal(alone.range.to,'2026-02-01');
  assert.deepEqual(click(alone, 0).sites.map(r => [r.id,r.mean]), [['S1',12]]);
  const noCompanySite = byClass.replace(siteJoin, owns + '\n        ' + siteJoin);
  const anySite = query(noCompanySite);
  assert.deepEqual(click(anySite, 1).sites.map(r => [r.id,r.mean,r.samples]),
    [['S2',60,1],['S1',30,2],['S3',0,1]]);
  assert.equal(anySite.chart.rows[1].value,30);
  const parallel = noCompanySite.replace(owns, `|> connect(deny_none(ic::NETWORK_DEVICE_BELONGS_TO_TENANT), d, dt)
        |> filter((dt.tenant_name == "一号租户") |> unwrap_or(False))`)
    .replace(siteJoin, '|> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE), d, s)')
    .replace('let linked', 'let s = from(ic::Site::SOURCE);\n    let linked')
    .replace('drill_down(by: ic::Site::SOURCE)', 'drill_down(by: ic::Site::SOURCE, mode: prefer)');
  const parallelResult = query(parallel);
  assert.equal(parallelResult.plan.preferred,true);
  assert.deepEqual(inspect(parallel), { targets:['site','device'] });
  assert.deepEqual(click(parallelResult, 1, 'site'), click(anySite, 1));
  assert.deepEqual(click(parallelResult, 1, 'device').devices.map(r=>r.id), ['A12','A11','A13']);
  const scopedPath = noCompanySite.replace('drill_down(by: ic::Site::SOURCE)', 'drill_path(by: [ic::Site::SOURCE, ic::NetworkDevice::SOURCE])');
  const selectedSites = click(query(scopedPath), 1).internalSelections;
  assert.deepEqual((await replayClick(scopedPath, selectedSites[1])).devices.map(r=>r.id), ['A11']);
  assert.deepEqual((await replayClick(scopedPath, selectedSites[2])).devices.map(r=>r.id), ['A13']);
  const noSite = noCompanySite.replace(siteJoin,'');
  assert.match(inspect(noSite).reason, /站点/);
  assert.equal(query(noSite).plan, undefined);
  assert.match(inspect(noCompanySite.replace('avg(k.device_memory_sample)','max(k.device_memory_sample)')).reason,/峰值/);
  assert.deepEqual(inspect(noCompanySite.replace('by: ic::Site::SOURCE','by: ic::Site::SOURCE, mode: off')), {targets:[]});
  const boardSource = noCompanySite.replace('ic::NetworkDeviceKpi::SOURCE)', 'ic::NetworkBoardKpi::SOURCE)')
    .replace('ic::NETWORK_DEVICE_KPI_BELONGS_TO_NETWORK_DEVICE', 'ic::NETWORK_SLOT_HAS_NETWORK_BOARD_KPI)).as!(slot)\n        |> connect(deny_none(ic::NETWORK_DEVICE_HAS_NETWORK_SLOT')
    .replaceAll('k.device_kpi_ts_raw','k.ts').replaceAll('k.device_cpu_sample','k.cpu_usage').replaceAll('k.device_memory_sample','k.mem_usage');
  assert.match(inspect(boardSource).reason,/板卡/);
  const mixed = noCompanySite.replace(/LineChart\([\s\S]*?\n    }\)/, line =>
    line.replace('LineChart(', 'LineChart(view="processor", ').replace('value: $.memory','value: $.cpu') +
      ',\n    ' + line.replace('LineChart(', 'LineChart(view="ram", '))
    .replace('on daily.memory {','on daily.cpu in processor { drill_down(by: ic::Site::SOURCE); }\n    on daily.memory in ram {')
    .replace('by: ic::Site::SOURCE);\n    }','by: ic::Site::SOURCE, mode: off);\n    }');
  assert.deepEqual(inspect(mixed, {x:'day',series:'category',value:'cpu'}, 'processor'), { targets:['site'] });
  assert.deepEqual(inspect(mixed, undefined, 'ram'), { targets:[] });
  const checker = createServiceHandler(integration, undefined, undefined, undefined, preflightInteractions);
  const verify = source => checker({method:'check', source, preflight:true});
  const preview = (await verify(mixed)).preflight;
  assert.match(preview,/processor .*下钻候选.*站点/);
  assert.match(preview,/ram .*关闭下钻/);
  assert.match((await verify(boardSource)).preflight,/NETWORK_BOARD_KPI 是板卡采样/);
  assert.equal((await checker({method:'check',source:mixed})).preflight,undefined);
  const mixedResult = await submit(mixed);
  assert.equal(mixedResult.queries,1);
  assert.deepEqual(mixedResult.chartBlocks.map(b=>b.plan?.targets), [['site'], undefined]);
  assert.deepEqual(click({...mixedResult.chartBlocks[0],source:mixed},1).sites,click(anySite,1).sites);
  assert.equal(query(noCompanySite.replace('k.device_kpi_ts_raw < end)',
    'k.device_kpi_ts_raw < end && k.device_kpi_ts_raw > start)')).range, undefined);
  const dayOnly = bothTenants.replace('day: calendar_bucket(k.device_kpi_ts_raw, CalendarUnit::Day, zone),','day: calendar_bucket(k.device_kpi_ts_raw, CalendarUnit::Day, zone)')
    .replace('category: deny_none(d.device_class)','').replace('category: keyed.category,','')
    .replace('series: $.category,','').replace(/ *value_labels:.*\n/,'')
    .replace('by: ic::Site::SOURCE','by: ic::NetworkDevice::SOURCE').replace('value: $.memory','value: $.cpu')
    .replace('on daily.memory','on daily.cpu').replace(owns,'').replace('let dt = from(ic::Tenant::SOURCE);','')
    .replace('is_some(k.device_memory_sample)','(contains(s.site_name,"滨江")) |> unwrap_or(False)');
  const headquarters = query(dayOnly);
  assert.deepEqual(headquarters.plan.targets, ['device']);
  assert.deepEqual(click(headquarters,0).devices.map(r=>[r.id,r.mean]),[['A12',60]]);
  db.exec(`
    DELETE FROM EntNetworkElementView WHERE id IN ('A11','A12','A13','A14');
    DELETE FROM NetworkDeviceKPI WHERE resId IN ('A11','A12','A13','A14');
    DELETE FROM V_SITE WHERE SITE_ID='S3';
    UPDATE V_TENANT SET TENANT_NAME=NULL WHERE REL_TENANT_ID='T2';
  `);
  // 110 rows are complete. The next row must cause an explicit partial result.
  for (let i = 0; i < 107; i++) {
    const id = 'spare-' + i;
    device.run(id, id, 'T1', 'S1', null);
    sample.run(id, 'T1', '2026-12-04T00:00:00.000Z', 1, null, 'S1', id);
    if (i === 105) assert.equal(click(query(draft), 8).truncated, false);
  }
  const page = click(query(draft), 8);
  assert.equal(page.devices.length, 110);
  assert.equal(page.truncated, true);
  assert.equal(page.page, 0);
  assert.equal(page.internalPrevious, undefined);
  const tail = await replayClick(draft, page.internalNext);
  assert.equal(tail.page, 1);
  assert.equal(tail.truncated, false);
  assert.equal(tail.internalNext, undefined);
  assert.equal(tail.devices.length, 1);
  assert.deepEqual(tail.internalTenants, ['T1']);
  assert.deepEqual([...page.devices, ...tail.devices].map(row => row.id),
    expected.all('S1', '2026-12-04').map(row => row.id));
  assert.deepEqual(deviceQuery(integration, draft, tail.internalPrevious, false), page);
  for (const invalid of [-1, 1.5, 2, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => deviceQuery(integration, draft, { ...page.internalNext, page: invalid }, false), /Invalid device query page/);
  }
  // Both a site continuation and its child continuation must retain the
  // original class/day/tenant restrictions. Starting a child resets its offset.
  const insertSite = db.prepare("INSERT INTO V_SITE VALUES (?, ?, 'T1')");
  for (let i = 0; i < 111; ++i) {
    const site = 'S-test-' + i;
    insertSite.run(site, site);
    device.run(site, site, 'T1', site, 'LSW');
    sample.run(site, 'T1', '2026-12-04T01:00:00.000Z', null, 80, site, site);
    const id = 'child-' + i;
    device.run(id, id, 'T1', 'S1', 'LSW');
    sample.run(id, 'T1', '2026-12-04T01:00:00.000Z', null, 50, 'S1', id);
  }
  const firstSites = click(query(pathDraft), switches);
  const lastSites = await replayClick(pathDraft, firstSites.internalNext);
  assert.equal(new Set([...firstSites.sites, ...lastSites.sites].map(site => site.id)).size, 113);
  const selectedSite = lastSites.internalSelections.find(selection => selection.parentSite.id === 'S1');
  const firstChildren = deviceQuery(integration, pathDraft, selectedSite, false);
  assert.equal(firstChildren.page, 0);
  const lastChildren = await replayClick(pathDraft, firstChildren.internalNext);
  assert.deepEqual(lastChildren.devices.map(device => device.id), ['child-98', 'child-99']);
  assert.deepEqual(lastChildren.internalPrevious.parentSite, { tenant: 'T1', id: 'S1' });
  assert.deepEqual(deviceQuery(integration, pathDraft, lastChildren.internalPrevious, false), firstChildren);
  db.exec(`
    DELETE FROM NetworkDeviceKPI WHERE resId LIKE 'child-%' OR resId LIKE 'S-test-%';
    DELETE FROM EntNetworkElementView WHERE id LIKE 'child-%' OR id LIKE 'S-test-%';
    DELETE FROM V_SITE WHERE SITE_ID LIKE 'S-test-%';
  `);
  db.exec("UPDATE V_SITE SET NAME='同名园区'");
  assert.throws(() => query(draft), /同一坐标/);
  const byId = query(draft.replace('series: $.site', 'series: $.id'));
  assert.equal(click(byId, 9).devices.length, 2);
  // With disjoint days, a shared label can slip past coordinate validation.
  db.exec(`DELETE FROM NetworkDeviceKPI
    WHERE (projectId='S1' AND ts>='2026-12-02T16:00:00.000Z')
       OR (projectId='S2' AND ts<'2026-12-02T16:00:00.000Z')`);
  assert.equal(query(draft).plan, undefined);
  // Profile queries use a mandatory tenant join, even when the label is absent.
  db.exec(`
    ALTER TABLE EntNetworkElementView ADD COLUMN unifiedStatus TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN manufacturer TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN productName TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN version TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN neOsVersion TEXT;
    ALTER TABLE EntNetworkElementView ADD COLUMN location TEXT;
    UPDATE EntNetworkElementView SET unifiedStatus='3', productName='S01', version='V1', neOsVersion='V1' WHERE id='D01';
    CREATE TABLE HuaweiStorageDevice(id TEXT, tenantId TEXT, name TEXT, unifiedStatus TEXT,
      manufacturer TEXT, productmodel TEXT, version TEXT, neOsVersion TEXT, location TEXT);
    CREATE TABLE FCSwitchDevice AS SELECT * FROM HuaweiStorageDevice WHERE 0;
    INSERT INTO HuaweiStorageDevice VALUES ('HuaweiStorageDevice-1','T1','存储阵列','0','厂商一','M1','V1','OS1','机房一');
    INSERT INTO HuaweiStorageDevice VALUES ('FCSwitchDevice-2','T2','光纤交换机',NULL,'厂商二','M2',NULL,NULL,NULL);
    ALTER TABLE HuaweiStorageDevice ADD COLUMN deviceType TEXT;
    UPDATE HuaweiStorageDevice SET deviceType='fcswitch' WHERE id='FCSwitchDevice-2';
  `);
  const storageAddresses = pageForStorage.devices.map(({ id }, i) => ({
    domain: storage.plan.domain, id, tenant: pageForStorage.internalTenants[i],
  }));
  const networkAddress = { domain: 'network', id: 'D01', tenant: 'T1' };
  for (const address of [...storageAddresses, networkAddress]) {
    assert.equal(profileQuery(checkOnly, address, true), undefined);
    assert.throws(() => profileQuery(integration, { ...address, tenant: address.tenant === 'T1' ? 'T2' : 'T1' }, false), /No unique device/);
  }
  const fields = address => Object.fromEntries(profileQuery(integration, address, false).fields.map(r => [r.label, r.value]));
  assert.deepEqual(fields(storageAddresses[0]), {
    类型:'存储设备', 设备编号:'HuaweiStorageDevice-1', 状态:'正常', 所属租户:'一号租户', 厂商:'厂商一',
    型号:'M1', 位置:'机房一', 版本:'V1', 系统版本:'OS1',
  });
  assert.deepEqual(fields(storageAddresses[1]), {
    类型:'光纤交换机', 设备编号:'FCSwitchDevice-2', 厂商:'厂商二', 型号:'M2',
  });
  assert.deepEqual(fields(networkAddress), {
    类型:'网络设备', 设备编号:'D01', 状态:'离线', 所属租户:'一号租户', 型号:'S01', 版本:'V1',
  });
  // The same graph can be backed by a sample-weighted mean or by one vote
  // per device. Missing observations and samples outside the inventory do
  // not contribute. COUNT(*) here counts groups, not valid observations.
  db.exec(`
    INSERT INTO HuaweiStorageDevice(id,tenantId,name) VALUES
     ('HuaweiStorageDevice-3','T1','阵列三'),('HuaweiStorageDevice-4','T2','阵列四'),
     ('HuaweiStorageDevice-5','T1','无有效观测');
    INSERT INTO StorageDeviceKPI(resId, tenantId, ts, cpuusage, memoryusage) VALUES
     ('HuaweiStorageDevice-4','T2','2026-12-04T05:00:00.000Z',NULL,0),
     ('HuaweiStorageDevice-5','T1','2026-12-04T05:00:00.000Z',NULL,NULL),
     ('NotInInventory','T1','2026-12-04T05:00:00.000Z',100,99);
  `);
  const readLines = async (source, rebind) => {
    const run = createServiceHandler(integration, line => {
      const plan = planDeviceDrill(line);
      return plan && { ...plan, range: dateRange(line) };
    }, undefined, rebind && rebindDates(rebind));
    const result = await run({ method: 'resolve', source, contextContractId: integration.options.contextContractId,
      context: { epochMillis: Date.parse('2026-12-05T08:00:00Z'), timeZone: 'Asia/Shanghai' } });
    assert.equal(result.queries, 1);
    return result.chartBlocks.map(block => ({ ...block, source }));
  };
  const weighted = await readLines(deviceMeansDraft);
  assert.deepEqual(weighted.map(({ plan }) => plan.metric), ['cpu', 'memory']);
  assert.deepEqual(weighted.map(({ chart }) => chart.rows.map(r => r.value)), [[80, 52.5], [60, 27.5]]);
  for (const [i, result] of weighted.entries()) {
    const { plan, chart } = result;
    assert.deepEqual(plan.targets, ['device']);
    assert.equal(plan.points[1].samples, undefined);
    assert.equal(plan.points[1].devices, undefined);
    assert.equal(plan.domain, 'storage');
    assert.equal(plan.range.from, '2026-11-28');
    assert.equal(plan.range.to, '2026-12-04');
    assert.equal(plan.range.limit, 7);
    assert.equal(plan.evidence[1].related[0].value, weighted[1 - i].chart.rows[1].value);
    const page = click(result, 1);
    assert.equal(page.truncated, false);
    assert.deepEqual(page.devices.map(d => [d.name, d.mean, d.samples]), i
      ? [['存储阵列', 82.5, 2], ['光纤交换机', 0, 1], ['阵列四', 0, 1]]
      : [['阵列三', 90, 1], ['存储阵列', 15, 2]]);
    assert.deepEqual(page.internalTenants, i ? ['T1','T2','T2'] : ['T1','T1']);
    assert.deepEqual(await replayClick(result.source, { ...plan, point: plan.points[1], target: 'device' }), page);
    const day = chart.rows[1].category;
    const rerun = await readLines(result.source, bindRange(plan.range, { from: day, to: day }));
    assert.deepEqual(rerun[i].chart.rows, [chart.rows[1]]);
    assert.deepEqual(click(rerun[i], 0), page);
    const wrong = structuredClone(result);
    wrong.plan.points[1].mean = i ? 41.25 : 40; // inconsistent with the contributing devices
    assert.throws(() => click(wrong, 1), /match the selected aggregate/);
  }
  const counted = await readLines(deviceMeansDraft.replace('devices: count()', 'devices: count(device_daily.cpu)'));
  assert.equal(counted[0].plan.points[1].devices, 2);
  assert.equal(counted[0].plan.points[1].samples, undefined);
  assert.equal(counted[1].plan.points[1].devices, undefined);
  assert.deepEqual(click(counted[0], 1), click(weighted[0], 1));
  const hiddenPartition = await readLines(deviceMeansDraft.replace('device: k.res_id,', 'device: k.res_id, hidden: k.ts,'));
  assert.ok(hiddenPartition.every(block => !block.plan));
  const innerMax = await readLines(deviceMeansDraft.replace('avg(k.cpu_usage)', 'max(k.cpu_usage)'));
  assert.equal(innerMax[0].plan, undefined);
  assert.equal(innerMax[1].plan.metric, 'memory');
  const explicitStorage = await readLines(deviceMeansDraft.replace('answer tree!',
    'interaction! { on storage_daily.mem { drill_down(by: ic::StorageDevice::SOURCE); } }\nanswer tree!'));
  assert.equal(explicitStorage[0].plan.declarationAt, undefined);
  assert.ok(explicitStorage[1].plan.declarationAt > 0);
  assert.deepEqual(click(explicitStorage[1], 1), click(weighted[1], 1));
  // Use the same declared KPI grain for server and PON devices. The ONU
  // relation is stricter than the generic PON inventory, even for identical samples.
  db.exec(`
    CREATE TABLE PhysicalServerView(id TEXT PRIMARY KEY, name TEXT, tenantId TEXT, unifiedStatus TEXT,
      manufacturer TEXT, productName TEXT, version TEXT, location TEXT, biosVersion TEXT, ipAddress TEXT);
    CREATE TABLE EntPonElement(id TEXT PRIMARY KEY, name TEXT, classification TEXT, tenantId TEXT, unifiedStatus TEXT,
      manufacturer TEXT, productName TEXT, version TEXT, neOsVersion TEXT, ipAddress TEXT);
    CREATE TABLE ServerDeviceKPI(resId TEXT, tenantId TEXT, ts TEXT, cpuUsage REAL, memUsage REAL);
    INSERT INTO EntPonElement(id,name,classification,tenantId) VALUES ('A','终端甲','ne.category.pon.onu','T1'),
      ('B','终端乙','ne.category.pon.onu','T2'),('C','机框丙','ne.category.olt','T2');
    UPDATE EntPonElement SET unifiedStatus='0',manufacturer='光接入厂商',productName='P1',
      version='V2',neOsVersion='OS2',ipAddress='192.0.2.12' WHERE id='A';
    INSERT INTO PhysicalServerView(id,name,tenantId) SELECT id, name, tenantId FROM EntPonElement;
    UPDATE PhysicalServerView SET unifiedStatus='3',manufacturer='服务器厂商',productName='S1',
      version='V3',location='机房二',biosVersion='B4',ipAddress='192.0.2.13' WHERE id='A';
    INSERT INTO ServerDeviceKPI VALUES
      ('A','T1','2026-12-04T00:00:00.000Z',10,80),
      ('A','T1','2026-12-04T01:00:00.000Z',30,40),
      ('B','T2','2026-12-04T00:00:00.000Z',80,NULL),
      ('C','T2','2026-12-04T00:00:00.000Z',5,0),
      ('X','T2','2026-12-04T00:00:00.000Z',100,100);
    CREATE TABLE PonDeviceOnuKPI AS SELECT * FROM ServerDeviceKPI;
    CREATE TABLE PonDeviceKPI AS SELECT * FROM ServerDeviceKPI;
  `);
  for (const [domain, deviceType, kpi, relation, stamp, cpu, mem, reverse] of [
    ['server', 'ServerDevice::SOURCE', 'ServerKpi::SOURCE', 'SERVER_KPI_OF_SERVER','server_kpi_ts_raw', 'server_cpu_sample', 'server_memory_sample', false],
    ['pon', 'PonDevice::SOURCE', 'PonDeviceKpi::SOURCE', 'PON_DEVICE_HAS_KPI', 'ts', 'cpu_usage', 'mem_usage', true],
    ['pon', 'PonDevice::ONU', 'PonOnuKpi::SOURCE', 'ONU_KPI_OF_ONU_ROLE', 'onu_kpi_ts', 'cpu_usage', 'mem_usage', false],
  ]) {
    const draft = deviceMeansDraft.replace('StorageDeviceKpi::SOURCE', kpi).replace('STORAGE_DEVICE_HAS_KPI', relation)
      .replace('StorageDevice::SOURCE', deviceType).replace('), d, k);', reverse ? '), d, k);' : '), k, d);')
      .replaceAll('k.ts', 'k.' + stamp).replace('k.cpu_usage', 'k.' + cpu).replace('k.memory_usage', 'k.' + mem);
    const [processor, ram] = await readLines(draft);
    const onu = deviceType === 'PonDevice::ONU';
    assert.deepEqual([processor.plan.domain, ram.plan.domain], [domain, domain]);
    assert.deepEqual([processor.plan.metric, ram.plan.metric], ['cpu', 'memory']);
    assert.deepEqual([processor.chart.rows[0].value, ram.chart.rows[0].value], onu ? [50, 60] : [35, 30]);
    assert.deepEqual(click(processor, 0).devices.map(d => d.id), onu ? ['B', 'A'] : ['B', 'A', 'C']);
    assert.deepEqual(click(ram, 0).devices.map(d => d.name), onu ? ['终端甲'] : ['终端甲', '机框丙']);
    assert.deepEqual(click(ram, 0).internalTenants, onu ? ['T1'] : ['T1', 'T2']);
    const page=click(processor, 0);
    const addresses=page.devices.map(({id},i)=>({domain,id,tenant:page.internalTenants[i]}));
    for (const address of addresses) {
      assert.equal(profileQuery(checkOnly,address,true),undefined);
      assert.throws(()=>profileQuery(integration,{...address,tenant:address.tenant==='T1'?'T2':'T1'},false),/No unique device/);
    }
    const address=addresses.find(a=>a.id==='A');
    const profile=fields(address);
    assert.deepEqual(profile,domain==='server'?{
      类型:'服务器',设备编号:'A',状态:'离线','IP 地址':'192.0.2.13',所属租户:'一号租户',
      厂商:'服务器厂商',型号:'S1',位置:'机房二',版本:'V3','BIOS 版本':'B4',
    }:{
      类型:'PON 网元',设备编号:'A',状态:'正常',设备分类:'ONU','IP 地址':'192.0.2.12',所属租户:'一号租户',
      厂商:'光接入厂商',型号:'P1',版本:'V2',系统版本:'OS2',
    });
    if(deviceType==='PonDevice::SOURCE')assert.equal(fields(addresses.find(a=>a.id==='C')).设备分类,'OLT');
    // Replay the exact profile lookup through the two DSH worker phases.
    integration.bridge.startProofs();
    let replay;
    try {
      profileQuery(checkOnly,address,true);
      replay=await createIntegration({database,proofs:structuredClone(integration.bridge.proofs())});
      const result=profileQuery(replay,structuredClone(address),false);
      assert.equal(result.title,'终端甲');
      assert.deepEqual(Object.fromEntries(result.fields.map(r=>[r.label,r.value])),profile);
    } finally {
      integration.bridge.resetProofs();
      await replay?.close();
    }
  }
  // The two storage lines both cross two page boundaries. The 219 tied
  // averages straddle the boundaries, so stable identity order matters.
  const addArray = db.prepare('INSERT INTO HuaweiStorageDevice(id,tenantId,name) VALUES(?,?,?)');
  const addKpi = db.prepare(`INSERT INTO StorageDeviceKPI(resId,tenantId,ts,cpuusage,memoryusage)
    VALUES(?,?,'2026-12-04T05:00:00.000Z',50,50)`);
  for (let i = 0; i < 219; ++i) {
    const id = 'HuaweiStorageDevice-page-' + i;
    const tenant = i % 2 ? 'T2' : 'T1';
    addArray.run(id, tenant, id);
    addKpi.run(id, tenant);
  }
  for (const result of await readLines(deviceMeansDraft)) {
    const head = click(result, 1);
    const middle = await replayClick(result.source, head.internalNext);
    assert.equal(middle.internalPrevious.page, 0);
    const last = await replayClick(result.source, middle.internalNext);
    assert.deepEqual([head, middle, last].map(p => p.devices.length), [110, 110, result.plan.metric === 'cpu' ? 1 : 2]);
    assert.deepEqual(deviceQuery(integration, result.source, last.internalPrevious, false), middle);
    const all = [...head.devices, ...middle.devices, ...last.devices];
    assert.equal(new Set(all.map(d => d.id)).size, result.plan.metric==='cpu'?221:222);
    const tied = all.filter(d=>d.mean===50).map(d => d.id);
    assert.deepEqual(tied, [...tied].sort());
    near(all.reduce((sum, entry) => sum + entry.mean, 0) / all.length, result.chart.rows[1].value);
    assert.equal(last.internalTenants[0], result.plan.metric === 'cpu' ? 'T1' : 'T2');
  }
  db.exec("INSERT INTO HuaweiStorageDevice SELECT * FROM HuaweiStorageDevice");
  assert.throws(() => profileQuery(integration, storageAddresses[0], false), /Ambiguous device|exceeds published row bound/);
  console.log('IC CPU and memory drill passed for network, storage, server and PON, sample/device weighting, site-to-device paths, scoped declarations, tenant-scoped profiles, DST and paging across 110/111/221/222 devices');
} finally {
  db.close();
  await integration?.close();
  rmSync(temp, { recursive: true, force: true });
}
