/**
 * Terrain (Unity-style): heightmap → chunked mesh with distance LODs, splat-blended texture layers,
 * and trees/details drawn through the shared GPU instancing path (always snapped to the surface).
 *
 * Performance:
 * - Chunks of 32×32 cells, each with LOD levels at stride 1/2/4/8; the level is chosen per chunk by
 *   screen-space error (a cell may cover at most ~0.35% of the view height), with skirts hiding the
 *   cracks between neighbours at different levels. Chunks are frustum culled.
 * - Layer textures are only sampled where the layer has weight (per-pixel branch), so a painted area
 *   typically samples 1-3 textures, not 8.
 * - Normals come from the heightmap itself, so shading is seamless across chunks and LODs.
 */
import * as THREE from 'three';
import { terrainHeight } from '../core/noise';
import { type Heightmap, type InstanceList, INSTANCE_STRIDE, type Splatmap, emptySplatmap, heightmapFrom, sampleHeight, sampleNormal, splatMaps } from '../core/terrain';
import type { Vec3 } from '../core/types';
import { type CullContext, InstanceSet, type Prototype, matricesFromRows } from './instances';
import { terrainParams } from './nature';

const CHUNK = 32;

interface Chunk {
  i0: number;
  j0: number;
  w: number;
  h: number;
  levels: (THREE.Mesh | null)[];
  shown: number;
  center: THREE.Vector3;
  radius: number;
}

export interface TerrainLayer {
  name?: string;
  color?: string;
  map?: string | null;
  tiling?: number;
  roughness?: number;
}

export interface TerrainBuildInput {
  props: Record<string, unknown>;
  quality: string;
  material: THREE.Material | null;
  lambert: boolean;
  heightmap: Heightmap | null;
  splatmap: Splatmap | null;
  layerTexture: (assetId: string) => Promise<THREE.Texture | null>;
  trees: { protos: (Prototype | null)[]; list: InstanceList | null };
  details: { protos: (Prototype | null)[]; list: InstanceList | null };
  shadows: boolean;
}

/** The procedural base height function as a heightmap (used until the terrain is sculpted). */
export function proceduralHeightmap(props: Record<string, unknown>): Heightmap {
  const tp = terrainParams(props);
  const res = Math.max(9, Math.round(props.resolution as number) + 1);
  return heightmapFrom(res, tp.size, (x, z) => terrainHeight(tp, x, z));
}

export class TerrainView {
  readonly object = new THREE.Group();
  heightmap: Heightmap;
  splatmap: Splatmap | null;
  size: [number, number];
  private chunks: Chunk[] = [];
  private material: THREE.Material;
  private ownMaterial: boolean;
  private colors: { base: THREE.Color; slope: THREE.Color; peak: THREE.Color; snow: number; height: number } | null = null;
  private splatTex: THREE.DataTexture[] = [];
  private lodBias: number;
  private lastPos = new THREE.Vector3(Infinity, 0, 0);
  private lastKey = NaN;
  private skirt: number;
  private sets: InstanceSet[] = [];
  private disposables: { dispose(): void }[] = [];
  private uniforms: Record<string, THREE.IUniform> = {};

  constructor(private input: TerrainBuildInput) {
    const p = input.props;
    this.size = p.size as [number, number];
    this.heightmap = input.heightmap ?? proceduralHeightmap(p);
    const layers = ((p.layers as TerrainLayer[]) ?? []).slice(0, 8);
    this.splatmap = layers.length ? (input.splatmap && input.splatmap.res > 1 ? input.splatmap : emptySplatmap(Math.min(512, this.heightmap.res), layers.length)) : null;
    this.lodBias = (p.lodBias as number) * (input.quality === 'low' ? 0.5 : input.quality === 'medium' ? 0.75 : 1);
    const cell = Math.max(this.size[0], this.size[1]) / (this.heightmap.res - 1);
    this.skirt = cell * 6;
    if (input.material) {
      this.material = input.material;
      this.ownMaterial = false;
    } else {
      this.ownMaterial = true;
      if (!layers.length) {
        this.colors = { base: new THREE.Color(p.color as string), slope: new THREE.Color(p.slopeColor as string), peak: new THREE.Color(p.peakColor as string), snow: p.snowLine as number, height: p.height as number };
      }
      const opts = { vertexColors: !layers.length };
      this.material = input.lambert && (p.roughness as number) >= 0.85 ? new THREE.MeshLambertMaterial(opts) : new THREE.MeshStandardMaterial({ ...opts, roughness: p.roughness as number, metalness: 0 });
      if (layers.length) this.setupSplat(layers);
    }
    this.buildChunks();
    this.setTrees(input.trees.protos, input.trees.list);
    this.setDetails(input.details.protos, input.details.list);
  }

