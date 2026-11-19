/**
 * Terrain and instance data: binary formats, brush operations and sampling.
 *
 * Pure functions on typed arrays, shared by the host (MCP tools and the authoritative edit that
 * writes the data asset) and the editor (live preview while a brush stroke is in progress). Every
 * operation is deterministic for the same inputs (random brushes take an explicit seed), so the
 * preview and the committed result are identical.
 *
 * Terrain-local coordinates: the terrain is centred on its object, x ∈ [-sx/2, sx/2],
 * z ∈ [-sz/2, sz/2]; heightmap texel (i, j) sits at x = -sx/2 + i/(res-1)·sx, z likewise.
 */
import { fbm2 } from './noise';

// ───────────────────────────── heightmaps ─────────────────────────────

export interface Heightmap {
  res: number;
  /** Heights in metres, row-major (j * res + i). */
  data: Float32Array;
}

const HMAGIC = 0x3148_4b54; // 'TKH1'
const SMAGIC = 0x3153_4b54; // 'TKS1'
const IMAGIC = 0x3149_4b54; // 'TKI1'

/** Encodes as 16-bit heights quantised between the min and max height (≈1.5 mm steps over 100 m). */
export function encodeHeightmap(h: Heightmap): Uint8Array {
  let min = Infinity;
  let max = -Infinity;
  for (const v of h.data) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) min = max = 0;
  if (max - min < 1e-6) max = min + 1e-6;
  const out = new ArrayBuffer(16 + h.data.length * 2);
  const dv = new DataView(out);
  dv.setUint32(0, HMAGIC, true);
  dv.setUint32(4, h.res, true);
  dv.setFloat32(8, min, true);
  dv.setFloat32(12, max, true);
  const q = new Uint16Array(out, 16);
  const k = 65535 / (max - min);
  for (let i = 0; i < h.data.length; i++) q[i] = Math.round((h.data[i] - min) * k);
  return new Uint8Array(out);
}

export function decodeHeightmap(buf: ArrayBuffer | Uint8Array): Heightmap {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== HMAGIC) throw new Error('Not a Tukesburry heightmap');
  const res = dv.getUint32(4, true);
  const min = dv.getFloat32(8, true);
  const max = dv.getFloat32(12, true);
  const data = new Float32Array(res * res);
  const k = (max - min) / 65535;
  for (let i = 0; i < data.length; i++) data[i] = min + dv.getUint16(16 + i * 2, true) * k;
  return { res, data };
}

/** World-space size of one heightmap cell. */
export function cellSize(res: number, size: [number, number]): [number, number] {
  return [size[0] / (res - 1), size[1] / (res - 1)];
}

/** Bilinear height at terrain-local (x, z); clamps to the edges. */
export function sampleHeight(h: Heightmap, size: [number, number], x: number, z: number): number {
  const r = h.res;
  const fx = Math.min(r - 1, Math.max(0, ((x + size[0] / 2) / size[0]) * (r - 1)));
  const fz = Math.min(r - 1, Math.max(0, ((z + size[1] / 2) / size[1]) * (r - 1)));
  const i = Math.min(r - 2, Math.floor(fx));
  const j = Math.min(r - 2, Math.floor(fz));
  const tx = fx - i;
  const tz = fz - j;
  const d = h.data;
  const a = d[j * r + i];
  const b = d[j * r + i + 1];
  const c = d[(j + 1) * r + i];
  const e = d[(j + 1) * r + i + 1];
  return (a + (b - a) * tx) * (1 - tz) + (c + (e - c) * tx) * tz;
}

/** Unit surface normal at terrain-local (x, z) (central differences). */
export function sampleNormal(h: Heightmap, size: [number, number], x: number, z: number): [number, number, number] {
  const [cx, cz] = cellSize(h.res, size);
  const hl = sampleHeight(h, size, x - cx, z);
  const hr = sampleHeight(h, size, x + cx, z);
  const hd = sampleHeight(h, size, x, z - cz);
  const hu = sampleHeight(h, size, x, z + cz);
  const nx = (hl - hr) / (2 * cx);
  const nz = (hd - hu) / (2 * cz);
  const l = Math.hypot(nx, 1, nz);
  return [nx / l, 1 / l, nz / l];
}

/** Bakes any height function into a heightmap of the given resolution. */
export function heightmapFrom(res: number, size: [number, number], fn: (x: number, z: number) => number): Heightmap {
  const data = new Float32Array(res * res);
  for (let j = 0; j < res; j++) {
    const z = -size[1] / 2 + (j / (res - 1)) * size[1];
    for (let i = 0; i < res; i++) data[j * res + i] = fn(-size[0] / 2 + (i / (res - 1)) * size[0], z);
  }
  return { res, data };
}

