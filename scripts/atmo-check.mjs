// Quick visual check of atmosphere features through MCP: terrain, forest, height fog, fog volume, smoke, stars, flare.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve('.tk-cache/atmo-project');
const out = resolve('.tk-cache/atmo');
rmSync(dir, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const client = new Client({ name: 'atmo', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.mjs', 'mcp', '--standalone', '--port', '7797', '--no-autosave'] }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return r;
};
await call('project_create', { name: 'Atmo', dir, template: 'empty' });
await call('scene_create', { name: 'Forest', id: 'forest', template: 'empty' });
await call('batch', { operations: [
  { method: 'updateEnvironment', args: { sceneId: 'forest', patch: { background: 'gradient', gradientTop: '#b9bcc0', gradientBottom: '#8e9296', environmentLighting: 'studio', environmentIntensity: 0.4, heightFog: true, fogColor: '#b4b7bb', fogDensity: 0.06, heightFogBase: 0, heightFogFalloff: 0.12, heightFogNoise: 0.5, fogSun: 0.8, grading: true, monochrome: 0.85, contrast: 1.08, grain: 0.07, grainSize: 1.5, vignette: 0.35, toneMapping: 'agx', exposure: 1.1, dof: true, dofAperture: 0.003, dofMaxBlur: 0.008 } } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'ground', name: 'Terrain', components: [{ type: 'terrain', props: { size: [220, 220], height: 22, noiseScale: 0.018, flattenRadius: 10, color: '#5a5d58', slopeColor: '#6b6966' } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'pines', name: 'Pines', components: [{ type: 'forest', props: { kind: 'pine', count: 900, area: [200, 200], clearRadius: 12, minHeight: 6, maxHeight: 14, color: '#2a2f2b', terrainObjectId: 'ground', wind: 0.5 } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'firs', name: 'Firs', components: [{ type: 'forest', props: { kind: 'fir', count: 300, area: [120, 120], clearRadius: 9, minHeight: 4, maxHeight: 9, color: '#232825', terrainObjectId: 'ground', seed: 4 } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'rocks', name: 'Rocks', components: [{ type: 'forest', props: { kind: 'rock', count: 80, area: [60, 60], clearRadius: 4, minHeight: 0.4, maxHeight: 1.6, color: '#77756f', terrainObjectId: 'ground', seed: 9 } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'mist', name: 'Valley Mist', transform: { position: [0, 3, -25] }, components: [{ type: 'fogVolume', props: { size: [90, 10, 70], density: 0.25, color: '#d4d6d9', noiseScale: 0.06, noiseStrength: 0.85, wind: [0.6, 0.02, 0.2] } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'smoke', name: 'Smoke', transform: { position: [8, 2, -10] }, components: [{ type: 'smoke', props: { count: 30, area: [24, 4, 18], size: 7, opacity: 0.3, color: '#e0e2e4' } }] } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'sun', name: 'Sun', transform: { position: [60, 40, -160] }, components: [{ type: 'light', props: { kind: 'directional', intensity: 1.6, color: '#fff3e0', castShadow: true, shadowArea: 60, target: [0, 0, 0] } }, { type: 'lensFlare', props: { intensity: 0.6, size: 0.3 } }] } },
  { method: 'createLight', args: { sceneId: 'forest', id: 'sky', kind: 'hemisphere', intensity: 0.8, color: '#d0d4da', groundColor: '#3a3a38' } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'stars', name: 'Stars', components: [{ type: 'stars', props: { opacity: 0 } }] } },
  { method: 'createCamera', args: { sceneId: 'forest', id: 'cam', name: 'Cam', position: [0, 4, 18], lookAt: [0, 5, -40], setActive: true, props: { fov: 40, focusDistance: 30, far: 600 } } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'night', name: 'Night Volume', transform: { position: [0, 0, -60] }, components: [{ type: 'postVolume', props: { size: [200, 80, 40], blendDistance: 20, overrides: { exposure: 0.25, fogColor: '#16181b', gradientTop: '#06070a' } } }] } },
] });
const shots = [['day', {}], ['volume-blend', { cam: [0, 4, -30] }]];
for (const [name, o] of shots) {
  if (o.cam) await call('camera_configure', { cameraId: 'cam', position: o.cam });
  const r = await call('render_frame', { width: 960, height: 540, ambientTime: 4, name });
  const img = r.content.find((c) => c.type === 'image');
  writeFileSync(`${out}/${name}.png`, Buffer.from(img.data, 'base64'));
  console.log(name, r.content.find((c) => c.type === 'text').text.slice(0, 300).replace(/\s+/g, ' '));
}
await call('camera_configure', { cameraId: 'cam', position: [0, 4, 18] });
await call('batch', { operations: [
  { method: 'updateEnvironment', args: { sceneId: 'forest', patch: { gradientTop: '#05060a', gradientBottom: '#101216', fogColor: '#121418', exposure: 0.6, monochrome: 1 } } },
  { method: 'updateComponent', args: { objectId: 'stars', component: 'stars', props: { opacity: 1 } } },
  { method: 'createObject', args: { sceneId: 'forest', id: 'rain', name: 'Rain', transform: { position: [0, 8, 5] }, components: [{ type: 'weather', props: { kind: 'rain', count: 8000, lightning: 0 } }] } },
] });
const r = await call('render_frame', { width: 960, height: 540, ambientTime: 4, name: 'night' });
writeFileSync(`${out}/night.png`, Buffer.from(r.content.find((c) => c.type === 'image').data, 'base64'));
await call('project_save');
await client.close();
console.log('done', out);
