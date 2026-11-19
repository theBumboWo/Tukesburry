/**
 * Scene-view brushes (Unity Terrain tools / Polybrush-style scatter).
 *
 * A stroke is previewed live with the very same core functions the host runs (core/terrain.ts),
 * then committed in one request (/api/data/<op>) as a single undo step. The editor also predicts
 * the committed data file (content hash) and seeds the binary cache with its own bytes, so the
 * rebuilt scene shows the result without refetching or flickering.
 *
 *   LMB paint · Shift inverts (lower / erase) · [ and ] resize · Esc leaves the tool · Alt+LMB orbits
 */
import * as THREE from 'three';
import {
  type Dab, type Heightmap, type InstanceList, type Splatmap, INSTANCE_STRIDE, appendInstances, decodeInstances, densify, emptyInstances,
  encodeHeightmap, encodeInstances, encodeSplatmap, eraseInstances, paintSplat, sampleHeight, sampleNormal, scatterInVolume,
  scatterOnSurface, sculpt,
} from '../core/terrain';
import type { Vec3 } from '../core/types';
import { matricesFromRows } from '../runtime/instances';
import { loadBinary, primeBinary } from '../runtime/loaders';
import type { TerrainView } from '../runtime/terrain';
import { api, batch, type BrushState, getState, log, setState, subscribe } from './store';
import type { Viewport } from './viewport';

/** Dab spacing along a stroke, as a fraction of the radius (host default for sculpt/paint). */
const DAB = 0.25;

interface Hit {
  /** World position and normal. */
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

interface Stroke {
  b: BrushState;
  op: string;
  node: THREE.Object3D;
  inv: THREE.Matrix4;
  /** Radius in the target's local space. */
  lr: number;
  seed: number;
  /** Accepted stroke points (local) and their world hits. */
  pts: THREE.Vector3[];
  hits: Hit[];
  view?: TerrainView;
  h?: Heightmap;
  hOrig?: Heightmap;
  s?: Splatmap;
  sOrig?: Splatmap;
  target?: number;
  base?: InstanceList;
  list?: InstanceList;
  rows?: number[][];
  placements?: { position: Vec3; yaw: number; scale: number; normal: Vec3 }[];
  erase?: Set<string>;
}

const TERRAIN_KINDS = new Set(['sculpt', 'paint', 'trees', 'details']);

export class BrushController {
  private ring: THREE.LineSegments;
  private markers: THREE.Points;
  private stroke: Stroke | null = null;
  private pending: PointerEvent | null = null;
  private raf = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private commits = 0;
  private ray = new THREE.Raycaster();
  private targets: { rt: unknown; rev: number; list: THREE.Object3D[] } | null = null;
  /** Painted instancer data by data url (sync access during a stroke). */
  private lists = new Map<string, InstanceList>();
  private unsub: () => void;
  private el: HTMLElement;

