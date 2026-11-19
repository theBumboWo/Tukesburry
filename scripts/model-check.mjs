// Imports FBX / glTF / OBJ models through MCP, checks conversion, optimisation and LOD generation,
// places them (single, animated, GPU-instanced, prefab instances) and renders the result.
// Test models are downloaded into .tk-cache/models (not shipped).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve('.tk-cache/model-project');
const out = resolve('.tk-cache/model-check');
const models = resolve('.tk-cache/models');
rmSync(dir, { recursive: true, force: true });
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const need = { 'samba.fbx': 'https://raw.githubusercontent.com/mrdoob/three.js/master/examples/models/fbx/Samba%20Dancing.fbx', 'fox.glb': 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Fox/glTF-Binary/Fox.glb', 'helmet.glb': 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb', 'tree.obj': 'https://raw.githubusercontent.com/mrdoob/three.js/master/examples/models/obj/tree.obj' };
mkdirSync(models, { recursive: true });
for (const [f, u] of Object.entries(need)) {
  if (existsSync(`${models}/${f}`)) continue;
  const r = await fetch(u);
  writeFileSync(`${models}/${f}`, Buffer.from(await r.arrayBuffer()));
}

const client = new Client({ name: 'model-check', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.mjs', 'mcp', '--standalone', '--port', '7799', '--no-autosave'] }));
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
const stage = process.argv[2] ?? 'all';
try {
  await call('project_create', { name: 'Model Check', dir, template: 'basic' });
  const imported = {};
  for (const f of ['samba.fbx', 'fox.glb', 'helmet.glb', 'tree.obj']) {
    const t0 = Date.now();
    const a = (await call('asset_import', { source: `${models}/${f}`, id: f.split('.')[0] })).json;
    imported[f] = a;
    const m = a.meta;
    console.log(`      ${f}: ${Date.now() - t0} ms, ${m.sourceFormat} → glb, ${m.triangles} tris, ${m.drawCalls} draws, LODs ${JSON.stringify(m.lodTriangles)}, anims ${JSON.stringify(m.animations)}, ${(a.bytes / 1024).toFixed(0)} KB${m.optimizationError ? ' ERROR ' + m.optimizationError : ''}`);
    for (const line of m.optimization ?? []) console.log(`        · ${line}`);
    check(a.file.endsWith('.glb') && !m.optimizationError, `${f} imported as optimised GLB`);
  }
  check(imported['samba.fbx'].meta.animations?.length > 0, `FBX animation kept (${imported['samba.fbx'].meta.animations})`);
  check(imported['samba.fbx'].meta.unitScale === 0.01, 'FBX centimetres detected and scaled to metres');
  check(imported['helmet.glb'].meta.lodLevels >= 2, `LODs generated for the helmet (${imported['helmet.glb'].meta.lodTriangles})`);
  if (stage === 'import') throw new Error('stop');
  globalThis.__ctx = { call, check, save, imported };
  const { scenePart } = await import('./model-check-scene.mjs').catch(() => ({ scenePart: null }));
  if (scenePart) await scenePart(globalThis.__ctx);
  await call('project_save');
  // export the showcase (terrain, trees, details, instancers, animated models) for perf-bench
  // the wide view sees everything at once: terrain, trees, details, both instancers, animated models
  await call('camera_configure', { cameraId: 'cam', position: [0, 9, 34], lookAt: [0, 0, -4] });
  await call('page_create', { id: 'showcase', title: 'Showcase', kind: 'main', mode: 'explore', sceneId: 'show' });
  await call('site_update', { homePageId: 'showcase' });
  const report = (await call('export_build', { force: true, posters: false })).json;
  check(!!report && !report.errors?.length, 'showcase exported for perf-bench (node scripts/perf-bench.mjs .tk-cache/model-project/build)');
} catch (e) {
  if (e.message !== 'stop') {
    fails++;
    console.log('FAIL ', e.message);
  }
} finally {
  await client.close();
}
console.log(fails ? `${fails} failed` : 'model check passed', out);
process.exit(fails ? 1 : 0);
