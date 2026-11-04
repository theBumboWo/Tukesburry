// Builds the MIT portfolio project ENTIRELY through the engine's MCP interface,
// exactly as an external agent would: create → build world → choreograph → author
// website → render and inspect → save → export → browser-test.
//
//   node portfolio/build-portfolio.mjs            (rebuild into projects/portfolio; old one is backed up)
//   node portfolio/build-portfolio.mjs --attach   (drive an already running `tukesburry serve` on port 7777)
//
// Content comes from portfolio/content.json. Replace the [placeholders] with your work.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CatmullRomCurve3, Vector3 } from 'three';

const here = dirname(fileURLToPath(import.meta.url));
const C = JSON.parse(readFileSync(join(here, 'content.json'), 'utf8'));
const projectDir = resolve(here, '..', 'projects', 'portfolio');
const reviewDir = resolve(here, '..', '.tk-cache', 'portfolio');
mkdirSync(reviewDir, { recursive: true });
const attach = process.argv.includes('--attach');

if (existsSync(join(projectDir, 'project.json'))) {
  const bak = `${projectDir}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  renameSync(projectDir, bak);
  console.log(`previous portfolio project moved to ${bak}`);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(here, '..', 'dist', 'cli.mjs'), 'mcp', ...(attach ? [] : ['--standalone', '--port', '7792']), '--no-autosave'],
  stderr: 'pipe',
});
const client = new Client({ name: 'portfolio-builder', version: '1' });
await client.connect(transport);

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  const t = r.content.find((c) => c.type === 'text');
  let json = null;
  try {
    json = t ? JSON.parse(t.text) : null;
  } catch {
    json = t?.text;
  }
  return { json, images: r.content.filter((c) => c.type === 'image') };
}
const batch = (label, operations) => call('batch', { label, operations });
const saveImg = (name, img) => writeFileSync(join(reviewDir, name), Buffer.from(img.data, 'base64'));

/** Seamless ambient drone: every partial completes an integer number of cycles in the loop. */
function droneWav(seconds = 16, rate = 22050) {
  const n = seconds * rate;
  const data = Buffer.alloc(44 + n * 2);
  const partials = [
    [55, 0.32], [82.5, 0.2], [110, 0.18], [138.75, 0.1], [165, 0.07], [220, 0.05], [440, 0.018], [660, 0.012],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let v = 0;
    partials.forEach(([f, a], k) => {
      const lfo = 0.6 + 0.4 * Math.sin((2 * Math.PI * (k % 3 + 1) * t) / seconds + k);
      v += a * lfo * Math.sin(2 * Math.PI * f * t);
    });
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * 0.55)) * 32767), 44 + i * 2);
  }
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + n * 2, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(n * 2, 40);
  return data;
}

const P = C.projects;
const n = P.length;
const add = (a, b) => a.map((v, i) => +(v + b[i]).toFixed(3));
const darken = (hex, k) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

try {
  // ───────────── 1. project ─────────────
  await call('project_create', { name: 'MIT Portfolio', dir: projectDir, template: 'empty' });
  await call('site_update', {
    title: C.site.title, description: C.site.description, author: C.person.name, lang: 'en',
    theme: { fontDisplay: 'grotesk', fontBody: 'sans', colorBg: '#05060a', colorText: '#ece9e2', colorMuted: '#9c9b95', colorAccent: '#ffb35c', colorPanel: '#0a0c11', panelOpacity: 0.66, panelBlur: 16, radius: 3, displayTracking: -0.03 },
  });
  await call('export_configure', { settings: { siteUrl: C.site.siteUrl || '', budgetDownloadMB: 8 } });
  const audio = (await call('asset_import_base64', { fileName: 'ambient-drone.wav', base64: droneWav().toString('base64'), name: 'Ambient drone', folder: 'audio', id: 'ast-drone' })).json;

  // optional user media
  for (const p of P) {
    p.imageAssets = [];
    for (const img of p.images ?? []) {
      const a = (await call('asset_import', { source: resolve(here, img.file ?? img), folder: `projects/${p.slug}`, name: img.alt ?? p.title })).json;
      p.imageAssets.push({ assetId: a.id, alt: img.alt ?? `${p.title} image`, caption: img.caption ?? '' });
    }
    if (p.model) p.modelAsset = (await call('asset_import', { source: resolve(here, p.model), folder: `projects/${p.slug}`, name: `${p.title} model` })).json;
  }

  // ───────────── 2. the trajectory world ─────────────
  const stations = P.map((_, i) => [i % 2 === 0 ? -2.6 : 2.6, 0.7 + i * 1.5, -14 - i * 14]);
  const last = stations[n - 1];
  const origin = [0, 0.3, 0];
  const tip = [0, last[1] + 2.6, last[2] - 18];
  const linePts = [origin, [0, 0.35, -6], ...stations.map((s) => add(s, [0, -0.95, 0])), add(tip, [0, -0.3, 6]), tip];
  const zMid = (origin[2] + tip[2]) / 2;
  const yMid = (origin[1] + tip[1]) / 2;

  await call('scene_create', { name: 'Trajectory', id: 'trajectory', template: 'empty' });
  await call('environment_update', {
    sceneId: 'trajectory',
    patch: {
      background: 'gradient', gradientTop: '#0c111d', gradientBottom: '#020203', environmentLighting: 'studio', environmentIntensity: 0.25,
      fog: 'exp2', fogColor: '#05070b', fogDensity: 0.03, toneMapping: 'agx', exposure: 1.05, shadows: true,
      bloom: true, bloomStrength: 0.9, bloomRadius: 0.55, bloomThreshold: 0.8, grading: true, vignette: 0.42, grain: 0.035, contrast: 1.06, saturation: 0.95,
    },
  });
  const ops = [
    { method: 'createMaterial', args: { id: 'm-floor', name: 'Floor (dark mirror)', props: { color: '#08090c', roughness: 0.32, metalness: 0.7 } } },
    { method: 'createMaterial', args: { id: 'm-line', name: 'Trajectory line', props: { type: 'basic', color: '#ffcf96', fog: true } } },
    { method: 'createMaterial', args: { id: 'm-origin', name: 'Origin', props: { color: '#111111', emissive: '#ffd6a0', emissiveIntensity: 6 } } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'floor', name: 'Floor', transform: { position: [0, -1.4, zMid], rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'plane', size: [220, 260, 1], materialId: 'm-floor', castShadow: false } }] } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'line', name: 'Trajectory', components: [{ type: 'path', props: { points: linePts, radius: 0.018, segments: 900, color: '#ffc98a', glow: 3.2, progress: 1 } }] } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'origin', name: 'Origin (first question)', transform: { position: origin }, components: [{ type: 'mesh', props: { geometry: 'sphere', radius: 0.09, materialId: 'm-origin', castShadow: false } }, { type: 'light', props: { kind: 'point', color: '#ffc88a', intensity: 3, distance: 8 } }, { type: 'motion', props: { floatAmplitude: 0.04, floatSpeed: 0.25 } }] } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'title3d', name: 'Title (intro)', transform: { position: [0, 1.0, -1.6] }, components: [{ type: 'text', props: { text: C.person.name, height: 0.34, font: 'display', weight: '700', letterSpacing: -0.02, color: '#f2efe8', glow: 1.1, opacity: 0 } }] } },
    { method: 'createLight', args: { sceneId: 'trajectory', id: 'moon', name: 'Moonlight', kind: 'directional', position: [8, 14, 6], target: [0, 0, -20], intensity: 0.7, color: '#9fb3ff', castShadow: true, props: { shadowArea: 30 } } },
    { method: 'createLight', args: { sceneId: 'trajectory', id: 'sky', name: 'Sky fill', kind: 'hemisphere', intensity: 0.35, color: '#5a6a96', groundColor: '#0a0603' } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'dust', name: 'Dust', transform: { position: [0, yMid + 2, zMid] }, components: [{ type: 'particles', props: { count: 1800, area: [36, 18, Math.abs(tip[2]) + 40], size: 0.045, color: '#ffe2bd', opacity: 0.55, speed: 0.15, glow: 1.6, seed: 7 } }] } },
    { method: 'createObject', args: { sceneId: 'trajectory', id: 'ambience', name: 'Ambience', components: [{ type: 'audio', props: { assetId: audio.id, volume: 0.35, loop: true } }] } },
  ];
  P.forEach((p, i) => {
    const s = stations[i];
    const id = `st${i}`;
    ops.push(
      { method: 'createMaterial', args: { id: `m-art${i}`, name: `${p.short} artifact`, props: { type: 'physical', color: '#d9d3c7', roughness: 0.22, metalness: 0.15, clearcoat: 1, emissive: p.accent, emissiveIntensity: 0.25, flatShading: true } } },
      { method: 'createMaterial', args: { id: `m-ring${i}`, name: `${p.short} ring`, props: { type: 'basic', color: p.accent } } },
      { method: 'createMaterial', args: { id: `m-wire${i}`, name: `${p.short} wire`, props: { type: 'basic', color: p.accent, wireframe: true, opacity: 0.22, transparent: true, depthWrite: false } } },
      { method: 'createObject', args: { sceneId: 'trajectory', id, name: `Station ${i + 1} · ${p.short}`, transform: { position: s } } },
      p.modelAsset
        ? { method: 'createObject', args: { sceneId: 'trajectory', parentId: id, id: `art${i}`, name: 'Artifact (model)', components: [{ type: 'model', props: { assetId: p.modelAsset.id } }, { type: 'motion', props: { spinSpeed: 8, floatAmplitude: 0.06, floatSpeed: 0.2, phase: i } }, { type: 'hotspot', props: { label: `Open · ${p.short}`, actionType: 'page', actionTarget: `p-${p.slug}`, offset: [0, 1.1, 0] } }] } }
        : { method: 'createObject', args: { sceneId: 'trajectory', parentId: id, id: `art${i}`, name: 'Artifact', components: [{ type: 'mesh', props: { geometry: p.artifact, radius: 0.62, tube: 0.16, segments: 48, detail: p.artifact === 'icosahedron' ? 0 : 1, materialId: `m-art${i}` } }, { type: 'motion', props: { spinSpeed: 10, spinAxis: [0.2, 1, 0], floatAmplitude: 0.06, floatSpeed: 0.2, phase: i } }, { type: 'hotspot', props: { label: `Open · ${p.short}`, actionType: 'page', actionTarget: `p-${p.slug}`, offset: [0, 1.15, 0] } }] } },
      { method: 'createObject', args: { sceneId: 'trajectory', parentId: `art${i}`, id: `wire${i}`, name: 'Construction lines', transform: { scale: [1.35, 1.35, 1.35] }, components: [{ type: 'mesh', props: { geometry: p.artifact === 'torusKnot' ? 'icosahedron' : p.artifact, radius: 0.62, tube: 0.16, segments: 24, detail: 1, materialId: `m-wire${i}`, castShadow: false, receiveShadow: false } }] } },
      { method: 'createObject', args: { sceneId: 'trajectory', parentId: id, id: `ring${i}`, name: 'Ring', transform: { position: [0, -0.95, 0], rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'ring', radius: 1.25, tube: 1.21, segments: 96, materialId: `m-ring${i}`, castShadow: false, receiveShadow: false } }] } },
      { method: 'createObject', args: { sceneId: 'trajectory', parentId: id, id: `glow${i}`, name: 'Accent light', transform: { position: [0, 0.4, 1.4] }, components: [{ type: 'light', props: { kind: 'point', color: p.accent, intensity: 4, distance: 9 } }] } },
      { method: 'createObject', args: { sceneId: 'trajectory', parentId: id, id: `label${i}`, name: 'Label', transform: { position: [0, -1.25, 1.35], rotation: [-70, 0, 0] }, components: [{ type: 'text', props: { text: `${String(i + 1).padStart(2, '0')}  ${p.short.toUpperCase()}  ·  ${p.year}`, height: 0.13, font: 'mono', weight: '500', letterSpacing: 0.12, color: p.accent, glow: 1.4, opacity: 0.9 } }] } },
    );
  });
  await batch('build trajectory world', ops);

  // ───────────── 3. cameras ─────────────
  // One camera view per section; section k sits at pathProgress k/(m-1).
  const sections = [];
  const view = (pos, target) => ({ pos, target });
  sections.push({ key: 'hero', view: view([1.1, 1.25, 5.6], [-0.4, 0.75, -3]), line: 0 });
  sections.push({ key: 'interests', view: view([-1.6, 1.7, -2.5], [0.6, 0.9, -13]), line: 1 });
  P.forEach((p, i) => {
    const side = i % 2 === 0 ? 1 : -1; // panel side: right for even stations
    const s = stations[i];
    const target = add(s, [side * 1.55, 0.15, 0]);
    sections.push({ key: `p${i}`, view: view(add(target, [side * 0.6, 0.75, 6.2]), target), line: 2 + i, project: i, side });
  });
  sections.push({ key: 'process', view: view([20, yMid + 9, zMid + 18], [0, yMid - 1, zMid - 4]), line: linePts.length - 1 });
  sections.push({ key: 'next', view: view(add(tip, [2.2, 0.8, 10]), add(tip, [-0.5, 0.5, -12])), line: linePts.length - 1 });
  sections.push({ key: 'contact', view: view([-15, yMid + 5, zMid + 30], [2, yMid, zMid - 8]), line: linePts.length - 1 });
  const m = sections.length;
  const gap = 0.16 / m;
  sections.forEach((s, k) => {
    s.range = [k === 0 ? 0 : +(k / m + gap / 2).toFixed(4), k === m - 1 ? 1 : +((k + 1) / m - gap / 2).toFixed(4)];
    s.progress = k / (m - 1);
  });
  await call('camera_create', {
    sceneId: 'trajectory', id: 'cam-main', name: 'Main Camera', setActive: true, fov: 42,
    props: { path: sections.map((s) => s.view.pos), pathTargets: sections.map((s) => s.view.target), lookAtMode: 'path', pathProgress: 0, near: 0.05, far: 400, shake: 0.35, focusDistance: 6 },
  });
  await call('camera_create', { sceneId: 'trajectory', id: 'cam-intro', name: 'Intro Camera', position: [0.05, 0.42, 1.1], fov: 42, props: { lookAtMode: 'point', lookAtPoint: [0, 0.3, 0], near: 0.02, far: 400 } });

  // arc-length fraction of the line at each control point (the tube is built by arc length)
  const curve = new CatmullRomCurve3(linePts.map((p) => new Vector3(...p)), false, 'centripetal');
  const L = curve.getLengths(4000);
  const lineFrac = (idx) => L[Math.round((idx / (linePts.length - 1)) * 4000)] / L[4000];

  // ───────────── 4. choreography: scroll clip (time = progress × 100) ─────────────
  const T = (x) => +(x * 100).toFixed(3);
  const hold = (s) => [s.range[0] + (s.range[1] - s.range[0]) * 0.18, s.range[1] - (s.range[1] - s.range[0]) * 0.18];
  const camKeys = [];
  const lineKeys = [];
  sections.forEach((s, k) => {
    const [a, b] = hold(s);
    const lf = s.key === 'hero' ? 0.035 : Math.min(1, lineFrac(s.line) + (s.project !== undefined ? 0.004 : 0));
    camKeys.push({ time: T(k === 0 ? 0 : a), value: s.progress, easing: 'linear' }, { time: T(k === m - 1 ? 1 : b), value: s.progress, easing: 'easeInOutCubic' });
    lineKeys.push({ time: T(k === 0 ? 0 : a), value: lf, easing: 'linear' }, { time: T(k === m - 1 ? 1 : b), value: lf, easing: 'easeInOut' });
  });
  await call('animation_clip_create', { sceneId: 'trajectory', id: 'clip-scroll', name: 'Scroll journey', duration: 100 });
  const trackOps = [
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'cam-main', property: 'camera.pathProgress', keyframes: camKeys } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'line', property: 'path.progress', keyframes: lineKeys } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'fogDensity', keyframes: [{ time: 0, value: 0.045 }, { time: T(sections[2].range[0]), value: 0.03 }, { time: T(sections[m - 3].range[0]), value: 0.012 }, { time: 100, value: 0.016 }] } },
  ];
  sections.filter((s) => s.project !== undefined).forEach((s) => {
    const i = s.project;
    const [a, b] = hold(s);
    const k = (t, v, e = 'easeInOut') => ({ time: T(Math.max(0, Math.min(1, t))), value: v, easing: e });
    trackOps.push(
      { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: `art${i}`, property: 'material.emissiveIntensity', keyframes: [k(s.range[0] - 0.03, 0.25), k(a, 1.6), k(b, 1.6), k(s.range[1] + 0.03, 0.25)] } },
      { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: `glow${i}`, property: 'light.intensity', keyframes: [k(s.range[0] - 0.03, 2), k(a, 9), k(b, 9), k(s.range[1] + 0.03, 2)] } },
    );
  });
  await batch('scroll choreography', trackOps);

  // ───────────── 5. intro clip (time based, skippable) ─────────────
  const hero = sections[0].view;
  await call('animation_clip_create', { sceneId: 'trajectory', id: 'clip-intro', name: 'Intro', duration: 7 });
  await batch('intro choreography', [
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: '$scene', property: 'activeCameraId', keyframes: [{ time: 0, value: 'cam-intro', easing: 'step' }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: 'cam-intro', property: 'position', keyframes: [{ time: 0, value: [0.05, 0.42, 1.1], easing: 'easeInOutCubic' }, { time: 1.6, value: [0.1, 0.5, 1.6], easing: 'easeInOutCubic' }, { time: 7, value: hero.pos }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: 'cam-intro', property: 'camera.lookAtPoint', keyframes: [{ time: 0, value: [0, 0.3, 0], easing: 'easeInOutCubic' }, { time: 1.6, value: [0, 0.32, 0], easing: 'easeInOutCubic' }, { time: 7, value: hero.target }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: 'line', property: 'path.progress', keyframes: [{ time: 0, value: 0, easing: 'easeInOut' }, { time: 1.2, value: 0, easing: 'easeOutExpo' }, { time: 7, value: 0.035 }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: 'title3d', property: 'text.opacity', keyframes: [{ time: 0, value: 0 }, { time: 2.2, value: 0, easing: 'easeOut' }, { time: 3.6, value: 1 }, { time: 5.4, value: 1, easing: 'easeIn' }, { time: 6.6, value: 0 }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: '$env', property: 'fogDensity', keyframes: [{ time: 0, value: 0.2, easing: 'easeOut' }, { time: 7, value: 0.045 }] } },
    { method: 'setTrack', args: { clipId: 'clip-intro', objectId: '$env', property: 'exposure', keyframes: [{ time: 0, value: 0.2, easing: 'easeOut' }, { time: 2.5, value: 1.05 }] } },
  ]);

  // ───────────── 6. project scenes (each with its own look) ─────────────
  for (let i = 0; i < n; i++) {
    const p = P[i];
    const sid = `scene-${p.slug}`;
    await call('scene_create', { name: `Project · ${p.short}`, id: sid, template: 'empty' });
    await batch(`project scene ${p.slug}`, [
      { method: 'updateEnvironment', args: { sceneId: sid, patch: { background: 'gradient', gradientTop: darken(p.accent, 0.16), gradientBottom: '#030304', environmentLighting: 'studio', environmentIntensity: 0.45, fog: 'exp2', fogColor: '#040405', fogDensity: 0.05, bloom: true, bloomStrength: 0.7, bloomRadius: 0.5, bloomThreshold: 0.85, vignette: 0.45, grain: 0.03, dof: true, dofAperture: 0.0015, dofMaxBlur: 0.005 } } },
      { method: 'createMaterial', args: { id: `m-bench${i}`, name: `${p.short} bench`, props: { color: '#0b0c0f', roughness: 0.45, metalness: 0.6 } } },
      { method: 'createObject', args: { sceneId: sid, name: 'Bench', transform: { position: [0, 0, 0], rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'circle', radius: 9, segments: 96, materialId: `m-bench${i}`, castShadow: false } }] } },
      p.modelAsset
        ? { method: 'createObject', args: { sceneId: sid, id: `pa${i}`, name: 'Artifact', transform: { position: [0, 1.3, 0] }, components: [{ type: 'model', props: { assetId: p.modelAsset.id } }, { type: 'motion', props: { spinSpeed: 12, floatAmplitude: 0.05, floatSpeed: 0.2 } }] } }
        : { method: 'createObject', args: { sceneId: sid, id: `pa${i}`, name: 'Artifact', transform: { position: [0, 1.3, 0], scale: [1.25, 1.25, 1.25] }, components: [{ type: 'mesh', props: { geometry: p.artifact, radius: 0.62, tube: 0.16, segments: 64, detail: p.artifact === 'icosahedron' ? 0 : 1, materialId: `m-art${i}` } }, { type: 'motion', props: { spinSpeed: 12, spinAxis: [0.2, 1, 0], floatAmplitude: 0.05, floatSpeed: 0.2 } }] } },
      { method: 'createObject', args: { sceneId: sid, parentId: `pa${i}`, name: 'Construction lines', transform: { scale: [1.4, 1.4, 1.4] }, components: [{ type: 'mesh', props: { geometry: p.artifact === 'torusKnot' ? 'icosahedron' : p.artifact, radius: 0.62, segments: 24, detail: 1, materialId: `m-wire${i}`, castShadow: false } }] } },
      { method: 'createObject', args: { sceneId: sid, name: 'Ring', transform: { position: [0, 0.01, 0], rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'ring', radius: 1.9, tube: 1.86, segments: 128, materialId: `m-ring${i}`, castShadow: false, receiveShadow: false } }] } },
      { method: 'createLight', args: { sceneId: sid, name: 'Key', kind: 'spot', position: [3, 6, 4], intensity: 60, castShadow: true, props: { angle: 30, penumbra: 0.6, target: [0, 1, 0], distance: 20 } } },
      { method: 'createLight', args: { sceneId: sid, name: 'Rim', kind: 'point', position: [-2.5, 2.2, -2.5], intensity: 14, color: p.accent, props: { distance: 12 } } },
      { method: 'createLight', args: { sceneId: sid, name: 'Fill', kind: 'hemisphere', intensity: 0.3, color: '#8090b0', groundColor: '#050302' } },
      { method: 'createObject', args: { sceneId: sid, name: 'Motes', transform: { position: [0, 2, 0] }, components: [{ type: 'particles', props: { count: 500, area: [12, 6, 12], size: 0.03, color: p.accent, opacity: 0.6, speed: 0.12, glow: 2, seed: i + 3 } }] } },
      { method: 'createCamera', args: { sceneId: sid, id: `pcam${i}`, name: 'Camera', setActive: true, props: { fov: 38, path: [[4.2, 2.1, 4.4], [2.0, 2.4, 5.6]], lookAtMode: 'point', lookAtPoint: [-1.5, 1.35, 0], focusDistance: 6, shake: 0.3 } } },
      { method: 'createClip', args: { sceneId: sid, id: `clip-${p.slug}`, name: 'Drift', duration: 24, loop: true } },
      { method: 'setTrack', args: { clipId: `clip-${p.slug}`, objectId: `pcam${i}`, property: 'camera.pathProgress', keyframes: [{ time: 0, value: 0, easing: 'smooth' }, { time: 12, value: 1, easing: 'smooth' }, { time: 24, value: 0 }] } },
    ]);
  }

  // ───────────── 7. website ─────────────
  await call('page_create', { id: 'home', title: 'Home', slug: 'index', kind: 'main', mode: 'scroll', sceneId: 'trajectory', clipId: 'clip-scroll', introClipId: 'clip-intro', scrollLength: Math.round(m * 1.7), description: C.site.description, summary: C.person.tagline });
  P.forEach((p) => p.pageId = `p-${p.slug}`);
  for (let i = 0; i < n; i++) {
    const p = P[i];
    await call('page_create', { id: p.pageId, title: p.title, slug: p.slug, kind: 'project', mode: 'document', sceneId: `scene-${p.slug}`, clipId: `clip-${p.slug}`, summary: p.summary, tags: p.tags, description: `${p.title} — ${p.summary}` });
  }
  await call('page_create', { id: 'explore', title: 'Explore the trajectory', slug: 'explore', kind: 'main', mode: 'explore', sceneId: 'trajectory', description: `An explorable view of ${C.person.name}'s projects.`, summary: 'Free camera: drag to look around, select a station to open its project.' });

  const secIds = {};
  const S = (k) => sections.find((s) => s.key === k);
  const sec = async (key, args) => {
    const r = (await call('section_create', { pageId: 'home', id: `s-${key}`, range: S(key).range, ...args })).json;
    secIds[key] = r.id;
    return r;
  };
  await sec('hero', {
    title: 'Introduction', navLabel: 'Introduction', slug: 'intro', layout: 'left', panel: 'none',
    blocks: [
      { type: 'heading', props: { eyebrow: C.person.location, text: C.person.name, level: '1', size: 'display' } },
      { type: 'text', props: { text: C.person.tagline, size: 'l' } },
      { type: 'text', props: { text: C.person.intro } },
      { type: 'button', props: { label: 'See the work', actionType: 'section', actionTarget: 's-p0' } },
      { type: 'button', props: { label: 'All projects', actionType: 'section', actionTarget: 's-contact', style: 'ghost' } },
    ],
  });
  await sec('interests', {
    title: C.interests.heading, navLabel: 'Questions', slug: 'questions', layout: 'right', panel: 'glass',
    blocks: [
      { type: 'heading', props: { eyebrow: 'Research interests', text: C.interests.heading, size: 'l' } },
      { type: 'text', props: { text: C.interests.text } },
      { type: 'list', props: { items: C.interests.questions, ordered: true } },
    ],
  });
  for (const s of sections.filter((x) => x.project !== undefined)) {
    const p = P[s.project];
    await sec(`p${s.project}`, {
      title: p.title, navLabel: p.short, slug: p.slug, layout: s.side > 0 ? 'right' : 'left', panel: 'glass',
      blocks: [
        { type: 'heading', props: { eyebrow: `${String(s.project + 1).padStart(2, '0')} · ${p.year} · ${p.role}`, text: p.title, size: 'l' } },
        { type: 'text', props: { text: p.summary, size: 'l' } },
        { type: 'text', props: { text: `**Problem.** ${p.problem}` } },
        { type: 'stats', props: { items: p.stats } },
        { type: 'button', props: { label: 'Open the full project', actionType: 'page', actionTarget: p.pageId } },
      ],
    });
  }
  await sec('process', {
    title: C.process.heading, navLabel: 'Process', slug: 'process', layout: 'wide', panel: 'glass',
    blocks: [
      { type: 'heading', props: { eyebrow: 'Trajectory', text: C.process.heading, size: 'l' } },
      { type: 'text', props: { text: C.process.text } },
      { type: 'timeline', props: { items: C.timeline } },
    ],
  });
  await sec('next', {
    title: C.next.heading, navLabel: 'Next', slug: 'next', layout: 'left', panel: 'glass',
    blocks: [{ type: 'heading', props: { eyebrow: 'MIT', text: C.next.heading, size: 'l' } }, { type: 'text', props: { text: C.next.text, size: 'l' } }],
  });
  await sec('contact', {
    title: 'Index & contact', navLabel: 'Index', slug: 'index', layout: 'wide', panel: 'solid',
    blocks: [
      { type: 'heading', props: { eyebrow: 'Every project, directly', text: 'Index', size: 'l' } },
      { type: 'projectIndex', props: { pageIds: P.map((p) => p.pageId), style: 'list' } },
      { type: 'heading', props: { text: 'Evidence', level: '3', size: 's' } },
      { type: 'links', props: { items: C.evidence } },
      { type: 'heading', props: { text: 'Contact', level: '3', size: 's' } },
      { type: 'links', props: { items: [{ label: C.person.email, url: `mailto:${C.person.email}`, note: 'email' }, ...C.person.links] } },
    ],
  });
  // hotspots only show while their station is on screen
  await batch('hotspot ranges', P.map((_, i) => ({ method: 'updateComponent', args: { objectId: `art${i}`, component: 'hotspot', props: { range: S(`p${i}`).range } } })));

  // project pages: document mode, each with its own scene and the full story
  for (let i = 0; i < n; i++) {
    const p = P[i];
    const nextP = P[(i + 1) % n];
    const mk = (key, title, blocks, layout = 'left') => ({ title, slug: key, navLabel: title, layout, panel: 'none', blocks });
    const secs = [
      mk('overview', 'Overview', [
        { type: 'heading', props: { eyebrow: `${String(i + 1).padStart(2, '0')} · ${p.year} · ${p.role}`, text: p.title, level: '1', size: 'xl' } },
        { type: 'text', props: { text: p.summary, size: 'l' } },
        { type: 'stats', props: { items: p.stats } },
      ]),
      mk('problem', 'The problem', [{ type: 'heading', props: { text: 'The problem' } }, { type: 'text', props: { text: p.problem } }]),
      mk('approach', 'Approach', [{ type: 'heading', props: { text: 'Approach' } }, { type: 'text', props: { text: p.approach } }]),
      mk('system', 'How it works', [{ type: 'heading', props: { text: 'How it works' } }, { type: 'text', props: { text: p.system } }]),
      mk('results', 'Results', [{ type: 'heading', props: { text: 'Results' } }, { type: 'text', props: { text: p.results } }, ...(p.imageAssets.length ? [{ type: 'gallery', props: { items: p.imageAssets } }] : [])]),
      mk('learned', 'What I learned', [{ type: 'heading', props: { text: 'What I learned' } }, { type: 'text', props: { text: p.learned } }]),
      mk('evidence', 'Source & evidence', [{ type: 'heading', props: { text: 'Source & evidence' } }, { type: 'links', props: { items: p.links } }]),
      mk('continue', 'Continue', [
        { type: 'divider', props: {} },
        { type: 'button', props: { label: `Next: ${nextP.title}`, actionType: 'page', actionTarget: nextP.pageId } },
        { type: 'button', props: { label: 'Back to the trajectory', actionType: 'url', actionTarget: `../#${p.slug}`, style: 'ghost' } },
      ]),
    ];
    const ops2 = secs.map((x, k) => ({ method: 'createSection', args: { pageId: p.pageId, ...x, range: [k / secs.length, (k + 1) / secs.length] } }));
    await batch(`project page ${p.slug}`, ops2);
  }
  await call('section_create', {
    pageId: 'explore', id: 's-explore', title: 'About this view', layout: 'left', panel: 'glass',
    blocks: [
      { type: 'heading', props: { eyebrow: 'Explore', text: 'The trajectory, freely', level: '1', size: 'm' } },
      { type: 'text', props: { text: 'Drag (or use the arrow keys) to orbit, scroll or pinch to zoom. Each glowing object is a project; select its label to open it.' } },
      { type: 'projectIndex', props: { pageIds: P.map((p) => p.pageId) } },
    ],
  });

  // navigation + UI canvas overlay (progress, chapter marker, reusable hint component)
  await call('site_update', {
    homePageId: 'home',
    nav: [
      { label: 'Work', action: { type: 'section', target: 's-p0' } },
      { label: 'Questions', action: { type: 'section', target: 's-interests' } },
      { label: 'Process', action: { type: 'section', target: 's-process' } },
      { label: 'Next', action: { type: 'section', target: 's-next' } },
      { label: 'Contact', action: { type: 'section', target: 's-contact' } },
      { label: 'Explore', action: { type: 'page', target: 'explore' } },
    ],
  });
  await call('ui_component_create', { id: 'uic-hint', name: 'Hint', params: [{ key: 'text', default: 'Scroll' }], size: [260, 44] });
  await batch('overlay ui', [
    { method: 'addUIElement', args: { componentId: 'uic-hint', type: 'text', name: 'Label', rect: { anchorMin: [0, 0], anchorMax: [1, 0], pivot: [0.5, 0], offset: [0, 0], size: [0, 18] }, props: { text: '{{text}}', fontSize: 11, font: 'mono', align: 'center', uppercase: true, letterSpacing: 0.2, color: '#9c9b95' } } },
    { method: 'addUIElement', args: { componentId: 'uic-hint', type: 'panel', name: 'Line', rect: { anchorMin: [0.5, 0], anchorMax: [0.5, 0], pivot: [0.5, 0], offset: [0, 24], size: [1, 20] }, props: { color: '#ffb35c', opacity: 0.8, radius: 0, blur: 0, borderOpacity: 0 } } },
    { method: 'addUIElement', args: { pageId: 'home', type: 'progress', name: 'Scroll progress', rect: { anchorMin: [0, 1], anchorMax: [1, 1], pivot: [0.5, 1], offset: [0, 0], size: [0, 2] }, props: { color: '#ffb35c', trackOpacity: 0.08 } } },
    { method: 'addUIElement', args: { pageId: 'home', type: 'sectionTitle', name: 'Chapter', rect: { anchorMin: [0, 1], anchorMax: [0, 1], pivot: [0, 1], offset: [40, -26], size: [460, 18] }, hideOnMobile: true, props: { fontSize: 11, color: '#9c9b95' } } },
    { method: 'addUIElement', args: { pageId: 'home', type: 'instance', name: 'Scroll hint', rect: { anchorMin: [0.5, 1], anchorMax: [0.5, 1], pivot: [0.5, 1], offset: [0, -40], size: [260, 44] }, visibleRange: [0, 0.03], props: { componentId: 'uic-hint', params: { text: 'Scroll to follow the line' } } } },
    { method: 'addUIElement', args: { pageId: 'explore', type: 'instance', name: 'Explore hint', rect: { anchorMin: [0.5, 1], anchorMax: [0.5, 1], pivot: [0.5, 1], offset: [0, -40], size: [300, 44] }, props: { componentId: 'uic-hint', params: { text: 'Drag to look around' } } } },
    { method: 'addUIElement', args: { pageId: 'explore', type: 'button', name: 'About', rect: { anchorMin: [0, 1], anchorMax: [0, 1], pivot: [0, 1], offset: [40, -40], size: [170, 40] }, props: { label: 'About this view', variant: 'ghost' }, action: { type: 'section', target: 's-explore' } } },
  ]);

  // ───────────── 8. look at the result, as an agent would ─────────────
  for (const [k, s] of sections.entries()) {
    const mid = (s.range[0] + s.range[1]) / 2;
    const r = await call('render_frame', { sceneId: 'trajectory', clipId: 'clip-scroll', progress: mid, ambientTime: 3, width: 960, height: 540, name: `section-${s.key}` });
    saveImg(`frame-${String(k).padStart(2, '0')}-${s.key}.png`, r.images[0]);
  }
  const intro = await call('render_contact_sheet', { clipId: 'clip-intro', frames: 8, columns: 4, width: 400, height: 225 });
  saveImg('intro-sheet.jpg', intro.images[0]);
  for (const [name, args] of [['home-hero', { progress: 0.01 }], ['home-project', { progress: (S('p0').range[0] + S('p0').range[1]) / 2 }], ['home-contact', { progress: 0.99 }], ['home-mobile', { progress: (S('p1').range[0] + S('p1').range[1]) / 2, mobile: true }]]) {
    const c = await call('page_capture', { pageId: 'home', ...args });
    saveImg(`${name}.jpg`, c.images[0]);
    if (c.json.consoleErrors?.length || c.json.runtimeErrors?.length) console.log(name, c.json.consoleErrors, c.json.runtimeErrors);
  }
  const pc = await call('page_capture', { pageId: P[0].pageId, progress: 0 });
  saveImg('project-page.jpg', pc.images[0]);

  // ───────────── 9. save, export, test ─────────────
  await call('project_save');
  const v = (await call('validate_project')).json;
  console.log(`validation: ${v.errors} errors, ${v.warnings} warnings (placeholder links are expected until content.json is filled in)`);
  const rep = (await call('export_build', {})).json;
  console.log(`export: ${rep.ok ? 'ok' : 'FAILED'} · ${rep.totals.files} files · ${(rep.totals.bytes / 1048576).toFixed(2)} MB · ${(rep.totals.gzipBytes / 1048576).toFixed(2)} MB gz · home initial ≈ ${(rep.totals.initialLoadBytes / 1048576).toFixed(2)} MB`);
  for (const p of rep.pages) console.log(`  /${p.slug}: ${p.stats ? `${p.stats.triangles} tris, ${p.stats.drawCalls} draws, ${p.stats.lights} lights` : 'no scene'}`);
  const test = await call('export_test', {});
  for (const r of test.json.results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.page.padEnd(14)} ${r.profile.padEnd(15)} load ${r.loadMs}ms ready ${r.readyMs ?? '-'}ms ${[...(r.consoleErrors ?? []), ...(r.failedRequests ?? []), r.error ?? ''].join(' | ')}`);
  test.images.forEach((img, i) => saveImg(`export-test-${i}.jpg`, img));
  console.log(`\nproject: ${projectDir}\nexported site: ${rep.outDir}\nreview images: ${reviewDir}`);
  process.exitCode = test.json.pass && rep.ok ? 0 : 1;
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