  constructor(private vp: Viewport) {
    const ringMat = new THREE.LineBasicMaterial({ color: 0x5fb3ff, transparent: true, opacity: 0.95, depthTest: false });
    this.ring = new THREE.LineSegments(new THREE.BufferGeometry(), ringMat);
    this.ring.renderOrder = 1000;
    this.ring.frustumCulled = false;
    this.ring.visible = false;
    this.markers = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffb54a, size: 6, sizeAttenuation: false, depthTest: false }));
    this.markers.frustumCulled = false;
    this.markers.renderOrder = 1001;
    this.el = vp.canvas.parentElement!;
    // capture phase on the view element: runs before the canvas handlers (picking, marquee, gizmo, orbit)
    this.el.addEventListener('pointerdown', this.onDown, true);
    this.el.addEventListener('pointermove', this.onMove, true);
    this.el.addEventListener('pointerup', this.onUp, true);
    this.el.addEventListener('pointercancel', this.onUp, true);
    this.el.addEventListener('pointerleave', this.onLeave);
    window.addEventListener('keydown', this.onKey, true);
    this.unsub = subscribe(() => this.onState());
  }

  /** True while a stroke is drawn or committing: the viewport keeps the previewed runtime alive. */
  get busy() {
    return !!this.stroke || this.commits > 0;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.el.removeEventListener('pointerdown', this.onDown, true);
    this.el.removeEventListener('pointermove', this.onMove, true);
    this.el.removeEventListener('pointerup', this.onUp, true);
    this.el.removeEventListener('pointercancel', this.onUp, true);
    this.el.removeEventListener('pointerleave', this.onLeave);
    window.removeEventListener('keydown', this.onKey, true);
    this.unsub();
    this.ring.geometry.dispose();
    this.markers.geometry.dispose();
  }

  // ───────────── state ─────────────

  private brush(): BrushState | null {
    const s = getState();
    const b = s.brush;
    if (!b || !this.vp.rt) return null;
    if (!this.vp.rt.live.has(b.objectId)) return null;
    return b;
  }

  private lastSel = '';

  private onState() {
    const s = getState();
    // Unity: selecting something else leaves the terrain/instancer tool
    const sel = s.selection.join('|');
    if (s.brush && sel !== this.lastSel && !s.selection.includes(s.brush.objectId)) setState({ brush: null });
    this.lastSel = sel;
    if (!s.brush) this.ring.visible = false;
    else if (s.brush.kind === 'instances') void this.instancerList(s.brush.objectId);
  }

  private onKey = (e: KeyboardEvent) => {
    const b = getState().brush;
    if (!b) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === '[' || e.key === ']') {
      const radius = Math.min(500, Math.max(0.1, +(b.radius * (e.key === ']' ? 1.15 : 1 / 1.15)).toFixed(2)));
      setState({ brush: { ...b, radius } });
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'Escape' && !this.stroke) {
      setState({ brush: null });
      e.stopPropagation();
    }
  };

  // ───────────── pointer ─────────────

  private onDown = (e: PointerEvent) => {
    const b = this.brush();
    if (!b || e.button !== 0 || e.altKey || getState().tool === 'hand') return;
    // the brush owns LMB in the view (no picking / marquee / gizmo while it is active)
    e.stopPropagation();
    e.preventDefault();
    this.vp.canvas.focus?.({ preventScroll: true });
    const hit = this.hit(b, e);
    if (!hit) return;
    const st = this.begin(b, e.shiftKey);
    if (!st) return;
    this.stroke = st;
    this.el.setPointerCapture(e.pointerId);
    this.add(hit);
  };

  private onMove = (e: PointerEvent) => {
    if (!getState().brush) return;
    if (this.stroke) e.stopPropagation();
    this.pending = e;
    if (!this.raf) this.raf = requestAnimationFrame(this.flush);
  };

  /** Pointer moves are coalesced to one brush step per frame. */
  private flush = () => {
    this.raf = 0;
    const e = this.pending;
    this.pending = null;
    const b = this.brush();
    if (!e || !b) return;
    const hit = this.hit(b, e);
    this.updateRing(b, hit);
    if (hit && this.stroke) this.add(hit);
    this.vp.invalidate();
  };

  private onUp = (e: PointerEvent) => {
    const st = this.stroke;
    if (!st) return;
    e.stopPropagation();
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (this.pending) this.flush();
    this.stroke = null;
    this.markers.removeFromParent();
    this.commits++;
    this.queue = this.queue
      .then(() => this.commit(st))
      .catch((err) => {
        log(`Brush: ${(err as Error).message}`, 'error');
        this.revert(st);
      })
      .finally(() => {
        this.commits--;
        // the viewport held its rebuild while committing; catch up with the host now
        if (!this.busy) this.vp.sync();
      });
  };

  private onLeave = () => {
    if (this.stroke) return;
    this.ring.visible = false;
    this.vp.invalidate();
  };

  // ───────────── hit testing ─────────────

  private ndcRay(e: PointerEvent) {
    const r = this.vp.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.vp.editorCam);
    return this.ray.ray.clone();
  }

  private hit(b: BrushState, e: PointerEvent): Hit | null {
    const rt = this.vp.rt!;
    const ray = this.ndcRay(e);
    if (TERRAIN_KINDS.has(b.kind)) {
      const view = rt.terrains.get(b.objectId);
      const node = rt.live.get(b.objectId)?.node;
      return view && node ? terrainHit(view, node, ray) : null;
    }
    return this.meshHit(ray, b.kind === 'instances' ? b.objectId : null);
  }

  /** Visible, opaque scene meshes (terrain chunks included); cached per runtime and revision. */
  private surfaces(): THREE.Object3D[] {
    const rt = this.vp.rt!;
    const rev = getState().revision;
    if (this.targets && this.targets.rt === rt && this.targets.rev === rev) return this.targets.list;
    const list: THREE.Object3D[] = [];
    rt.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      // terrains are hit exactly against their heightmap instead (chunk LOD meshes come and go)
      if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || !o.userData.tkId || o.userData.proxy || o.userData.terrainChunk) return;
      const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.Material | undefined;
      if (!mat || (mat.transparent && mat.opacity < 0.99) || mat.side === THREE.BackSide) return;
      list.push(o);
    });
    this.targets = { rt, rev, list };
    return list;
  }

  /** Nearest hit on any visible opaque mesh or terrain (not the excluded object). */
  private meshHit(ray: THREE.Ray, exclude: string | null, far = Infinity): Hit | null {
    const rt = this.vp.rt!;
    this.ray.set(ray.origin, ray.direction);
    this.ray.far = far;
    // model LODs toggle visibility: test what is shown now
    const shown = this.surfaces().filter((o) => visibleInTree(o) && o.userData.tkId !== exclude);
    const hits = this.ray.intersectObjects(shown, false);
    this.ray.far = Infinity;
    let best: Hit | null = null;
    let bestD = far;
    const h = hits[0];
    if (h) {
      const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      if (n.dot(ray.direction) > 0) n.negate();
      best = { point: h.point.clone(), normal: n };
      bestD = h.distance;
    }
    for (const [id, view] of rt.terrains) {
      const node = rt.live.get(id)?.node;
      if (id === exclude || !node || !visibleInTree(view.object)) continue;
      const th = terrainHit(view, node, ray);
      const d = th ? th.point.distanceTo(ray.origin) : Infinity;
      if (th && d < bestD) {
        best = th;
        bestD = d;
      }
    }
    return best;
  }

  // ───────────── cursor ─────────────

  private updateRing(b: BrushState, hit: Hit | null) {
    const rt = this.vp.rt;
    if (!rt || !hit) {
      this.ring.visible = false;
      return;
    }
    if (!this.ring.parent) this.vp.overlay.add(this.ring);
    const pts: number[] = [];
    const N = 64;
    const circle = (fn: (a: number) => THREE.Vector3) => {
      for (let i = 0; i < N; i++) {
        const p = fn((i / N) * Math.PI * 2);
        const q = fn(((i + 1) / N) * Math.PI * 2);
        pts.push(p.x, p.y, p.z, q.x, q.y, q.z);
      }
    };
    const view = TERRAIN_KINDS.has(b.kind) ? rt.terrains.get(b.objectId) : undefined;
    const node = rt.live.get(b.objectId)?.node;
    if (view && node) {
      // conforms to the terrain surface (outer radius + hardness falloff ring)
      const inv = node.matrixWorld.clone().invert();
      const c = hit.point.clone().applyMatrix4(inv);
      const lr = b.radius / Math.max(1e-6, node.getWorldScale(new THREE.Vector3()).x);
      for (const k of [1, Math.max(0.05, b.hardness)]) {
        circle((a) => {
          const x = c.x + Math.cos(a) * lr * k;
          const z = c.z + Math.sin(a) * lr * k;
          return new THREE.Vector3(x, sampleHeight(view.heightmap, view.size, x, z) + 0.05, z).applyMatrix4(node.matrixWorld);
        });
      }
    } else {
      const n = hit.normal;
      const t = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(n).normalize() : new THREE.Vector3(1, 0, 0).cross(n).normalize();
      const u = n.clone().cross(t);
      const at = (o: THREE.Vector3, ax: THREE.Vector3, ay: THREE.Vector3, r: number) => (a: number) => o.clone().addScaledVector(ax, Math.cos(a) * r).addScaledVector(ay, Math.sin(a) * r);
      const base = hit.point.clone().addScaledVector(n, 0.03);
      if (b.kind === 'instances' && b.op === 'volume') {
        // the scatter sphere sits on the surface
        const c = hit.point.clone().addScaledVector(n, b.radius);
        circle(at(c, t, u, b.radius));
        circle(at(c, t, n, b.radius));
        circle(at(c, u, n, b.radius));
      } else {
        circle(at(base, t, u, b.radius));
        circle(at(base, t, u, b.radius * 0.06));
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.ring.geometry.dispose();
    this.ring.geometry = g;
    const erase = b.op === 'erase' || b.op === 'lower';
    (this.ring.material as THREE.LineBasicMaterial).color.set(erase ? 0xff7a5c : 0x5fb3ff);
    this.ring.visible = true;
  }

  // ───────────── strokes ─────────────

  private begin(b: BrushState, invert: boolean): Stroke | null {
    const rt = this.vp.rt!;
    const node = rt.live.get(b.objectId)!.node;
    node.updateWorldMatrix(true, false);
    const inv = node.matrixWorld.clone().invert();
    const lr = b.radius / Math.max(1e-6, Math.abs(node.getWorldScale(new THREE.Vector3()).x));
    let op = b.op;
    if (invert) op = op === 'raise' ? 'lower' : op === 'lower' ? 'raise' : ['paint', 'volume'].includes(op) ? 'erase' : op;
    const st: Stroke = { b, op, node, inv, lr, seed: 1 + Math.floor(Math.random() * 99999), pts: [], hits: [] };
    const props = rt.live.get(b.objectId)!.props;
    if (TERRAIN_KINDS.has(b.kind)) {
      const view = rt.terrains.get(b.objectId);
      if (!view) return null;
      st.view = view;
      if (b.kind === 'sculpt') {
        st.hOrig = view.heightmap;
        st.h = { res: view.heightmap.res, data: new Float32Array(view.heightmap.data) };
        if (op === 'set') st.target = new THREE.Vector3(0, b.target, 0).applyMatrix4(inv).y;
      } else if (b.kind === 'paint') {
        if (!view.splatmap) {
          log('Add a texture layer to the terrain first (Paint tab → Add Layer)', 'warn');
          return null;
        }
        st.sOrig = view.splatmap;
        st.s = { ...view.splatmap, data: new Uint8Array(view.splatmap.data) };
      } else {
        const set = b.kind as 'trees' | 'details';
        const n = view.prototypeCount(set);
        if (op !== 'erase' && !(b.prototype >= 0 && b.prototype < n)) {
          log(`Add a ${set === 'trees' ? 'tree' : 'detail'} prototype first`, 'warn');
          return null;
        }
        st.base = view.instanceList(set) ?? emptyInstances();
        st.list = st.base;
      }
    } else if (b.kind === 'instances') {
      if (props.get('instancer')?.mode !== 'painted') {
        log('This instancer is in volume mode: switch Mode to "painted" to use the brushes', 'warn');
        return null;
      }
      const nProto = ((props.get('instancer')?.prototypes as unknown[]) ?? []).length;
      if (op !== 'erase' && !(b.prototype >= 0 && b.prototype < nProto)) {
        log('Add a prototype to the instancer first', 'warn');
        return null;
      }
      const base = this.instancerListSync(b.objectId);
      if (!base) {
        log('Instance data is still loading, try again', 'warn');
        return null;
      }
      st.base = base;
      st.list = base;
      st.rows = [];
    } else if (b.kind === 'objects') {
      if (op !== 'erase' && !b.source) {
        log('Pick a model or prefab to place first', 'warn');
        return null;
      }
      st.placements = [];
      st.erase = new Set();
      this.vp.overlay.add(this.markers);
    }
    return st;
  }

  /** Adds a stroke point (spaced) and updates the preview. */
  private add(hit: Hit) {
    const st = this.stroke!;
    const b = st.b;
    // rounded like the committed points, so preview and host compute on identical numbers
    const p = hit.point.clone().applyMatrix4(st.inv);
    p.set(round(p.x), round(p.y), round(p.z));
    const last = st.pts[st.pts.length - 1];
    const placing = !['sculpt', 'paint'].includes(b.kind);
    const minStep = st.lr * (placing ? 0.5 : DAB);
    if (last && Math.hypot(p.x - last.x, p.z - last.z, b.kind === 'instances' ? p.y - last.y : 0) < minStep) return;
    st.pts.push(p);
    st.hits.push(hit);
    const dabs: Dab[] = !last ? [{ x: p.x, z: p.z }] : densify([{ x: last.x, z: last.z }, { x: p.x, z: p.z }], DAB * st.lr).slice(1);
    const view = st.view;
    switch (b.kind) {
      case 'sculpt': {
        if (st.op === 'flatten' && st.target === undefined) st.target = sampleHeight(st.hOrig!, view!.size, p.x, p.z);
        const rect = sculpt(st.h!, view!.size, dabs, { op: st.op as never, radius: st.lr, strength: b.strength, hardness: b.hardness, target: st.target ?? 0, noiseScale: b.noiseScale, seed: st.seed });
        if (rect) view!.setHeightmap(st.h!, rect, false);
        break;
      }
      case 'paint':
        paintSplat(st.s!, view!.size, dabs, b.layer, { radius: st.lr, strength: b.strength, hardness: b.hardness });
        view!.setSplatmap(st.s!);
        break;
      case 'trees':
      case 'details': {
        // recomputed over the whole stroke: the host scatters the same points with the same seed
        const set = b.kind;
        if (st.op === 'erase') st.list = eraseInstances(st.base!, st.pts.map((q) => ({ x: q.x, y: 0, z: q.z, radius: st.lr })), null, true);
        else st.list = appendInstances(st.base!, scatterOnSurface(st.base!, st.pts.map((q) => ({ x: q.x, z: q.z })), this.placeOptions(st), this.terrainSurface(view!, b.maxSlope)));
        view!.previewInstances(set, st.list);
        break;
      }
      case 'instances':
        this.paintInstances(st, p, hit);
        break;
      case 'objects':
        this.placeObjects(st, hit);
        break;
    }
    this.vp.invalidate();
  }

  private placeOptions(st: Stroke) {
    const b = st.b;
    return { density: b.density, radius: st.lr, spacing: b.spacing, scaleMin: b.scaleMin, scaleMax: b.scaleMax, randomYaw: true, alignToNormal: 0, prototype: Math.round(b.prototype), seed: st.seed };
  }

  /** Same acceptance rule as the host's terrainPlace. */
  private terrainSurface(view: TerrainView, maxSlopeDeg: number) {
    const [sx, sz] = view.size;
    const h = view.heightmap;
    const minY = Math.cos((maxSlopeDeg * Math.PI) / 180);
    return (x: number, z: number) => {
      if (Math.abs(x) > sx / 2 || Math.abs(z) > sz / 2) return null;
      const n = sampleNormal(h, view.size, x, z);
      return n[1] < minY ? null : { y: 0, normal: n };
    };
  }

  /** Drops a local (x, z) straight down (local −Y) onto any scene mesh, from above the dab. */
  private meshSurface(st: Stroke, fromY: number, maxSlopeDeg: number, exclude: string | null) {
    const m = st.node.matrixWorld;
    const minY = Math.cos((maxSlopeDeg * Math.PI) / 180);
    const down = new THREE.Vector3(0, -1, 0).transformDirection(m);
    const scale = Math.abs(st.node.getWorldScale(new THREE.Vector3()).x);
    return (x: number, z: number) => {
      const o = new THREE.Vector3(x, fromY + st.lr, z).applyMatrix4(m);
      const h = this.meshHit(new THREE.Ray(o, down), exclude, st.lr * 2.5 * scale);
      if (!h) return null;
      const n = h.normal.clone().transformDirection(st.inv);
      if (n.y < minY) return null;
      const lp = h.point.applyMatrix4(st.inv);
      return { y: lp.y, normal: [n.x, n.y, n.z] as [number, number, number] };
    };
  }

  private paintInstances(st: Stroke, p: THREE.Vector3, hit: Hit) {
    const b = st.b;
    const rt = this.vp.rt!;
    const k = st.pts.length;
    if (st.op === 'erase') {
      st.list = eraseInstances(st.base!, st.pts.map((q) => ({ x: q.x, y: q.y, z: q.z, radius: st.lr })), null, false);
    } else {
      const o = { ...this.placeOptions(st), alignToNormal: b.alignToNormal, seed: st.seed + k * 7919 };
      let rows: number[][];
      if (st.op === 'volume') {
        const c = hit.point.clone().addScaledVector(hit.normal, b.radius).applyMatrix4(st.inv);
        rows = scatterInVolume([{ x: c.x, y: c.y, z: c.z }], { ...o, density: b.density * 10 });
      } else {
        rows = scatterOnSurface(st.list!, [{ x: p.x, z: p.z }], o, this.meshSurface(st, p.y, b.maxSlope, b.objectId));
      }
      st.rows!.push(...rows);
      st.list = appendInstances(st.base!, st.rows!);
    }
    const set = rt.instanceSets.get(b.objectId);
    const nProto = ((rt.live.get(b.objectId)?.props.get('instancer')?.prototypes as unknown[]) ?? []).length;
    if (set) {
      const { mats, proto } = matricesFromRows(st.list!.data, st.list!.count, INSTANCE_STRIDE, nProto);
      set.setInstances(mats, proto, new Float32Array(proto.length * 3).fill(1));
    }
  }

  private placeObjects(st: Stroke, hit: Hit) {
    const b = st.b;
    const rt = this.vp.rt!;
    if (st.op === 'erase') {
      const src = b.source;
      for (const l of rt.live.values()) {
        if (st.erase!.has(l.def.id) || l.def.parentId) continue;
        const same = !src || (src.type === 'prefab' ? l.def.prefabId === src.prefabId : l.props.get('model')?.assetId === src.assetId);
        if (!same || !(l.def.prefabId || l.props.has('model'))) continue;
        if (l.node.getWorldPosition(new THREE.Vector3()).distanceTo(hit.point) <= b.radius) st.erase!.add(l.def.id);
      }
      this.updateMarkers([...st.erase!].map((id) => rt.live.get(id)!.node.getWorldPosition(new THREE.Vector3())));
      return;
    }
    // world-space scatter in the brush disc, dropped onto whatever is below
    const rand = mulberry(st.seed + st.pts.length * 7919);
    const n = Math.max(1, Math.round((b.density * Math.PI * b.radius * b.radius) / 100));
    const minY = Math.cos((b.maxSlope * Math.PI) / 180);
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * b.radius;
      const x = hit.point.x + Math.cos(a) * r;
      const z = hit.point.z + Math.sin(a) * r;
      const yaw = rand() * 360;
      const s = b.scaleMin + rand() * (b.scaleMax - b.scaleMin);
      if (st.placements!.some((q) => (q.position[0] - x) ** 2 + (q.position[2] - z) ** 2 < b.spacing * b.spacing)) continue;
      const h = this.meshHit(new THREE.Ray(new THREE.Vector3(x, hit.point.y + b.radius * 2, z), new THREE.Vector3(0, -1, 0)), null, b.radius * 5);
      if (!h || h.normal.y < minY) continue;
      st.placements!.push({ position: [h.point.x, h.point.y, h.point.z].map(round) as Vec3, yaw: round(yaw), scale: round(s), normal: h.normal.toArray() as Vec3 });
    }
    this.updateMarkers(st.placements!.map((q) => new THREE.Vector3(...q.position)));
  }

  private updateMarkers(pts: THREE.Vector3[]) {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    this.markers.geometry.dispose();
    this.markers.geometry = g;
  }

  // ───────────── commit ─────────────

  private async commit(st: Stroke) {
    const b = st.b;
    const pts = st.pts.map((p) => [round(p.x), round(p.y), round(p.z)] as Vec3);
    if (!pts.length) return;
    // the host works on the same rounded points the preview should have used; tiny differences only
    const common = { objectId: b.objectId, points: pts, space: 'local', radius: st.lr };
    switch (b.kind) {
      case 'sculpt':
        await this.prime(b.objectId, 'height', encodeHeightmap(st.h!));
        await api('/api/data/terrainSculpt', { ...common, op: st.op, strength: b.strength, hardness: b.hardness, target: st.target, noiseScale: b.noiseScale, seed: st.seed, spacing: DAB });
        break;
      case 'paint':
        await this.prime(b.objectId, 'splat', encodeSplatmap(st.s!));
        await api('/api/data/terrainPaint', { ...common, layer: b.layer, strength: b.strength, hardness: b.hardness, spacing: DAB });
        break;
      case 'trees':
      case 'details':
        await this.prime(b.objectId, b.kind, encodeInstances(st.list!));
        await api('/api/data/terrainPlace', {
          ...common, set: b.kind, prototype: st.op === 'erase' ? -1 : Math.round(b.prototype), erase: st.op === 'erase',
          density: b.density, spacing: b.spacing, scaleMin: b.scaleMin, scaleMax: b.scaleMax, randomYaw: true, seed: st.seed, maxSlope: b.maxSlope,
        });
        break;
      case 'instances':
        await this.prime(b.objectId, 'instances', encodeInstances(st.list!));
        if (st.op === 'erase') await api('/api/data/instancesErase', { ...common, ignoreHeight: false });
        else if (st.rows!.length) await api('/api/data/instancesAdd', { objectId: b.objectId, rows: st.rows });
        break;
      case 'objects': {
        if (st.op === 'erase') {
          if (st.erase!.size) await batch([...st.erase!].map((id) => ({ method: 'deleteObject', args: { objectId: id } })), `erase ${st.erase!.size} object(s)`);
          break;
        }
        const src = b.source!;
        const project = getState().project!;
        const name = src.type === 'prefab' ? project.prefabs.find((p) => p.id === src.prefabId)?.name ?? 'Prefab' : project.assets.find((a) => a.id === src.assetId)?.name ?? 'Model';
        const ops = st.placements!.map((q) => {
          const transform = { position: q.position, rotation: [0, q.yaw, 0] as Vec3, scale: [q.scale, q.scale, q.scale] as Vec3 };
          return src.type === 'prefab'
            ? { method: 'instantiatePrefab', args: { prefabId: src.prefabId, transform } }
            : { method: 'createObject', args: { name, transform, components: [{ type: 'model', props: { assetId: src.assetId } }] } };
        });
        if (ops.length) await batch(ops, `place ${ops.length} object(s)`);
        break;
      }
    }
  }

  /** Undoes the preview after a failed commit. */
  private revert(st: Stroke) {
    const rt = this.vp.rt;
    if (!rt) return;
    const b = st.b;
    if (st.view && st.hOrig) st.view.setHeightmap(st.hOrig, null);
    if (st.view && st.sOrig) st.view.setSplatmap(st.sOrig);
    if (st.view && st.base && (b.kind === 'trees' || b.kind === 'details')) st.view.previewInstances(b.kind, st.base);
    if (b.kind === 'instances' && st.base) {
      const nProto = ((rt.live.get(b.objectId)?.props.get('instancer')?.prototypes as unknown[]) ?? []).length;
      const { mats, proto } = matricesFromRows(st.base.data, st.base.count, INSTANCE_STRIDE, nProto);
      rt.instanceSets.get(b.objectId)?.setInstances(mats, proto, new Float32Array(proto.length * 3).fill(1));
    }
    this.vp.invalidate();
  }

  /**
   * Seeds the binary cache under the file name the host will write (owner-kind-sha1.ext, see
   * host/data.ts), so the rebuilt scene picks up the stroke instantly.
   */
  private async prime(ownerId: string, kind: 'height' | 'splat' | 'trees' | 'details' | 'instances', bytes: Uint8Array) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return;
    const buf = bytes.slice().buffer as ArrayBuffer;
    const sha = [...new Uint8Array(await subtle.digest('SHA-1', buf))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const ext = kind === 'height' ? 'tkh' : kind === 'splat' ? 'tks' : 'tki';
    const file = `.data/${ownerId.replace(/[^\w-]+/g, '_')}-${kind}-${sha.slice(0, 12)}.${ext}`;
    primeBinary(`/project-assets/${file}`, buf);
    if (kind === 'instances') this.lists.set(`/project-assets/${file}`, decodeInstances(buf));
  }

  // ───────────── instancer data ─────────────

  private instancerUrl(objectId: string): string | null {
    const s = getState();
    const id = this.vp.rt?.live.get(objectId)?.props.get('instancer')?.data as string | null | undefined;
    const a = id ? s.project?.assets.find((x) => x.id === id) : undefined;
    return a ? `/project-assets/${a.file}` : null;
  }

  private async instancerList(objectId: string) {
    const url = this.instancerUrl(objectId);
    if (!url || this.lists.has(url)) return;
    try {
      this.lists.set(url, decodeInstances(await loadBinary(url)));
    } catch {
      /* the next stroke retries */
    }
  }

  private instancerListSync(objectId: string): InstanceList | null {
    const url = this.instancerUrl(objectId);
    if (!url) return emptyInstances();
    const l = this.lists.get(url);
    if (!l) void this.instancerList(objectId);
    return l ?? null;
  }
}

