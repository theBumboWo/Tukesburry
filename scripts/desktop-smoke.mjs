// Launches the desktop app (dev Electron or the packaged exe), attaches over the DevTools protocol and
// verifies the window, the native bridge, the in-process engine host, MCP and headless rendering.
// Usage: node scripts/desktop-smoke.mjs [path-to-Tukesburry.exe]
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const exe = process.argv[2] ? resolve(process.argv[2]) : resolve('node_modules/electron/dist/electron.exe');
const args = process.argv[2] ? [] : ['.'];
const port = 7796;
const out = resolve('.tk-cache/desktop');
mkdirSync(out, { recursive: true });
const child = spawn(exe, [...args, '--remote-debugging-port=9333'], { env: { ...process.env, TK_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (d) => (logs += d));
child.stderr.on('data', (d) => (logs += d));
let fails = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch { /* retry */ }
    await wait(300);
  }
  throw new Error('timeout');
}
let browser;
try {
  const ping = await until(async () => (await fetch(`http://127.0.0.1:${port}/api/ping`)).json());
  check(ping.app === 'tukesburry', `engine host is running inside the app (${exe.split(/[\\/]/).pop()})`);
  browser = await until(() => puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }));
  const page = await until(async () => (await browser.pages()).find((p) => p.url().startsWith(`http://127.0.0.1:${port}`)));
  await page.waitForSelector('.hub, .editor', { timeout: 20000 });
  const bridge = await page.evaluate(() => typeof window.tkDesktop?.pickFolder === 'function' && window.tkDesktop.version);
  check(!!bridge, `native bridge available in the window (version ${bridge})`);
  const isHub = await page.$('.hub');
  check(!!isHub, 'app opens on the Hub');
  const hasNative = await page.evaluate(() => [...document.querySelectorAll('.hub-head .btn')].some((b) => b.textContent.includes('Add project from disk')) && !document.querySelector('.hub-openpath'));
  check(hasNative, 'Hub uses native folder pickers in the desktop app');
  await wait(600);
  await page.screenshot({ path: `${out}/hub.png` });

  // drive it: create a project through the API the Hub uses and confirm the editor appears
  const dir = resolve('.tk-cache/desktop-project');
  await fetch(`http://127.0.0.1:${port}/api/close`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const { rmSync } = await import('node:fs');
  rmSync(dir, { recursive: true, force: true });
  const r = await fetch(`http://127.0.0.1:${port}/api/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Desktop Smoke', dir, template: 'basic' }) });
  check(r.ok, 'project created in the desktop host');
  await page.waitForSelector('.editor .trow', { timeout: 20000 });
  await wait(1500);
  await page.screenshot({ path: `${out}/editor.png` });
  check(true, 'editor opens in the native window');

  // an agent connects over MCP to the running app and renders a frame
  const client = new Client({ name: 'desktop-smoke', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  const tools = await client.listTools();
  check(tools.tools.length > 60, `MCP agent connected to the app (${tools.tools.length} tools)`);
  await page.waitForFunction(() => document.querySelector('.tbtn.agent.on'), { timeout: 5000 }).then(() => check(true, 'toolbar shows the connected agent'), () => check(false, 'toolbar shows the connected agent'));
  const frame = await client.callTool({ name: 'render_frame', arguments: { width: 480, height: 270 } }, undefined, { timeout: 120000 });
  check(!frame.isError && frame.content.some((c) => c.type === 'image'), 'render_frame works from the packaged app (headless renderer)');
  // model pipeline (FBX conversion + gltf-transform/meshoptimizer) inside the packaged app
  const fbx = resolve('.tk-cache/models/samba.fbx');
  if (existsSync(fbx)) {
    const imp = await client.callTool({ name: 'asset_import', arguments: { source: fbx, id: 'samba' } }, undefined, { timeout: 300000 });
    const meta = imp.isError ? null : JSON.parse(imp.content.find((c) => c.type === 'text').text).meta;
    check(!!meta && !meta.optimizationError && meta.lodLevels >= 2 && meta.animations?.length > 0, `FBX import + optimisation in the packaged app (${imp.isError ? imp.content[0].text : `LODs ${meta.lodTriangles}, anims ${meta.animations}`})`);
  } else console.log('SKIP  FBX import (run scripts/model-check.mjs once to download the test models)');
  await client.close();
} catch (e) {
  fails++;
  console.log('FAIL ', e.message);
  console.log(logs.slice(-2000));
} finally {
  try { await browser?.disconnect(); } catch { /* ignore */ }
  child.kill();
}
console.log(fails ? `${fails} failed` : 'desktop smoke passed', `screenshots: ${out}`);
process.exit(fails ? 1 : 0);
