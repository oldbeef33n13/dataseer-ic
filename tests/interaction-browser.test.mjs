// Replay a real DARI delivery through the packaged DSH client and a browser.
// Only the DSH module registry, Markdown component and attachment transport are substituted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