/** Resamples to another resolution (bilinear). */
export function resampleHeightmap(h: Heightmap, size: [number, number], res: number): Heightmap {
  if (res === h.res) return { res, data: h.data.slice() };
  return heightmapFrom(res, size, (x, z) => sampleHeight(h, size, x, z));
}

// ───────────────────────────── brushes ─────────────────────────────

export type SculptOp = 'raise' | 'lower' | 'set' | 'smooth' | 'flatten' | 'noise';
export const SCULPT_OPS: readonly SculptOp[] = ['raise', 'lower', 'set', 'smooth', 'flatten', 'noise'];

/** One brush stamp in terrain-local coordinates. */
export interface Dab {
  x: number;
  z: number;
}

export interface BrushSettings {
  /** Radius in metres. */
  radius: number;
  /** Raise/lower/noise: metres per dab. set/smooth/flatten: blend 0..1 per dab. */
  strength: number;
  /** 0 = soft (falls off from the centre), 1 = hard edge. */
  hardness: number;
}

/** Brush weight for a normalised distance t = d / radius (0 at the centre, 1 at the rim). */
export function brushWeight(t: number, hardness: number): number {
  if (t >= 1) return 0;
  const h = Math.min(0.999, Math.max(0, hardness));
  if (t <= h) return 1;
  const k = (t - h) / (1 - h);
  return 1 - k * k * (3 - 2 * k);
}

/** Texel bounds touched by a dab (inclusive), clamped to the map. */
function dabRect(res: number, size: [number, number], d: Dab, radius: number) {
  const fx = ((d.x + size[0] / 2) / size[0]) * (res - 1);
  const fz = ((d.z + size[1] / 2) / size[1]) * (res - 1);
  const rx = (radius / size[0]) * (res - 1);
  const rz = (radius / size[1]) * (res - 1);
  return {
    i0: Math.max(0, Math.floor(fx - rx)),
    i1: Math.min(res - 1, Math.ceil(fx + rx)),
    j0: Math.max(0, Math.floor(fz - rz)),
    j1: Math.min(res - 1, Math.ceil(fz + rz)),
  };
}

export interface SculptOptions extends BrushSettings {
  op: SculptOp;
  /** Target height for set/flatten (metres, terrain-local). */
  target?: number;
  /** Noise brush: feature size in metres and seed. */
  noiseScale?: number;
  seed?: number;
}

/**
 * Applies a stroke (a list of dabs) to a heightmap in place. Returns the touched texel rectangle
 * (for partial mesh updates), or null when nothing changed.
 */
export function sculpt(h: Heightmap, size: [number, number], dabs: Dab[], o: SculptOptions): { i0: number; i1: number; j0: number; j1: number } | null {
  const r = h.res;
  const d = h.data;
  let box: { i0: number; i1: number; j0: number; j1: number } | null = null;
  const sx = size[0] / (r - 1);
  const sz = size[1] / (r - 1);
  for (const dab of dabs) {
    const rc = dabRect(r, size, dab, o.radius);
    if (rc.i0 > rc.i1 || rc.j0 > rc.j1) continue;
    box = box ? { i0: Math.min(box.i0, rc.i0), i1: Math.max(box.i1, rc.i1), j0: Math.min(box.j0, rc.j0), j1: Math.max(box.j1, rc.j1) } : rc;
    // smoothing reads from a copy of the area so the result doesn't depend on scan order
    let src: Float32Array | null = null;
    let sw = 0;
    let si0 = 0;
    let sj0 = 0;
    if (o.op === 'smooth') {
      si0 = Math.max(0, rc.i0 - 1);
      sj0 = Math.max(0, rc.j0 - 1);
      const si1 = Math.min(r - 1, rc.i1 + 1);
      const sj1 = Math.min(r - 1, rc.j1 + 1);
      sw = si1 - si0 + 1;
      src = new Float32Array(sw * (sj1 - sj0 + 1));
      for (let j = sj0; j <= sj1; j++) for (let i = si0; i <= si1; i++) src[(j - sj0) * sw + (i - si0)] = d[j * r + i];
    }
    const at = (i: number, j: number) => src![(Math.min(r - 1, Math.max(0, j)) - sj0) * sw + (Math.min(r - 1, Math.max(0, i)) - si0)];
    for (let j = rc.j0; j <= rc.j1; j++) {
      const z = -size[1] / 2 + j * sz;
      for (let i = rc.i0; i <= rc.i1; i++) {
        const x = -size[0] / 2 + i * sx;
        const w = brushWeight(Math.hypot(x - dab.x, z - dab.z) / o.radius, o.hardness);
        if (w <= 0) continue;
        const k = j * r + i;
        switch (o.op) {
          case 'raise':
            d[k] += o.strength * w;
            break;
          case 'lower':
            d[k] -= o.strength * w;
            break;
          case 'set':
          case 'flatten':
            d[k] += ((o.target ?? 0) - d[k]) * Math.min(1, o.strength * w);
            break;
          case 'smooth': {
            const avg = (at(i - 1, j - 1) + at(i, j - 1) + at(i + 1, j - 1) + at(i - 1, j) + at(i, j) + at(i + 1, j) + at(i - 1, j + 1) + at(i, j + 1) + at(i + 1, j + 1)) / 9;
            d[k] += (avg - d[k]) * Math.min(1, o.strength * w);
            break;
          }
          case 'noise': {
            const s = 1 / Math.max(0.5, o.noiseScale ?? 8);
            d[k] += o.strength * w * (fbm2(x * s, z * s, 4, o.seed ?? 1) - 0.5) * 2;
            break;
          }
        }
      }
    }
  }
  return box;
}

