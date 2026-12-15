import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const { chromium } = createRequire(new URL('../../vendors/dataseer-ui/package.json', import.meta.url))('playwright');

test('离线展示知识能区分原稿字段和模型成员，试算、切换语言与筛选保留原值', async t => {
  const browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('../../doc/presentation/index.html', import.meta.url).href);
  const result = () => page.locator('#result').innerText();
  const raw = page.locator('#raw');
  const sample = page.locator('#samples button');
  const cases = ['重要', '2026-12-12 18:56:36', '56.32%', '56.320%', '1,000 bps', '1,234.567 MB'];
  for (const [i, value] of cases.entries()) {
    await sample.nth(i).click();
    assert.equal(await result(), value);
  }
  await sample.nth(1).click();
  await page.locator('#zone').selectOption('UTC');
  assert.equal(await result(), '2026-12-12 10:56:36');
  await raw.fill('0');
  assert.equal(await result(), '—');

  await sample.first().click();
  await page.locator('#en').click();
  assert.equal(await result(), 'Major');
  assert.equal(await raw.inputValue(), '2');
  assert.equal(await page.locator('h2').innerText(), 'Alarm Severity');
  assert.equal(await page.locator('.binding strong').innerText(), 'Severity');
  await page.locator('button[data-i="2"]').click();
  await page.locator('#zh').click();
  assert.equal(await result(), '次要');
  await raw.fill('99');
  assert.equal(await result(), '99');

  const search = page.locator('#q');
  await search.fill('ic::CurrentAlarm::SOURCE::acked');
  await raw.fill('1');
  assert.equal(await result(), '已确认');
  await search.fill('T_CURRENT_ALARM.MECATEGORY');
  assert.match(await page.locator('#detail').innerText(), /资源类型/);
  await page.locator('#tabs button').nth(1).click();
  await search.fill('EntTerminalElement.blockStatus');
  await raw.fill('1');
  assert.equal(await result(), '1');
  assert.match(await page.locator('#detail').innerText(), /保留原值/);

  await page.locator('#tabs button').nth(2).click();
  await page.locator('#dataset').selectOption('T_CURRENT_ALARM');
  assert.ok(await page.locator('#list button').count() > 0);
  await page.locator('#en').click();
  assert.match(await page.locator('#detail').innerText(), /pending review/);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of [2, 1, 0]) {
    await page.locator('#tabs button').nth(tab).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  }
  assert.deepEqual(errors, []);
});