  // ───────────── mesh ─────────────

  private buildChunks() {
    for (const c of this.chunks) for (const m of c.levels) if (m) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.chunks = [];
    const cells = this.heightmap.res - 1;
    // about 2×2 chunks on small terrains, 128-cell chunks on big ones: few draw calls (each costs CPU
    // per frame), still enough granularity for LOD and culling where it matters
    const size = Math.min(128, Math.max(CHUNK, 2 ** Math.ceil(Math.log2(Math.max(1, cells / 2)))));
    for (let j0 = 0; j0 < cells; j0 += size) {
      for (let i0 = 0; i0 < cells; i0 += size) {
        const w = Math.min(size, cells - i0);
        const h = Math.min(size, cells - j0);
        // stride 1, 2, 4 … 16 while the chunk still has at least 4 cells per side
        const maxLv = Math.max(1, Math.min(5, Math.floor(Math.log2(Math.max(1, Math.min(w, h)))) - 1));
        const chunk: Chunk = { i0, j0, w, h, levels: new Array(maxLv).fill(null), shown: -1, center: new THREE.Vector3(), radius: 1 };
        this.chunks.push(chunk);
        this.chunkBounds(chunk);
      }
    }
    // initial level: full detail until the first cull (editor without effects, captures)
    for (const c of this.chunks) this.show(c, 0);
  }