/** Inserts dabs along each segment so a stroke has no gaps (spacing in local metres). */
export function densify(points: Dab[], spacing: number): Dab[] {
  if (points.length < 2 || !(spacing > 0)) return points;
  const out: Dab[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const n = Math.min(500, Math.floor(Math.hypot(b.x - a.x, b.z - a.z) / spacing));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / (n + 1), z: a.z + ((b.z - a.z) * k) / (n + 1) });
    out.push(b);
  }
  return out;
}

// ───────────────────────────── splatmaps (texture layers) ─────────────────────────────

export const MAX_LAYERS = 8;

export interface Splatmap {
  res: number;
  /** Layers stored (1..8); weights per texel sum to 255. */
  layers: number;
  /** maps × res × res × 4 bytes: layer l is map floor(l/4), channel l%4. */
  data: Uint8Array;
}

export function splatMaps(layers: number) {
  return layers > 4 ? 2 : 1;
}

/** A splatmap fully covered by layer 0. */
export function emptySplatmap(res: number, layers: number): Splatmap {
  const maps = splatMaps(layers);
  const data = new Uint8Array(maps * res * res * 4);
  for (let i = 0; i < res * res; i++) data[i * 4] = 255;
  return { res, layers, data };
}

export function encodeSplatmap(s: Splatmap): Uint8Array {
  const out = new Uint8Array(16 + s.data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, SMAGIC, true);
  dv.setUint32(4, s.res, true);
  dv.setUint32(8, s.layers, true);
  out.set(s.data, 16);
  return out;
}

export function decodeSplatmap(buf: ArrayBuffer | Uint8Array): Splatmap {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== SMAGIC) throw new Error('Not a Tukesburry splatmap');
  const res = dv.getUint32(4, true);
  const layers = dv.getUint32(8, true);
  return { res, layers, data: u8.slice(16, 16 + splatMaps(layers) * res * res * 4) };
}

/** Grows a splatmap to hold `layers` layers (keeps the painted weights). */
export function withLayers(s: Splatmap, layers: number): Splatmap {
  if (splatMaps(layers) === splatMaps(s.layers)) return { ...s, layers };
  const out = emptySplatmap(s.res, layers);
  out.data.fill(0);
  const px = s.res * s.res;
  for (let p = 0; p < px; p++) for (let l = 0; l < Math.min(s.layers, layers); l++) out.data[Math.floor(l / 4) * px * 4 + p * 4 + (l % 4)] = s.data[Math.floor(l / 4) * px * 4 + p * 4 + (l % 4)];
  return out;
}