// ───────────── helpers ─────────────

const round = (v: number) => Math.round(v * 1e4) / 1e4;

function visibleInTree(o: THREE.Object3D | null): boolean {
  for (let n = o; n; n = n.parent) if (!n.visible) return false;
  return true;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hmRange = new WeakMap<Heightmap, [number, number]>();

/** Exact ray / heightmap intersection (march at half-cell steps, then bisect), in world space. */
export function terrainHit(view: TerrainView, node: THREE.Object3D, worldRay: THREE.Ray): Hit | null {
  node.updateWorldMatrix(true, false);
  const inv = node.matrixWorld.clone().invert();
  const r = worldRay.clone().applyMatrix4(inv);
  r.direction.normalize();
  const h = view.heightmap;
  let range = hmRange.get(h);
  if (!range) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of h.data) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    range = [lo, hi];
    hmRange.set(h, range);
  }
  const [sx, sz] = view.size;
  const box = new THREE.Box3(new THREE.Vector3(-sx / 2, range[0] - 1, -sz / 2), new THREE.Vector3(sx / 2, range[1] + 1, sz / 2));
  const enter = new THREE.Vector3();
  const inside = box.containsPoint(r.origin);
  if (!inside && !r.intersectBox(box, enter)) return null;
  const t0 = inside ? 0 : r.origin.distanceTo(enter);
  const step = (Math.max(sx, sz) / (h.res - 1)) * 0.5;
  const maxT = t0 + box.getSize(new THREE.Vector3()).length() + step;
  const p = new THREE.Vector3();
  const above = (t: number) => {
    r.at(t, p);
    return p.y - sampleHeight(h, view.size, p.x, p.z);
  };
  let prevT = t0;
  let prev = above(t0);
  if (prev < 0 && inside) return null; // camera under the terrain
  for (let t = t0 + step; t <= maxT; t += step) {
    r.at(t, p);
    if (Math.abs(p.x) > sx / 2 + step || Math.abs(p.z) > sz / 2 + step) break;
    const d = above(t);
    if (d <= 0 && prev > 0) {
      let a = prevT;
      let b = t;
      for (let k = 0; k < 16; k++) {
        const m = (a + b) / 2;
        if (above(m) > 0) a = m;
        else b = m;
      }
      r.at(b, p);
      if (Math.abs(p.x) > sx / 2 || Math.abs(p.z) > sz / 2) return null;
      p.y = sampleHeight(h, view.size, p.x, p.z);
      const n = sampleNormal(h, view.size, p.x, p.z);
      return { point: p.clone().applyMatrix4(node.matrixWorld), normal: new THREE.Vector3(...n).transformDirection(node.matrixWorld) };
    }
    prevT = t;
    prev = d;
  }
  return null;
}
