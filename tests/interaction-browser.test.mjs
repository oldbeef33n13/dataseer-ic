// Replay a real DARI delivery through the packaged DSH client and a browser.
// Only the DSH module registry, Markdown component and attachment transport are substituted.
import assert from 'node:assert/strict';
import { seedSiteAlarms } from './fixtures/site-alarm-data.mjs';
import { seedTrends } from './fixtures/trend-data.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const ui = join(root, 'vendors/dataseer-ui');
const fromUI = createRequire(join(ui, 'package.json'));
const { chromium } = fromUI('playwright');
const { build } = fromUI('esbuild');

function delivery() {
  const dir = mkdtempSync(join(tmpdir(), 'line-chart-'));
  const file = join(dir, 'message.json');
  try {
    execFileSync(process.execPath, [
      'vendors/dari/packages/dsh/dsh-plugin-dari/tests/interaction-chart-test.ts', '--fixture', file,
    ], { cwd: root, timeout: 30000 });
    return JSON.parse(readFileSync(file, 'utf8'));
  } finally {
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(dir);
  }
}

const host = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  const root = createRoot(document.querySelector('main'));
  window.__ModuleLoader__ = {load({factory}) {
    let definition, View;
    factory(id => {
      if (id === 'react') return React;
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return {
        MarkdownText: ({text}) => React.createElement('div', {className: 'markdown'}, text),
      };
      throw Error(id);
    }).apply({
      uiConversation: { events: { register(d) { definition = d; } } },
      slots: { inject(_, cb) { cb(); }, register(_, component) { View = component; } },
    });
    window.replay = event => {
      const match = definition.match[event.type](event);
      const state = definition.start({}, {event});
      const node = definition.buildViewNode({id: match.id, key: match.id, state: JSON.parse(JSON.stringify(state))});
      root.render(React.createElement(View, {node, key: node.id, sessionId: 'session-demo'}));
    };
    window.closeMessage = () => root.render(null);
  }};
