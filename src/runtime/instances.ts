/**
 * GPU instancing with per-instance culling and LODs, shared by forests, the instancer component
 * (models, prefabs, plants painted with brushes or scattered in volumes) and terrain trees/details.
 *
 * A Prototype is what one instance looks like: one or more parts (geometry + material + offset),
 * each with LOD geometries. An InstanceSet draws N instances of several prototypes:
 *  - one InstancedMesh per (prototype, part, LOD level), filled each time the view changes enough
 *    with only the instances that are in the frustum, not fogged out, not too small, at that LOD,
 *    sorted front to back (early depth rejection);
 *  - one static, never-culled shadow proxy per (prototype, part) at the lowest LOD, rendered only
 *    into the (cached) shadow maps.
 * Culling re-runs only when the camera moved/turned past a small threshold (handheld shake doesn't
 * cost anything) and is a tight loop over typed arrays.
 */
import * as THREE from 'three';

/** Objects on this layer only render into shadow maps (static shadow proxies). */
export const SHADOW_ONLY_LAYER = 1;

export interface ProtoPart {
  /** LOD0 … LODn geometries (at least one). */
  levels: THREE.BufferGeometry[];
  material: THREE.Material | THREE.Material[];
  /** Part transform relative to the instance origin. */
  matrix: THREE.Matrix4;
  castShadow: boolean;
}

export interface Prototype {
  parts: ProtoPart[];
  /** Bounding sphere of the whole prototype in instance space. */
  center: THREE.Vector3;
  radius: number;
  /**
   * LOD switch points as fractions of the view height covered by the bounding-sphere diameter:
   * level i is drawn while size >= thresholds[i] (length = max levels - 1).
   */
  thresholds: number[];
  /** Per-instance colour multipliers are used (plants). */
  tinted?: boolean;
}

export interface CullContext {
  /** False when a world-space point is completely hidden by fog from the camera. */
  seenThroughFog: ((p: THREE.Vector3) => boolean) | null;
  /** Changes whenever the fog test would answer differently (part of the culling cache key). */
  fogKey: number;
}

export interface InstanceSetOptions {
  castShadow: boolean;
  receiveShadow: boolean;
  lodBias: number;
  /** Skip instances smaller than this fraction of the view height. */
  cullSize: number;
  /** Skip instances beyond this distance (0 = no limit). */
  maxDistance?: number;
}

/** Default LOD thresholds (Unity LODGroup-like: 35%, 12%, 5% of the screen height). */
export const DEFAULT_THRESHOLDS = [0.35, 0.12, 0.05, 0.02];

/** Builds a prototype from a loaded model (glTF scene clone or any Object3D). */
export function prototypeFromObject(root: THREE.Object3D, castShadow: boolean, override?: THREE.Material | null): Prototype {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  type Slot = { levels: Map<number, THREE.BufferGeometry>; material: THREE.Material | THREE.Material[]; matrix: THREE.Matrix4 };
  const slots = new Map<string, Slot>();
  const box = new THREE.Box3();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const { level, key } = lodSlot(m, root);
    let s = slots.get(key);
    if (!s) slots.set(key, (s = { levels: new Map(), material: override ?? m.material, matrix: inv.clone().multiply(m.matrixWorld) }));
    const geo = (m as THREE.SkinnedMesh).isSkinnedMesh ? bakeSkinnedPose(m as THREE.SkinnedMesh) : m.geometry;
    s.levels.set(level, geo);
    if (level === 0) {
      s.matrix = inv.clone().multiply(m.matrixWorld);
      if (!override) s.material = m.material;
      // bounds of what is drawn (a quantised skinned mesh's raw positions are in a unit box)
      if (!geo.boundingBox) geo.computeBoundingBox();
      box.union(geo.boundingBox!.clone().applyMatrix4(s.matrix));
    }
  });
  const parts: ProtoPart[] = [];
  let maxLevels = 1;
  for (const s of slots.values()) {
    const keys = [...s.levels.keys()].sort((a, b) => a - b);
    const levels = keys.map((k) => s.levels.get(k)!);
    maxLevels = Math.max(maxLevels, levels.length);
    parts.push({ levels, material: s.material, matrix: s.matrix, castShadow });
  }
  const sphere = box.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 1) : box.getBoundingSphere(new THREE.Sphere());
  return { parts, center: sphere.center, radius: Math.max(1e-3, sphere.radius), thresholds: DEFAULT_THRESHOLDS.slice(0, maxLevels - 1) };
}

