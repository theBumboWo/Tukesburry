/** Editor commands, menus and keyboard shortcuts. All project mutations go through engine commands. */
import { sampleClip } from '../core/animation';
import { ANIMATABLE_KINDS, COMPONENTS, ENVIRONMENT_FIELDS } from '../core/registry';
import type { KeyValue, Vec3 } from '../core/types';
import type { IconName } from './icons';
import { api, batch, cmd, currentClip, currentScene, desktop, getState, log, PANEL_HOME, type PanelId, setState } from './store';
import type { Phase } from './ui/controls';
import { confirmDialog, type MenuItem, promptDialog } from './ui/overlay';
import type { Viewport } from './viewport';

export const viewports: { scene: Viewport | null; game: Viewport | null } = { scene: null, game: null };

// ───────────────────────────── panels ─────────────────────────────

export function showPanel(id: PanelId, focus = true) {
  setState((s) => {
    const groups = structuredClone(s.layout.groups);
    let g = (Object.keys(groups) as (keyof typeof groups)[]).find((k) => groups[k].tabs.includes(id));
    if (!g) {
      g = PANEL_HOME[id];
      groups[g].tabs.push(id);
    }
    groups[g].active = id;
    return { layout: { ...s.layout, groups } };
  });
  if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-panel="${id}"]`)?.focus({ preventScroll: true }));
}

// ───────────────────────────── object creation ─────────────────────────────

export interface CreateItem {
  group: string;
  label: string;
  icon: IconName;
  shortcut?: string;
  make: () => Record<string, unknown>;
}

const PRIMS: [string, string][] = [['cube', 'box'], ['sphere', 'sphere'], ['capsule', 'capsule'], ['cylinder', 'cylinder'], ['plane', 'plane'], ['cone', 'cone'], ['torus', 'torus'], ['torus knot', 'torusKnot'], ['icosahedron', 'icosahedron'], ['ring', 'ring']];
const cap = (s: string) => s.replace(/(^|\s)\w/g, (m) => m.toUpperCase());

export const CREATE_ITEMS: CreateItem[] = [
  { group: '', label: 'Create Empty', icon: 'empty', shortcut: 'Ctrl+Shift+N', make: () => ({ name: 'GameObject' }) },
  ...PRIMS.map(([label, g]) => ({
    group: '3D Object', label: cap(label), icon: 'cube' as IconName,
    make: () => ({ name: cap(label).replace(/\s/g, ''), components: [{ type: 'mesh', props: { geometry: g, ...(g === 'plane' ? { size: [10, 10, 1] } : {}) } }], ...(g === 'plane' ? { transform: { rotation: [-90, 0, 0] } } : {}) }),
  })),
  { group: '3D Object', label: '3D Text', icon: 'text', make: () => ({ name: 'Text', components: [{ type: 'text', props: { text: 'Title' } }] }) },
  { group: '3D Object', label: 'Path / Tube', icon: 'spline', make: () => ({ name: 'Path', components: [{ type: 'path', props: {} }] }) },
  { group: 'Effects', label: 'Particle System', icon: 'sparkles', make: () => ({ name: 'Particles', components: [{ type: 'particles', props: {} }] }) },
  { group: 'Atmosphere', label: 'Volumetric Fog', icon: 'layers', make: () => ({ name: 'Volumetric Fog', components: [{ type: 'fogVolume', props: {} }] }) },
  { group: 'Atmosphere', label: 'Smoke / Mist', icon: 'sparkles', make: () => ({ name: 'Smoke', components: [{ type: 'smoke', props: {} }] }) },
  { group: 'Atmosphere', label: 'Post-process Volume', icon: 'box', make: () => ({ name: 'Post-process Volume', components: [{ type: 'postVolume', props: {} }] }) },
  { group: 'Atmosphere', label: 'Global Volume', icon: 'globe', make: () => ({ name: 'Global Volume', components: [{ type: 'postVolume', props: { global: true } }] }) },
  { group: 'Atmosphere', label: 'Rain', icon: 'sparkles', make: () => ({ name: 'Rain', components: [{ type: 'weather', props: { kind: 'rain' } }] }) },
  { group: 'Atmosphere', label: 'Snow', icon: 'sparkles', make: () => ({ name: 'Snow', components: [{ type: 'weather', props: { kind: 'snow', speed: 1.5, count: 4000, color: '#ffffff' } }] }) },
  { group: 'Atmosphere', label: 'Lens Flare', icon: 'sun', make: () => ({ name: 'Lens Flare', components: [{ type: 'lensFlare', props: {} }] }) },
  { group: 'Environment', label: 'Terrain', icon: 'scene', make: () => ({ name: 'Terrain', components: [{ type: 'terrain', props: {} }] }) },
  { group: 'Environment', label: 'Pine Forest', icon: 'spline', make: () => ({ name: 'Pine Forest', components: [{ type: 'forest', props: { kind: 'pine' } }] }) },
  { group: 'Environment', label: 'Fir Forest', icon: 'spline', make: () => ({ name: 'Fir Forest', components: [{ type: 'forest', props: { kind: 'fir' } }] }) },
  { group: 'Environment', label: 'Broadleaf Trees', icon: 'spline', make: () => ({ name: 'Trees', components: [{ type: 'forest', props: { kind: 'broadleaf', color: '#2d3a26' } }] }) },
  { group: 'Environment', label: 'Dead Trees', icon: 'spline', make: () => ({ name: 'Dead Trees', components: [{ type: 'forest', props: { kind: 'dead', count: 60, color: '#2a2622' } }] }) },
  { group: 'Environment', label: 'Rocks', icon: 'cube', make: () => ({ name: 'Rocks', components: [{ type: 'forest', props: { kind: 'rock', count: 80, minHeight: 0.3, maxHeight: 1.5, color: '#6d6b66', wind: 0 } }] }) },
  { group: 'Environment', label: 'Grass', icon: 'spline', make: () => ({ name: 'Grass', components: [{ type: 'forest', props: { kind: 'grass', count: 6000, area: [40, 40], minHeight: 0.2, maxHeight: 0.5, color: '#4a5a3a', castShadow: false } }] }) },
  { group: 'Environment', label: 'Star Field', icon: 'sparkles', make: () => ({ name: 'Stars', components: [{ type: 'stars', props: {} }] }) },
  { group: 'Environment', label: 'Sculptable Terrain (with layers)', icon: 'scene', make: () => ({ name: 'Terrain', components: [{ type: 'terrain', props: {
    size: [100, 100], resolution: 128, height: 8, flattenRadius: 12,
    layers: [{ name: 'Grass', color: '#5d7040', tiling: 4 }, { name: 'Dirt', color: '#8a7656', tiling: 3 }, { name: 'Rock', color: '#7a7670', tiling: 6 }, { name: 'Sand', color: '#c9b98f', tiling: 4 }],
    trees: [{ type: 'plant', plant: 'pine', color: '#2a3528' }, { type: 'plant', plant: 'broadleaf', color: '#35462b' }, { type: 'plant', plant: 'dead', color: '#3a332c' }],
    details: [{ type: 'plant', plant: 'grass', color: '#4f6635' }, { type: 'plant', plant: 'rock', color: '#7a776f' }],
  } }] }) },
  { group: 'Rendering', label: 'GPU Instancer', icon: 'grid', make: () => ({ name: 'GPU Instancer', components: [{ type: 'instancer', props: { prototypes: [{ type: 'plant', plant: 'rock', color: '#7d7a72' }] } }] }) },
  { group: 'Rendering', label: 'GPU Instancer (Volume)', icon: 'grid', make: () => ({ name: 'Instancer Volume', components: [{ type: 'instancer', props: { mode: 'volume', prototypes: [{ type: 'plant', plant: 'rock', color: '#7d7a72' }], volumeSize: [20, 6, 20], count: 300 } }] }) },
  ...(['directional', 'point', 'spot', 'hemisphere', 'ambient'] as const).map((k) => ({
    group: 'Light', label: `${cap(k)} Light`, icon: 'sun' as IconName,
    make: () => ({ name: `${cap(k)} Light`, components: [{ type: 'light', props: { kind: k, castShadow: k === 'directional', intensity: k === 'point' || k === 'spot' ? 8 : 1 } }] }),
  })),
  { group: 'Audio', label: 'Audio Source', icon: 'audio', make: () => ({ name: 'Audio Source', components: [{ type: 'audio', props: {} }] }) },
  { group: 'Interaction', label: 'Hotspot', icon: 'target', make: () => ({ name: 'Hotspot', components: [{ type: 'hotspot', props: { label: 'Open' } }] }) },
  { group: '', label: 'Camera', icon: 'camera', make: () => ({ name: 'Camera', components: [{ type: 'camera', props: {} }] }) },
];

function spawnPoint(): Vec3 {
  const v = viewports.scene;
  const r = (x: number) => Math.round(x * 100) / 100;
  if (!v?.orbit) return [0, 0, 0];
  const t = v.orbit.target;
  return [r(t.x), r(t.y), r(t.z)];
}

export async function createObject(item: CreateItem, parentId?: string | null) {
  const s = getState();
  if (!s.sceneId) return log('Create or open a scene first', 'warn');
  const spec = item.make() as { transform?: Record<string, unknown> };
  const transform = { ...(spec.transform ?? {}), position: parentId ? [0, 0, 0] : spawnPoint() };
  const o = await cmd('createObject', { sceneId: s.sceneId, ...spec, transform, parentId: parentId ?? null });
  setState({ selection: [o.id], inspect: null });
  log(`Created ${o.name}`);
  return o;
}

export function createMenu(parentId?: string | null): MenuItem[] {
  const groups = ['', '3D Object', 'Rendering', 'Environment', 'Atmosphere', 'Effects', 'Light', 'Audio', 'Interaction'];
  const out: MenuItem[] = [];
  for (const g of groups) {
    const items = CREATE_ITEMS.filter((i) => i.group === g);
    if (!g) {
      out.push(...items.filter((i) => i.label !== 'Camera').map((i) => ({ label: i.label, icon: i.icon, shortcut: i.shortcut, action: () => createObject(i, parentId) })));
      continue;
    }
    out.push({ label: g, submenu: items.map((i) => ({ label: i.label, icon: i.icon, action: () => createObject(i, parentId) })) });
  }
  const camera = CREATE_ITEMS.find((i) => i.label === 'Camera')!;
  out.push({ label: 'Camera', icon: 'camera', action: () => createObject(camera, parentId) });
  return out;
}

// ───────────────────────────── models & prefabs ─────────────────────────────

/** Places a model asset (as a Model object) or a prefab instance at the Scene view focus point. */
export async function placeInScene(kind: 'prefab' | 'asset', id: string, at?: Vec3) {
  const s = getState();
  if (!s.sceneId || !s.project) return log('Open a scene first', 'warn');
  const position = at ?? spawnPoint();
  if (kind === 'prefab') {
    const o = await cmd('instantiatePrefab', { prefabId: id, sceneId: s.sceneId, transform: { position } });
    setState({ selection: [o.id], inspect: null });
    return log(`Placed prefab ${o.name}`);
  }
  const a = s.project.assets.find((x) => x.id === id);
  if (!a) return;
  const anims = (a.meta.animations as string[] | undefined) ?? [];
  const o = await cmd('createObject', { sceneId: s.sceneId, name: a.name, transform: { position }, components: [{ type: 'model', props: { assetId: id, animation: anims.length ? '*' : '' } }] });
  setState({ selection: [o.id], inspect: null });
  log(`Placed ${a.name}${anims.length ? ` (playing "${anims[0]}")` : ''}`);
}

/** Adds a model or prefab as a prototype of the selected GPU instancer (or a new one). */
export async function addToInstancer(kind: 'prefab' | 'asset', id: string) {
  const s = getState();
  const scene = currentScene(s);
  if (!scene) return log('Open a scene first', 'warn');
  const proto = kind === 'prefab' ? { type: 'prefab', prefabId: id } : { type: 'model', assetId: id };
  const sel = scene.objects.find((o) => s.selection.includes(o.id) && o.components.some((c) => c.type === 'instancer'));
  if (sel) {
    const c = sel.components.find((x) => x.type === 'instancer')!;
    await cmd('updateComponent', { objectId: sel.id, component: 'instancer', props: { prototypes: [...(c.props.prototypes as unknown[]), proto] } });
    return log(`Added a prototype to ${sel.name} (use the Paint tool in its Inspector)`);
  }
  const o = await cmd('createObject', { sceneId: scene.id, name: 'GPU Instancer', transform: { position: [0, 0, 0] }, components: [{ type: 'instancer', props: { prototypes: [proto] } }] });
  setState({ selection: [o.id], inspect: null });
  log('Created a GPU Instancer; paint instances with the brush in the Inspector');
}

export async function createPrefabFromSelection() {
  const s = getState();
  const id = s.selection[s.selection.length - 1];
  if (!id) return log('Select an object first', 'warn');
  const r = await cmd('createPrefab', { objectId: id });
  log(`Created prefab "${r.prefab.name}" (${r.prefab.objects.length} objects); the object is now an instance`);
}

export async function unpackSelection() {
  const s = getState();
  for (const id of s.selection) await cmd('unpackPrefab', { objectId: id }).catch((e: Error) => log(e.message, 'warn'));
}

// ───────────────────────────── selection / edit ─────────────────────────────

let clipboard: string[] = [];

export async function deleteSelection() {
  const s = getState();
  if (!s.selection.length) return;
  const n = s.selection.length;
  await batch(s.selection.map((id) => ({ method: 'deleteObject', args: { objectId: id } })), `delete ${n} object(s)`).catch(() => undefined);
  setState({ selection: [] });
}

export async function duplicateSelection() {
  const s = getState();
  if (!s.selection.length) return;
  const r = await batch<{ id: string }>(s.selection.map((id) => ({ method: 'duplicateObject', args: { objectId: id } })), 'duplicate');
  setState({ selection: r.map((x) => x.id) });
}

export function copySelection() {
  clipboard = [...getState().selection];
  if (clipboard.length) log(`Copied ${clipboard.length} object(s)`);
}

export async function paste() {
  const s = getState();
  const scene = currentScene(s);
  const ids = clipboard.filter((id) => scene?.objects.some((o) => o.id === id));
  if (!ids.length) return;
  const r = await batch<{ id: string }>(ids.map((id) => ({ method: 'duplicateObject', args: { objectId: id, name: undefined } })), 'paste');
  setState({ selection: r.map((x) => x.id) });
}

export function selectAll() {
  const scene = currentScene();
  if (scene) setState({ selection: scene.objects.map((o) => o.id), inspect: null });
}

export async function groupSelection() {
  const s = getState();
  if (!s.selection.length || !s.sceneId) return;
  const g = await cmd('createObject', { sceneId: s.sceneId, name: 'Group' });
  await batch(s.selection.map((id) => ({ method: 'reparentObject', args: { objectId: id, parentId: g.id } })), 'group');
  setState({ selection: [g.id] });
}

export async function renameSelected() {
  const s = getState();
  const scene = currentScene(s);
  const o = scene?.objects.find((x) => x.id === s.selection[s.selection.length - 1]);
  if (!o) return;
  const name = await promptDialog('Rename', o.name, { label: 'Name' });
  if (name) cmd('updateObject', { objectId: o.id, name });
}

// ───────────────────────────── record-aware property edits ─────────────────────────────

const SNAP = 1 / 60;
export const snapTime = (t: number) => Math.round(t / SNAP) * SNAP;

/** Is this property path animatable (so it can be keyed)? */
export function isAnimatable(objectId: string, property: string): boolean {
  if (objectId === '$env') return ANIMATABLE_KINDS.has(ENVIRONMENT_FIELDS.find((f) => f.key === property)?.kind ?? '');
  if (['position', 'rotation', 'scale', 'visible'].includes(property)) return true;
  const [comp, field] = property.split('.');
  if (comp === 'material') return true;
  const f = COMPONENTS[comp]?.fields.find((x) => x.key === field);
  return !!f && ANIMATABLE_KINDS.has(f.kind);
}

/** Sampled values of the current clip at the playhead, keyed "objectId|property". */
export function animatedValues(): Map<string, KeyValue> {
  const s = getState();
  const clip = currentClip(s);
  const m = new Map<string, KeyValue>();
  if (!clip || clip.sceneId !== s.sceneId) return m;
  for (const v of sampleClip(clip, s.time)) m.set(`${v.objectId}|${v.property}`, v.value);
  return m;
}

export function hasTrack(objectId: string, property: string) {
  const clip = currentClip();
  return !!clip?.tracks.some((t) => t.objectId === objectId && t.property === property);
}

export function keyAtPlayhead(objectId: string, property: string) {
  const s = getState();
  const clip = currentClip(s);
  const t = clip?.tracks.find((x) => x.objectId === objectId && x.property === property);
  return !!t?.keyframes.some((k) => Math.abs(k.time - s.time) < 1e-3);
}

async function ensureClip() {
  const s = getState();
  let clip = currentClip(s);
  if (clip && clip.sceneId === s.sceneId) return clip;
  if (!s.sceneId) return null;
  clip = await cmd('createClip', { sceneId: s.sceneId, name: 'New Clip', duration: 10 });
  setState({ clipId: clip!.id });
  log('Created clip "New Clip" for recording');
  return clip;
}

/** Adds (or replaces) a keyframe at the playhead. */
export async function addKey(objectId: string, property: string, value: unknown, coalesce?: string) {
  const clip = await ensureClip();
  if (!clip) return;
  await cmd('addKeyframe', { clipId: clip.id, objectId, property, time: +snapTime(getState().time).toFixed(4), value }, coalesce);
}

/**
 * Sets a property. In record mode (or when the property is already animated) a keyframe is
 * written at the playhead instead, like Unity's Animation window.
 */
export async function setProp(objectId: string, property: string, value: unknown, phase: Phase = 'final') {
  const s = getState();
  const coalesce = `${objectId}|${property}`;
  // An animated property is driven by its curve, so editing it must write a key (otherwise the change would be invisible).
  if (isAnimatable(objectId, property) && (s.recording || hasTrack(objectId, property))) return addKey(objectId, property, value, coalesce);
  if (objectId === '$env') return cmd('updateEnvironment', { sceneId: s.sceneId, patch: { [property]: value } }, coalesce);
  if (property === 'position' || property === 'rotation' || property === 'scale') return cmd('updateObject', { objectId, transform: { [property]: value } }, coalesce);
  if (property === 'visible') return cmd('updateObject', { objectId, visible: value }, coalesce);
  const [comp, field] = property.split('.');
  void phase;
  return cmd('updateComponent', { objectId, component: comp, props: { [field]: value } }, coalesce);
}

// ───────────────────────────── playback ─────────────────────────────

export function togglePlayMode() {
  const s = getState();
  if (s.playMode) setState({ playMode: false, paused: false });
  else {
    setState({ playMode: true, paused: false });
    showPanel('game', false);
  }
}

export function togglePause() {
  setState((s) => ({ paused: !s.paused }));
}

export function stepFrame(dir = 1) {
  setState((s) => ({ time: Math.max(0, snapTime(s.time + dir / 30)), playing: false }));
}

// ───────────────────────────── scenes & project ─────────────────────────────

export async function newScene() {
  const name = await promptDialog('New Scene', 'New Scene', { label: 'Scene name', ok: 'Create' });
  if (!name) return;
  const sc = await cmd('createScene', { name, template: 'basic' });
  setState({ sceneId: sc.id, selection: [], inspect: null, time: 0 });
  log(`Created scene ${name}`);
}

export function openScene(id: string) {
  setState({ sceneId: id, selection: [], inspect: null, time: 0, playing: false });
}

export async function save() {
  if (!getState().dir) return;
  await api('/api/save');
  log('Project saved');
}

/** Closes the project and returns to the Hub, asking to save unsaved changes. */
export async function closeProject() {
  const s = getState();
  if (s.dirty) {
    const r = await confirmDialog('Unsaved changes', `Save changes to "${s.project?.name}" before closing?`, [
      { label: 'Cancel', value: 'cancel' },
      { label: "Don't Save", value: 'discard', danger: true },
      { label: 'Save', value: 'save', primary: true },
    ]);
    if (!r || r === 'cancel') return false;
    await api('/api/close', { save: r === 'save' });
  } else await api('/api/close', {});
  return true;
}

export async function buildAndRun() {
  log('Building website…');
  const r = await api('/api/export', {});
  if (!r.ok) {
    log(`Build stopped: ${r.issues.filter((i: { severity: string }) => i.severity === 'error').length} error(s). Open File ▸ Build Settings for details.`, 'error');
    return;
  }
  log(`Build complete: ${r.totals.files} files, ${(r.totals.gzipBytes / 1048576).toFixed(2)} MB gzipped → ${r.outDir}`);
  const url = `${getState().hostUrl}/exported/`;
  if (desktop) desktop.openExternal(url);
  else window.open(url, '_blank', 'noopener');
}

export async function importAssets(files: FileList | File[], folder = getState().assetFolder) {
  for (const f of Array.from(files)) {
    const r = await fetch(`/api/assets?file=${encodeURIComponent(f.name)}&folder=${encodeURIComponent(folder)}`, { method: 'POST', body: f });
    const j = await r.json();
    if (!r.ok) log(`${f.name}: ${j.error}`, 'error');
    else log(`Imported ${j.name} (${j.kind})`);
  }
}

export function pickAndImport() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.onchange = () => inp.files && importAssets(inp.files);
  inp.click();
}

export async function createMaterial() {
  const m = await cmd('createMaterial', { name: 'New Material' });
  setState({ inspect: { kind: 'material', id: m.id } });
  return m;
}

export async function createClipFor(sceneId: string | null) {
  if (!sceneId) return;
  const name = await promptDialog('New Animation Clip', 'New Clip', { label: 'Clip name', ok: 'Create' });
  if (!name) return;
  const c = await cmd('createClip', { sceneId, name, duration: 10 });
  setState({ clipId: c.id, time: 0 });
  showPanel('animation');
  return c;
}

export function setActiveCamera() {
  const s = getState();
  const scene = currentScene(s);
  const id = s.selection[s.selection.length - 1];
  const o = scene?.objects.find((x) => x.id === id);
  if (!o || !o.components.some((c) => c.type === 'camera')) return log('Select a camera first', 'warn');
  cmd('setActiveCamera', { sceneId: scene!.id, cameraId: id });
}

// ───────────────────────────── shortcuts ─────────────────────────────

export interface Shortcut {
  keys: string;
  label: string;
  run: () => void;
  /** Fires even when typing in a text field. */
  always?: boolean;
}

export function normalizeKey(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  if (k === ' ') k = 'Space';
  else if (k.length === 1) k = k.toUpperCase();
  if (!['Control', 'Alt', 'Shift', 'Meta'].includes(k)) parts.push(k);
  return parts.join('+');
}

export const SHORTCUTS: Shortcut[] = [
  { keys: 'Ctrl+S', label: 'Save', run: save, always: true },
  { keys: 'Ctrl+Z', label: 'Undo', run: () => api('/api/undo') },
  { keys: 'Ctrl+Y', label: 'Redo', run: () => api('/api/redo') },
  { keys: 'Ctrl+Shift+Z', label: 'Redo', run: () => api('/api/redo') },
  { keys: 'Ctrl+N', label: 'New Scene', run: newScene },
  { keys: 'Ctrl+Shift+N', label: 'Create Empty', run: () => createObject(CREATE_ITEMS[0]) },
  { keys: 'Ctrl+D', label: 'Duplicate', run: duplicateSelection },
  { keys: 'Ctrl+C', label: 'Copy', run: copySelection },
  { keys: 'Ctrl+V', label: 'Paste', run: paste },
  { keys: 'Ctrl+A', label: 'Select All', run: selectAll },
  { keys: 'Delete', label: 'Delete', run: deleteSelection },
  { keys: 'F2', label: 'Rename', run: renameSelected },
  { keys: 'Escape', label: 'Deselect', run: () => setState({ selection: [] }) },
  { keys: 'Q', label: 'Hand tool', run: () => setState({ tool: 'hand' }) },
  { keys: 'W', label: 'Move tool', run: () => setState({ tool: 'translate' }) },
  { keys: 'E', label: 'Rotate tool', run: () => setState({ tool: 'rotate' }) },
  { keys: 'R', label: 'Scale tool', run: () => setState({ tool: 'scale' }) },
  { keys: 'X', label: 'Toggle Local / Global', run: () => setState((s) => ({ space: s.space === 'world' ? 'local' : 'world' })) },
  { keys: 'F', label: 'Frame Selected', run: () => viewports.scene?.frameSelection() },
  { keys: 'Ctrl+Shift+F', label: 'Align With View', run: () => viewports.scene?.alignWithView().catch((e) => log(e.message, 'warn')) },
  { keys: 'Ctrl+Alt+F', label: 'Move To View', run: () => viewports.scene?.moveToView() },
  { keys: 'Ctrl+P', label: 'Play', run: togglePlayMode, always: true },
  { keys: 'Ctrl+Shift+P', label: 'Pause', run: togglePause, always: true },
  { keys: 'Ctrl+Alt+P', label: 'Step', run: () => stepFrame(1) },
  { keys: 'Ctrl+B', label: 'Build And Run', run: buildAndRun },
  { keys: 'Ctrl+1', label: 'Scene', run: () => showPanel('scene') },
  { keys: 'Ctrl+2', label: 'Game', run: () => showPanel('game') },
  { keys: 'Ctrl+3', label: 'Inspector', run: () => showPanel('inspector') },
  { keys: 'Ctrl+4', label: 'Hierarchy', run: () => showPanel('hierarchy') },
  { keys: 'Ctrl+5', label: 'Project', run: () => showPanel('project') },
  { keys: 'Ctrl+6', label: 'Animation', run: () => showPanel('animation') },
  { keys: 'Ctrl+7', label: 'Website', run: () => showPanel('website') },
  { keys: 'Ctrl+8', label: 'UI Canvas', run: () => showPanel('uicanvas') },
  { keys: 'Ctrl+Shift+C', label: 'Console', run: () => showPanel('console') },
  { keys: ',', label: 'Previous frame', run: () => stepFrame(-1) },
  { keys: '.', label: 'Next frame', run: () => stepFrame(1) },
];

export function shortcutFor(label: string) {
  return SHORTCUTS.find((s) => s.label === label)?.keys;
}