  private chunkBounds(c: Chunk) {
    const r = this.heightmap.res;
    const { w, h } = c;
    let min = Infinity;
    let max = -Infinity;
    for (let j = c.j0; j <= c.j0 + h; j++) for (let i = c.i0; i <= c.i0 + w; i++) {
      const v = this.heightmap.data[j * r + i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const [sx, sz] = this.size;
    const x0 = -sx / 2 + (c.i0 / (r - 1)) * sx;
    const x1 = -sx / 2 + ((c.i0 + w) / (r - 1)) * sx;
    const z0 = -sz / 2 + (c.j0 / (r - 1)) * sz;
    const z1 = -sz / 2 + ((c.j0 + h) / (r - 1)) * sz;
    c.center.set((x0 + x1) / 2, (min + max) / 2, (z0 + z1) / 2);
    c.radius = Math.hypot(x1 - x0, max - min + this.skirt, z1 - z0) / 2;
  }

  private chunkGeometry(c: Chunk, level: number): THREE.BufferGeometry {
    const { res, data } = this.heightmap;
    const [sx, sz] = this.size;
    const s = 1 << level;
    const { w, h } = c;
    const nx = Math.floor(w / s);
    const nz = Math.floor(h / s);
    const ix = (k: number) => Math.min(c.i0 + w, c.i0 + k * s);
    const jz = (k: number) => Math.min(c.j0 + h, c.j0 + k * s);
    const gx = nx + 1;
    const gz = nz + 1;
    const ring = 2 * (gx + gz);
    const vcount = gx * gz + ring;
    const pos = new Float32Array(vcount * 3);
    const nrm = new Float32Array(vcount * 3);
    const uv = new Float32Array(vcount * 2);
    const col = this.colors ? new Float32Array(vcount * 3) : null;
    const cellX = sx / (res - 1);
    const cellZ = sz / (res - 1);
    const tmp = new THREE.Color();
    const put = (v: number, i: number, j: number, drop: number) => {
      const x = -sx / 2 + i * cellX;
      const z = -sz / 2 + j * cellZ;
      const y = data[j * res + i];
      pos[v * 3] = x;
      pos[v * 3 + 1] = y - drop;
      pos[v * 3 + 2] = z;
      // central-difference normal from the full-resolution heightmap (seamless across chunks/LODs)
      const il = Math.max(0, i - 1), ir = Math.min(res - 1, i + 1), jd = Math.max(0, j - 1), ju = Math.min(res - 1, j + 1);
      const dx = (data[j * res + il] - data[j * res + ir]) / ((ir - il) * cellX);
      const dz = (data[jd * res + i] - data[ju * res + i]) / ((ju - jd) * cellZ);
      const l = Math.hypot(dx, 1, dz);
      nrm[v * 3] = dx / l;
      nrm[v * 3 + 1] = 1 / l;
      nrm[v * 3 + 2] = dz / l;
      uv[v * 2] = i / (res - 1);
      uv[v * 2 + 1] = j / (res - 1);
      if (col && this.colors) {
        const k = this.colors;
        const steep = THREE.MathUtils.smoothstep(1 - 1 / l, 0.12, 0.35);
        tmp.copy(k.base).lerp(k.slope, steep);
        const snow = k.snow * k.height * 0.65;
        tmp.lerp(k.peak, THREE.MathUtils.smoothstep(y, snow, snow + k.height * 0.08) * (1 - steep * 0.7));
        col[v * 3] = tmp.r;
        col[v * 3 + 1] = tmp.g;
        col[v * 3 + 2] = tmp.b;
      }
    };
    for (let b = 0; b < gz; b++) for (let a = 0; a < gx; a++) put(b * gx + a, ix(a), jz(b), 0);
    // skirt: a lowered copy of the border vertices
    const border: [number, number][] = [];
    for (let a = 0; a < gx; a++) border.push([a, 0]);
    for (let b = 1; b < gz; b++) border.push([gx - 1, b]);
    for (let a = gx - 2; a >= 0; a--) border.push([a, gz - 1]);
    for (let b = gz - 2; b > 0; b--) border.push([0, b]);
    const sk = gx * gz;
    // skirts only hide LOD cracks between chunks: none on the terrain's outer edge, and seam skirts
    // taper to nothing towards it (otherwise they show as fins below the edge from outside)
    const taper = this.skirt * 3;
    const drop = (i: number, j: number) => {
      const d = Math.min(i * cellX, (res - 1 - i) * cellX, j * cellZ, (res - 1 - j) * cellZ);
      return this.skirt * THREE.MathUtils.smoothstep(d, 0, taper);
    };
    border.forEach(([a, b], k) => put(sk + k, ix(a), jz(b), drop(ix(a), jz(b))));
    const idx: number[] = [];
    for (let b = 0; b < nz; b++) for (let a = 0; a < nx; a++) {
      const v0 = b * gx + a;
      idx.push(v0, v0 + gx, v0 + 1, v0 + 1, v0 + gx, v0 + gx + 1);
    }
    for (let k = 0; k < border.length; k++) {
      const [a, b] = border[k];
      const [a2, b2] = border[(k + 1) % border.length];
      const t0 = b * gx + a;
      const t1 = b2 * gx + a2;
      const s0 = sk + k;
      const s1 = sk + ((k + 1) % border.length);
      idx.push(t0, s0, t1, t1, s0, s1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(vcount > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(c.center.clone(), c.radius);
    return g;
  }

  private show(c: Chunk, level: number) {
    const lv = Math.min(level, c.levels.length - 1);
    if (c.shown === lv) return;
    let m = c.levels[lv];
    if (!m) {
      m = new THREE.Mesh(this.chunkGeometry(c, lv), this.material);
      m.receiveShadow = !!this.input.props.receiveShadow && this.input.shadows;
      m.castShadow = !!this.input.props.castShadow && this.input.shadows;
      m.userData.terrainChunk = true;
      c.levels[lv] = m;
      this.object.add(m);
    }
    for (let i = 0; i < c.levels.length; i++) if (c.levels[i]) c.levels[i]!.visible = i === lv;
    c.shown = lv;
  }

  // ───────────── splat material ─────────────

  private setupSplat(layers: TerrainLayer[]) {
    const s = this.splatmap!;
    const maps = splatMaps(s.layers);
    this.splatTex = Array.from({ length: maps }, (_, m) => {
      const t = new THREE.DataTexture(s.data.subarray(m * s.res * s.res * 4, (m + 1) * s.res * s.res * 4), s.res, s.res, THREE.RGBAFormat);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      this.disposables.push(t);
      return t;
    });
    const L = layers.length;
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    this.disposables.push(white);
    const u: Record<string, THREE.IUniform> = {
      tkSplat0: { value: this.splatTex[0] },
      tkSplat1: { value: this.splatTex[1] ?? this.splatTex[0] },
      tkLayerColor: { value: layers.map((l) => new THREE.Color(l.color ?? '#808080')) },
      tkLayerTiling: { value: layers.map((l) => 1 / Math.max(0.01, l.tiling ?? 4)) },
      tkLayerRough: { value: layers.map((l) => l.roughness ?? 0.9) },
      tkSize: { value: new THREE.Vector2(...this.size) },
      tkSplatRes: { value: s.res },
    };
    for (let i = 0; i < 8; i++) u[`tkMap${i}`] = { value: white };
    this.uniforms = u;
    layers.forEach((l, i) => {
      if (!l.map) return;
      this.input.layerTexture(l.map).then((t) => {
        if (!t) return;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.needsUpdate = true;
        u[`tkMap${i}`].value = t;
      });
    });
    const mat = this.material as THREE.MeshStandardMaterial;
    mat.defines = { ...(mat.defines ?? {}), TK_LAYERS: L, TK_SPLAT2: L > 4 ? 1 : 0 };
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vTkUv; varying vec2 vTkXZ; uniform float tkSplatRes;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTkUv = uv * (1.0 - 1.0 / tkSplatRes) + 0.5 / tkSplatRes; vTkXZ = position.xz;');
      const sampleLayers = Array.from({ length: L }, (_, i) => {
        const w = i < 4 ? `s0.${'xyzw'[i]}` : `s1.${'xyzw'[i - 4]}`;
        return `{ float w = ${w}; if (w > 0.004) { vec3 c = texture2D(tkMap${i}, vTkXZ * tkLayerTiling[${i}]).rgb * tkLayerColor[${i}]; acc += c * w; rough += tkLayerRough[${i}] * w; wsum += w; } }`;
      }).join('\n');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vTkUv; varying vec2 vTkXZ;
          uniform sampler2D tkSplat0; uniform sampler2D tkSplat1;
          uniform vec3 tkLayerColor[${L}]; uniform float tkLayerTiling[${L}]; uniform float tkLayerRough[${L}];
          ${Array.from({ length: 8 }, (_, i) => `uniform sampler2D tkMap${i};`).join(' ')}`,
        )
        .replace(
          '#include <map_fragment>',
          `vec4 s0 = texture2D(tkSplat0, vTkUv);
          #if TK_SPLAT2 == 1
            vec4 s1 = texture2D(tkSplat1, vTkUv);
          #else
            vec4 s1 = vec4(0.0);
          #endif
          vec3 acc = vec3(0.0); float rough = 0.0; float wsum = 0.0;
          ${sampleLayers}
          // layer textures are sRGB-tagged (decoded by the GPU) and colours are linear already
          diffuseColor.rgb *= wsum > 0.0 ? acc / wsum : vec3(0.5);
          float tkRough = wsum > 0.0 ? rough / wsum : 0.9;`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = tkRough;');
    };
    mat.customProgramCacheKey = () => `tkTerrain${L}`;
  }

  // ───────────── trees & details ─────────────

  private buildSet(protos: (Prototype | null)[], list: InstanceList | null, details: boolean): InstanceSet | null {
    if (!list || !list.count || !protos.some(Boolean)) return null;
    const usable = protos.map((p) => p ?? { parts: [], center: new THREE.Vector3(), radius: 1, thresholds: [] });
    const { mats, proto } = matricesFromRows(list.data, list.count, INSTANCE_STRIDE, usable.length, (x, z) => sampleHeight(this.heightmap, this.size, x, z));
    const p = this.input.props;
    const set = new InstanceSet(usable, {
      castShadow: !details && this.input.shadows,
      receiveShadow: details,
      lodBias: p.lodBias as number,
      cullSize: details ? 0.012 : 0.004,
      maxDistance: details ? (p.detailDistance as number) : 0,
    });
    const cols = new Float32Array(proto.length * 3).fill(1);
    set.setInstances(mats, proto, cols);
    this.object.add(set.object);
    return set;
  }

  private treeSet: InstanceSet | null = null;
  private detailSet: InstanceSet | null = null;

  setTrees(protos: (Prototype | null)[], list: InstanceList | null) {
    this.input.trees = { protos, list };
    this.treeSet?.object.removeFromParent();
    this.treeSet?.dispose();
    this.treeSet = this.buildSet(protos, list, false);
  }

  setDetails(protos: (Prototype | null)[], list: InstanceList | null) {
    this.input.details = { protos, list };
    this.detailSet?.object.removeFromParent();
    this.detailSet?.dispose();
    this.detailSet = this.buildSet(protos, list, true);
  }

  // ───────────── editing (live brush preview) ─────────────

  /** Replaces heights; rebuilds only the chunks inside the texel rectangle (or all). */
  /** Current tree/detail instances (editor brush preview). */
  instanceList(set: 'trees' | 'details'): InstanceList | null {
    return set === 'trees' ? this.input.trees.list : this.input.details.list;
  }

  /** Shows another tree/detail list with the same prototypes (editor brush preview). */
  previewInstances(set: 'trees' | 'details', list: InstanceList | null) {
    if (set === 'trees') this.setTrees(this.input.trees.protos, list);
    else this.setDetails(this.input.details.protos, list);
  }

  /** Prototype count of a set, null entries included (prototypes that failed to load). */
  prototypeCount(set: 'trees' | 'details') {
    return (set === 'trees' ? this.input.trees.protos : this.input.details.protos).length;
  }

  /** `followInstances: false` keeps trees/details where they are (cheap live sculpt preview). */
  setHeightmap(h: Heightmap, rect?: { i0: number; i1: number; j0: number; j1: number } | null, followInstances = true) {
    const sameRes = h.res === this.heightmap.res;
    this.heightmap = h;
    if (!sameRes || !rect) {
      this.buildChunks();
    } else {
      for (const c of this.chunks) {
        const w = c.w;
        const hh = c.h;
        if (c.i0 > rect.i1 + 1 || c.i0 + w < rect.i0 - 1 || c.j0 > rect.j1 + 1 || c.j0 + hh < rect.j0 - 1) continue;
        this.chunkBounds(c);
        for (let i = 0; i < c.levels.length; i++) {
          const m = c.levels[i];
          if (!m) continue;
          m.geometry.dispose();
          m.geometry = this.chunkGeometry(c, i);
        }
      }
    }
    // trees and details follow the surface
    if (followInstances) {
      this.setTrees(this.input.trees.protos, this.input.trees.list);
      this.setDetails(this.input.details.protos, this.input.details.list);
    }
    this.lastKey = NaN;
  }

  setSplatmap(s: Splatmap) {
    if (!this.splatmap || s.res !== this.splatmap.res || splatMaps(s.layers) !== this.splatTex.length) return false;
    this.splatmap = s;
    this.splatTex.forEach((t, m) => {
      (t.image.data as Uint8Array).set(s.data.subarray(m * s.res * s.res * 4, (m + 1) * s.res * s.res * 4));
      t.needsUpdate = true;
    });
    return true;
  }

  heightAt(x: number, z: number) {
    return sampleHeight(this.heightmap, this.size, x, z);
  }

  normalAt(x: number, z: number): Vec3 {
    return sampleNormal(this.heightmap, this.size, x, z);
  }

  // ───────────── per frame ─────────────

  cull(camera: THREE.Camera, frustum: THREE.Frustum, ctx: CullContext) {
    this.treeSet?.cull(camera, frustum, ctx);
    this.detailSet?.cull(camera, frustum, ctx);
    const g = this.object;
    g.updateWorldMatrix(true, false);
    const cam = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const pm = camera.projectionMatrix.elements;
    let key = 0;
    for (let i = 0; i < 16; i++) key += pm[i] * (i + 7.3) + g.matrixWorld.elements[i] * (i + 3.1);
    if (key === this.lastKey && cam.distanceToSquared(this.lastPos) < 0.25) return;
    this.lastKey = key;
    this.lastPos.copy(cam);
    cam.applyMatrix4(g.matrixWorld.clone().invert());
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const viewH = persp ? 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2) : 1;
    const cell = Math.max(this.size[0], this.size[1]) / (this.heightmap.res - 1);
    // a cell may cover at most ~0.35% of the view height (≈4 px at 1080p)
    const tol = 0.0035 * this.lodBias;
    for (const c of this.chunks) {
      const d = Math.max(1, cam.distanceTo(c.center) - c.radius);
      const lv = persp ? Math.max(0, Math.floor(Math.log2((tol * d * viewH) / cell))) : 0;
      this.show(c, lv);
    }
  }

  dispose() {
    for (const c of this.chunks) for (const m of c.levels) m?.geometry.dispose();
    this.treeSet?.dispose();
    this.detailSet?.dispose();
    for (const d of this.disposables) d.dispose();
    if (this.ownMaterial) this.material.dispose();
  }
}
