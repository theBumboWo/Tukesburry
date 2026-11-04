/** Unity-style Animation window: property list + dopesheet / curves editor. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sampleTrack } from '../../core/animation';
import type { Field } from '../../core/fields';
import { COMPONENTS, ENVIRONMENT_FIELDS, MATERIAL_FIELDS, ANIMATABLE_KINDS } from '../../core/registry';
import type { AnimationClip, Easing, Keyframe, KeyValue, Project, Scene, Track } from '../../core/types';
import { EASINGS } from '../../core/types';
import { createClipFor, snapTime } from '../commands';
import { COMPONENT_ICON, Icon, objectIcon, type IconName } from '../icons';
import { batch, cmd, currentClip, currentScene, getState, log, setState, useStore } from '../store';
import { ColorField, NumberField, type Phase, Select, TextField, Toggle } from '../ui/controls';
import { nice } from '../ui/fieldEditor';
import { anchorOf, confirmDialog, openContextMenu, openMenu, openPopup, type MenuItem } from '../ui/overlay';

const ROW = 22;
const EASE_LABEL: Record<Easing, string> = { linear: 'Linear', step: 'Constant (step)', easeIn: 'Ease In', easeOut: 'Ease Out', easeInOut: 'Ease In Out', easeInOutCubic: 'Ease In Out (Cubic)', easeOutExpo: 'Ease Out (Expo)', smooth: 'Smooth' };

// ───────────────────────────── property helpers ─────────────────────────────

function fieldOf(scene: Scene, objectId: string, property: string): Field | null {
  if (objectId === '$env') return ENVIRONMENT_FIELDS.find((f) => f.key === property) ?? null;
  if (objectId === '$scene') return { key: 'activeCameraId', kind: 'string', default: '' };
  if (property === 'position' || property === 'rotation' || property === 'scale') return { key: property, kind: 'vec3', default: [0, 0, 0] };
  if (property === 'visible') return { key: 'visible', kind: 'boolean', default: true };
  const [c, f] = property.split('.');
  if (c === 'material') return MATERIAL_FIELDS.find((x) => x.key === f) ?? null;
  void scene;
  return COMPONENTS[c]?.fields.find((x) => x.key === f) ?? null;
}

function propLabel(property: string, objectId: string) {
  if (objectId === '$scene') return 'Active Camera';
  if (objectId === '$env') return nice(property);
  if (!property.includes('.')) return nice(property);
  const [c, f] = property.split('.');
  return `${c === 'material' ? 'Material' : COMPONENTS[c]?.label ?? c} · ${nice(f)}`;
}

function propIcon(property: string, objectId: string): IconName {
  if (objectId === '$env') return 'globe';
  if (objectId === '$scene') return 'camera';
  if (['position', 'rotation', 'scale'].includes(property)) return 'move';
  if (property === 'visible') return 'eye';
  const c = property.split('.')[0];
  return c === 'material' ? 'material' : COMPONENT_ICON[c] ?? 'box';
}

function baseValue(project: Project, scene: Scene, objectId: string, property: string): KeyValue {
  if (objectId === '$env') return scene.environment[property] as KeyValue;
  if (objectId === '$scene') return scene.activeCameraId ?? '';
  const o = scene.objects.find((x) => x.id === objectId);
  if (!o) return 0;
  if (property === 'position' || property === 'rotation' || property === 'scale') return [...o.transform[property]];
  if (property === 'visible') return o.visible;
  const [c, f] = property.split('.');
  if (c === 'material') {
    const mid = o.components.find((x) => x.type === 'mesh' || x.type === 'path')?.props.materialId ?? o.components.find((x) => x.type === 'model')?.props.materialOverrideId;
    return (project.materials.find((m) => m.id === mid)?.props[f] ?? MATERIAL_FIELDS.find((x) => x.key === f)?.default) as KeyValue;
  }
  return o.components.find((x) => x.type === c)?.props[f] as KeyValue;
}

function currentValue(project: Project, scene: Scene, clip: AnimationClip | null, objectId: string, property: string, time: number): KeyValue {
  const t = clip?.tracks.find((x) => x.objectId === objectId && x.property === property);
  const v = t ? sampleTrack(t, time) : undefined;
  return v ?? baseValue(project, scene, objectId, property);
}

function addPropertyMenu(project: Project, scene: Scene, clip: AnimationClip, time: number): MenuItem[] {
  const s = getState();
  const has = (o: string, p: string) => clip.tracks.some((t) => t.objectId === o && t.property === p);
  const add = (objectId: string, property: string) => () =>
    cmd('setTrack', { clipId: clip.id, objectId, property, keyframes: [{ time: +snapTime(time).toFixed(4), value: currentValue(project, scene, clip, objectId, property, time), easing: 'easeInOut' }] }).then(() => log(`Added ${propLabel(property, objectId)} to ${clip.name}`));
  const objectItems = (oid: string): MenuItem[] => {
    const o = scene.objects.find((x) => x.id === oid)!;
    const out: MenuItem[] = [{ label: 'Transform', icon: 'move', submenu: ['position', 'rotation', 'scale'].map((p) => ({ label: nice(p), disabled: has(oid, p), action: add(oid, p) })) }, { label: 'Visible', icon: 'eye', disabled: has(oid, 'visible'), action: add(oid, 'visible') }];
    for (const c of o.components) {
      const def = COMPONENTS[c.type];
      const fields = def?.fields.filter((f) => ANIMATABLE_KINDS.has(f.kind)) ?? [];
      if (fields.length) out.push({ label: def.label, icon: COMPONENT_ICON[c.type], submenu: fields.map((f) => ({ label: nice(f.key), disabled: has(oid, `${c.type}.${f.key}`), action: add(oid, `${c.type}.${f.key}`) })) });
    }
    if (o.components.some((c) => c.type === 'mesh' || c.type === 'model' || c.type === 'path')) {
      out.push({ label: 'Material', icon: 'material', submenu: ['color', 'emissive', 'emissiveIntensity', 'opacity', 'metalness', 'roughness'].map((f) => ({ label: nice(f), disabled: has(oid, `material.${f}`), action: add(oid, `material.${f}`) })) });
    }
    return out;
  };
  const items: MenuItem[] = [];
  const primary = s.selection[s.selection.length - 1];
  const po = primary && scene.objects.find((o) => o.id === primary);
  if (po) items.push({ header: po.name }, ...objectItems(po.id), { separator: true });
  else items.push({ header: 'Select an object to animate its properties' });
  items.push(
    { label: 'Other Object', icon: 'cube', submenu: scene.objects.map((o) => ({ label: o.name, icon: objectIcon(o.components.map((c) => c.type)), submenu: () => objectItems(o.id) })) },
    { label: 'Environment', icon: 'globe', submenu: ENVIRONMENT_FIELDS.filter((f) => ANIMATABLE_KINDS.has(f.kind)).map((f) => ({ label: nice(f.key), disabled: has('$env', f.key), action: add('$env', f.key) })) },
    { label: 'Camera Cut (Active Camera)', icon: 'camera', disabled: has('$scene', 'activeCameraId'), action: () => cmd('setTrack', { clipId: clip.id, objectId: '$scene', property: 'activeCameraId', keyframes: [{ time: +snapTime(time).toFixed(4), value: scene.activeCameraId ?? '', easing: 'step' }] }) },
  );
  return items;
}

// ───────────────────────────── rows ─────────────────────────────

type Row = { kind: 'summary'; id: 'summary' } | { kind: 'group'; id: string; objectId: string; tracks: Track[] } | { kind: 'prop'; id: string; track: Track };

function useRows(clip: AnimationClip | null, collapsed: Set<string>): Row[] {
  return useMemo(() => {
    if (!clip) return [];
    const rows: Row[] = [{ kind: 'summary', id: 'summary' }];
    const order: string[] = [];
    for (const t of clip.tracks) if (!order.includes(t.objectId)) order.push(t.objectId);
    for (const oid of order) {
      const tracks = clip.tracks.filter((t) => t.objectId === oid);
      rows.push({ kind: 'group', id: `g:${oid}`, objectId: oid, tracks });
      if (!collapsed.has(oid)) for (const t of tracks) rows.push({ kind: 'prop', id: t.id, track: t });
    }
    return rows;
  }, [clip, collapsed]);
}

function ValueCell({ field, value, onChange, scene }: { field: Field | null; value: KeyValue; onChange: (v: KeyValue, ph: Phase) => void; scene: Scene }) {
  if (!field) return null;
  if (field.key === 'activeCameraId') {
    const cams = scene.objects.filter((o) => o.components.some((c) => c.type === 'camera'));
    return <Select className="mini" value={String(value)} options={cams.map((c) => ({ value: c.id, label: c.name, icon: 'camera' }))} onChange={(v) => onChange(v, 'final')} />;
  }
  switch (field.kind) {
    case 'number': return <NumberField className="mini" value={Number(value)} onChange={onChange} step={field.step ?? 0.01} />;
    case 'boolean': return <Toggle value={!!value} onChange={(v) => onChange(v, 'final')} />;
    case 'color': return <ColorField value={String(value)} onChange={onChange} />;
    case 'vec2':
    case 'vec3': {
      const arr = (Array.isArray(value) ? value : [0, 0, 0]) as number[];
      return <div className="vec mini">{arr.map((x, i) => <NumberField key={i} className="mini" value={x} label={'XYZ'[i]} onChange={(v, ph) => onChange(arr.map((y, j) => (j === i ? v : y)), ph)} />)}</div>;
    }
    default: return null;
  }
}

// ───────────────────────────── main ─────────────────────────────

interface View {
  start: number;
  pps: number;
}

type KeyRef = { trackId: string; index: number };
const kid = (k: KeyRef) => `${k.trackId}#${k.index}`;

export function AnimationPanel() {
  const project = useStore((s) => s.project);
  const scene = useStore((s) => currentScene(s));
  const clip = useStore((s) => currentClip(s));
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const recording = useStore((s) => s.recording);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<View>({ start: -0.2, pps: 80 });
  const [selKeys, setSelKeys] = useState<Set<string>>(new Set());
  const [selRows, setSelRows] = useState<string[]>([]);
  const [mode, setMode] = useState<'dopesheet' | 'curves'>('dopesheet');
  const [drag, setDrag] = useState<{ dt: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [dur, setDur] = useState<number | null>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const rows = useRows(clip, collapsed);

  useLayoutEffect(() => {
    if (!lanes.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(lanes.current);
    return () => ro.disconnect();
  }, [!!clip]);

  // fit the clip when it changes
  useEffect(() => {
    if (clip && width > 50) setView({ start: -clip.duration * 0.02, pps: (width - 40) / Math.max(0.5, clip.duration) });
    setSelKeys(new Set());
  }, [clip?.id, width > 50]);

  if (!project || !scene) return <div className="empty-state">No scene open.</div>;
  const clips = project.animations.filter((c) => c.sceneId === scene.id);

  if (!clip) {
    return (
      <div className="anim-empty">
        <p>To begin animating <b>{scene.name}</b>, create an Animation Clip.</p>
        <button className="btn primary" onClick={() => createClipFor(scene.id)}>Create</button>
        {clips.length > 0 && <Select value={null} placeholder="Or open an existing clip…" options={clips.map((c) => ({ value: c.id, label: c.name, icon: 'clip' }))} onChange={(v) => setState({ clipId: v, time: 0 })} />}
      </div>
    );
  }

  const x = (t: number) => (t - view.start) * view.pps;
  const tAt = (px: number) => view.start + px / view.pps;
  const duration = dur ?? clip.duration;
  const allKeys: KeyRef[] = clip.tracks.flatMap((t) => t.keyframes.map((_, i) => ({ trackId: t.id, index: i })));
  const keyTime = (k: KeyRef) => {
    const t = clip.tracks.find((x2) => x2.id === k.trackId)!.keyframes[k.index].time;
    return drag && selKeys.has(kid(k)) ? Math.max(0, t + drag.dt) : t;
  };
  const setTime = (t: number) => setState({ time: Math.max(0, snapTime(t)) });
  const keyTimes = [...new Set(clip.tracks.flatMap((t) => t.keyframes.map((k) => +k.time.toFixed(4))))].sort((a, b) => a - b);
  const jumpKey = (dir: 1 | -1) => {
    const t = dir > 0 ? keyTimes.find((k) => k > time + 1e-4) : [...keyTimes].reverse().find((k) => k < time - 1e-4);
    if (t !== undefined) setState({ time: t, playing: false });
  };
  const frameAll = () => {
    const lo = Math.min(0, ...keyTimes);
    const hi = Math.max(clip.duration, ...keyTimes);
    setView({ start: lo - (hi - lo) * 0.03, pps: (width - 30) / Math.max(0.2, hi - lo) });
  };

  // ── key editing ──
  const commitTracks = async (changed: Map<string, Keyframe[]>, label: string) => {
    const ops = [...changed.entries()].map(([id, keyframes]) => {
      const t = clip.tracks.find((x2) => x2.id === id)!;
      return { method: 'setTrack', args: { clipId: clip.id, objectId: t.objectId, property: t.property, keyframes } };
    });
    if (ops.length) await batch(ops, label).catch(() => undefined);
  };
  const deleteKeys = async (keys = [...selKeys]) => {
    const changed = new Map<string, Keyframe[]>();
    for (const t of clip.tracks) {
      const rm = new Set(keys.filter((k) => k.startsWith(`${t.id}#`)).map((k) => Number(k.split('#')[1])));
      if (rm.size) changed.set(t.id, t.keyframes.filter((_, i) => !rm.has(i)));
    }
    await commitTracks(changed, 'delete keys');
    setSelKeys(new Set());
  };
  const setEasing = async (e: Easing) => {
    const changed = new Map<string, Keyframe[]>();
    for (const t of clip.tracks) {
      const idx = new Set([...selKeys].filter((k) => k.startsWith(`${t.id}#`)).map((k) => Number(k.split('#')[1])));
      if (idx.size) changed.set(t.id, t.keyframes.map((k, i) => (idx.has(i) ? { ...k, easing: e } : k)));
    }
    await commitTracks(changed, 'set interpolation');
  };
  const addKeysAt = async (trackIds: string[], t: number) => {
    const changed = new Map<string, Keyframe[]>();
    for (const id of trackIds) {
      const tr = clip.tracks.find((x2) => x2.id === id);
      if (!tr) continue;
      const v = sampleTrack(tr, t) ?? baseValue(project, scene, tr.objectId, tr.property);
      const kt = +snapTime(t).toFixed(4);
      changed.set(id, [...tr.keyframes.filter((k) => Math.abs(k.time - kt) > 1e-4), { time: kt, value: v, easing: tr.objectId === '$scene' ? 'step' : 'easeInOut' }]);
    }
    await commitTracks(changed, 'add keys');
  };
  const toggleKeyAtPlayhead = async (tr: Track) => {
    const i = tr.keyframes.findIndex((k) => Math.abs(k.time - time) < 1e-3);
    if (i >= 0) await deleteKeys([`${tr.id}#${i}`]);
    else await addKeysAt([tr.id], time);
  };

  const startKeyDrag = (e: React.PointerEvent, keys: KeyRef[]) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const ids = keys.map(kid);
    let sel = selKeys;
    if (e.shiftKey || e.ctrlKey) {
      sel = new Set(sel);
      const allIn = ids.every((k) => sel.has(k));
      ids.forEach((k) => (allIn ? sel.delete(k) : sel.add(k)));
    } else if (!ids.every((k) => selKeys.has(k))) sel = new Set(ids);
    setSelKeys(sel);
    const x0 = e.clientX;
    let dt = 0;
    let moved = false;
    const minT = Math.min(...[...sel].map((k) => {
      const [tid, i] = k.split('#');
      return clip.tracks.find((t) => t.id === tid)?.keyframes[Number(i)]?.time ?? 0;
    }));
    const move = (m: PointerEvent) => {
      if (Math.abs(m.clientX - x0) > 2) moved = true;
      if (!moved) return;
      let d = (m.clientX - x0) / view.pps;
      if (!m.altKey) d = snapTime(d);
      dt = Math.max(-minT, d);
      setDrag({ dt });
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      if (!moved || Math.abs(dt) < 1e-6) {
        setDrag(null);
        if (!moved && keys.length === 1) setTime(keyTime(keys[0]));
        return;
      }
      const changed = new Map<string, Keyframe[]>();
      const newSel = new Set<string>();
      for (const t of clip.tracks) {
        const idx = new Set([...sel].filter((k) => k.startsWith(`${t.id}#`)).map((k) => Number(k.split('#')[1])));
        if (!idx.size) continue;
        const moved2 = t.keyframes.map((k, i) => ({ k: idx.has(i) ? { ...k, time: +Math.max(0, k.time + dt).toFixed(4) } : k, s: idx.has(i) }));
        // keys landing on an unselected key replace it (Unity behaviour)
        const filtered = moved2.filter((m2) => m2.s || !moved2.some((o) => o.s && Math.abs(o.k.time - m2.k.time) < 1e-4));
        filtered.sort((a, b) => a.k.time - b.k.time);
        filtered.forEach((m2, i) => m2.s && newSel.add(`${t.id}#${i}`));
        changed.set(t.id, filtered.map((m2) => m2.k));
      }
      await commitTracks(changed, 'move keys');
      setDrag(null);
      setSelKeys(newSel);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };

  const keysOfRow = (r: Row, at?: number): KeyRef[] => {
    const tracks = r.kind === 'summary' ? clip.tracks : r.kind === 'group' ? r.tracks : [r.track];
    const out: KeyRef[] = [];
    for (const t of tracks) t.keyframes.forEach((k, i) => (at === undefined || Math.abs(k.time - at) < 1e-4) && out.push({ trackId: t.id, index: i }));
    return out;
  };

  const lanePointerDown = (e: React.PointerEvent) => {
    if (e.button === 1) {
      // middle mouse pans
      e.preventDefault();
      const x0 = e.clientX;
      const s0 = view.start;
      const move = (m: PointerEvent) => setView((v) => ({ ...v, start: s0 - (m.clientX - x0) / v.pps }));
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
      return;
    }
    if (e.button !== 0) return;
    const r = lanes.current!.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const oy = e.clientY - r.top + lanes.current!.scrollTop;
    if (!e.shiftKey && !e.ctrlKey) setSelKeys(new Set());
    let b = { x0: ox, y0: oy, x1: ox, y1: oy };
    let moved = false;
    const move = (m: PointerEvent) => {
      b = { ...b, x1: m.clientX - r.left, y1: m.clientY - r.top + lanes.current!.scrollTop };
      if (Math.abs(b.x1 - b.x0) + Math.abs(b.y1 - b.y0) > 4) moved = true;
      if (moved) setBox(b);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      setBox(null);
      if (!moved) return;
      const [lx, hx] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
      const [ly, hy] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
      const next = new Set(e.shiftKey || e.ctrlKey ? selKeys : []);
      rows.forEach((row, ri) => {
        const cy = ri * ROW + ROW / 2;
        if (cy < ly || cy > hy) return;
        for (const k of keysOfRow(row)) {
          const kx = x(keyTime(k));
          if (kx >= lx && kx <= hx) next.add(kid(k));
        }
      });
      setSelKeys(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };

  const rulerDown = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = (cx: number) => setTime(tAt(cx - r.left));
    at(e.clientX);
    setState({ playing: false });
    const move = (m: PointerEvent) => at(m.clientX);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };

  const endDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    const x0 = e.clientX;
    const d0 = clip.duration;
    let d = d0;
    const move = (m: PointerEvent) => {
      d = Math.max(0.1, snapTime(d0 + (m.clientX - x0) / view.pps));
      setDur(d);
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      if (d !== d0) await cmd('updateClip', { clipId: clip.id, duration: +d.toFixed(4) }).catch(() => undefined);
      setDur(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = lanes.current!.getBoundingClientRect();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const d = (e.shiftKey ? e.deltaY : e.deltaX) / view.pps;
      setView((v) => ({ ...v, start: v.start + d }));
      return;
    }
    if (!e.ctrlKey && !e.altKey && rows.length * ROW > r.height && e.clientX - r.left < 0) return;
    const mx = e.clientX - r.left;
    const tm = tAt(mx);
    const k = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const pps = Math.max(4, Math.min(4000, v.pps * k));
      return { pps, start: tm - mx / pps };
    });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    const k = e.key;
    if (k === 'Delete' || k === 'Backspace') deleteKeys();
    else if (k === 'k' || k === 'K') addKeysAt(selRows.length ? selRows : clip.tracks.map((t) => t.id), time);
    else if (k === ' ') setState({ playing: !playing });
    else if (k === ',' && e.altKey) jumpKey(-1);
    else if (k === '.' && e.altKey) jumpKey(1);
    else if (k === 'Home') setState({ time: 0 });
    else if (k === 'End') setState({ time: clip.duration });
    else if (k === 'f' || k === 'F' || k === 'a' && !e.ctrlKey) frameAll();
    else if (k === 'a' && e.ctrlKey) setSelKeys(new Set(allKeys.map(kid)));
    else if (k === 'Escape') setSelKeys(new Set());
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const keyMenu = (e: React.MouseEvent, keys: KeyRef[]) => {
    const ids = keys.map(kid);
    if (!ids.every((k2) => selKeys.has(k2))) setSelKeys(new Set(ids));
    const cur = new Set(ids.map((k2) => {
      const [tid, i] = k2.split('#');
      return clip.tracks.find((t) => t.id === tid)?.keyframes[Number(i)]?.easing;
    }));
    openContextMenu(e, [
      { label: 'Delete Key', shortcut: 'Delete', icon: 'trash', action: () => deleteKeys(selKeys.size ? [...new Set([...selKeys, ...ids])] : ids) },
      { separator: true },
      { header: 'Interpolation to next key' },
      ...EASINGS.map((ez) => ({ label: EASE_LABEL[ez], checked: cur.size === 1 && cur.has(ez), action: () => {
        setSelKeys(new Set([...selKeys, ...ids]));
        void setEasingFor(new Set([...selKeys, ...ids]), ez);
      } })),
    ]);
  };
  const setEasingFor = async (keys: Set<string>, ez: Easing) => {
    const changed = new Map<string, Keyframe[]>();
    for (const t of clip.tracks) {
      const idx = new Set([...keys].filter((k2) => k2.startsWith(`${t.id}#`)).map((k2) => Number(k2.split('#')[1])));
      if (idx.size) changed.set(t.id, t.keyframes.map((k2, i) => (idx.has(i) ? { ...k2, easing: ez } : k2)));
    }
    await commitTracks(changed, 'set interpolation');
  };
  void setEasing;

  // ── ruler ticks ──
  const steps = [1 / 60, 1 / 30, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  const major = steps.find((s) => s * view.pps >= 70) ?? 120;
  const minor = major / 5;
  const ticks: { t: number; major: boolean }[] = [];
  const t0 = Math.floor(view.start / minor) * minor;
  for (let t = t0; t <= tAt(width) + minor; t += minor) ticks.push({ t: +t.toFixed(6), major: Math.abs(t / major - Math.round(t / major)) < 1e-6 });
  const fmtT = (t: number) => (major < 1 ? t.toFixed(major < 0.1 ? 2 : 1) : String(Math.round(t)));

  const groupLabel = (oid: string) => (oid === '$env' ? 'Environment' : oid === '$scene' ? 'Scene' : scene.objects.find((o) => o.id === oid)?.name ?? `${oid} (missing)`);
  const groupIcon = (oid: string): IconName => (oid === '$env' ? 'globe' : oid === '$scene' ? 'scene' : objectIcon(scene.objects.find((o) => o.id === oid)?.components.map((c) => c.type) ?? []));

  const settings = (el: HTMLElement) => openPopup({
    anchor: anchorOf(el), placement: 'below', render: (close) => (
      <div className="pop-form">
        <div className="pop-title">Clip Settings</div>
        <label className="pop-row"><span>Name</span><TextField value={clip.name} onChange={(v) => cmd('updateClip', { clipId: clip.id, name: v })} /></label>
        <label className="pop-row"><span>Length (s)</span><NumberField value={clip.duration} min={0.1} step={0.1} onChange={(v) => cmd('updateClip', { clipId: clip.id, duration: v })} /></label>
        <label className="pop-row"><span>Loop Time</span><Toggle value={clip.loop} onChange={(v) => cmd('updateClip', { clipId: clip.id, loop: v })} /></label>
        <div className="btnrow">
          <button className="btn" onClick={() => {
            close();
            setState({ inspect: { kind: 'clip', id: clip.id } });
          }}>Inspect</button>
          <button className="btn danger" onClick={async () => {
            close();
            const r = await confirmDialog('Delete clip', `Delete "${clip.name}" and all its keys?`, [{ label: 'Cancel', value: 'no' }, { label: 'Delete', value: 'yes', danger: true }]);
            if (r === 'yes') cmd('deleteClip', { clipId: clip.id });
          }}>Delete Clip</button>
        </div>
      </div>
    ),
  });

  const playX = x(time);

  return (
    <div className={`anim${recording ? ' recording' : ''}`} tabIndex={0} data-anim onKeyDown={onKey}>
      <div className="anim-left">
        <div className="anim-tb">
          <button className={`ibtn rec${recording ? ' on' : ''}`} title="Record mode: property edits create keyframes" aria-pressed={recording} onClick={() => setState({ recording: !recording })}><Icon name="record" size={13} /></button>
          <span className="vsep" />
          <button className="ibtn" title="First keyframe (Home)" onClick={() => setState({ time: 0, playing: false })}><Icon name="first" size={12} /></button>
          <button className="ibtn" title="Previous keyframe (Alt+,)" onClick={() => jumpKey(-1)}><Icon name="prevKey" size={12} /></button>
          <button className={`ibtn${playing ? ' on' : ''}`} title="Play (Space)" aria-pressed={playing} onClick={() => setState({ playing: !playing })}><Icon name={playing ? 'pause' : 'play'} size={12} /></button>
          <button className="ibtn" title="Next keyframe (Alt+.)" onClick={() => jumpKey(1)}><Icon name="nextKey" size={12} /></button>
          <button className="ibtn" title="Last keyframe (End)" onClick={() => setState({ time: keyTimes[keyTimes.length - 1] ?? clip.duration, playing: false })}><Icon name="last" size={12} /></button>
          <span className="grow" />
          <NumberField className="timefield" value={+time.toFixed(3)} min={0} step={1 / 30} onChange={(v) => setTime(v)} label="Time (seconds)" />
        </div>
        <div className="anim-tb">
          <Select className="grow" value={clip.id} label="Clip" options={[...clips.map((c) => ({ value: c.id, label: c.name, icon: 'clip' as IconName })), { value: '__new', label: 'Create New Clip…', icon: 'plus' }]} onChange={(v) => (v === '__new' ? createClipFor(scene.id) : setState({ clipId: v, time: 0 }))} />
          <button className="ibtn" title="Clip settings" onClick={(e) => settings(e.currentTarget)}><Icon name="gear" size={13} /></button>
        </div>
        <div className="anim-props" ref={left} onScroll={(e) => lanes.current && (lanes.current.scrollTop = (e.target as HTMLElement).scrollTop)}>
          {rows.map((r) => {
            if (r.kind === 'summary') return <div key="summary" className="arow arow-summary"><span className="dim">Summary</span></div>;
            if (r.kind === 'group') {
              const open = !collapsed.has(r.objectId);
              return (
                <div key={r.id} className="arow arow-group" onMouseDown={() => setSelRows(r.tracks.map((t) => t.id))}>
                  <button className="tw" onClick={() => {
                    const s = new Set(collapsed);
                    if (open) s.add(r.objectId);
                    else s.delete(r.objectId);
                    setCollapsed(s);
                  }}><Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} /></button>
                  <Icon name={groupIcon(r.objectId)} size={13} className="dim" />
                  <span className="arow-l">{groupLabel(r.objectId)}</span>
                </div>
              );
            }
            const t = r.track;
            const f = fieldOf(scene, t.objectId, t.property);
            const v = currentValue(project, scene, clip, t.objectId, t.property, time);
            const onKeyHere = t.keyframes.some((k) => Math.abs(k.time - time) < 1e-3);
            return (
              <div key={r.id} className={`arow arow-prop${selRows.includes(t.id) ? ' sel' : ''}`} onMouseDown={(e) => setSelRows(e.ctrlKey || e.shiftKey ? [...selRows, t.id] : [t.id])}
                onContextMenu={(e) => openContextMenu(e, [
                  { label: 'Add Key', shortcut: 'K', action: () => addKeysAt([t.id], time) },
                  { label: 'Select Keys', action: () => setSelKeys(new Set(t.keyframes.map((_, i) => `${t.id}#${i}`))) },
                  { separator: true },
                  { label: 'Remove Property', icon: 'trash', action: () => cmd('removeTrack', { clipId: clip.id, trackId: t.id }) },
                ])}>
                <Icon name={propIcon(t.property, t.objectId)} size={12} className="dim arow-pi" />
                <span className="arow-l" title={t.property}>{propLabel(t.property, t.objectId)}</span>
                <span className="arow-v" onMouseDown={(e) => e.stopPropagation()}>
                  <ValueCell field={f} value={v} scene={scene} onChange={(nv, ph) => {
                    const kt = +snapTime(time).toFixed(4);
                    cmd('setTrack', { clipId: clip.id, objectId: t.objectId, property: t.property, keyframes: [...t.keyframes.filter((k) => Math.abs(k.time - kt) > 1e-4), { time: kt, value: nv, easing: t.keyframes.find((k) => Math.abs(k.time - kt) < 1e-4)?.easing ?? (t.objectId === '$scene' ? 'step' : 'easeInOut') }] }, `animval|${t.id}`).then(() => void ph);
                  }} />
                </span>
                <button className={`keybtn${onKeyHere ? ' on' : ''}`} title={onKeyHere ? 'Remove key at playhead' : 'Add key at playhead'} onMouseDown={(e) => e.stopPropagation()} onClick={() => toggleKeyAtPlayhead(t)}><Icon name="diamond" size={9} filled={onKeyHere} /></button>
              </div>
            );
          })}
          {rows.length <= 1 && <div className="anim-hint">Add a property, or turn on <b>Record</b> and change values in the Inspector or Scene view.</div>}
        </div>
        <div className="anim-add">
          <button className="btn wide" onClick={(e) => openMenu(anchorOf(e.currentTarget), addPropertyMenu(project, scene, clip, time))}>Add Property</button>
        </div>
      </div>

      <div className="anim-right">
        <div className="ruler-top">{clip.name}{recording ? ' � Recording' : ''}</div>
        <div className="ruler" onPointerDown={rulerDown} onWheel={onWheel}>
          {ticks.map((tk) => (
            <span key={tk.t} className={`tick${tk.major ? ' major' : ''}`} style={{ left: x(tk.t) }}>{tk.major ? fmtT(tk.t) : ''}</span>
          ))}
          <span className="ruler-end" style={{ left: x(duration) }} onPointerDown={endDrag} title="Drag to change the clip length" />
          <span className="playhead-cap" style={{ left: playX }}>{time.toFixed(2)}</span>
        </div>
        {mode === 'dopesheet' ? (
          <div className="lanes" ref={lanes} onPointerDown={lanePointerDown} onWheel={onWheel} onScroll={(e) => left.current && (left.current.scrollTop = (e.target as HTMLElement).scrollTop)}
            onContextMenu={(e) => {
              const r = lanes.current!.getBoundingClientRect();
              const ri = Math.floor((e.clientY - r.top + lanes.current!.scrollTop) / ROW);
              const row = rows[ri];
              const at = tAt(e.clientX - r.left);
              const tracks = row?.kind === 'prop' ? [row.track.id] : row?.kind === 'group' ? row.tracks.map((t) => t.id) : clip.tracks.map((t) => t.id);
              openContextMenu(e, [{ label: `Add Key at ${snapTime(at).toFixed(2)}s`, action: () => addKeysAt(tracks, at) }, { label: 'Frame All', shortcut: 'F', action: frameAll }]);
            }}
            onDoubleClick={(e) => {
              const r = lanes.current!.getBoundingClientRect();
              const row = rows[Math.floor((e.clientY - r.top + lanes.current!.scrollTop) / ROW)];
              if (row?.kind === 'prop') addKeysAt([row.track.id], tAt(e.clientX - r.left));
            }}>
            <div className="lanes-in" style={{ height: Math.max(rows.length * ROW, 10) }}>
              <div className="clip-out" style={{ left: Math.max(0, x(duration)) }} />
              {x(0) > 0 && <div className="clip-out pre" style={{ width: x(0) }} />}
              {ticks.filter((tk) => tk.major).map((tk) => <span key={tk.t} className="gridline" style={{ left: x(tk.t) }} />)}
              {rows.map((r, ri) => {
                const times = new Map<number, KeyRef[]>();
                for (const k of keysOfRow(r)) {
                  const kt = +keyTime(k).toFixed(4);
                  times.set(kt, [...(times.get(kt) ?? []), k]);
                }
                return (
                  <div key={r.id} className={`lane lane-${r.kind}${r.kind === 'prop' && selRows.includes(r.track.id) ? ' sel' : ''}`} style={{ top: ri * ROW }}>
                    {[...times.entries()].map(([kt, ks]) => {
                      const sel = ks.every((k) => selKeys.has(kid(k)));
                      const partial = !sel && ks.some((k) => selKeys.has(kid(k)));
                      const ez = r.kind === 'prop' ? r.track.keyframes[ks[0].index]?.easing : undefined;
                      return (
                        <span key={kt} className={`kf kf-${r.kind}${sel ? ' sel' : partial ? ' part' : ''}${ez === 'step' ? ' step' : ''}`} style={{ left: x(kt) }}
                          title={`${kt.toFixed(2)}s${ez ? ` · ${EASE_LABEL[ez]}` : ''}`}
                          onPointerDown={(e) => startKeyDrag(e, ks)}
                          onContextMenu={(e) => keyMenu(e, ks)} />
                      );
                    })}
                  </div>
                );
              })}
              {box && <div className="kbox" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
            </div>
            <div className="playhead" style={{ left: playX }} />
          </div>
        ) : (
          <Curves clip={clip} scene={scene} project={project} view={view} width={width} rows={selRows.length ? clip.tracks.filter((t) => selRows.includes(t.id)) : clip.tracks} time={time} onWheel={onWheel} lanesRef={lanes} />
        )}
        <div className="anim-foot">
          <div className="seg">
            <button className={`tabbtn${mode === 'dopesheet' ? ' on' : ''}`} onClick={() => setMode('dopesheet')}>Dopesheet</button>
            <button className={`tabbtn${mode === 'curves' ? ' on' : ''}`} onClick={() => setMode('curves')}>Curves</button>
          </div>
          <span className="grow" />
          <span className="dim">{selKeys.size ? `${selKeys.size} key${selKeys.size === 1 ? '' : 's'} selected · ` : ''}{clip.loop ? 'Looping · ' : ''}{clip.duration.toFixed(2)}s</span>
          <button className="ibtn" title="Frame all (F)" onClick={frameAll}><Icon name="maximize" size={12} /></button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── curves ─────────────────────────────

const AXIS = ['#e5655c', '#7bc96f', '#5c9de5', '#d7b45c'];
const PALETTE = ['#e5a75c', '#5cc3e5', '#c45ce5', '#5ce5a2', '#e55c9a', '#c9e55c'];

function Curves({ clip, scene, project, view, width, rows, time, onWheel, lanesRef }: { clip: AnimationClip; scene: Scene; project: Project; view: View; width: number; rows: Track[]; time: number; onWheel: (e: React.WheelEvent) => void; lanesRef: React.RefObject<HTMLDivElement | null> }) {
  const [h, setH] = useState(200);
  const [drag, setDrag] = useState<{ trackId: string; index: number; comp: number; t: number; v: number } | null>(null);
  useLayoutEffect(() => {
    if (!lanesRef.current) return;
    const ro = new ResizeObserver(([e]) => setH(e.contentRect.height));
    ro.observe(lanesRef.current);
    return () => ro.disconnect();
  }, []);
  const numeric = rows.filter((t) => t.keyframes.some((k) => typeof k.value === 'number' || Array.isArray(k.value)));
  const x = (t: number) => (t - view.start) * view.pps;
  const series: { track: Track; comp: number; color: string; label: string }[] = [];
  numeric.forEach((t, i) => {
    const v0 = t.keyframes[0]?.value;
    if (Array.isArray(v0)) v0.forEach((_, c) => series.push({ track: t, comp: c, color: AXIS[c] ?? PALETTE[c], label: `${propLabel(t.property, t.objectId)}.${'xyzw'[c]}` }));
    else series.push({ track: t, comp: -1, color: PALETTE[i % PALETTE.length], label: propLabel(t.property, t.objectId) });
  });
  const valOf = (v: KeyValue, comp: number) => (comp < 0 ? Number(v) : Number((v as number[])[comp]));
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) for (const k of s.track.keyframes) {
    const v = valOf(k.value, s.comp);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (!Number.isFinite(lo)) {
    lo = 0;
    hi = 1;
  }
  if (hi - lo < 1e-6) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.12;
  lo -= pad;
  hi += pad;
  const y = (v: number) => h - ((v - lo) / (hi - lo)) * h;
  const vAt = (py: number) => lo + (1 - py / h) * (hi - lo);
  const startDrag = (e: React.PointerEvent, s: (typeof series)[number], index: number) => {
    e.stopPropagation();
    const svg = (e.currentTarget as SVGElement).ownerSVGElement!;
    const r = svg.getBoundingClientRect();
    const k = s.track.keyframes[index];
    let cur = { trackId: s.track.id, index, comp: s.comp, t: k.time, v: valOf(k.value, s.comp) };
    setDrag(cur);
    const move = (m: PointerEvent) => {
      const t = Math.max(0, m.altKey ? view.start + (m.clientX - r.left) / view.pps : snapTime(view.start + (m.clientX - r.left) / view.pps));
      cur = { ...cur, t, v: +vAt(m.clientY - r.top).toFixed(4) };
      setDrag(cur);
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      const keys = s.track.keyframes.map((kk, i) => {
        if (i !== index) return kk;
        const value = s.comp < 0 ? cur.v : (kk.value as number[]).map((x2, c) => (c === s.comp ? cur.v : x2));
        return { ...kk, time: +cur.t.toFixed(4), value };
      });
      await cmd('setTrack', { clipId: clip.id, objectId: s.track.objectId, property: s.track.property, keyframes: keys }).catch(() => undefined);
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };
  const gridVals: number[] = [];
  const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 4)));
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) gridVals.push(+v.toFixed(6));
  void project;
  void scene;
  return (
    <div className="lanes curves" ref={lanesRef} onWheel={onWheel}>
      <svg width={width} height={h} className="curve-svg">
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={0} x2={width} y1={y(v)} y2={y(v)} className="cgrid" />
            <text x={4} y={y(v) - 2} className="clabel">{+v.toFixed(3)}</text>
          </g>
        ))}
        <rect x={Math.max(0, x(clip.duration))} y={0} width={Math.max(0, width - x(clip.duration))} height={h} className="cout" />
        {series.map((s, si) => {
          const pts: string[] = [];
          const track = drag && drag.trackId === s.track.id ? { ...s.track, keyframes: s.track.keyframes.map((k, i) => (i === drag.index ? { ...k, time: drag.t, value: s.comp < 0 || drag.comp !== s.comp ? (s.comp < 0 ? drag.v : k.value) : (k.value as number[]).map((x2, c) => (c === s.comp ? drag.v : x2)) } : k)).sort((a, b) => a.time - b.time) } : s.track;
          for (let px = 0; px <= width; px += 3) {
            const v = sampleTrack(track, view.start + px / view.pps);
            if (v !== undefined) pts.push(`${px},${y(valOf(v, s.comp)).toFixed(1)}`);
          }
          return (
            <g key={si}>
              <polyline points={pts.join(' ')} fill="none" stroke={s.color} strokeWidth={1.5} />
              {track.keyframes.map((k, i) => (
                <circle key={i} cx={x(k.time)} cy={y(valOf(k.value, s.comp))} r={4} fill={s.color} stroke="#111" className="ckey" onPointerDown={(e) => startDrag(e, s, s.track.keyframes.indexOf(s.track.keyframes.find((kk) => kk.time === k.time) ?? k))}>
                  <title>{`${s.label} @ ${k.time.toFixed(2)}s = ${valOf(k.value, s.comp).toFixed(3)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div className="curve-legend">{series.slice(0, 12).map((s, i) => <span key={i}><i style={{ background: s.color }} />{s.label}</span>)}</div>
      {!series.length && <div className="empty-state">No numeric properties to show. Select property rows in the list to focus their curves.</div>}
      <div className="playhead" style={{ left: x(time) }} />
    </div>
  );
}
