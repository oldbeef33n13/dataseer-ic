// Exercise chart category actions against the actual IC checker and proof replay.
import assert from 'node:assert/strict';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery } from '../vendors/dari/packages/dari-model/src/index.ts';
import { validTableOptions } from '../vendors/dari/packages/dari-model/src/table-page.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const source = `
data minimum = 8;
data page = query_remote! {
  let a = from(ic::CurrentAlarm::SOURCE);
  let open = a |> filter((a.alarm_cleared == ic::AlarmCleared::Uncleared) |> unwrap_or(False));
  let recent = open |> filter(a.alarm_csn > minimum);
  let rows = recent |> project({alarm: a.alarm_name, at: to_datetime_utc(a.alarm_occur_utc_raw), state: a.alarm_cleared});
  rows |> order_by(desc(rows.at)) |> truncate(110)
};
answer tree! { Answer [Table(data=page, spec={columns:[$.alarm,$.state]})] };`;
const directory = mkdtempSync(join(tmpdir(), 'ic-table-filter-'));
const database = join(directory, 'alarms.sqlite');
const db = new DatabaseSync(database);
let backend, replay;
try {
  // Duplicate sort keys, a filter dimension absent from the projection, unrecognized
  // resource codes and NULLs exercise the full typed selection, not the visible page.
  db.exec(`CREATE TABLE T_CURRENT_ALARM (
    CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, OCCURUTC INTEGER,
    SEVERITY INTEGER, CLEARED INTEGER, MECATEGORY TEXT
  )`);
  const insert = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?,?,?,?,?,?)');
  const sample = [];
  for (let i = 437; i >= 1; i--) {
    const name = i === 19 ? "O'Brien" : '告警 ' + i;
    const at = 1733011200000 + (i % 3) * 60000;
    const severity = i % 9 === 0 ? null : i % 2 === 1 ? 2 : 3;
    const cleared = i % 5 === 0 ? 1 : 0;
    const kind = i % 11 === 0 ? null : i % 7 === 0 ? 'Other' : 'EntPonElement';
    insert.run(i, name, at, severity, cleared, kind);
    if (!cleared && i > 8) sample.push({ id: i, name, at, severity, kind });
  }
  sample.sort((a, b) => b.at - a.at || a.id - b.id);
  backend = await createIntegration({ model, database });
  // Resolve category order and shared scope from the compiled queries. Place
  // the table first to ensure the association is independent of tree order.
  const linked = source.replace('answer tree!', `
