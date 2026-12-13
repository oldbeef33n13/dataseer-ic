import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openModel } from '../../vendors/dari/packages/dari-model/src/telora-model.ts';

const model = process.argv[2];
const catalog = JSON.parse(readFileSync(model.replace(/\.wasm$/, '.presentation.json'), 'utf8'));
const bridge = await openModel(model);
try {
  const indexed = rows => new Map(rows.map(row => [row.dataset + '::' + row.member, row]));
  assert.deepEqual(indexed(bridge.model.displayLabels), indexed(catalog.labels));
} finally {
  await bridge.close();
}