/** Paints `layer` with a stroke; the other layers give way proportionally (weights keep summing to 1). */
export function paintSplat(s: Splatmap, size: [number, number], dabs: Dab[], layer: number, o: BrushSettings) {
  const r = s.res;
  const px = r * r;
  const L = s.layers;
  const w = new Float32Array(L);
  const sx = size[0] / (r - 1);
  const sz = size[1] / (r - 1);
  for (const dab of dabs) {
    const rc = dabRect(r, size, dab, o.radius);
    for (let j = rc.j0; j <= rc.j1; j++) {
      const z = -size[1] / 2 + j * sz;
      for (let i = rc.i0; i <= rc.i1; i++) {
        const x = -size[0] / 2 + i * sx;
        const bw = brushWeight(Math.hypot(x - dab.x, z - dab.z) / o.radius, o.hardness) * Math.min(1, o.strength);
        if (bw <= 0) continue;
        const p = j * r + i;
        let sum = 0;
        for (let l = 0; l < L; l++) {
          w[l] = s.data[Math.floor(l / 4) * px * 4 + p * 4 + (l % 4)] / 255;
          sum += w[l];
        }
        if (sum <= 0) {
          w.fill(0);
          w[0] = 1;
        }
        const target = Math.min(1, w[layer] + (1 - w[layer]) * bw);
        const rest = 1 - w[layer];
        const scale = rest > 1e-6 ? (1 - target) / rest : 0;
        for (let l = 0; l < L; l++) w[l] = l === layer ? target : w[l] * scale;
        // quantise so the bytes sum to exactly 255
        let acc = 0;
        let big = 0;
        for (let l = 0; l < L; l++) {
          const q = Math.round(w[l] * 255);
          s.data[Math.floor(l / 4) * px * 4 + p * 4 + (l % 4)] = q;
          acc += q;
          if (w[l] > w[big]) big = l;
        }
        const bi = Math.floor(big / 4) * px * 4 + p * 4 + (big % 4);
        s.data[bi] = Math.max(0, Math.min(255, s.data[bi] + 255 - acc));
      }
    }
  }
}

// ───────────────────────────── instance lists ─────────────────────────────

/** Floats per instance: prototype, position xyz, quaternion xyzw, scale xyz. */
export const INSTANCE_STRIDE = 11;

export interface InstanceList {
  count: number;
  data: Float32Array;
}

export function encodeInstances(l: InstanceList): Uint8Array {
  const out = new Uint8Array(16 + l.count * INSTANCE_STRIDE * 4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, IMAGIC, true);
  dv.setUint32(4, l.count, true);
  dv.setUint32(8, INSTANCE_STRIDE, true);
  new Float32Array(out.buffer, 16, l.count * INSTANCE_STRIDE).set(l.data.subarray(0, l.count * INSTANCE_STRIDE));
  return out;
}

export function decodeInstances(buf: ArrayBuffer | Uint8Array): InstanceList {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== IMAGIC) throw new Error('Not a Tukesburry instance list');
  const count = dv.getUint32(4, true);
  const stride = dv.getUint32(8, true);
  const data = new Float32Array(count * INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) for (let k = 0; k < Math.min(stride, INSTANCE_STRIDE); k++) data[i * INSTANCE_STRIDE + k] = dv.getFloat32(16 + (i * stride + k) * 4, true);
  return { count, data };
}

export function emptyInstances(): InstanceList {
  return { count: 0, data: new Float32Array(0) };
}

export function appendInstances(l: InstanceList, rows: number[][]): InstanceList {
  const data = new Float32Array((l.count + rows.length) * INSTANCE_STRIDE);
  data.set(l.data.subarray(0, l.count * INSTANCE_STRIDE));
  rows.forEach((row, n) => {
    for (let k = 0; k < INSTANCE_STRIDE; k++) data[(l.count + n) * INSTANCE_STRIDE + k] = row[k] ?? (k === 7 || k >= 8 ? 1 : 0);
  });
  return { count: l.count + rows.length, data };
}

/** Removes instances whose position lies within a sphere (cylinder when `ignoreY`), optionally only one prototype. */
export function eraseInstances(l: InstanceList, spheres: { x: number; y: number; z: number; radius: number }[], prototype: number | null, ignoreY: boolean): InstanceList {
  const keep: number[] = [];
  for (let i = 0; i < l.count; i++) {
    const o = i * INSTANCE_STRIDE;
    if (prototype !== null && Math.round(l.data[o]) !== prototype) {
      keep.push(i);
      continue;
    }
    const hit = spheres.some((s) => {
      const dx = l.data[o + 1] - s.x;
      const dy = ignoreY ? 0 : l.data[o + 2] - s.y;
      const dz = l.data[o + 3] - s.z;
      return dx * dx + dy * dy + dz * dz <= s.radius * s.radius;
    });
    if (!hit) keep.push(i);
  }
  const data = new Float32Array(keep.length * INSTANCE_STRIDE);
  keep.forEach((i, n) => data.set(l.data.subarray(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE), n * INSTANCE_STRIDE));
  return { count: keep.length, data };
}

