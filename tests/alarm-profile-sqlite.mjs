// Check the selected occurrence against the IC model without using a deployed database.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createIntegration, profileQuery } from '../vendors/dari/packages/dari-model/src/index.ts';

const model = process.argv[2] || 'vendors/lab-ontology/dist/ic-model.wasm';
const temp = mkdtempSync(join(tmpdir(), 'ic-alarm-profile-'));
const database = join(temp, 'alarms.sqlite');
const db = new DatabaseSync(database);
let backend, replay;
try {
  // A malformed data source can violate the CSN key. Never pick one row arbitrarily.
  db.exec(`CREATE TABLE T_CURRENT_ALARM (
    CSN INTEGER, ALARMNAME TEXT, MENAME TEXT, MONAME TEXT, SEVERITY INTEGER, ACKED INTEGER,
    CLEARED INTEGER, OCCURUTC INTEGER, LATESTOCCURUTC INTEGER, MECATEGORY TEXT, LOCATION TEXT, PROBABLECAUSE TEXT
  );
  INSERT INTO T_CURRENT_ALARM VALUES
    (8611,'链路质量下降','Acc-SW-01','GE 0/0/2',2,0,1,1797072996000,NULL,'NetworkElement','总部','光功率低'),
    (8612,'链路质量下降','Acc-SW-02','GE 0/0/3',1,1,0,1797072996000,1797072997000,'NetworkElement',NULL,NULL);
  INSERT INTO T_CURRENT_ALARM(CSN,ALARMNAME,OCCURUTC) VALUES
    (8613,'重复 1',1000),(8613,'重复 2',1000);`);
  backend = await createIntegration({ model, database });
  const first = { domain: 'alarm', id: '8611' };
  const display = { context: { timeZone: 'Asia/Shanghai' }, clientTimeZoneStatus: 'resolved' };
  backend.bridge.startProofs();
  profileQuery(backend, first, true);
  replay = await createIntegration({ database, proofs: structuredClone(backend.bridge.proofs()) });
  backend.bridge.resetProofs();
  const detail = profileQuery(replay, first, false, display);
  const values = Object.fromEntries(detail.fields.map(({ label, value }) => [label, value]));
  assert.equal(detail.title, '链路质量下降');
  assert.equal(values.流水号, '8611');
  assert.equal(values.级别, '重要');
  assert.equal(values.确认状态, '未确认');
  assert.equal(values.状态, '已清除');
  assert.equal(values['设备/对象'], 'GE 0/0/2');
  assert.ok(Object.values(values).includes('Acc-SW-01'));
  assert.match(values.首次发生, /^2026-12-12 18:56:36 .*Asia\/Shanghai/);
  assert.ok(!Object.hasOwn(values, '最近发生'));

  const open = id => profileQuery(backend, { domain: 'alarm', id }, false, display);
  const other = open('8612');
  assert.equal(other.title, detail.title);
  assert.equal(other.fields.find(item => item.label === '流水号').value, '8612');
  assert.ok(other.fields.some(item => item.value === 'Acc-SW-02'));
  assert.ok(!other.fields.some(item => item.value === 'Acc-SW-01'));
  const english = profileQuery(replay, first, false, { ...display, locale: 'en-US' });
  assert.equal(english.fields.find(item => item.label === 'Severity').value, 'Major');
  assert.throws(() => open('8613'), /Model result exceeds published row bound: lookup/);
  assert.throws(() => open('8614'), /No unique alarm/);
  for (const id of ['08611', '8611.0', '8611 || True', '9007199254740992', '', 8611])
    assert.throws(() => open(id), /Invalid alarm address/);
  assert.throws(() => profileQuery(backend, { ...first, name: detail.title }, true), /Invalid alarm address/);
  console.log('Alarm profile passed: unique CSN, distinct same-name records, replay, localization and invalid addresses');
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  rmSync(temp, { recursive: true, force: true });
}