`;

// Locate a real rendered mark, without calling the click handler or reading ECharts internals.
async function clickMiddlePoint(canvas) {
  const position = await canvas.evaluate(element => {
    const { width, height } = element;
    const legend = element.getRootNode().querySelector('.dari-series-mark');
    const [r, g, b] = getComputedStyle(legend).color.match(/\d+/g).map(Number);
    const pixels = element.getContext('2d').getImageData(0, 0, width, height).data;
    const points = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - r) + Math.abs(pixels[i + 1] - g) + Math.abs(pixels[i + 2] - b) < 10 &&
          pixels[i + 3] > 200) points.push({ x: i / 4 % width, y: Math.floor(i / 4 / width) });
    }
    const xs = points.map(p => p.x);
    const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
    const mark = points.filter(p => Math.abs(p.x - middle) <= 1);
    if (!mark.length) throw Error('No middle data point on the first series');
    return { x: middle, y: (mark[0].y + mark.at(-1).y) / 2 };
  });
  await canvas.click({ position });
}

test('DSH delivery → built LineChart → click, compare, filter, restore and fall back', async () => {
  const { event, answer, interaction } = delivery();
  const client = readFileSync(join(root, 'vendors/dari/dist/dsh-plugin-dari-client/lib/client.js'), 'utf8');
  assert.match(client, /dataseer-ui:[0-9a-f]{64}/);
  const bridge = await build({ stdin: { contents: host, resolveDir: ui }, bundle: true,
    write: false, platform: 'browser', minify: true });
  const executablePath = process.env.DATASEER_UI_CHROME;
  const browser = await chromium.launch(executablePath ? { executablePath } :
    existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 840, height: 740 }, colorScheme: 'light' });
    const requests = [], errors = [], selections = [];
    const filePath = href => decodeURIComponent(new URL(href).pathname).replace(/^\/(?=[A-Za-z]:\/)/, '');
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(String(e)));
    let attachment = interaction;
    // page.route handles only the first URL in a redirect chain. Intercept both requests
    // in the isolated test browser so that no HTTP server or external connection is needed.
    const session = await page.context().newCDPSession(page);
    await session.send('Fetch.enable');
    session.on('Fetch.requestPaused', async ({ requestId, request }) => {
      const url = new URL(request.url);
      const respond = (body, type) => session.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type + '; charset=utf-8' }],
        body: Buffer.from(body).toString('base64'),
      });
      if (url.href === 'https://dsh.test/') return respond(
        '<!doctype html><meta charset=utf-8><link rel="icon" href="data:,"><style>body{font:14px/1.5 system-ui;margin:18px;color:#20304a}.markdown{overflow-wrap:anywhere}summary{cursor:pointer}</style><main></main>', 'text/html');
      if (url.href === 'https://dsh.test/api/dari/drill/session-demo') {
        const body = JSON.parse(request.postData);
        selections.push({ method: request.method, headers: new Headers(request.headers), body });
        if (body.action === 'view') {
          const { from, to } = body;
          const rows = attachment.chart.rows.filter(row => row.category >= from && row.category <= to);
          const chart = { ...attachment.chart, range: { ...attachment.chart.range, from, to }, rows };
          return respond(JSON.stringify({ chart }), 'application/json');
        }
        const rows = body.actionId === 'action-site' ? { sites: [{ id: 'S10', mean: 59.2, samples: 3 }] }
          : { devices: [{ id: 'D04', mean: 59.2, samples: 3 }] };
        return respond(JSON.stringify({ ...rows, truncated: false }), 'application/json');
      }
      const path = url.searchParams.get('path');
      requests.push(path);
      if (url.origin !== 'https://dsh.test' || url.pathname !== '/api/file') return respond('', 'text/plain');
      // The DSH attachment controller redirects to an immutable version of the same file.
      if (!url.searchParams.has('v')) {
        url.searchParams.set('v', '1');
        return session.send('Fetch.fulfillRequest', { requestId, responseCode: 302,
          responseHeaders: [{ name: 'Location', value: url.search }] });
      }
      if (path === filePath(event.data.source.href)) return respond(answer, 'text/markdown');
      if (path === filePath(event.data.source.interaction.href)) return respond(JSON.stringify(attachment), 'application/json');
      return session.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
    });
    await page.goto('https://dsh.test/');
    // An older IC client could persist the Coral preset before its palette UI was hidden.
    const layout = { fontFamily: 'system-ui, sans-serif', fontSize: 15, lineWidth: 3, radius: 8 };
    const legacy = { primary: '#ff6263', palette: ['#ff6263', '#3886ff', '#00c9ac'], ...layout };
    if (!process.env.DSH_THEME_FILE) await page.evaluate(value => {
      for (const scheme of ['light', 'dark']) {
        localStorage.setItem('dsh.appearance.v1.dataseer-ic.' + scheme, JSON.stringify(value));
      }
    }, legacy);
    await page.addScriptTag({ content: bridge.outputFiles[0].text });
    await page.addScriptTag({ content: client });
    const replay = () => page.evaluate(message => window.replay(message), event);
    const canvas = page.locator('.dari-chart-canvas canvas').first();
    const date = page.getByRole('combobox', { name: '选择对比位置' });
    const selected = page.locator('.compare [aria-pressed=true]');
    await replay();
    await canvas.waitFor();
    await date.waitFor();
    if (!process.env.DSH_THEME_FILE) {
      const config = JSON.parse(readFileSync(join(root, 'runtime/dsh-theme.json')));
      const line = page.locator('.line-panel');
      assert.equal(await line.evaluate(el => el.style.getPropertyValue('--focus')), config.light.primary);
      const expected = config.light.palette[0].slice(1).match(/../g).map(c => parseInt(c, 16));
      assert.equal(await page.locator('.dari-series-mark').first().evaluate(el => getComputedStyle(el).color),
        'rgb(' + expected.join(', ') + ')');
      for (const scheme of ['light', 'dark']) {
        const stored = await page.evaluate(s => ['dataseer-ic', 'dataseer-ic.classic'].map(key =>
          JSON.parse(localStorage.getItem('dsh.appearance.v1.' + key + '.' + s))), scheme);
        assert.deepEqual(stored, [legacy, layout]);
      }
      assert.equal(await line.evaluate(el => el.style.getPropertyValue('--font-size')), '15px');
      assert.equal(await line.evaluate(el => el.style.getPropertyValue('--radius')), '8px');
      assert.match(await line.evaluate(el => el.style.fontFamily), /system-ui/);
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.locator('.line-panel[style*="--focus: ' + config.dark.primary + '"]').waitFor();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.locator('.line-panel[style*="--focus: ' + config.light.primary + '"]').waitFor();
    }
    assert.equal(await date.inputValue(), '2026-12-04');
    assert.match(await page.locator('.compare').innerText(), /84\.18%/);
    await clickMiddlePoint(canvas);
    await selected.waitFor();
    assert.equal(await date.inputValue(), '2026-12-02');
    assert.match(await selected.innerText(), /江州高新园区[\s\S]*59\.2%/);
    await page.locator('[data-dari-highlighted-points="1"]').waitFor();
    await date.selectOption('2026-12-04');
    assert.match(await selected.innerText(), /84\.18%/);
    assert.match(await page.locator('.compare').innerText(), /63\.8%/);
    if (process.env.DSH_LINE_SCREENSHOT) await page.locator('main').screenshot({ path: process.env.DSH_LINE_SCREENSHOT });
    await page.locator('.dari-series-chip[title="江州高新园区"]').click();
    assert.equal(await selected.count(), 0);
    assert.equal(await page.locator('.compare button').count(), 1);
    await page.getByRole('button', { name: '选择系列', exact: true }).click();
    await page.getByRole('checkbox', { name: '江州高新园区' }).check();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.compare button').count(), 2);
    await canvas.hover();
    await page.keyboard.down('Control');
    try {
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -370);
    } finally {
      await page.keyboard.up('Control');
    }
    await date.locator('option').nth(4).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '恢复全图' }).click();
    assert.equal(await date.locator('option').count(), 5);
    await page.getByText('查看交互能力', {exact:true}).click();
    await page.getByText(/基础操作 · 显示设置/).waitFor();
    await page.getByText('查看原图', {exact:true}).click();
    assert.match(await page.locator('details .markdown').innerText(), /chart_1\.svg/);
    await page.setViewportSize({ width: 375, height: 760 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(requests.length, 4, 'local interactions must not re-query');
    await page.evaluate(() => window.closeMessage());
    await canvas.waitFor({ state: 'detached' });

    attachment = structuredClone(interaction);
    attachment.chart.rows.push({ ...attachment.chart.rows[0], value: null });
    await Promise.all([page.waitForResponse(response => response.status() === 200 &&
      response.url().includes('-interaction.json')), replay()]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('main .markdown').first().waitFor();
    assert.equal(await page.locator('main .markdown').first().textContent(), answer);
    assert.equal(await canvas.count(), 0);
    assert.equal(requests.length, 8);
    await page.evaluate(() => window.closeMessage());
    await page.locator('main > *').waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 840, height: 800 });
    attachment = structuredClone(interaction);
    // Deliberately leave the old CPU title to catch label-based metric guessing.
    attachment.chart.drill = { actionId: 'action-demo', metric: 'memory', rows: [4] };
    await replay();
    await canvas.waitFor();
    assert.equal(selections.length, 0, 'the initial chart must not load devices');
    await clickMiddlePoint(canvas);
    await page.locator('.devices tbody tr').waitFor();
    assert.equal(selections.length, 1);
    assert.equal(selections[0].method, 'POST');
    assert.equal(selections[0].headers.get('X-Dari-Action'), 'drill');
    assert.deepEqual(selections[0].body, { version: 1, sessionId: 'session-demo', deliveryId: event.data.id,
      chartId: 'chart_1', actionId: 'action-demo', row: 4 });
    assert.equal(await page.locator('.devices thead th').nth(1).innerText(), '内存均值');
    assert.match(await page.locator('.devices tbody').innerText(), /D04[\s\S]+59\.2%/);
    await page.getByRole('button', { name: '关闭设备明细' }).click();
    assert.equal(await date.inputValue(), '2026-12-02');
    await date.selectOption('2026-12-04');
    assert.equal(selections.length, 1);

    const site = { actionId: 'action-site', target: 'site', metric: 'memory', rows: [4] };
    const device = { ...attachment.chart.drill, target: 'device' };
    for (const actions of [{ drills: [device, site] }, { drill: site }]) {
      await page.evaluate(() => window.closeMessage());
      await canvas.waitFor({ state: 'detached' });
      attachment = structuredClone(interaction);
      Object.assign(attachment.chart, actions);
      const before = selections.length;
      await replay();
      await canvas.waitFor();
      await clickMiddlePoint(canvas);
      const targets = page.locator('.drill-targets button');
      if (actions.drills) {
        await targets.first().waitFor();
        assert.equal(selections.length, before, 'multiple targets must wait for the user');
        await page.getByRole('button', { name: '按站点' }).click();
      }
      await page.locator('.devices tbody tr').waitFor();
      assert.equal(await targets.count(), actions.drills ? 2 : 0);
      assert.equal(selections.length, before + 1);
      assert.deepEqual(selections.at(-1).body, { ...selections[0].body, actionId: 'action-site' });
      assert.equal(await page.locator('.devices thead th').first().innerText(), '站点');
      assert.match(await page.locator('.devices tbody').innerText(), /S10/);
    }
    await page.evaluate(() => window.closeMessage());
    await canvas.waitFor({ state: 'detached' });
    attachment = structuredClone(interaction);
    attachment.chart.range = { from: '2026-11-30', to: '2026-12-04', actionId: 'date',
      zone: 'Asia/Shanghai' };
    await replay();
    await canvas.waitFor();
    await page.locator('.dari-series-chip[title="江州高新园区"]').click();
    const picker = page.locator('.date-picker');
    const choose = picker.locator('.picker-trigger');
    await choose.click();
    assert.equal(await choose.getAttribute('aria-expanded'), 'true');
    await page.mouse.click(4, 4);
    assert.equal(await choose.getAttribute('aria-expanded'), 'false');
    await choose.click();
    await page.keyboard.press('Escape');
    assert.equal(await choose.getAttribute('aria-expanded'), 'false');
    assert.equal(await choose.evaluate(el => el.matches(':focus')), true);
    await choose.click();
    await picker.getByText('上一时段').click();
    assert.equal(await picker.getByLabel('开始日期').inputValue(), '2026-11-25');
    await picker.getByLabel('开始日期').fill('2026-12-02');
    await picker.getByLabel('结束日期').fill('2026-12-03');
    await picker.getByText('重新查询').click();
    await picker.getByText(/已重查/).waitFor();
    assert.equal(await date.locator('option').count(), 2);
    assert.equal(await page.locator('.compare button').count(), 1);
    assert.deepEqual(selections.at(-1).body, { version: 1, sessionId: 'session-demo', deliveryId: event.data.id,
      chartId: 'chart_1', actionId: 'date', action: 'view', from: '2026-12-02', to: '2026-12-03' });
    await choose.click();
    await picker.getByText('下一时段').click();
    await picker.getByLabel('开始日期').fill('2027-01-01');
    await picker.getByLabel('结束日期').fill('2027-01-02');
    await picker.getByText('重新查询').click();
    await picker.getByText(/已保留上次结果/).waitFor();
    assert.equal(await date.locator('option').count(), 2);
    await choose.click();
    await picker.getByText('恢复原日期').click();
    await picker.getByText(/2026-11-30/).waitFor();
    assert.equal(await date.locator('option').count(), 5);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('DSH renders three independent result tables and keeps surrounding text, charts and fallback', async () => {
  const sample = delivery();
  // A local regression run can replay an isolated, read-only IC submission here.
  const multi = process.env.IC_MULTI_TABLE_FIXTURE
    ? JSON.parse(readFileSync(process.env.IC_MULTI_TABLE_FIXTURE, 'utf8')) : sample.multi;
  const client = readFileSync(join(root, 'vendors/dari/dist/dsh-plugin-dari-client/lib/client.js'), 'utf8');
  const bridge = await build({ stdin: { contents: host, resolveDir: ui }, bundle: true, write: false, platform: 'browser', minify: true });
  const browser = await chromium.launch(process.env.DATASEER_UI_CHROME ? { executablePath: process.env.DATASEER_UI_CHROME } :
    existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1050, height: 880 }, locale: 'zh-CN' });
    page.setDefaultTimeout(5500);
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    let current = multi;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.href === 'https://dsh.test/') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{font:14px/1.6 system-ui;margin:20px auto;max-width:880px;color:#192537}.markdown{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer;color:#576980}</style><main></main></html>' });
      if (url.pathname === '/api/file') {
        const file = url.searchParams.get('path');
        if (file?.endsWith('-answer.md')) return route.fulfill({ body: current.answer });
        if (file?.endsWith('-interaction.json')) return route.fulfill({ json: current.interaction });
      }
      requests.push(url.pathname);
      return route.abort();
    });
    await page.goto('https://dsh.test/');
    await page.addScriptTag({ content: bridge.outputFiles[0].text });
    await page.addScriptTag({ content: client });
    const replay = () => page.evaluate(event => window.replay(event), current.event);
    const panels = page.locator('.table-panel');
    const visible = page.locator('.markdown:visible');
    const ready = n => page.waitForFunction(n => document.querySelectorAll('details:not([data-dari-capabilities])').length === n, n);
    const cell = p => p.locator('tbody tr:first-child td:first-child');
    const click = (target, name) => target.getByRole('button', { name, exact: true }).click();
    await replay();
    await ready(3);
    assert.equal(await panels.count(), 3);
    const descriptions = page.locator('details[data-dari-capabilities]');
    assert.equal(await descriptions.count(), 3);
    await descriptions.first().getByText('查看交互能力', { exact: true }).click();
    assert.match(await descriptions.first().innerText(), /基础操作.*多列排序.*按列筛选/);
    assert.equal(await descriptions.nth(1).evaluate(el => el.open), false);
    await descriptions.first().getByText('查看交互能力', { exact: true }).click();
    const notes = (await visible.allTextContents()).join('\n');
    assert.match(notes, /服务器[\s\S]*存储设备[\s\S]*网络设备[\s\S]*口径/);
    assert.ok(!notes.includes('| ---') && !notes.includes('**表 '));
    for (const [i, count] of [102, 58, 84].entries()) {
      const panel = panels.nth(i);
      const expected = multi.interaction.tables[i];
      assert.equal(expected.total, count);
      assert.deepEqual(await panel.locator('thead th').allInnerTexts(), expected.headers);
      assert.deepEqual(await panel.locator('tbody tr').first().locator('td').allInnerTexts(), expected.rows[0]);
      assert.equal(await panel.locator('tbody tr').count(), 25);
    }
    await click(panels.first(), '下一页');
    await panels.first().getByText(multi.interaction.tables[0].rows[25][0], { exact: true }).first().waitFor();
    assert.equal(await cell(panels.nth(1)).innerText(), multi.interaction.tables[1].rows[0][0]);
    for (const [i, last] of [5, 3, 4].entries()) {
      const panel = panels.nth(i);
      await click(panel, '跳转到指定页');
      await panel.getByLabel('跳到页', { exact: true }).fill(String(last));
      await click(panel, '跳转');
      const expected = multi.interaction.tables[i].rows.slice(25 * (last - 1));
      await panel.getByText(expected[0][0], { exact: true }).first().waitFor();
      assert.deepEqual(await panel.locator('tbody tr td:first-child').allInnerTexts(), expected.map(row => row[0]));
    }
    assert.deepEqual(await Promise.all([0,1,2].map(i => panels.nth(i).locator('tbody tr').count())), [2,8,9]);
    await click(panels.nth(1), '放大表格');
    const enlarged = page.getByRole('dialog');
    await enlarged.getByRole('button', { name:'下载本页 CSV' }).waitFor();
    const pending = page.waitForEvent('download');
    await click(enlarged,'下载本页 CSV');
    const download = await pending;
    const csv = readFileSync(await download.path(), 'utf8');
    assert(csv.includes(multi.interaction.tables[1].rows.at(-1)[0]));
    assert(!csv.includes(multi.interaction.tables[0].rows.at(-1)[0]));
    await page.keyboard.press('Escape');
    await enlarged.waitFor({ state:'hidden' });
    await page.locator('summary').first().click();
    await page.getByText(multi.interaction.tables[0].original, { exact: true }).waitFor();
    assert.equal(await page.locator('details[open]').count(), 1);

    // A failed middle card must keep only its own Markdown. A chart can
    // occupy the original gap between two tables with the same source.
    current = structuredClone(sample.both);
    await replay();
    await ready(3);
    await page.locator('.dari-chart-canvas canvas').first().waitFor();
    assert.equal(await panels.count(), 2);
    current = structuredClone(sample.multi);
    current.interaction.tables[1].rows = [];
    await replay();
    await ready(2);
    assert.equal(await panels.count(), 2);
    const restored = (await visible.allTextContents()).join('\n');
    assert(restored.includes('**表 2') && !restored.includes('**表 1') && !restored.includes('**表 3'));

    // Repeated titles and bindings, with two independent tables between the charts.
    current = structuredClone(sample.dashboard);
    await replay();
    await ready(7);
    const lines = page.locator('.line-panel');
    const figures = page.locator('.figure-panel');
    assert.equal(await lines.count(), 2);
    assert.equal(await panels.count(), 2);
    assert.deepEqual(await figures.evaluateAll(els => els.map(e => e.dataset.figure)), ['BarChart', 'PieChart', 'AreaChart']);
    assert.deepEqual(await page.locator('details:not([data-dari-capabilities]) > summary').allInnerTexts(),
      ['查看原图', '查看原表', '查看原图', '查看原图', '查看原表', '查看原图', '查看原图']);
    assert.match((await visible.allTextContents()).join('\n'), /运行概览[\s\S]*设备构成说明[\s\S]*统计口径说明/);
    await click(panels.first(), '下一页');
    await panels.first().getByText('服务器-26', { exact: true }).waitFor();
    const menu = p => p.locator('.dari-chart-quick-menu');
    const settings = p => p.getByRole('button', { name: '图表设置', exact: true }).first().click();
    await settings(lines.first());
    await menu(lines.first()).getByLabel('显示提示框').uncheck();
    await page.keyboard.press('Escape');
    await settings(lines.last());
    assert.ok(await menu(lines.last()).getByLabel('显示提示框').isChecked());
    await page.keyboard.press('Escape');
    const pie = figures.nth(1);
    await settings(pie);
    assert.equal(await menu(pie).locator('input[type=color]').count(), 0);
    const saving = page.waitForEvent('download');
    await menu(pie).getByRole('button', { name: '下载图片' }).click();
    const png = await saving;
    assert.equal(readFileSync(await png.path()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    await click(pie, '放大图表');
    await page.getByRole('dialog').first().waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').first().waitFor({ state: 'hidden' });
    assert.equal(await cell(panels.first()).innerText(), '服务器-26');
    assert.equal(await cell(panels.last()).innerText(), '存储设备-1');
    // A malformed pie must not unmount the rest of the delivery.
    current = structuredClone(sample.dashboard);
    current.interaction.charts[2].figure.option.series = [];
    await page.evaluate(() => window.closeMessage());
    await lines.first().waitFor({ state: 'detached' });
    await replay();
    await ready(6);
    assert.equal(await lines.count(), 2);
    assert.equal(await panels.count(), 2);
    assert.equal(await figures.count(), 2);
    assert.ok((await visible.allTextContents()).join('\n').includes('chart_3.svg'));
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

function seedCategoryAlarms(db) {
  db.exec(`CREATE TABLE T_CURRENT_ALARM (
    CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, MENAME TEXT, MONAME TEXT, SEVERITY INTEGER,
    ACKED INTEGER DEFAULT 0, CLEARED INTEGER DEFAULT 0, OCCURUTC INTEGER, LATESTOCCURUTC INTEGER, MECATEGORY TEXT,
    LOCATION TEXT, PROBABLECAUSE TEXT, MEDN TEXT, TENANTID TEXT, STREXT13 TEXT
  );
  CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT,TENANT_ID TEXT,SITE_TYPE TEXT,ALIAS TEXT);
  CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY,TENANT_NAME TEXT);
  CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT,ipAddress TEXT,sn TEXT,productName TEXT,
    unifiedStatus TEXT,manufacturer TEXT,classification TEXT,productModel TEXT,subClassName TEXT,
    tenantId TEXT,projectId TEXT,refParentSubnet TEXT,parentResId TEXT);`);
  // Resolving an alarm also checks the main device identity across resource kinds.
  for (const name of ['PhysicalServerView','HuaweiStorageDevice','EntPonElement','FCSwitchDevice','EntCollaborationElement']) {
    db.exec(`CREATE TABLE ${name} AS SELECT * FROM EntNetworkElementView WHERE 0`);
  }
  const insert = db.prepare('INSERT INTO T_CURRENT_ALARM(CSN,ALARMNAME,SEVERITY,OCCURUTC,MECATEGORY) VALUES (?,?,?,?,?)');
  for (let i = 1; i <= 150; i++) {
    insert.run(i, '告警-' + i, i % 2 ? 2 : 3, 1797072996000 + i, i % 3 ? 'NetworkElement' : 'EntPonElement');
  }
}

function deliverAlarms(t, model, siteTime, declarations = '') {
  return deliverFixture(t, model, siteTime ? 'site-alarm-breakdown.dari' : 'linked-alarm-comparison.dari',
    siteTime ? db => seedSiteAlarms(db, siteTime) : seedCategoryAlarms, siteTime, declarations);
}

async function deliverFixture(t, model, name, seed, siteTime, declarations = '') {
  const { apply } = await import('../vendors/dari/dist/dsh-plugin-dari/lib/index.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'ic-reactive-'));
  const dataFile = join(dir, 'alarms.sqlite');
  const session = { id: 'session-demo', header: { cwd: dir } };
  const files = new Map(), tools = new Map(), routes = new Map(), cleanup = [];
  t.after(() => {
    for (const dispose of cleanup.reverse()) dispose?.();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = new DatabaseSync(dataFile);
  try {
    seed(db);
  } finally {
    db.close();
  }
  const draft = readFileSync(join(root, 'tests/fixtures', name), 'utf8');
  writeFileSync(join(dir, 'alarms.dari'), declarations ? draft.replace('answer tree!', declarations + '\nanswer tree!') : draft);
  const services = {
    sessions: new Map([[session.id, session]]), workspaceRegistry: { archivedSessionIds: [] },
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch); } } },
    attachments: {
      async saveFile({ name, data }) { files.set(name, Buffer.from(data).toString()); return { name }; },
      fileHostPath: ({ name }) => join(dir, name),
    },
  };
  const listeners = [];
  apply({
    get: name => services[name], on(name, cb) { if (name === 'agent/pre-step') listeners.push(cb); return () => {}; },
    logger: { info() {} }, systemPrompt: { section() {} },
    effect(install) { cleanup.push(install()); }, tools: { register(tool) { tools.set(tool.name, tool); } },
  }, { domain: 'ic', model, dataFile });
  const messages = [];
  const exec = { agent: { session, inject: message => messages.push(message) }, signal: new AbortController().signal };
  if (siteTime) {
    const user = { source: { kind: 'user', rpcId: 'q', clientTimeZone: 'Asia/Shanghai' } };
    for (const listener of listeners) await listener({ ...exec, messages: [user] }, async () => ({ messages: [user] }));
  }
  const clock = siteTime && t.mock.method(Date, 'now', () => siteTime);
  try {
    const result = await tools.get('dari_submit').execute({ src_path: 'alarms.dari' }, exec);
    assert.equal(messages.length, 1, result?.text);
  } finally {
    clock?.mock.restore();
  }
  const [message] = messages;
  const interaction = JSON.parse(files.get(message.id + '-interaction.json'));
  const action = routes.get('/api/dari/drill/' + session.id);
  assert.equal(typeof action, 'function');
  const objectContext = (args = {}) => tools.get('dari_object_context').execute(args, exec);
  return { event: { type: 'user/message', data: message }, files, interaction, action, objectContext };
}

async function replayDelivery(t, { event, files, action }) {
  const bridge = await build({ stdin: { contents: host, resolveDir: ui }, bundle: true, write: false, platform: 'browser', minify: true });
  const browser = await chromium.launch(process.env.DATASEER_UI_CHROME ? { executablePath: process.env.DATASEER_UI_CHROME } :
    existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1030, height: 860 }, locale: 'zh-CN' });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === 'https://dsh.test/') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="icon" href="data:,"><main></main></html>' });
    if (url.pathname === '/api/file') {
      const body = files.get(basename(url.searchParams.get('path')));
      if (body !== undefined) return route.fulfill({ body });
    }
    if (url.pathname !== '/api/dari/drill/session-demo') return route.abort();
    requests.push(request.postDataJSON());
    const response = await action(new Request(url, {
      method: request.method(), headers: request.headers(), body: request.postData(),
    }));
    if (!response.ok) errors.push('Drill returned ' + response.status);
    return route.fulfill({ status: response.status, json: await response.json() });
  });
  await page.goto('https://dsh.test/');
  await page.addScriptTag({ content: bridge.outputFiles[0].text });
  await page.addScriptTag({ path: join(root, 'vendors/dari/dist/dsh-plugin-dari-client/lib/client.js') });
  await page.evaluate(event => window.replay(event), event);
  return { page, requests, errors };
}

const model = process.env.IC_MODEL_FILE || join(root, 'vendors/lab-ontology/dist/ic-model.wasm');
test('IC delivery → declared and inferred chart filters → independent SQLite pages', {
  skip: !process.env.IC_MODEL_FILE && !existsSync(model) && 'Build the IC model or supply IC_MODEL_FILE',
}, async t => {
  const delivery = await deliverAlarms(t, model);
  const { interaction, action } = delivery;
  const [pie, bar] = interaction.charts;
  assert.deepEqual(pie.link.targets, ['table_1']);
  assert.deepEqual(bar.link.targets, ['table_1', 'table_2']);
  assert.notEqual(pie.link.dimension, bar.link.dimension);
  // A strict shape check guards against leaking column names, predicates, raw keys or tickets.
  const edge = (source, target, origin) => ({
    source: source.id, target, dimension: source.link.dimension, origin,
  });
  for (const chart of [pie, bar]) assert.match(chart.link.dimension, /^dimension_[1-9]\d*$/);
  assert.deepEqual(interaction.reactive, { version: 1, bindings: [
    edge(pie, 'table_1', 'declared'), edge(bar, 'table_1', 'inferred'), edge(bar, 'table_2', 'inferred'),
  ] });
  const { page, requests, errors } = await replayDelivery(t, delivery);
  const detail = page.locator('.table-panel').nth(0), compare = page.locator('.table-panel').nth(1);
  const severity = page.locator('[data-figure="PieChart"]'), kind = page.locator('[data-figure="BarChart"]');
  const choose = (panel, label) => panel.getByLabel('筛选明细', { exact: true }).selectOption({ label });
  const rows = panel => panel.locator('tbody tr td:first-child');
  const expectRows = async (panel, start, step = 1) => {
    await rows(panel).first().getByText('告警-' + start, { exact: true }).waitFor();
    assert.deepEqual(await rows(panel).allInnerTexts(), Array.from({ length: 25 }, (_, i) => '告警-' + (start - step * i)));
  };
  for (const panel of [compare, detail]) {
    await panel.getByRole('button', { name: '下一页', exact: true }).click();
    await expectRows(panel, 125);
  }
  // The declared selection resets only the detail window. The comparison stays on page two.
  await choose(severity, '重要');
  await expectRows(detail, 149, 2);
  await expectRows(compare, 125);
  assert.deepEqual(requests.map(({ chartId, page }) => [chartId, page]),
    [['table_2', 1], ['table_1', 1], ['table_1', 0]]);
  // The second graph has two legal targets. It must not issue speculative requests.
  await choose(kind, 'PON 网元');
  const target = kind.getByLabel('目标表', { exact: true });
  assert.equal(await target.inputValue(), '');
  assert.equal(requests.length, 3);
  await target.selectOption('table_1');
  await expectRows(detail, 147, 6);
  await expectRows(compare, 125);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.at(-1).filter, [pie, bar].map((chart, i) => ({
    chartId: chart.id, index: chart.link.labels.indexOf(i ? 'PON 网元' : '重要'),
  })));
  await target.selectOption('table_2');
  await expectRows(detail, 149, 2);
  await expectRows(compare, 150, 3);
  assert.deepEqual(requests.slice(4).map(r => r.chartId).sort(), ['table_1', 'table_2']);
  await severity.getByRole('button', { name: '清除筛选', exact: true }).click();
  await expectRows(detail, 125);
  await expectRows(compare, 150, 3);
  const { instance } = requests[0].revision;
  assert.match(instance, /^[a-f0-9]{32}$/);
  const latest = new Map();
  for (const request of requests) {
    const { chartId, revision } = request;
    assert.equal(revision.instance, instance);
    assert.ok(Number.isSafeInteger(revision.sequence));
    assert.ok(revision.sequence > (latest.get(chartId)?.revision.sequence ?? 0));
    latest.set(chartId, request);
  }
  // Even a valid comparison page ticket cannot extend the pie's declared scope.
  const forged = structuredClone(latest.get('table_2'));
  forged.revision.sequence++;
  forged.filter = { chartId: pie.id, index: pie.link.labels.indexOf('重要') };
  const denied = await action(new Request('https://dsh.test/api/dari/drill/session-demo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dari-Action': 'drill' },
    body: JSON.stringify(forged),
  }));
  assert.equal(denied.status, 409);
  // A rejected input cannot consume the browser's next valid sequence.
  await compare.getByRole('button', { name: '下一页', exact: true }).click();
  await expectRows(compare, 75, 3);
  assert.deepEqual(requests.at(-1).revision, forged.revision);
  await compare.locator('tbody td').first().getByRole('button').click();
  await page.getByRole('dialog').getByText('75', { exact: true }).waitFor();
  assert.equal(requests.at(-1).action, 'profile');
  assert.deepEqual(errors, []);
});

test('IC site count declarations affect only their bound chart or table action', {
  skip: !process.env.IC_MODEL_FILE && !existsSync(model) && 'Build the IC model or supply IC_MODEL_FILE',
}, async t => {
  const { interaction } = await deliverAlarms(t, model, Date.now(), `interaction! {
    on chart_rows.n { drill_down(by: ic::CurrentAlarm::SOURCE, mode: off); }
    on rank_rows.n { drill_down(by: ic::CurrentAlarm::SOURCE); }
  }`);
  assert.equal(interaction.chart.breakdown, undefined);
  const { blocks } = interaction.manifest;
  const drills = id => blocks.find(block => block.id === id).actions.filter(a => a.kind === 'drill_down');
  assert.deepEqual(drills(interaction.chart.id), []);
  assert.deepEqual(drills(interaction.tables[0].id).map(a => a.origin), ['declared']);
  assert.ok(interaction.tables[0].entities.some(entry => entry.type === 'site'));
});

test('IC site counts → historical events → device, port, physical link and peer', {
  skip: !process.env.IC_MODEL_FILE && !existsSync(model) && 'Build the IC model or supply IC_MODEL_FILE',
}, async t => {
  const delivery = await deliverAlarms(t, model, Date.now());
  const { chart, tables, manifest } = delivery.interaction;
  assert.deepEqual(chart.breakdown?.counts, [239, 37]);
  assert.deepEqual(chart.breakdown.labels, ['江州总部', '江州智造园区']);
  assert.deepEqual(Object.keys(chart.breakdown).sort(), ['counts', 'ids', 'labels']);
  const count = tables[0].entities.find(entry => entry.type === 'site-alarm-drill');
  assert.equal(count.column, 1);
  assert.notEqual(chart.breakdown.ids[0], count.ids[0]);
  assert.ok(manifest.blocks.every(block => block.actions.some(a => a.kind === 'drill_down' && a.origin === 'inferred')));
  assert.doesNotMatch(JSON.stringify(delivery.interaction), /internalBreakdown|alarm_occur_utc_raw|rank_rows|chart_rows/);
  const { page, requests, errors } = await replayDelivery(t, delivery);
  const table = page.locator('.table-panel');
  const history = page.getByLabel('查看历史告警', { exact: true });
  await history.selectOption('0');
  const panel = page.locator('.device-profile');
  await panel.getByText(/第 1–25 条，共 239 条/).waitFor();
  assert.equal(requests.at(-1).actionId, chart.breakdown.ids[0]);
  await panel.getByText(/#8611$/).waitFor();
  // A valid ticket cannot cross components or replace the bound site or offset.
  const first = requests.at(-1);
  for (const override of [{ chartId: tables[0].id }, { actionId: count.ids[0] }, { offset: 25 }, { id: 'site-park' }]) {
    const denied = await delivery.action(new Request('https://dsh.test/api/dari/drill/session-demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dari-Action': 'drill' },
      body: JSON.stringify({ ...first, ...override }),
    }));
    assert.ok([400, 409].includes(denied.status), 'Rejected ' + Object.keys(override)[0] + ' with ' + denied.status);
  }
  await panel.getByRole('button', { name: '下一页' }).click();
  await panel.getByText(/第 26–50 条，共 239 条/).waitFor();
  await panel.getByText(/#8586$/).waitFor();
  await history.selectOption('1');
  await panel.getByText(/第 1–25 条，共 37 条/).waitFor();
  await history.selectOption('-1');
  await table.locator('tbody td').nth(1).getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/第 1–25 条，共 239 条/).waitFor();
  assert.equal(requests.at(-1).actionId, count.ids[0]);
  const follow = async label => dialog.getByRole('button', { name: label }).first().click();
  await follow(/#8611$/);
  await dialog.getByText('8611', { exact: true }).waitFor();
  const alarm = await delivery.objectContext();
  assert.equal(alarm.origin, 'profile');
  assert.equal(alarm.alarm.id, '8611');
  assert.equal(alarm.port.id, 'acc-port');
  await follow(/Acc-SW-01|来源设备档案/);
  await dialog.getByRole('button', { name: /网络端口/ }).first().waitFor();
  const source = await delivery.objectContext();
  assert.equal(source.selected, 'device');
  assert.equal(source.port.id, 'acc-port');
  await follow(/网络端口/);
  await follow(/GigabitEthernet0\/0\/1/);
  await dialog.getByRole('button', { name: /EnterprisePhysicalLink-151/ }).first().waitFor();
  const local = await delivery.objectContext();
  assert.equal(local.selected, 'port');
  assert.equal(local.links[0].peerPort.id, 'core-port');
  await follow(/EnterprisePhysicalLink-151/);
  await dialog.getByRole('button', { name: /Core-SW-01/ }).first().waitFor();
  assert.equal((await delivery.objectContext()).selected, 'link');
  await follow(/Core-SW-01/);
  await dialog.getByText('正常', { exact: true }).first().waitFor();
  await dialog.getByText('Core-SW-01', { exact: true }).first().waitFor();
  assert.equal((await delivery.objectContext()).device.id, 'core');
  await follow(/关闭详情/);
  await table.locator('tbody td').first().getByRole('button').click();
  await follow(/当前告警列表/);
  await dialog.getByText(/#9202$/).waitFor();
  assert.equal((await delivery.objectContext()).status, 'no_context');
  assert.deepEqual(errors, []);
});

test('IC paired trends → shared dates, per-chart granularity, cost and rollback', {
  skip: !process.env.IC_MODEL_FILE && !existsSync(model) && 'Build the IC model or supply IC_MODEL_FILE',
}, async t => {
  const delivery = await deliverFixture(t, model, 'trend-comparison.dari', seedTrends);
  const [cpu, memory] = delivery.interaction.charts;
  assert.equal(cpu.trend?.peer, memory.id);
  assert.equal(memory.trend?.peer, cpu.id);
  assert.notEqual(cpu.trend.actionId, memory.trend.actionId);
  assert.doesNotMatch(JSON.stringify(delivery.interaction), /device_kpi_tenant_id|cpu_trend|memory_trend|parameters/);
  const { page, requests, errors } = await replayDelivery(t, delivery);
  const tools = page.locator('.trend-tools');
  const left = tools.nth(0), right = tools.nth(1);
  const change = async (control, from, to) => {
    await control.locator('.picker-trigger').click();
    await control.getByLabel('开始日期').fill(from);
    await control.getByLabel('结束日期').fill(to);
    await control.getByText('重新查询', { exact: true }).click();
  };
  const mode = part => part.getByLabel('采样粒度');
  const sync = part => part.getByLabel('同步日期');
  const message = part => part.getByRole('status');
  const waitForStats = async (part, text) => {
    await part.locator('details div').filter({ hasText: text }).waitFor({ state: 'attached' });
  };
  await sync(left).check();
  assert.ok(await sync(right).isChecked());
  assert.equal(requests.length, 0);
  await mode(left).selectOption('hour');
  await waitForStats(left, /返回 168 个点/);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].items.map(i => i.id), [cpu.id]);
  assert.equal(await mode(right).inputValue(), 'day');
  await change(right, '2026-12-12', '2026-12-14');
  await waitForStats(right, /查询 1 次.*读取 1 批.*返回 75 个点/);
  assert.deepEqual(requests[1].items.map(i => i.mode), ['day', 'hour']);
  assert.equal(requests[0].revision.instance, requests[1].revision.instance);
  assert.ok(requests[1].revision.sequence > requests[0].revision.sequence);
  for (const control of [left, right]) {
    assert.match(await control.locator('.picker-trigger').innerText(), /2026-12-12/);
  }
  await change(left, '2026-11-15', '2026-12-14');
  await message(left).filter({ hasText: /500/ }).waitFor();
  await waitForStats(right, /查询 0 次.*读取 0 批/);
  assert.match(await right.locator('.picker-trigger').innerText(), /2026-12-12/);
  assert.equal(await mode(left).inputValue(), 'hour');
  await mode(left).selectOption('day');
  await waitForStats(left, /返回 3 个点/);
  assert.deepEqual(requests.at(-1).items.map(i => i.id), [cpu.id]);
  await sync(right).uncheck();
  await change(right, '2026-12-08', '2026-12-14');
  await waitForStats(right, /返回 7 个点/);
  assert.deepEqual(requests.at(-1).items.map(i => i.id), [memory.id]);
  assert.match(await left.locator('.picker-trigger').innerText(), /2026-12-12/);
  await page.getByTitle('查看设备明细', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Core-SW-01', exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭设备明细' }).click();
  // Each chart individually fits 336 hours, but two such results exceed the event limit.
  await sync(left).check();
  await waitForStats(right, /返回 6 个点/);
  for (const part of [left, right]) {
    await mode(part).selectOption('hour');
    await waitForStats(part, /返回 72 个点/);
  }
  await change(left, '2026-12-01', '2026-12-14');
  await message(right).filter({ hasText: /600/ }).waitFor();
  assert.match(await right.locator('.picker-trigger').innerText(), /2026-12-12/);
  await waitForStats(left, /查询 0 次/);
  await mode(left).selectOption('auto');
  await waitForStats(left, /返回 72 个点/);
  await change(left, '2026-12-01', '2026-12-14');
  await waitForStats(right, /返回 350 个点/);
  assert.match(await mode(left).locator('option:checked').innerText(), /自动.*日均值/);
  assert.equal(await mode(right).inputValue(), 'hour');
  // No action may reinterpret an arbitrary chart as this metric's peer.
  for (const extra of [{ items: [...requests[0].items, { id: 'chart_3', width: 500, mode: 'day' }] },
    { maxRows: 999999 }, { actionId: memory.trend.actionId }, { items: [{ id: cpu.id, width: 1024, mode: 'raw' }] }]) {
    const res = await delivery.action(new Request('https://dsh.test/api/dari/drill/session-demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dari-Action': 'drill' },
      body: JSON.stringify({ ...requests[0], revision: { ...requests[0].revision, sequence: 100 }, ...extra }),
    }));
    assert.ok([400, 409].includes(res.status));
  }
  assert.deepEqual(errors, []);
});