data sectors=query_remote! {
  let e=from(ic::CurrentAlarm::SOURCE);
  let active=e |> filter((e.alarm_cleared == ic::AlarmCleared::Uncleared) |> unwrap_or(False));
  let subset=active |> filter(e.alarm_csn > minimum);
  let grouped=subset |> group_by({level:deny_none(e.alarm_severity)});
  let counts=grouped |> project({level:grouped.level, n:count()});
  counts |> order_by(desc(counts.n)) |> top(8)
};
answer tree!`).replace('})] };', `}),
  PieChart(data=sectors,spec={x:$.level,value:$.n}),
  BarChart(data=sectors,spec={category:$.level,value:$.n,style:{sort:"asc"}})
] };`);
  const handler = createServiceHandler(backend, undefined, planTablePage);
  const resolveLink = async (text,locale='zh-CN') => {
    const result=await handler({method:'resolve',source:text,locale,contextContractId:backend.options.contextContractId});
    assert.equal(result.queries,2);
    return result.tableBlocks[0];
  };
  const receipt = await resolveLink(linked);
  const named = linked.replace('Table(data=page', 'Table(view="active_list", data=page')
    .replace('recent |> project({alarm:', 'recent |> project({level:a.alarm_severity, alarm:')
    .replace('PieChart(data=sectors', 'PieChart(view="distribution", data=sectors');
  const declared = named + '\ninteraction! { on sectors.level in distribution { filter(target: active_list.level); } }';
  const explicit = await resolveLink(declared);
  assert.equal(typeof explicit.filters[0].declarationAt, 'number');
  assert.equal(explicit.filters[1].declarationAt, undefined);
  const preferred = await resolveLink(declared.replace('active_list.level','active_list.level, mode: prefer'));
  assert.equal(preferred.filters[0].preferred, true);
  assert.equal(preferred.filters[1].preferred, undefined);
  for (const variant of [declared.replace('active_list.level','active_list.alarm'),
      declared.replace('active_list.level','active_list.level, mode: off'),
      declared.replace('active_list.level','active_list.missing')]) {
    assert.deepEqual((await resolveLink(variant)).filters.map(f=>f.chartId), ['chart_2']);
  }
  assert.equal((await resolveLink(declared.replace('e.alarm_csn > minimum','e.alarm_csn > 100'))).filters, undefined);
  assert.deepEqual(receipt.filters.map(f=>f.chartId), ['chart_1','chart_2']);
  assert.deepEqual(receipt.filters[0].values, receipt.filters[1].values.slice().reverse());
  for (const {member,labels,values} of receipt.filters) {
    assert.equal(member, 'alarm_severity');
    assert.equal(values[labels.indexOf('重要')], 'Major');
    assert.equal(values[labels.indexOf('次要')], 'Minor');
  }
  assert.deepEqual((await resolveLink(linked,'en-US')).filters[0].labels,receipt.filters[0].values);
  const mismatch=linked.replace('e.alarm_csn > minimum','e.alarm_csn > 120');
  assert.equal((await resolveLink(mismatch)).filters, undefined);
  const withoutNulls=linked.replace('let rows = recent |> project', 'let rows = recent |> filter(is_some(a.alarm_severity)) |> project');
  assert.equal((await resolveLink(withoutNulls)).filters.length,2);
  assert.equal((await resolveLink(linked.replace('truncate(110)','top(110)'))).filters,undefined);
  const tinyLink=await resolveLink(linked.replace('minimum = 8','minimum = 421'));
  assert(tinyLink.plan.allowSmall && tinyLink.filters.length===2);
  const planFor = async (draft, small = false) => {
    const service = createServiceHandler(backend, undefined, source => planTablePage(source, small));
    const result = await service({ method: 'resolve', source: draft, contextContractId: backend.options.contextContractId });
    return result.tableAction;
  };
  const plan = await planFor(source);
  assert.equal(plan.total, sample.length);
  const initial = structuredClone(plan);
  assert.equal(await planFor(source.replace('truncate(110)', 'top(110)'), true), undefined);
  const smallSource = source.replace('minimum = 8', 'minimum = 421');
  assert.equal(await planFor(smallSource), undefined);
  const small = await planFor(smallSource, true);
  assert.ok(small.total <= 25 && small.allowSmall);

  const cases = [
    ['alarm_severity', 'Major', r => r.severity === 2],
    ['alarm_severity', null, r => r.severity === null],
    ['alarm_severity', 'Critical', () => false],
    ['alarm_cleared', 'Cleared', () => false],
    ['resource_kind', 'PonElement', r => r.kind === 'EntPonElement'],
    ['resource_kind', 'Unknown', r => r.kind === 'Other'],
    ['resource_kind', null, r => r.kind === null],
    ['alarm_name', "O'Brien", r => r.id === 19],
    ['alarm_csn', 1, () => false],
  ];
  const filtered = (p, member, value) => ({ ...p, filter: { member, value } });
  const typedSource = source.replace('alarm: a.alarm_name', 'id: a.alarm_csn, alarm: a.alarm_name, level: a.alarm_severity')
    .replace('columns:[$.alarm,$.state]', 'columns:[$.state,$.id,$.level,$.at,$.alarm]');
  const typed = await planFor(typedSource);
  const dimensions = [{member:'alarm_severity',value:'Major'},{member:'resource_kind',value:'PonElement'}];
  const filters = [
    {field:'column_1',op:'eq',value:'Uncleared'},
    {field:'column_2',op:'gte',value:85},
    {field:'column_2',op:'lte',value:240},
    {field:'column_3',op:'in',value:['重要','次要']},
    {field:'column_5',op:'contains',value:'告警'},
  ];
  const options = {size:10,language:'en-US',filter:dimensions,sort:[{field:'column_2',direction:'desc'}],columnFilters:filters};
  const inspect = (opts, page=0) => tableQuery(backend,typedSource,{...typed,...opts},page,false);
  const byId = sample.slice().sort((a,b)=>a.id-b.id);
  const selected = byId.filter(row=>row.severity===2&&row.kind==='EntPonElement'&&row.id>=85&&row.id<=240).reverse();
  const combined = inspect(options,1);
  assert.deepEqual(combined.columns.map(c=>c.type),['string','number','string','date','string']);
  assert.equal(combined.columns[0].enum,true);
  assert.equal(combined.total,selected.length);
  assert.deepEqual(combined.rows.map(r=>+r[1]),selected.slice(10,20).map(r=>r.id));
  assert.equal(inspect({...options,search:'Uncleared'}).total,selected.length);
  assert.equal(inspect({...options,filter:[{member:'alarm_severity',value:'Critical'},...dimensions]}).total,selected.length);
  assert.equal(inspect({...options,search:'not present'}).total,0);
  assert.equal(inspect({size:100},3).rows.length,byId.length-300);
  assert.equal(inspect({size:50},2).rows.length,50);
  assert.equal(inspect({columnFilters:[{field:'column_3',op:'isNull'}]}).total,byId.filter(r=>!r.severity).length);
  const date = combined.rows[0][3].slice(0,10);
  const onDay = day => inspect({columnFilters:[{field:'column_4',op:'dateRange',value:{from:day,to:day}}]});
  assert.equal(onDay(date).total,byId.length);
  assert.equal(onDay('2024-01-01').total,0);
  // Candidates span the original data, dropping only their own column predicates.
  const choices=inspect({...options,filter:undefined,facet:{field:'column_3'}});
  assert.deepEqual(choices.facet,{field:'column_3',values:['Major','Minor',null],limited:false});
  assert.deepEqual(inspect({...options,filter:undefined,facet:{field:'column_3',search:'min'}}).facet.values,['Minor']);
  assert.deepEqual(inspect({...options,facet:{field:'column_3'}}).facet.values,['Major']);
  assert.equal(inspect({facet:{field:'column_5'}}).facet.values.length,40);
  assert.equal(inspect({facet:{field:'column_5'}}).facet.limited,true);
  const limited=await handler({method:'resolve',source:typedSource.replace('truncate(110)','top(10)'),contextContractId:backend.options.contextContractId});
  assert.equal(limited.tableBlocks[0].plan,undefined);
  assert.deepEqual(limited.tableBlocks[0].preview.columns,combined.columns);
  assert.equal(limited.tableBlocks[0].preview.typedRows.length,10);
  assert.equal(typeof limited.tableBlocks[0].preview.typedRows[0][1],'number');
  for(const bad of [
    {size:11},{sort:[{field:'alarm_name',direction:'asc'}]},
    {sort:[{field:'column_1',direction:'up'}]},
    {columnFilters:[{field:'column_1',op:'in',value:[]}]},
    {columnFilters:[{field:'column_1',op:'in',value:Array.from({length:33},(_,i)=>i)}]},
    {columnFilters:[{field:'column_4',op:'dateRange',value:{from:'2024-02-30'}}]},
    {columnFilters:[{field:'column_1',op:'eq',value:'x',other:'id'}]},
    {columnFilters:[{field:'column_1',op:'contains',value:'x'.repeat(257)}]},
    {facet:{field:'column_0'}},{facet:{field:'column_1',sql:'id'}},
  ]){
    assert.equal(validTableOptions(bad),false);
    assert.throws(()=>inspect(bad),/Invalid table options/);
  }
  assert.equal(validTableOptions({internalDevices:true}),false);
  assert.throws(()=>inspect({facet:{field:'column_6'}}),/visible table column/);
  assert.throws(()=>inspect({columnFilters:[{field:'column_2',op:'eq',value:'95'}]}),/filter type/);
  assert.throws(()=>inspect({columnFilters:[{field:'column_4',op:'gte',value:1}]}),/filter type/);
  assert.throws(()=>inspect({size:100},4),/Invalid table page/);
  backend.bridge.startProofs();
  for (const [member, value] of cases) {
    assert.equal(tableQuery(backend, source, filtered(plan, member, value), 0, true), undefined);
  }
  tableQuery(backend, source, plan, 0, true);
  tableQuery(backend, source, {...plan,search:'告警'},0,true);
  tableQuery(backend, source, {...filtered(plan,'alarm_severity','Major'),search:'告警'},0,true);
  tableQuery(backend, smallSource, filtered(small, 'alarm_severity', 'Major'), 0, true);
  tableQuery(backend,typedSource,{...typed,...options},1,true);
  replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
  assert.deepEqual(tableQuery(replay,typedSource,{...typed,...options},1,false),combined);
  for (const [member, value, matches] of cases) {
    const request = filtered(plan, member, value);
    const expected = sample.filter(matches);
    const read = page => tableQuery(replay, source, JSON.parse(JSON.stringify(request)), page, false);
    const pages = Math.max(1, Math.ceil(expected.length / 25));
    for (let i = 0; i < pages; i++) {
      const page = read(i);
      assert.equal(page.page, i);
      assert.equal(page.total, expected.length);
      assert.deepEqual(page.rows, expected.slice(i * 25, i * 25 + 25).map(r => [r.name, '未清除']));
      assert.deepEqual(page.localized['en-US'].rows, page.rows.map(([name]) => [name, 'Uncleared']));
      assert.equal(page.headers.length, 2);
    }
    assert.throws(() => read(pages), /Invalid table page/);
    assert.throws(() => read(-1), /Invalid table page/);
  }
  // An empty result still exposes the header, while clearing the filter recovers
  // the original order and total. Added parameters never modify the saved plan.
  const unfiltered = tableQuery(replay, source, plan, 0, false);
  assert.equal(unfiltered.total, sample.length);
  assert.deepEqual(unfiltered.rows.map(r => r[0]), sample.slice(0, 25).map(r => r.name));
  assert.deepEqual(structuredClone(plan), initial);
  const search=(term,page=0,p=plan)=>tableQuery(replay,source,{...p,search:term},page,false);
  assert.equal(search('O\'BRIEN').total,1);
  assert.equal(search('未清除').total,sample.length);
  assert.equal(search('Uncleared').total,sample.length);
  assert.equal(search('重要').total,0,'a hidden dimension is not searchable');
  assert.equal(search('告警',1).rows.length,25);
  assert.equal(search('告警',0,filtered(plan,'alarm_severity','Major')).total,
    sample.filter(r=>r.severity===2&&r.name.includes('告警')).length);
  assert.equal(search('%').total,0);
  assert.throws(()=>search('不存在',1),/Invalid table page/);
  for(const bad of ['',' ',42,'x\ny','a'.repeat(129)])assert.throws(()=>search(bad),/Invalid table search/);
  const tiny = tableQuery(replay, smallSource, filtered(small, 'alarm_severity', 'Major'), 0, false);
  assert.equal(tiny.total, sample.filter(r => r.id > 421 && r.severity === 2).length);
  for (const [member, value] of [
    ['severity', 'Major'], ['missing', 'Major'], ['alarm_severity', '重要'], ['alarm_severity', 2],
    ['alarm_csn', null], ['alarm_csn', '19'], ['alarm_csn', 19.5], ['alarm_name', 19],
    ['resource_kind', 'Other'], ['alarm_severity', { tag: 'Major' }],
    ['alarm_occur_utc_raw', 1733011200000], ['latest_occur_utc', null],
  ]) assert.throws(() => tableQuery(backend, source, filtered(plan, member, value), 0, true), /Invalid .*filter/);
  console.log('IC table filters passed: %d chart filters, %d rows, stacked chart + column filters, typed sorting, facets, dates and proof replay', cases.length, sample.length);
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(directory);
}
