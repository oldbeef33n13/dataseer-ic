import assert from 'node:assert/strict';
import test from 'node:test';
import { formatValue } from './format.mjs';

test('区分百分数、比例和无量纲值，按地区显示小数', () => {
  const percent = { unitName: 'percent', unitType: 'ratio', valueFormat: { type: 'number', unit: '%', decimal: 2 } };
  const fraction = { unitName: 'one', unitType: 'ratio', valueFormat: { type: 'percentage', decimal: 3 } };
  assert.equal(formatValue(0.25, percent), '0.25%');
  assert.equal(formatValue(25, percent, 'de-DE'), '25,00%');
  assert.equal(formatValue(0.25, fraction), '25.000%');
  assert.equal(formatValue(0.25, { unitName: 'one' }), '0.25');
  assert.equal(formatValue(0, { valueFormat: { type: 'number', unit: '%' } }), '0%');
});

test('按显式倍率换算流量，容量按规则截断或舍入', () => {
  const bits = { type: 'bitRate', unit: 'bps', rate: '8' };
  assert.equal(formatValue(125, { unitName: 'bytes_per_second', valueFormat: bits }), '1,000 bps');
  assert.equal(formatValue(125, { unitName: 'bits_per_second', valueFormat: bits }), '125 bps');
  assert.equal(formatValue(125, { unitName: 'bytes_per_second' }), '125 B/s');
  const mb = { type: 'byte', decimal: 3, unit: 'mb' };
  assert.equal(formatValue('3.6789', { unitName: 'megabyte', valueFormat: mb }), '3.679 MB');
  const truncate = { valueFormat: { ...mb, roundingMode: 'truncate' } };
  assert.equal(formatValue('-3.6789', truncate), '-3.678 MB');
  assert.equal(formatValue('8.019', truncate), '8.019 MB');
  assert.equal(formatValue(44, { unitName: 'hertz' }), '44 Hz');
  assert.equal(formatValue('23.1', { storage: 'string', unitName: 'degree_celsius' }, 'fr-FR'), '23,1 °C');
  assert.equal(formatValue('23 ℃', { unitName: 'degree_celsius' }), '23 ℃');
});

test('明确时间编码后才按指定时区展示，缺失时间和零时刻分开', () => {
  const time = { type: 'time', format: 'YYYY-MM-DD   HH:mm:ss' };
  const millis = { storage: 'long', role: 'timestamp', timeEncoding: 'EpochMillis', valueFormat: time };
  const rfc = { timeEncoding: 'Rfc3339Text', valueFormat: time };
  assert.equal(formatValue(0, millis), '1970-01-01 08:00:00');
  assert.equal(formatValue('0', { ...millis, valueFormat: { ...time, nullValues: [0] } }), '—');
  assert.equal(formatValue(1690992000000, { role: 'timestamp', valueFormat: time }), '1690992000000');
  assert.equal(formatValue('2024-07-04T06:25:00+08:00', rfc, 'en-US', 'America/New_York'), '2024-07-03 18:25:00');
  assert.equal(formatValue('2024-07-04T06:25:00', rfc), '2024-07-04T06:25:00');
  assert.equal(formatValue('2024-02-31T00:00:00Z', rfc), '2024-02-31T00:00:00Z');
  assert.equal(formatValue(0, millis, 'zh-CN', 'Bad/Zone'), '0');
});

test('优先使用原始码，保留未知值、空串、编号和长整数', () => {
  const rule = { storage: 'integer', enum: [{ value: '0', label: '正常' }, { value: 1, label: { zh: '异常', en: 'Fault' } }] };
  assert.equal(formatValue(0, rule), '正常');
  assert.equal(formatValue('1', rule, 'en-US'), 'Fault');
  assert.equal(formatValue(1, rule), '异常');
  assert.equal(formatValue('01', rule), '01');
  assert.equal(formatValue(false, rule), 'false');
  assert.equal(formatValue('', rule), '');
  assert.equal(formatValue(null, rule), '—');
  assert.equal(formatValue(3, rule), '3');
  assert.equal(formatValue('1', { storage: 'string', enum: [{ value: 1, label: '数字' }, { value: '1', label: '文字' }] }), '文字');
  assert.equal(formatValue('000001', { storage: 'string', role: 'dimension' }), '000001');
  assert.equal(formatValue('9876543210123456789', { storage: 'long', role: 'measure' }), '9876543210123456789');
  assert.equal(formatValue('', { storage: 'string', unitName: 'day' }), '');
});