const bakedPoses = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/**
 * GPU instances are not skinned: bake a skinned mesh's current pose (rest pose, or the first
 * animation frame if one was applied) into a static geometry in the mesh's own space.
 */
function bakeSkinnedPose(m: THREE.SkinnedMesh): THREE.BufferGeometry {
  const cached = bakedPoses.get(m.geometry);
  if (cached) return cached;
  m.skeleton.update();
  const g = m.geometry.clone();
  g.deleteAttribute('skinIndex');
  g.deleteAttribute('skinWeight');
  g.morphAttributes = {};
  // fresh float attributes: the source may be quantised (normalised int16), which can't hold the posed values
  const src = m.geometry.attributes.position as THREE.BufferAttribute;
  const pos = new THREE.BufferAttribute(new Float32Array(src.count * 3), 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < src.count; i++) {
    m.applyBoneTransform(i, v.fromBufferAttribute(src, i));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.setAttribute('position', pos);
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  bakedPoses.set(m.geometry, g);
  return g;
}

/**
 * Which LOD slot a mesh belongs to: our import pipeline tags LOD nodes with extras.tkLod (LOD n
 * children under the LOD0 node); artist files may use Unity-style "<name>_LOD<n>" sibling names.
 */
export function lodSlot(m: THREE.Object3D, root: THREE.Object3D): { level: number; key: string } {
  void root;
  const ud = m.userData ?? {};
  // our import pipeline: one primitive per mesh node, tagged {tkLodKey, tkLod}
  if (typeof ud.tkLodKey === 'string') return { level: (ud.tkLod as number) ?? 0, key: ud.tkLodKey };
  // artist files: Unity-style "<name>_LOD<n>" siblings
  const named = /^(.*?)_?LOD(\d+)$/i.exec(m.name);
  if (named) return { level: +named[2], key: `${m.parent?.uuid}/${named[1]}` };
  return { level: 0, key: m.uuid };
}

/** Picks the LOD level for an on-screen size; -1 = culled. */
export function lodFor(size: number, thresholds: number[], bias: number, cullSize: number): number {
  if (size * bias < cullSize) return -1;
  for (let i = 0; i < thresholds.length; i++) if (size * bias >= thresholds[i]) return i;
  return thresholds.length;
}

export class InstanceSet {
  readonly object = new THREE.Group();
  private meshes: THREE.InstancedMesh[][][] = []; // [proto][part][level]
  private proxies: THREE.InstancedMesh[] = [];
  private count = 0;
  private proto: Uint16Array<ArrayBufferLike> = new Uint16Array(0);
  /** Per instance per part matrices (instance × part offset), [proto][part] → Float32Array of all instances' matrices. */
  private partMats: Float32Array[][] = [];
  private colors: Float32Array | null = null;
  private spheres = new Float32Array(0);
  private byProto: Uint32Array[] = [];
  private lastKey = NaN;
  private lastPos = new THREE.Vector3(Infinity, 0, 0);
  private lastFwd = new THREE.Vector3();
  private planes = new Float32Array(24);
  private tmpFrustum = new THREE.Frustum();
  private inv = new THREE.Matrix4();
  private camLocal = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private top = new THREE.Vector3();
  /** Instances drawn by the last cull (diagnostics). */
  drawn = 0;
  get instanceCount() {
    return this.count;
  }
  /** When > 0, LOD1 starts at this distance (metres) instead of by on-screen size. */
  lodDistance = 0;

  constructor(private protos: Prototype[], private opts: InstanceSetOptions) {}

  /**
   * Sets the instances: `matrices` is 16 floats per instance (instance space = the set's object),
   * `proto` the prototype index per instance, `colors` optional RGB multipliers per instance.
   */
  setInstances(matrices: Float32Array, proto: Uint16Array, colors?: Float32Array | null) {
    this.disposeMeshes();
    const n = proto.length;
    this.count = n;
    this.proto = proto;
    this.colors = colors ?? null;
    this.spheres = new Float32Array(n * 4);
    const m = new THREE.Matrix4();
    const pm = new THREE.Matrix4();
    const c = new THREE.Vector3();
    const groups: number[][] = this.protos.map(() => []);
    for (let i = 0; i < n; i++) {
      const p = this.protos[proto[i]];
      if (!p) continue;
      groups[proto[i]].push(i);
      m.fromArray(matrices, i * 16);
      c.copy(p.center).applyMatrix4(m);
      this.spheres[i * 4] = c.x;
      this.spheres[i * 4 + 1] = c.y;
      this.spheres[i * 4 + 2] = c.z;
      this.spheres[i * 4 + 3] = p.radius * m.getMaxScaleOnAxis();
    }
    this.byProto = groups.map((g) => Uint32Array.from(g));
    this.partMats = this.protos.map((p, pi) =>
      p.parts.map((part) => {
        const ids = this.byProto[pi];
        const out = new Float32Array(ids.length * 16);
        for (let k = 0; k < ids.length; k++) {
          m.fromArray(matrices, ids[k] * 16);
          pm.multiplyMatrices(m, part.matrix).toArray(out, k * 16);
        }
        return out;
      }),
    );
    // draw meshes (filled by cull) and static shadow proxies
    this.meshes = this.protos.map((p, pi) => {
      const ids = this.byProto[pi];
      return p.parts.map((part, qi) => {
        const levels = part.levels.map((g) => {
          const im = new THREE.InstancedMesh(g, part.material, Math.max(1, ids.length));
          im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          if (p.tinted && this.colors) {
            im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, ids.length) * 3), 3);
            im.instanceColor.setUsage(THREE.DynamicDrawUsage);
          }
          im.count = 0;
          im.visible = false;
          im.frustumCulled = false; // culled per instance
          im.castShadow = false;
          im.receiveShadow = this.opts.receiveShadow;
          this.object.add(im);
          return im;
        });
        // until the first cull (or when it never runs): everything at LOD0
        this.writeLevel(pi, qi, levels[0], ids.length ? Uint32Array.from(ids.keys()) : new Uint32Array(0), ids.length);
        if (this.opts.castShadow && part.castShadow && ids.length) {
          const proxy = new THREE.InstancedMesh(part.levels[part.levels.length - 1], part.material, ids.length);
          (proxy.instanceMatrix.array as Float32Array).set(this.partMats[pi][qi]);
          proxy.instanceMatrix.needsUpdate = true;
          proxy.computeBoundingSphere();
          proxy.castShadow = true;
          proxy.layers.set(SHADOW_ONLY_LAYER);
          proxy.userData.shadowProxy = true;
          this.proxies.push(proxy);
          this.object.add(proxy);
        }
        return levels;
      });
    });
    this.lastKey = NaN;
  }

  /** Writes instances `local` (indices into byProto[pi]) into one level mesh. */
  private writeLevel(pi: number, qi: number, im: THREE.InstancedMesh, local: Uint32Array, n: number) {
    const src = this.partMats[pi][qi];
    const ma = im.instanceMatrix.array as Float32Array;
    const ids = this.byProto[pi];
    const ca = im.instanceColor ? (im.instanceColor.array as Float32Array) : null;
    const cols = this.colors;
    for (let k = 0; k < n; k++) {
      const l = local[k];
      ma.set(src.subarray(l * 16, l * 16 + 16), k * 16);
      if (ca && cols) {
        const g = ids[l];
        ca[k * 3] = cols[g * 3];
        ca[k * 3 + 1] = cols[g * 3 + 1];
        ca[k * 3 + 2] = cols[g * 3 + 2];
      }
    }
    im.count = n;
    im.visible = n > 0;
    im.instanceMatrix.clearUpdateRanges();
    im.instanceMatrix.addUpdateRange(0, Math.max(1, n) * 16);
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) {
      im.instanceColor.clearUpdateRanges();
      im.instanceColor.addUpdateRange(0, Math.max(1, n) * 3);
      im.instanceColor.needsUpdate = true;
    }
  }

  /** Per-frame visibility: frustum, fog, size culling and LOD selection (with hysteresis). */
  cull(camera: THREE.Camera, frustum: THREE.Frustum, ctx: CullContext) {
    if (!this.object.visible || !this.count) return;
    const g = this.object;
    g.updateWorldMatrix(true, false);
    const pm = camera.projectionMatrix.elements;
    const gm = g.matrixWorld.elements;
    let key = ctx.seenThroughFog ? 0.5 + ctx.fogKey : 0;
    for (let i = 0; i < 16; i++) key += pm[i] * (i + 7.3) + gm[i] * (i + 3.7);
    const cam = this.camLocal.setFromMatrixPosition(camera.matrixWorld);
    this.fwd.set(0, 0, -1).transformDirection(camera.matrixWorld);
    if (key === this.lastKey && cam.distanceToSquared(this.lastPos) < 0.15 * 0.15 && this.fwd.dot(this.lastFwd) > 0.99994517) return;
    this.lastKey = key;
    this.lastPos.copy(cam);
    this.lastFwd.copy(this.fwd);
    this.inv.copy(g.matrixWorld).invert();
    cam.applyMatrix4(this.inv);
    const f = this.tmpFrustum.copy(frustum);
    const P = this.planes;
    for (let j = 0; j < 6; j++) {
      const pl = f.planes[j].applyMatrix4(this.inv);
      P[j * 4] = pl.normal.x;
      P[j * 4 + 1] = pl.normal.y;
      P[j * 4 + 2] = pl.normal.z;
      P[j * 4 + 3] = pl.constant;
    }
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const viewH = persp ? 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2) : 1;
    const scale = g.matrixWorld.getMaxScaleOnAxis();
    const cx = cam.x, cy = cam.y, cz = cam.z;
    const S = this.spheres;
    const maxD = (this.opts.maxDistance ?? 0) / Math.max(1e-6, scale);
    const bias = this.opts.lodBias;
    this.drawn = 0;
    for (let pi = 0; pi < this.protos.length; pi++) {
      const p = this.protos[pi];
      const ids = this.byProto[pi];
      const L = Math.max(...p.parts.map((q) => q.levels.length));
      const buckets: number[][] = Array.from({ length: L }, () => []);
      const dist = new Float32Array(ids.length);
      outer: for (let k = 0; k < ids.length; k++) {
        const i = ids[k];
        const x = S[i * 4], y = S[i * 4 + 1], z = S[i * 4 + 2], r = S[i * 4 + 3];
        const dx = x - cx, dy = y - cy, dz = z - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (maxD > 0 && d - r > maxD) continue;
        // frustum test with a margin covering the hysteresis (≈1.2° and 0.25 m)
        const rad = -(r + 0.25 + d * 0.021);
        for (let j = 0; j < 24; j += 4) if (P[j] * x + P[j + 1] * y + P[j + 2] * z + P[j + 3] < rad) continue outer;
        const size = persp ? (2 * r) / Math.max(1e-3, d * viewH) : 1;
        let lv = lodFor(size, p.thresholds, bias, this.opts.cullSize);
        if (lv < 0) continue;
        if (this.lodDistance > 0) lv = d * scale > this.lodDistance ? Math.min(1, L - 1) : 0;
        if (ctx.seenThroughFog) {
          this.top.set(x, y + r * 0.8, z).applyMatrix4(g.matrixWorld);
          if (!ctx.seenThroughFog(this.top)) continue;
        }
        dist[k] = d;
        buckets[Math.min(lv, L - 1)].push(k);
      }
      for (const b of buckets) {
        // front to back: early depth rejection for overlapping foliage
        b.sort((a, c) => dist[a] - dist[c]);
        this.drawn += b.length;
      }
      p.parts.forEach((part, qi) => {
        // a part with fewer LODs than the prototype keeps showing its last level further out
        const Lp = part.levels.length;
        for (let t = 0; t < Lp; t++) {
          let sel = buckets[t] ?? [];
          if (t === Lp - 1) for (let e = t + 1; e < L; e++) sel = sel.concat(buckets[e]);
          this.writeLevel(pi, qi, this.meshes[pi][qi][t], Uint32Array.from(sel), sel.length);
        }
      });
    }
  }

  private disposeMeshes() {
    for (const p of this.meshes) for (const q of p) for (const m of q) {
      m.removeFromParent();
      m.dispose();
    }
    for (const m of this.proxies) {
      m.removeFromParent();
      m.dispose();
    }
    this.meshes = [];
    this.proxies = [];
  }

  dispose() {
    this.disposeMeshes();
  }
}

/** Packs instance rows (prototype, position, quaternion, scale) into matrices + prototype indices. */
export function matricesFromRows(data: Float32Array, count: number, stride: number, protoCount: number, yAt?: (x: number, z: number) => number) {
  const mats = new Float32Array(count * 16);
  const proto = new Uint16Array(count);
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const pi = Math.round(data[o]);
    if (pi < 0 || pi >= protoCount) continue;
    p.set(data[o + 1], data[o + 2], data[o + 3]);
    if (yAt) p.y += yAt(p.x, p.z);
    q.set(data[o + 4], data[o + 5], data[o + 6], data[o + 7]).normalize();
    s.set(data[o + 8], data[o + 9], data[o + 10]);
    m.compose(p, q, s).toArray(mats, n * 16);
    proto[n++] = pi;
  }
  return { mats: mats.subarray(0, n * 16), proto: proto.subarray(0, n) };
}
