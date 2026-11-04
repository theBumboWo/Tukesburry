// End-to-end check of the agent loop through a real MCP client over stdio.
// Usage: node scripts/e2e-mcp.mjs   (requires `npm run build` and Chrome/Edge)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve('projects/_e2e');
rmSync(root, { recursive: true, force: true });
mkdirSync('projects', { recursive: true });
const outDir = resolve('.tk-cache/e2e');
mkdirSync(outDir, { recursive: true });

const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/cli.mjs', 'mcp', '--standalone', '--port', '7791', '--no-autosave'], stderr: 'pipe' });
transport.stderr?.on('data', (d) => process.env.TK_VERBOSE && process.stderr.write(d));
const client = new Client({ name: 'e2e', version: '1' });
await client.connect(transport);

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  const textPart = r.content.find((c) => c.type === 'text');
  let json = null;
  try {
    json = textPart ? JSON.parse(textPart.text) : null;
  } catch {
    json = textPart?.text;
  }
  return { json, images: r.content.filter((c) => c.type === 'image'), raw: r };
}
const pngSize = (b64) => {
  const b = Buffer.from(b64, 'base64');
  return b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
};

try {
  const tools = await client.listTools();
  check(tools.tools.length > 60, `listTools returned ${tools.tools.length} tools`);

  const created = await call('project_create', { name: 'E2E Test', dir: root, template: 'empty' });
  check(created.json.dir === root, 'project_create created the project folder');

  const scene = (await call('scene_create', { name: 'World', id: 'world' })).json;
  check(scene.id === 'world', 'scene_create with a chosen id');

  const b = await call('batch', {
    label: 'build environment',
    operations: [
      { method: 'createMaterial', args: { id: 'mat-floor', name: 'Floor', props: { color: '#1d2027', roughness: 0.85 } } },
      { method: 'createMaterial', args: { id: 'mat-glow', name: 'Glow', props: { color: '#111111', emissive: '#ffb35c', emissiveIntensity: 3 } } },
      { method: 'createMaterial', args: { id: 'mat-stone', name: 'Stone', props: { color: '#d8d2c4', roughness: 0.4, metalness: 0.1 } } },
      { method: 'createObject', args: { sceneId: 'world', id: 'floor', name: 'Floor', transform: { rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'plane', size: [30, 30, 1], materialId: 'mat-floor', castShadow: false } }] } },
      { method: 'createObject', args: { sceneId: 'world', id: 'monolith', name: 'Monolith', transform: { position: [0, 1.5, 0] }, components: [{ type: 'mesh', props: { geometry: 'box', size: [1, 3, 0.4], materialId: 'mat-stone' } }] } },
      { method: 'createObject', args: { sceneId: 'world', id: 'orb', name: 'Orb', transform: { position: [1.6, 1.2, 0.6] }, components: [{ type: 'mesh', props: { geometry: 'sphere', radius: 0.35, materialId: 'mat-glow' } }, { type: 'hotspot', props: { label: 'Open project', actionType: 'section', actionTarget: 'sec-work' } }] } },
      { method: 'createLight', args: { sceneId: 'world', id: 'key', name: 'Key', kind: 'directional', position: [5, 8, 4], intensity: 2.2, castShadow: true } },
      { method: 'createLight', args: { sceneId: 'world', id: 'fill', name: 'Fill', kind: 'hemisphere', intensity: 0.5, color: '#9fb4ff', groundColor: '#20160c' } },
      { method: 'createCamera', args: { sceneId: 'world', id: 'cam', name: 'Main Camera', position: [4, 2.2, 6], lookAt: [0, 1.4, 0], setActive: true } },
      { method: 'updateEnvironment', args: { sceneId: 'world', patch: { background: 'gradient', gradientTop: '#1a2233', gradientBottom: '#05060a', fog: 'exp2', fogColor: '#080a10', fogDensity: 0.04, bloom: true } } },
    ],
  });
  check(b.json.results.length === 10, 'batch applied 10 operations atomically');

  const bad = await client.callTool({ name: 'object_update', arguments: { objectId: 'monolith', components: { mesh: { geomtery: 'box' } } } });
  check(bad.isError && /unknown property "geomtery"/.test(bad.content[0].text), 'invalid property rejected with a clear error');

  const r1 = await call('render_frame', { width: 640, height: 360, name: 'first' });
  const s1 = r1.images[0] && pngSize(r1.images[0].data);
  check(s1 && s1[0] === 640 && s1[1] === 360, `render_frame returned a 640x360 PNG (${r1.json.triangles} tris, ${r1.json.drawCalls} draws, camera ${r1.json.camera?.id})`);
  check(r1.json.camera?.id === 'cam', 'render used the scene camera (not a fallback)');
  writeFileSync(join(outDir, 'render-1.png'), Buffer.from(r1.images[0].data, 'base64'));

  await call('camera_configure', { cameraId: 'cam', fov: 32, position: [2.5, 1.6, 4], lookAt: 'monolith' });
  const r2 = await call('render_frame', { width: 640, height: 360, name: 'refined' });
  check(r2.images[0].data !== r1.images[0].data, 'refining the camera produced a different render');
  writeFileSync(join(outDir, 'render-2.png'), Buffer.from(r2.images[0].data, 'base64'));

  await call('camera_configure', { cameraId: 'cam', path: [[6, 2.5, 7], [3, 1.8, 4], [0, 1.6, 3], [-3, 2.2, 3]], lookAtMode: 'object', lookAtObjectId: 'monolith', pathProgress: 0 });
  const clip = (await call('animation_clip_create', { sceneId: 'world', name: 'Scroll', id: 'clip-scroll', duration: 10 })).json;
  await call('animation_set_track', { clipId: clip.id, objectId: 'cam', property: 'camera.pathProgress', keyframes: [{ time: 0, value: 0, easing: 'easeInOut' }, { time: 10, value: 1 }] });
  await call('animation_set_track', { clipId: clip.id, objectId: 'mat-glow', property: 'position', keyframes: [] }).then(
    () => check(false, 'track on a non-object should fail'),
    () => check(true, 'track on a non-object rejected'),
  );
  await call('animation_set_track', { clipId: clip.id, objectId: '$env', property: 'fogDensity', keyframes: [{ time: 0, value: 0.08 }, { time: 10, value: 0.02 }] });
  const sample = (await call('animation_sample', { clipId: clip.id, time: 5 })).json;
  check(sample.some((v) => v.property === 'camera.pathProgress' && Math.abs(v.value - 0.5) < 1e-6), 'animation_sample evaluates the clip');
  const sheet = await call('render_contact_sheet', { clipId: clip.id, frames: 6, columns: 3, width: 320, height: 180 });
  check(sheet.images.length === 1, 'render_contact_sheet returned an image');
  writeFileSync(join(outDir, 'sheet.jpg'), Buffer.from(sheet.images[0].data, 'base64'));
  const mid = await call('render_frame', { width: 480, height: 270, clipId: clip.id, progress: 0.75 });
  check(mid.json.camera.position[0] < 1, `render at clip progress 0.75 moved the camera along the path (x=${mid.json.camera.position[0].toFixed(2)})`);

  const page = (await call('page_create', { title: 'Home', id: 'home', sceneId: 'world', clipId: clip.id, mode: 'scroll', scrollLength: 5, description: 'E2E test page' })).json;
  await call('section_create', { pageId: page.id, id: 'sec-intro', title: 'Intro', range: [0, 0.3], layout: 'left', blocks: [{ type: 'heading', props: { text: 'Hello, world', level: '1', size: 'display', eyebrow: 'E2E' } }, { type: 'text', props: { text: 'This page was authored **entirely through MCP**.' } }] });
  await call('section_create', { pageId: page.id, id: 'sec-work', title: 'Work', range: [0.35, 0.7], layout: 'right', blocks: [{ type: 'heading', props: { text: 'Work' } }, { type: 'links', props: { items: [{ label: 'Source', url: 'https://github.com/' }] } }] });
  await call('ui_element_add', { pageId: page.id, type: 'progress', name: 'Progress', rect: { anchorMin: [0, 1], anchorMax: [1, 1], pivot: [0, 1], offset: [0, 0], size: [0, 3] } });
  await call('site_update', { title: 'E2E Site', nav: [{ label: 'Intro', action: { type: 'section', target: 'sec-intro' } }, { label: 'Work', action: { type: 'section', target: 'sec-work' } }] });
  const cap = await call('page_capture', { pageId: 'home', progress: 0.5, width: 1280, height: 720 });
  check(cap.images.length === 1 && (cap.json.consoleErrors ?? []).length === 0, `page_capture rendered the composed website (errors: ${JSON.stringify(cap.json.consoleErrors)})`);
  writeFileSync(join(outDir, 'page.jpg'), Buffer.from(cap.images[0].data, 'base64'));

  await call('project_save');
  const before = (await call('project_info')).json;
  await call('project_open', { dir: root });
  const after = (await call('project_info')).json;
  check(JSON.stringify(before.scenes) === JSON.stringify(after.scenes) && JSON.stringify(before.site) === JSON.stringify(after.site) && after.animations[0].tracks === 2, 'save + reopen restored the full project');

  const rep = (await call('export_build', {})).json;
  check(rep.ok, `export_build ok: ${rep.totals?.files} files, ${(rep.totals?.gzipBytes / 1024).toFixed(0)} KB gzipped; warnings: ${rep.warnings?.length}`);
  const test = await call('export_test', {});
  const failed = test.json.results.filter((r) => !r.pass);
  check(test.json.pass, `export_test in real browsers: ${test.json.results.length - failed.length}/${test.json.results.length} profiles passed ${failed.length ? JSON.stringify(failed.map((f) => ({ p: f.profile, e: f.consoleErrors, r: f.failedRequests, x: f.error })), null, 1) : ''}`);
  test.images.forEach((img, i) => writeFileSync(join(outDir, `export-${i}.jpg`), Buffer.from(img.data, 'base64')));
} catch (e) {
  failures++;
  console.error('FAIL ', e.message);
} finally {
  await client.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
console.log(`artifacts: ${outDir}`);
process.exit(failures ? 1 : 0);
