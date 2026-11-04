// Builds the "Atmospheric Forest" template through MCP, renders the scroll journey, captures the
// composed website, exports it and tests the export in real browsers.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve('.tk-cache/forest-project');
const out = resolve('.tk-cache/forest');
rmSync(dir, { recursive: true, force: true });
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const client = new Client({ name: 'forest-check', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.mjs', 'mcp', '--standalone', '--port', '7798', '--no-autosave'] }));
let fails = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  const t = r.content.find((c) => c.type === 'text');
  let json = null;
  try { json = JSON.parse(t.text); } catch { json = t?.text; }
  return { json, images: r.content.filter((c) => c.type === 'image') };
};
const save = (name, img) => writeFileSync(`${out}/${name}`, Buffer.from(img.data, 'base64'));
try {
  const t0 = Date.now();
  await call('project_create', { name: 'Forest Check', dir, template: 'forest' });
  check(true, `forest template built through engine commands in ${Date.now() - t0} ms`);
  const v = (await call('validate_project')).json;
  check(v.errors === 0, `template validates (${v.errors} errors, ${v.warnings} warnings)`);
  for (const p of [0.02, 0.23, 0.41, 0.59, 0.77, 0.96]) {
    const r = await call('render_frame', { clipId: 'clip-scroll', progress: p, width: 960, height: 540, ambientTime: 6 });
    save(`frame-${String(Math.round(p * 100)).padStart(2, '0')}.png`, r.images[0]);
    if (p === 0.02) check(r.json.drawCalls < 60, `draw calls stay low with instancing (${r.json.drawCalls} draws, ${r.json.triangles} tris)`);
  }
  for (const [name, args] of [['page-hero', { progress: 0 }], ['page-place', { progress: 0.23 }], ['page-circle', { progress: 0.41 }], ['page-night', { progress: 0.59 }], ['page-rain', { progress: 0.77, time: 3.1 }], ['page-mobile', { progress: 0.23, mobile: true }]]) {
    const c = await call('page_capture', { pageId: 'home', ...args });
    save(`${name}.jpg`, c.images[0]);
    if (c.json.consoleErrors?.length || c.json.runtimeErrors?.length) {
      check(false, `${name}: ${JSON.stringify(c.json.consoleErrors)} ${JSON.stringify(c.json.runtimeErrors)}`);
    }
  }
  check(true, 'page captures rendered');
  const rep = (await call('export_build', {})).json;
  check(rep.ok, `export ok: ${rep.totals?.files} files, ${(rep.totals?.gzipBytes / 1048576).toFixed(2)} MB gz, home load ${(rep.totals?.initialLoadBytes / 1048576).toFixed(2)} MB`);
  const test = (await call('export_test', {})).json;
  for (const r of test.results) check(r.pass, `export ${r.profile}: ready ${r.readyMs ?? '-'}ms ${[...(r.consoleErrors ?? []), ...(r.failedRequests ?? []), r.error ?? ''].join(' | ')}`);
  await call('project_save');
} catch (e) {
  fails++;
  console.log('FAIL ', e.message);
} finally {
  await client.close();
}
console.log(fails ? `${fails} failed` : 'forest check passed', out);
process.exit(fails ? 1 : 0);