/** Deterministic PRNG (xorshift), same sequence on host and editor. */
export function seeded(seed: number) {
  let s = (Math.floor(seed) * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export interface ScatterOptions {
  /** Instances per 100 m² per dab (surface) or per 1000 m³ (volume). */
  density: number;
  radius: number;
  /** Minimum distance between instances (metres). */
  spacing: number;
  scaleMin: number;
  scaleMax: number;
  randomYaw: boolean;
  /** 0 = upright, 1 = fully aligned to the surface normal. */
  alignToNormal: number;
  prototype: number;
  seed: number;
}

/**
 * Brush scatter on a surface: candidate points in the dab's disc, rejected when closer than
 * `spacing` to an existing or new instance. `surface(x, z)` returns the surface height and normal
 * at a terrain/instancer-local point, or null when there is no surface there.
 */
export function scatterOnSurface(existing: InstanceList, dabs: Dab[], o: ScatterOptions, surface: (x: number, z: number) => { y: number; normal: [number, number, number] } | null): number[][] {
  const rand = seeded(o.seed);
  const cell = Math.max(0.05, o.spacing);
  const grid = new Map<string, [number, number][]>();
  const key = (x: number, z: number) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const put = (x: number, z: number) => {
    const k = key(x, z);
    const a = grid.get(k);
    if (a) a.push([x, z]);
    else grid.set(k, [[x, z]]);
  };
  for (let i = 0; i < existing.count; i++) put(existing.data[i * INSTANCE_STRIDE + 1], existing.data[i * INSTANCE_STRIDE + 3]);
  const free = (x: number, z: number) => {
    if (o.spacing <= 0) return true;
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const [px, pz] of grid.get(`${cx + a},${cz + b}`) ?? []) if ((px - x) ** 2 + (pz - z) ** 2 < o.spacing * o.spacing) return false;
    return true;
  };
  const out: number[][] = [];
  const perDab = Math.max(1, Math.round((o.density * Math.PI * o.radius * o.radius) / 100));
  for (const d of dabs) {
    for (let n = 0; n < perDab; n++) {
      const a = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * o.radius;
      const x = d.x + Math.cos(a) * rr;
      const z = d.z + Math.sin(a) * rr;
      const yawR = rand();
      const sR = rand();
      if (!free(x, z)) continue;
      const s = surface(x, z);
      if (!s) continue;
      put(x, z);
      out.push(instanceRow(o.prototype, [x, s.y, z], o.randomYaw ? yawR * Math.PI * 2 : 0, s.normal, o.alignToNormal, o.scaleMin + sR * (o.scaleMax - o.scaleMin)));
    }
  }
  return out;
}

/** Brush scatter inside a sphere volume (floating debris, underwater plants, particles of rock...). */
export function scatterInVolume(dabs: { x: number; y: number; z: number }[], o: ScatterOptions): number[][] {
  const rand = seeded(o.seed);
  const out: number[][] = [];
  const vol = (4 / 3) * Math.PI * o.radius ** 3;
  const perDab = Math.max(1, Math.round((o.density * vol) / 1000));
  for (const d of dabs) {
    for (let n = 0; n < perDab; n++) {
      // uniform point in a ball
      let x = 0;
      let y = 0;
      let z = 0;
      do {
        x = rand() * 2 - 1;
        y = rand() * 2 - 1;
        z = rand() * 2 - 1;
      } while (x * x + y * y + z * z > 1);
      const yaw = rand();
      const sR = rand();
      out.push(instanceRow(o.prototype, [d.x + x * o.radius, d.y + y * o.radius, d.z + z * o.radius], o.randomYaw ? yaw * Math.PI * 2 : 0, [0, 1, 0], 0, o.scaleMin + sR * (o.scaleMax - o.scaleMin)));
    }
  }
  return out;
}

/** Builds one instance row: yaw around the (optionally normal-aligned) up axis, uniform scale. */
export function instanceRow(prototype: number, p: [number, number, number], yaw: number, normal: [number, number, number], align: number, scale: number): number[] {
  // up = slerp(Y, normal, align) approximated by normalised lerp
  let ux = normal[0] * align;
  let uy = 1 - align + normal[1] * align;
  let uz = normal[2] * align;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  // quaternion rotating +Y onto up
  let qx = uz;
  let qy = 0;
  let qz = -ux;
  let qw = 1 + uy;
  const ql = Math.hypot(qx, qy, qz, qw);
  if (ql < 1e-6) {
    qx = 1;
    qy = qz = qw = 0;
  } else {
    qx /= ql;
    qz /= ql;
    qw /= ql;
  }
  // then yaw around the local up: q = qAlign · qYaw, with qAlign = (qx, 0, qz, qw), qYaw = (0, sin, 0, cos)
  const hy = Math.sin(yaw / 2);
  const hw = Math.cos(yaw / 2);
  void qy;
  return [prototype, p[0], p[1], p[2], qx * hw - qz * hy, qw * hy, qx * hy + qz * hw, qw * hw, scale, scale, scale];
}
