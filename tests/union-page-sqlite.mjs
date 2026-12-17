import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServiceHandler } from '../vendors/dari/packages/dari/src/service.ts';
import { createIntegration, planTablePage, tableQuery, profileQuery, navigationQuery } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const draft = `
data devices = query_remote! {
 let u = from_union!(ic::AbstractDevice, [ic::NetworkDevice::SOURCE, ic::ServerDevice::SOURCE]);
 let rows = u |> project({label:u.name, maker:u.vendor});
 rows |> order_by(desc(rows.label)) |> truncate(110)
};
answer tree! { Answer [Table(data=devices)] };`;
// ALL uses the full PON dataset. MANAGED uses only its OLT/ONU role subsets.
// Both shapes must paginate without counting a physical device twice.
const byKind = [
  ['NetworkDevice', 'EntNetworkElementView', 278],
  ['Server', 'PhysicalServerView', 279],
  ['Storage', 'HuaweiStorageDevice', 150],
  ['PonElement', 'EntPonElement', 150],
  ['Collaboration', 'EntCollaborationElement', 150],
];
const split = `
data summary = query_remote! {
 let u = from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL);
 let grouped = u |> group_by({kind: u.resource_kind});
 let totals = grouped |> project({kind: grouped.kind, n: count()});
 totals |> order_by(desc(totals.n))
};
${byKind.map(([kind], i) => `
data type_${i} = query_remote! {
 let u = from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL);
 let filtered = u |> filter(u.resource_kind == ic::ResourceKind::${kind});
 let out = filtered |> project({label: u.name, maker: u.vendor});
 out |> order_by(asc(out.label)) |> truncate(110)
};`).join('\n')}
answer tree! { Answer [Table(data=summary), ${byKind.map((_, i) => 'Table(data=type_' + i + ')').join(', ')}] };`;
const directory = mkdtempSync(join(tmpdir(), 'ic-union-page-'));
const database = join(directory, 'devices.sqlite');
const db = new DatabaseSync(database);
let backend, replay;
try {
  db.exec(`CREATE TABLE EntNetworkElementView (id TEXT PRIMARY KEY, name TEXT, ipAddress TEXT,mac TEXT,
   sn TEXT, productName TEXT, unifiedStatus TEXT, manufacturer TEXT, classification TEXT, productModel TEXT, subClassName TEXT,
   tenantId TEXT, projectId TEXT, refParentSubnet TEXT, deviceType TEXT,parentResId TEXT);
   CREATE TABLE PhysicalServerView AS SELECT * FROM EntNetworkElementView WHERE 0;
   CREATE TABLE V_SITE (SITE_ID TEXT PRIMARY KEY, NAME TEXT);
   CREATE TABLE V_TENANT (REL_TENANT_ID TEXT PRIMARY KEY, TENANT_NAME TEXT);
   INSERT INTO V_SITE VALUES ('s-1','上海站点');
   INSERT INTO V_TENANT VALUES ('t-1','租户一');`);
  const inserts = [
    db.prepare('INSERT INTO EntNetworkElementView (id,name,manufacturer) VALUES (?,?,?)'),
    db.prepare('INSERT INTO PhysicalServerView (id,name,manufacturer) VALUES (?,?,?)'),
  ];
  // Neither the source order nor the device name can establish a page boundary.
  const expected = [];
  db.exec('BEGIN');
  for (let i = 557; i >= 1; i--) {
    const id = 'private-key-' + String(i).padStart(3, '0');
    const label = '设备 ' + i % 3, maker = '厂商 ' + String(558 - i).padStart(3, '0');
    inserts[i % 2].run(id, label, maker);
    expected.push({ id, label, maker });
  }
  for (const [kind, table, count] of byKind.slice(2)) {
    db.exec(`CREATE TABLE ${table} AS SELECT * FROM EntNetworkElementView WHERE 0`);
    const insert = db.prepare(`INSERT INTO ${table} (id, name, classification) VALUES (?, ?, ?)`);
    for (let n = 1; n <= count; n++) {
      const name = kind + '-' + String(n).padStart(3, '0');
      insert.run('private-key-' + name, name, n % 2 ? 'ne.category.olt' : 'ne.category.pon.onu');
    }
  }
  db.exec(`UPDATE HuaweiStorageDevice SET deviceType='fcswitch' WHERE id='private-key-Storage-002';
           UPDATE EntNetworkElementView SET projectId='s-1',tenantId='t-1',sn='sn-'||id;
           UPDATE EntCollaborationElement SET projectId='s-1',tenantId='t-1',sn='multiple';
           UPDATE EntCollaborationElement SET sn='camera-150' WHERE id='private-key-Collaboration-150';
           CREATE TABLE T_CURRENT_ALARM(CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, OCCURUTC INTEGER,
             MEDN TEXT, MECATEGORY TEXT, TENANTID TEXT);
           INSERT INTO T_CURRENT_ALARM VALUES
            (1,'告警 1',1000,'private-key-002','NetworkElement','t-1'),
            (2,'告警 2',2000,'sn-private-key-002','NetworkElement','t-1'),
            (3,'告警 3',3000,'private-key-002','NetworkElement','t-1'),
            (4,'告警 4',3000,'sn-private-key-002','NetworkElement','t-1'),
            (5,'其他租户',4000,'private-key-002','NetworkElement','t-2'),
            (6,'其他类型',5000,'private-key-002','EntPonElement','t-1'),
            (7,'协作终端不可达',6000,'camera-150','CollaborationElement','t-1'),
            (8,'设备不唯一',7000,'multiple','CollaborationElement','t-1');
           COMMIT`);
  expected.sort((a, b) => b.label.localeCompare(a.label) || a.id.localeCompare(b.id));
  backend = await createIntegration({ model, database });
  const service = createServiceHandler(backend, undefined, planTablePage);
  const resolve = source => service({ method: 'resolve', source, contextContractId: backend.options.contextContractId });
  const { tableAction: plan } = await resolve(draft);
  assert.equal(plan.total, expected.length);
  assert.equal((await resolve(draft.replace('truncate(110)', 'top(110)'))).tableAction, undefined);
  const publicId = draft.replace('label:u.name', 'identity:u.device_id, label:u.name');
  const { tableAction: explicit } = await resolve(publicId);
  assert.equal(tableQuery(backend, publicId, explicit, 0, false).rows[0][0], expected[0].id);
  const subset = draft.replace('let rows = u |> project', 'let part = u |> filter(u.name == "设备 1"); let rows = part |> project');
  const { tableAction: filtered } = await resolve(subset);
  const selection = expected.filter(row => row.label === '设备 1');
  assert.equal(filtered.total, selection.length);
  assert.deepEqual(tableQuery(backend, subset, filtered, 5, false).rows, selection.slice(125, 150).map(r => [r.label, r.maker]));

  const { tableBlocks: blocks } = await resolve(split);
  assert.deepEqual(blocks.map(b => [b.ordinal, b.total, !!b.plan]), [
    [1, byKind.length, false], ...byKind.map(([, , count], i) => [i + 2, count, true]),
  ]);
  for (const { plan } of blocks.slice(1)) {
    const last = tableQuery(backend, split, plan, Math.ceil(plan.total / 25) - 1, false);
    assert.equal(last.rows.length, plan.total % 25 || 25);
    assert.ok(last.rows.every(row => row.length === 2));
    assert.ok(!JSON.stringify(last).includes('private-key-'));
  }
  const collab = blocks.at(-1).plan;
  assert.equal(tableQuery(backend, split, collab, 5, false).rows.at(-1)[0], 'Collaboration-150');
  const lastProfile = tableQuery(backend, split, { ...collab, internalDevices: true }, 5, false);
  assert.equal(lastProfile.internalProfileColumn, 0);
  assert.equal(lastProfile.internalDevices.at(-1).id, 'private-key-Collaboration-150');
  const searchSplit = search => tableQuery(backend, split, { ...collab, search }, 0, false);
  assert.equal(searchSplit('Collaboration-150').total, 1);
  assert.equal(searchSplit('FcSwitch-150').total, 0);
  assert.equal(searchSplit('private-key-').total, 0);
  const withProfiles = (opts, page=0) => tableQuery(backend,draft,{...plan,...opts,internalDevices:true},page,false);
  const byNameThenMaker = {size:50,sort:[{field:'column_1',direction:'asc'},{field:'column_2',direction:'desc'}]};
  const sorted = expected.slice().sort((a,b) => a.label.localeCompare(b.label) || b.maker.localeCompare(a.maker));
  const selected = withProfiles(byNameThenMaker,5);
  assert.equal(selected.internalProfileColumn,0);
  assert.deepEqual(selected.rows,sorted.slice(250,300).map(r=>[r.label,r.maker]));
  assert.deepEqual(selected.internalDevices,sorted.slice(250,300).map(r=>({id:r.id})));
  const narrow = withProfiles({...byNameThenMaker,search:'厂商',columnFilters:[{field:'column_1',op:'eq',value:'设备 1'}]});
  assert.equal(narrow.total,selection.length);
  assert.deepEqual(narrow.internalDevices,sorted.filter(r=>r.label==='设备 1').slice(0,50).map(r=>({id:r.id})));
  const facet = withProfiles({facet:{field:'column_2',search:expected.at(-1).maker}});
  assert.equal(facet.internalDevices,undefined);
  assert.deepEqual(facet.facet.values,[expected.at(-1).maker]);
  const address={domain:'device',id:'private-key-002',site:true,tenantInfo:true,alarms:true};
  const profile = profileQuery(backend,address,false);
  assert.equal(profile.title,'设备 2');
  assert.ok(profile.fields.some(f=>f.label==='所属站点'&&f.value==='上海站点'));
  assert.ok(profile.fields.some(f=>f.label==='所属租户'&&f.value==='租户一'));
  assert.equal(profile.fields.find(f=>f.label==='当前告警总数').value,'4');
  assert.deepEqual(profile.fields.filter(f=>f.label.startsWith('最近告警')).map(f=>f.value),['告警 4','告警 3','告警 2']);
  assert.ok(!JSON.stringify(profile).includes('private-key-'));
  const basic = profileQuery(backend,{domain:'device',id:address.id},false);
  assert.ok(!basic.fields.some(f=>f.label.startsWith('所属')));
  assert.ok(!basic.fields.some(f=>f.label.includes('告警')));
  const ambiguous=profileQuery(backend,{...address,id:'private-key-Collaboration-001'},false);
  assert.equal(ambiguous.fields.find(f=>f.label==='当前告警总数').value,'0');
  // Both OLT and ONU records must open their own profiles.
  for(const id of ['private-key-003', 'private-key-Storage-001', 'private-key-PonElement-001',
     'private-key-PonElement-002','private-key-Storage-002','private-key-Collaboration-150']){
    const p=profileQuery(backend,{...address,id},false);
    assert.ok(p.fields.find(f=>f.label==='类型'));
    if(id.includes('Collaboration')){
      assert.equal(p.title,'Collaboration-150');
      assert.equal(p.fields.find(f=>f.label==='最近告警 1').value,'协作终端不可达');
      assert.ok(p.fields.some(f=>f.label==='所属租户'&&f.value==='租户一'));
      assert.ok(!p.fields.some(f=>f.label==='所属站点'));
    }
  }
  assert.throws(()=>profileQuery(backend,{...address,id:'missing'},false),/No unique device/);
  db.exec(`INSERT INTO EntPonElement(id,name,classification,projectId,tenantId)
    VALUES ('private-key-spl','分光器甲','ne.category.pon.spl','s-1','t-1')`);
  const splitter=profileQuery(backend,{...address,id:'private-key-spl'},false);
  assert.equal(splitter.title,'分光器甲');
  assert.ok(splitter.fields.some(field=>field.value==='PON 分光器'));
  const ponIndex = byKind.findIndex(([kind]) => kind === 'PonElement');
  const managedCount = byKind[ponIndex][2];
  for (const scope of ['ALL', 'MANAGED']) {
    const source = split.replaceAll('AbstractDevice::ALL', 'AbstractDevice::' + scope);
    const { tableBlocks } = await resolve(source);
    const pon = tableBlocks[ponIndex + 1].plan;
    assert.equal(pon.total, managedCount + Number(scope === 'ALL'));
    const last = tableQuery(backend, source, { ...pon, internalDevices: true }, Math.ceil(pon.total / 25) - 1, false);
    assert.equal(last.rows.at(-1)[0], scope === 'ALL' ? '分光器甲' : 'PonElement-150');
    assert.equal(last.internalDevices.at(-1).id, scope === 'ALL' ? 'private-key-spl' : 'private-key-PonElement-150');
    const hits = tableQuery(backend, source, { ...pon, search: '分光器甲' }, 0, false);
    assert.equal(hits.total, Number(scope === 'ALL'));
    assert.ok(!JSON.stringify(hits).includes('private-key-'));
  }
  assert.throws(()=>profileQuery(backend,{...address,tenant:'not-allowed'},false),/Invalid device address/);
  const limited = await resolve(split.replaceAll('truncate(110)', 'top(110)'));
  assert.ok(limited.tableBlocks.every(b => !b.plan));

  backend.bridge.startProofs();
  profileQuery(backend,address,true);
  tableQuery(backend, draft, plan, 0, true);
  tableQuery(backend, draft, { ...plan, search: 'private-key-' }, 0, true);
  replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
  assert.deepEqual(profileQuery(replay,address,false),profile);
  const read = (page, search) => tableQuery(replay, draft, { ...plan, search }, page, false);
  const pages = Array.from({ length: Math.ceil(plan.total / 25) }, (_, i) => read(i));
  assert.deepEqual(pages.flatMap(page => page.rows), expected.map(row => [row.label, row.maker]));
  assert.equal(pages.at(-1).rows.length, 7);
  assert.deepEqual(read(5), pages[5]);
  assert.throws(() => read(pages.length), /Invalid table page/);
  assert.ok(!JSON.stringify(pages).includes('private-key-'));
  assert.equal(read(0, 'private-key-').total, 0);
  assert.deepEqual(read(0, expected.at(-1).maker).rows, [[expected.at(-1).label, expected.at(-1).maker]]);
  // AbstractDevice IDs are only unique within each kind. Give rows 25 and 26 the
  // same key and name, then use the hidden kind to open the correct profiles.
  db.exec(`INSERT INTO EntNetworkElementView (id,name,manufacturer) VALUES ('private-key-025','设备 1','网络厂商')`);
  const tied = publicId.replace('desc(rows.label)', 'asc(rows.identity)');
  const reversed = tied.replace('ic::NetworkDevice::SOURCE, ic::ServerDevice::SOURCE', 'ic::ServerDevice::SOURCE, ic::NetworkDevice::SOURCE');
  for (const source of [tied, reversed]) {
    const { tableAction: tiedPlan } = await resolve(source);
    const boundaryKinds = [[0, 24], [1, 0]].map(([page, offset]) => {
      const result = tableQuery(backend, source, { ...tiedPlan, internalProfiles: true }, page, false);
      const { ids, kinds, index } = result.internalEntities.find(e => e.domain === 'device');
      assert.equal(index, 1);
      assert.equal(ids[offset], 'private-key-025');
      const kind = kinds[offset];
      const detail = navigationQuery(backend, { domain: 'device', id: ids[offset], kind, site: false }, false);
      assert.equal(detail.title, '设备 1');
      assert.equal(detail.fields.find(field => field.label === '厂商').value, result.rows[offset][2]);
      return kind;
    });
    assert.deepEqual(boundaryKinds, ['NetworkDevice', 'Server']);
  }
  // A technical tie-breaker on the wire value does not make ResourceKind a ranked enum.
  const displaySort = tied.replace('identity:u.device_id', 'kind:u.resource_kind').replace('rows.identity', 'rows.kind');
  const {tableAction:displayPlan}=await resolve(displaySort);
  assert.equal(displayPlan.total,expected.length+1);
  const ranked=displaySort.replace('rows |> order_by', 'rows |> filter(rows.kind > ic::ResourceKind::NetworkDevice) |> order_by');
  assert.notEqual(ranked,displaySort);
  await assert.rejects(async () => resolve(ranked), /order|compar|排序|比较/i);
  db.exec(`INSERT INTO PhysicalServerView (id,name) VALUES ('private-key-002','duplicate')`);
  assert.throws(()=>profileQuery(backend,address,false),/No unique device|exceeds published row bound/);
  console.log('AbstractDevice paging passed: 557 tied names, 23 pages, typed sorting, ALL and MANAGED profiles and optional entity relations');
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(directory);
}
