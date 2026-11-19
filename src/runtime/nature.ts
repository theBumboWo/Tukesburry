/** Procedural environment builders: terrain, instanced forests, stars, smoke billboards, weather, lens flares. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';
import { terrainHeight, type TerrainParams } from '../core/noise';
import type { Vec3 } from '../core/types';
import { rng } from './loaders';
import { NOISE_CELLS, bakedNoise3D } from './atmosphere';
import { type CullContext, InstanceSet, type Prototype, SHADOW_ONLY_LAYER } from './instances';

export interface Built {
  object: THREE.Object3D;
  /** Per-frame update with absolute time (seconds). */
  tick?: (time: number, camera?: THREE.Camera) => void;
  update?: (props: Record<string, unknown>) => void;
  /** Per-frame visibility work before rendering from `camera` (world-space frustum). */
  cull?: (camera: THREE.Camera, frustum: THREE.Frustum, ctx: CullContext) => void;
  dispose: () => void;
}

export type { CullContext };

export const terrainParams = (p: Record<string, unknown>): TerrainParams => ({
  size: p.size as [number, number],
  height: p.height as number,
  noiseScale: p.noiseScale as number,
  octaves: p.octaves as number,
  seed: p.seed as number,
  flattenRadius: p.flattenRadius as number,
  flattenHeight: p.flattenHeight as number,
  ridge: p.ridge as number,
});

// ───────────────────────────── terrain ─────────────────────────────

export function buildTerrain(p: Record<string, unknown>, material: THREE.Material | null, quality: string, lambert = false): Built {
  const tp = terrainParams(p);
  const res = Math.max(8, Math.floor((p.resolution as number) * (quality === 'low' ? 0.5 : quality === 'medium' ? 0.75 : 1)));
  const g = new THREE.PlaneGeometry(tp.size[0], tp.size[1], res, res);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, terrainHeight(tp, pos.getX(i), pos.getZ(i)));
  g.computeVertexNormals();
  let mat = material;
  if (!mat) {
    const nrm = g.attributes.normal as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const base = new THREE.Color(p.color as string);
    const slope = new THREE.Color(p.slopeColor as string);
    const peak = new THREE.Color(p.peakColor as string);
    const c = new THREE.Color();
    const snow = (p.snowLine as number) * tp.height * 0.65;
    for (let i = 0; i < pos.count; i++) {
      const steep = THREE.MathUtils.smoothstep(1 - nrm.getY(i), 0.12, 0.35);
      c.copy(base).lerp(slope, steep);
      const s = THREE.MathUtils.smoothstep(pos.getY(i), snow, snow + tp.height * 0.08) * (1 - steep * 0.7);
      c.lerp(peak, s);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // very rough ground shows no specular highlight: use the cheaper Lambert model there
    mat = lambert && (p.roughness as number) >= 0.85
      ? new THREE.MeshLambertMaterial({ vertexColors: true })
      : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: p.roughness as number, metalness: 0 });
  }
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = !!p.receiveShadow;
  return { object: mesh, dispose: () => { g.dispose(); if (!material) mat!.dispose(); } };
}

// ───────────────────────────── vegetation ─────────────────────────────

function colored(g: THREE.BufferGeometry, color: THREE.Color) {
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    c[i * 3] = color.r;
    c[i * 3 + 1] = color.g;
    c[i * 3 + 2] = color.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.deleteAttribute('uv');
  return g;
}

/** Unit-height (0..1) geometry for one plant kind, with baked vertex colours. */
function plantGeometry(kind: string, detail: string, foliage: THREE.Color, trunk: THREE.Color, seed: number): THREE.BufferGeometry {
  const seg = detail === 'high' ? 10 : detail === 'medium' ? 7 : 5;
  const parts: THREE.BufferGeometry[] = [];
  const r = rng(seed);
  const add = (g: THREE.BufferGeometry, col: THREE.Color) => parts.push(colored(g.index ? g.toNonIndexed() : g, col));
  if (kind === 'pine' || kind === 'fir') {
    add(new THREE.CylinderGeometry(0.008, 0.02, 0.98, 5).translate(0, 0.49, 0), trunk);
    const tiers = kind === 'fir' ? (detail === 'low' ? 4 : detail === 'medium' ? 7 : 10) : detail === 'low' ? 4 : detail === 'medium' ? 6 : 8;
    const spikes = detail === 'high' ? 12 : detail === 'medium' ? 9 : 6;
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const radius = (kind === 'fir' ? 0.27 : 0.21) * Math.pow(1 - t, 0.9) + 0.02;
      const h = (kind === 'fir' ? 0.22 : 0.26) * (1 - t * 0.45);
      const y = 0.16 + t * 0.78;
      // star-shaped, drooping skirt: alternating long and short branch tips, uneven per tier
      const cone = new THREE.ConeGeometry(radius, h, spikes * 2, 1, true);
      const pa = cone.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < pa.count; v++) {
        const x = pa.getX(v);
        const z = pa.getZ(v);
        const yv = pa.getY(v);
        if (yv > h / 2 - 1e-4) continue;
        const ang = Math.atan2(z, x);
        const k = Math.round(((ang + Math.PI) / (Math.PI * 2)) * spikes * 2);
        const tip = k % 2 === 0 ? 1.15 + r() * 0.35 : 0.55 + r() * 0.15;
        const ring = yv < -h / 2 + 1e-4;
        const s = ring ? tip : 0.5 + tip * 0.5;
        pa.setXYZ(v, x * s, yv - (ring && k % 2 === 0 ? h * (0.15 + r() * 0.2) : 0), z * s);
      }
      cone.translate(0, y + h / 2, 0);
      cone.rotateY(r() * Math.PI * 2);
      const shade = foliage.clone().multiplyScalar(0.75 + t * 0.45 + (r() - 0.5) * 0.1);
      add(cone, shade);
    }
    add(new THREE.ConeGeometry(0.03, 0.08, 5).translate(0, 0.98, 0), foliage);
  } else if (kind === 'broadleaf') {
    add(new THREE.CylinderGeometry(0.02, 0.035, 0.5, 6).translate(0, 0.25, 0), trunk);
    for (let i = 0; i < 4; i++) {
      const s = 0.16 + r() * 0.1;
      add(new THREE.IcosahedronGeometry(s, detail === 'high' ? 1 : 0).translate((r() - 0.5) * 0.2, 0.55 + r() * 0.3, (r() - 0.5) * 0.2), foliage.clone().multiplyScalar(0.85 + r() * 0.3));
    }
  } else if (kind === 'dead') {
    add(new THREE.CylinderGeometry(0.008, 0.03, 1, 5).translate(0, 0.5, 0), trunk);
    for (let i = 0; i < 7; i++) {
      const y = 0.3 + r() * 0.6;
      const len = 0.12 + r() * 0.18 * (1.1 - y);
      const b = new THREE.CylinderGeometry(0.003, 0.008, len, 4).translate(0, len / 2, 0);
      b.rotateZ(0.7 + r() * 0.6);
      b.rotateY(r() * Math.PI * 2);
      b.translate(0, y, 0);
      add(b, trunk);
    }
  } else if (kind === 'rock') {
    const g = new THREE.IcosahedronGeometry(0.5, detail === 'low' ? 0 : 1);
    const pa = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pa.count; i++) {
      const k = 0.75 + r() * 0.45;
      pa.setXYZ(i, pa.getX(i) * k, Math.max(-0.1, pa.getY(i) * k * 0.65), pa.getZ(i) * k);
    }
    g.translate(0, 0.25, 0);
    add(g, foliage);
  } else {
    // grass tuft: thin tapered, slightly bent blades fanned around the root
    const blades = 5;
    for (let i = 0; i < blades; i++) {
      const blade = new THREE.PlaneGeometry(0.07, 1, 1, 2).translate(0, 0.5, 0);
      const pa = blade.attributes.position as THREE.BufferAttribute;
      const lean = (r() - 0.5) * 0.5;
      const h = 0.6 + r() * 0.4;
      for (let v = 0; v < pa.count; v++) {
        const t = pa.getY(v);
        pa.setXYZ(v, pa.getX(v) * (1 - t) + lean * t * t, t * h, 0);
      }
      blade.rotateY((i / blades) * Math.PI * 2 + r() * 0.6);
      blade.translate((r() - 0.5) * 0.12, 0, (r() - 0.5) * 0.12);
      add(blade, foliage.clone().multiplyScalar(0.8 + r() * 0.4));
    }
  }
  const merged = mergeGeometries(parts, false)!;
  parts.forEach((g) => g.dispose());
  merged.computeVertexNormals();
  return merged;
}

export interface PlaceOn {
  /** Maps forest-local (x, z) to forest-local y on the terrain surface. */
  heightAt: (x: number, z: number) => number;
}

export interface PlantPrototype {
  proto: Prototype;
  uniforms: { uTime: { value: number }; uWind: { value: number }; uWindDir: { value: THREE.Vector2 } };
  dispose: () => void;
}

/**
 * A procedural plant as an instancing prototype: unit-height geometry at two LODs (full detail and
 * low detail), vertex colours, per-instance tint, wind sway in the vertex shader.
 */
export function plantPrototype(kind: string, detail: string, foliage: THREE.Color, trunk: THREE.Color, seed: number, wind: number, windDir: Vec3, lambert: boolean, quality: string, castShadow: boolean): PlantPrototype {
  const d = quality === 'low' ? 'low' : detail;
  const near = plantGeometry(kind, d, foliage, trunk, seed);
  const far = kind === 'grass' || d === 'low' ? null : plantGeometry(kind, 'low', foliage, trunk, seed);
  const uniforms = { uTime: { value: 0 }, uWind: { value: wind }, uWindDir: { value: new THREE.Vector2(windDir[0], windDir[2]).normalize() } };
  // Lambert: the same diffuse BRDF as a roughness-0.92 standard material without the GGX specular
  // term (invisible at that roughness), so roughly half the per-pixel lighting cost
  const side = kind === 'rock' ? THREE.FrontSide : THREE.DoubleSide;
  const mat = lambert
    ? new THREE.MeshLambertMaterial({ vertexColors: true, side, flatShading: kind === 'rock' })
    : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, side, flatShading: kind === 'rock' });
  if (kind !== 'rock' && wind > 0) {
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uWind; uniform vec2 uWindDir;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float ph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
          #else
            float ph = 0.0;
          #endif
          float bend = uWind * position.y * position.y * (0.06 + 0.03 * sin(uTime * 0.7 + ph * 1.7));
          float gust = sin(uTime * 1.6 + ph) * 0.6 + sin(uTime * 3.1 + ph * 2.3) * 0.25;
          transformed.xz += uWindDir * bend * (0.6 + gust);`);
    };
  }
  // unit plant (height 1, ~0.6 wide) with room for wind sway
  const proto: Prototype = {
    parts: [{ levels: far ? [near, far] : [near], material: mat, matrix: new THREE.Matrix4(), castShadow }],
    center: new THREE.Vector3(0, 0.5, 0),
    radius: Math.hypot(0.5, 0.6) * 1.15,
    // low detail once the plant covers < ~30% of the view height; grass is dropped earlier
    thresholds: far ? [0.3] : [],
    tinted: true,
  };
  return {
    proto,
    uniforms,
    dispose: () => {
      near.dispose();
      far?.dispose();
      mat.dispose();
    },
  };
}

export function buildForest(p: Record<string, unknown>, quality: string, windDir: Vec3, place: PlaceOn | null, lambert = false): Built {
  const kind = p.kind as string;
  const r = rng(p.seed as number);
  const count = Math.max(1, Math.floor((p.count as number) * (quality === 'low' ? 0.4 : quality === 'medium' ? 0.7 : 1)));
  const plant = plantPrototype(kind, p.detail as string, new THREE.Color(p.color as string), new THREE.Color(p.trunkColor as string), (p.seed as number) + 1, p.wind as number, windDir, lambert, quality, !!p.castShadow && quality !== 'low');
  const lodDist = p.lodDistance as number;
  // ── placement ──
  const mats = new Float32Array(count * 16);
  const cols = new Float32Array(count * 3);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const area = p.area as [number, number];
  const clear = p.clearRadius as number;
  let placed = 0;
  for (let i = 0; i < count * 3 && placed < count; i++) {
    const x = (r() - 0.5) * area[0];
    const z = (r() - 0.5) * area[1];
    if (Math.hypot(x, z) < clear) continue;
    const y = place ? place.heightAt(x, z) : 0;
    const h = (p.minHeight as number) + r() * ((p.maxHeight as number) - (p.minHeight as number));
    const w = kind === 'rock' ? h * (0.8 + r() * 0.8) : h * (0.85 + r() * 0.3);
    e.set(kind === 'rock' ? r() * 0.4 : (r() - 0.5) * 0.06, r() * Math.PI * 2, kind === 'rock' ? r() * 0.4 : (r() - 0.5) * 0.06);
    q.setFromEuler(e);
    m.compose(new THREE.Vector3(x, y - (kind === 'rock' ? h * 0.15 : 0.05), z), q, new THREE.Vector3(w, h, w));
    m.toArray(mats, placed * 16);
    const v = (p.colorVariation as number) * (r() - 0.5) * 2;
    cols[placed * 3] = 1 + v * 0.6;
    cols[placed * 3 + 1] = 1 + v * 0.4;
    cols[placed * 3 + 2] = 1 + v * 0.5;
    placed++;
  }
  const set = new InstanceSet([plant.proto], {
    castShadow: !!p.castShadow && quality !== 'low',
    receiveShadow: kind === 'rock' || kind === 'grass',
    lodBias: 1,
    // grass and rocks covering less than ~1.7% / 0.6% of the view height are skipped
    cullSize: kind === 'grass' ? 0.017 : 0.0056,
  });
  set.setInstances(mats.subarray(0, placed * 16), new Uint16Array(placed), cols.subarray(0, placed * 3));
  if (lodDist > 0) set.lodDistance = lodDist;
  return {
    object: set.object,
    tick: (t) => (plant.uniforms.uTime.value = t),
    update: (pp) => (plant.uniforms.uWind.value = pp.wind as number),
    cull: (camera, frustum, ctx) => set.cull(camera, frustum, ctx),
    dispose: () => {
      set.dispose();
      plant.dispose();
    },
  };
}

export { SHADOW_ONLY_LAYER };


// ───────────────────────────── stars ─────────────────────────────

const STAR_VERT = /* glsl */ `
uniform float uTime; uniform float uSize; uniform float uTwinkle; uniform float uPR;
attribute float aSeed; varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float tw = 1.0 - uTwinkle * 0.5 * (1.0 + sin(uTime * (1.0 + aSeed * 3.0) + aSeed * 50.0));
  gl_PointSize = uSize * uPR * (0.5 + aSeed);
  vA = tw * (0.4 + aSeed * 0.6);
}`;
const STAR_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; varying float vA;
void main(){ float d = length(gl_PointCoord - 0.5); float a = 1.0 - smoothstep(0.0, 0.5, d); gl_FragColor = vec4(uColor, a * vA * uOpacity); }`;

export function buildStars(p: Record<string, unknown>, quality: string): Built {
  const count = Math.floor((p.count as number) * (quality === 'low' ? 0.5 : 1));
  const r = rng(p.seed as number);
  const pos = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const minEl = THREE.MathUtils.degToRad(p.minElevation as number);
  const R = p.radius as number;
  let n = 0;
  while (n < count) {
    const u = r() * 2 - 1;
    const th = r() * Math.PI * 2;
    const el = Math.asin(u);
    if (el < minEl) continue;
    const c = Math.cos(el);
    pos[n * 3] = Math.cos(th) * c * R;
    pos[n * 3 + 1] = Math.sin(el) * R;
    pos[n * 3 + 2] = Math.sin(th) * c * R;
    seeds[n] = Math.pow(r(), 3);
    n++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  const mat = new THREE.ShaderMaterial({
    vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uSize: { value: p.size }, uTwinkle: { value: p.twinkle }, uPR: { value: 1 }, uColor: { value: new THREE.Color(p.color as string) }, uOpacity: { value: p.opacity } },
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -10;
  const holder = new THREE.Group();
  holder.add(pts);
  pts.visible = (p.opacity as number) > 0.001; // fully transparent effects cost no draw call
  return {
    object: holder,
    tick: (t, cam) => {
      mat.uniforms.uTime.value = t;
      if (cam) {
        // stars stay centred on the camera (infinitely far away)
        const wp = cam.getWorldPosition(new THREE.Vector3());
        holder.parent?.worldToLocal(wp);
        holder.position.copy(wp);
      }
    },
    update: (pp) => {
      mat.uniforms.uOpacity.value = pp.opacity;
      pts.visible = (pp.opacity as number) > 0.001;
      mat.uniforms.uSize.value = pp.size;
      mat.uniforms.uTwinkle.value = pp.twinkle;
      (mat.uniforms.uColor.value as THREE.Color).set(pp.color as string);
    },
    dispose: () => {
      g.dispose();
      mat.dispose();
    },
  };
}

// ───────────────────────────── smoke billboards ─────────────────────────────

const SMOKE_VERT = /* glsl */ `
uniform float uTime; uniform float uSpeed; uniform float uRise; uniform vec3 uArea; uniform vec3 uWind;
attribute vec3 aOffset; attribute vec2 aSeedSize;
varying vec2 vUv; varying float vSeed; varying float vFade;
void main(){
  vUv = uv;
  vSeed = aSeedSize.x;
  float t = uTime * uSpeed;
  vec3 c = aOffset;
  c += vec3(sin(t * 0.37 + vSeed * 31.0), sin(t * 0.21 + vSeed * 17.0) * 0.3, cos(t * 0.29 + vSeed * 23.0)) * uArea * 0.06;
  c += uWind * uTime * 0.05;
  c.y += uRise * uTime;
  c = mod(c + uArea * 0.5, uArea) - uArea * 0.5;
  vec4 mv = modelViewMatrix * vec4(c, 1.0);
  float ang = vSeed * 6.283 + t * 0.15 * (vSeed - 0.5);
  mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
  mv.xy += rot * position.xy * aSeedSize.y;
  vec3 wrap = abs(c) / (uArea * 0.5);
  vFade = 1.0 - smoothstep(0.75, 1.0, max(max(wrap.x, wrap.y), wrap.z));
  vFade *= smoothstep(0.0, 1.0, (-mv.z - 0.3) / max(0.001, aSeedSize.y * 0.6));
  gl_Position = projectionMatrix * mv;
}`;
const SMOKE_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; uniform float uTime; uniform sampler3D tNoise;
varying vec2 vUv; varying float vSeed; varying float vFade;
// value noise from the baked tiling 3D noise texture (one fetch instead of four hashes)
float n(vec2 p, float z){ return texture(tNoise, vec3(p, z) * ${(1 / NOISE_CELLS).toFixed(6)}).r; }
void main(){
  vec2 p = vUv - 0.5;
  float d = length(p) * 2.0;
  if (d > 1.0) discard;
  float wisp = n(p * 3.0 + vSeed * 9.0 + uTime * 0.02, vSeed * 3.0) * 0.6 + n(p * 7.0 - vSeed * 5.0, vSeed * 3.0 + 4.0) * 0.4;
  float a = (1.0 - smoothstep(0.1, 1.0, d)) * (0.45 + wisp * 0.9);
  a = a * a * uOpacity * vFade;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
}`;

export function buildSmoke(p: Record<string, unknown>, quality: string, fogColor: string | null, windDir: Vec3): Built {
  const count = Math.max(1, Math.floor((p.count as number) * (quality === 'low' ? 0.5 : quality === 'medium' ? 0.75 : 1)));
  const r = rng(p.seed as number);
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('uv', quad.attributes.uv);
  const area = p.area as Vec3;
  const off = new Float32Array(count * 3);
  const ss = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    off[i * 3] = (r() - 0.5) * area[0];
    off[i * 3 + 1] = (r() - 0.5) * area[1];
    off[i * 3 + 2] = (r() - 0.5) * area[2];
    ss[i * 2] = r();
    ss[i * 2 + 1] = (p.size as number) * (1 - (p.sizeVariation as number) * r());
  }
  g.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 3));
  g.setAttribute('aSeedSize', new THREE.InstancedBufferAttribute(ss, 2));
  g.instanceCount = count;
  const col = new THREE.Color(p.color as string);
  if (p.lit && fogColor) col.lerp(new THREE.Color(fogColor), 0.35);
  const mat = new THREE.ShaderMaterial({
    vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uSpeed: { value: p.speed }, uRise: { value: p.rise }, uArea: { value: new THREE.Vector3(...area) }, uWind: { value: new THREE.Vector3(...windDir) }, uColor: { value: col }, uOpacity: { value: p.opacity } },
  });
  mat.uniforms.tNoise = { value: bakedNoise3D() };
  // sprites wrap inside the area box, so a sphere around it bounds every sprite: off-screen smoke is culled
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(area[0], area[1], area[2]) / 2 + (p.size as number));
  const mesh = new THREE.Mesh(g, mat);
  mesh.visible = (p.opacity as number) > 0.001;
  return {
    object: mesh,
    tick: (t) => (mat.uniforms.uTime.value = t),
    update: (pp) => {
      mat.uniforms.uOpacity.value = pp.opacity;
      mesh.visible = (pp.opacity as number) > 0.001;
      mat.uniforms.uSpeed.value = pp.speed;
      mat.uniforms.uRise.value = pp.rise;
      (mat.uniforms.uColor.value as THREE.Color).set(pp.color as string);
    },
    dispose: () => {
      g.dispose();
      quad.dispose();
      mat.dispose();
    },
  };
}

// ───────────────────────────── weather ─────────────────────────────

const RAIN_VERT = /* glsl */ `
uniform float uTime; uniform float uSpeed; uniform vec3 uArea; uniform float uLen; uniform vec3 uWind; uniform float uSnow; uniform float uPR;
attribute float aSeed; varying float vA;
void main(){
  vec3 p = position;
  float fall = uTime * uSpeed * (0.8 + aSeed * 0.4);
  p.y -= fall;
  p.xz += uWind.xz * fall * 0.12;
  if (uSnow > 0.5) p.xz += vec2(sin(uTime + aSeed * 40.0), cos(uTime * 0.8 + aSeed * 30.0)) * 0.4;
  p = mod(p + uArea * 0.5, uArea) - uArea * 0.5;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(3.0 * uPR * 60.0 / max(1.0, -mv.z) * (0.6 + aSeed), 24.0 * uPR);
  vA = 0.4 + aSeed * 0.6;
}`;
const SNOW_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; varying float vA;
void main(){
  float a = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - 0.5));
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a * vA * uOpacity);
}`;
/** Rain: each drop is a line segment (head + tail vertex, aEnd 0/1) stretched along its fall direction. */
const STREAK_VERT = /* glsl */ `
uniform float uTime; uniform float uSpeed; uniform vec3 uArea; uniform float uLen; uniform vec3 uWind;
attribute float aSeed; attribute float aEnd; varying float vA;
void main(){
  vec3 p = position;
  float sp = 0.8 + aSeed * 0.4;
  float fall = uTime * uSpeed * sp;
  vec3 dir = normalize(vec3(uWind.x * 0.12, -1.0, uWind.z * 0.12));
  p += dir * fall;
  p = mod(p + uArea * 0.5, uArea) - uArea * 0.5;
  p -= dir * aEnd * uLen * sp;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vA = (0.35 + aSeed * 0.65) * (1.0 - aEnd * 0.85);
}`;
const STREAK_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; varying float vA;
void main(){ gl_FragColor = vec4(uColor, vA * uOpacity); }`;

export function buildWeather(p: Record<string, unknown>, quality: string, windDir: Vec3): Built {
  const count = Math.floor((p.count as number) * (quality === 'low' ? 0.4 : quality === 'medium' ? 0.7 : 1));
  const r = rng(p.seed as number);
  const area = p.area as Vec3;
  const pos = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (r() - 0.5) * area[0];
    pos[i * 3 + 1] = (r() - 0.5) * area[1];
    pos[i * 3 + 2] = (r() - 0.5) * area[2];
    seeds[i] = r();
  }
  const snow = p.kind === 'snow';
  const g = new THREE.BufferGeometry();
  if (snow) {
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  } else {
    // two vertices per drop: head (aEnd 0) and tail (aEnd 1)
    const pos2 = new Float32Array(count * 6);
    const seed2 = new Float32Array(count * 2);
    const end = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 2; k++) {
        pos2.set(pos.subarray(i * 3, i * 3 + 3), (i * 2 + k) * 3);
        seed2[i * 2 + k] = seeds[i];
        end[i * 2 + k] = k;
      }
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos2, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed2, 1));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
  }
  const speed = p.speed as number;
  const mat = new THREE.ShaderMaterial({
    vertexShader: snow ? RAIN_VERT : STREAK_VERT, fragmentShader: snow ? SNOW_FRAG : STREAK_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uSpeed: { value: speed }, uArea: { value: new THREE.Vector3(...area) }, uLen: { value: Math.max(0.15, speed * 0.045) }, uWind: { value: new THREE.Vector3(...windDir) }, uSnow: { value: snow ? 1 : 0 }, uPR: { value: 1 }, uColor: { value: new THREE.Color(p.color as string) }, uOpacity: { value: p.opacity } },
  });
  const pts = snow ? new THREE.Points(g, mat) : new THREE.LineSegments(g, mat);
  pts.frustumCulled = false;
  pts.visible = (p.opacity as number) > 0.001;
  return {
    object: pts,
    tick: (t) => (mat.uniforms.uTime.value = t),
    update: (pp) => {
      mat.uniforms.uOpacity.value = pp.opacity;
      pts.visible = (pp.opacity as number) > 0.001;
      mat.uniforms.uSpeed.value = pp.speed;
      mat.uniforms.uLen.value = Math.max(0.15, (pp.speed as number) * 0.045);
      (mat.uniforms.uColor.value as THREE.Color).set(pp.color as string);
    },
    dispose: () => {
      g.dispose();
      mat.dispose();
    },
  };
}

/** Deterministic lightning brightness (0..1) for a time: short bright double flashes at random intervals. */
export function lightningAt(time: number, frequency: number, seed: number): number {
  if (frequency <= 0) return 0;
  const period = 9 / frequency;
  const k = Math.floor(time / period);
  const rr = rng(seed * 7919 + k);
  const start = k * period + rr() * period * 0.7;
  const dt = time - start;
  if (dt < 0 || dt > 0.6) return 0;
  const f1 = Math.exp(-dt * 18);
  const f2 = dt > 0.18 ? Math.exp(-(dt - 0.18) * 14) * 0.8 : 0;
  return Math.min(1, f1 + f2);
}

// ───────────────────────────── lens flare ─────────────────────────────

let flareTex: { glow: THREE.Texture; ring: THREE.Texture; hex: THREE.Texture } | null = null;

function flareTextures() {
  if (flareTex) return flareTex;
  const make = (draw: (g: CanvasRenderingContext2D, s: number) => void) => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    draw(c.getContext('2d')!, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  flareTex = {
    glow: make((g, s) => {
      const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.15, 'rgba(255,255,255,0.6)');
      grd.addColorStop(0.5, 'rgba(255,255,255,0.12)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, s, s);
    }),
    ring: make((g, s) => {
      const grd = g.createRadialGradient(s / 2, s / 2, s * 0.3, s / 2, s / 2, s / 2);
      grd.addColorStop(0, 'rgba(255,255,255,0)');
      grd.addColorStop(0.7, 'rgba(255,255,255,0.35)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, s, s);
    }),
    hex: make((g, s) => {
      g.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        g.lineTo(s / 2 + Math.cos(a) * s * 0.45, s / 2 + Math.sin(a) * s * 0.45);
      }
      g.closePath();
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.fill();
    }),
  };
  return flareTex;
}

export function buildLensFlare(p: Record<string, unknown>, viewportHeight: number): Built {
  const t = flareTextures();
  const col = new THREE.Color(p.color as string).multiplyScalar(p.intensity as number);
  const flare = new Lensflare();
  const base = (p.size as number) * viewportHeight;
  const els: { el: LensflareElement; c: THREE.Color }[] = [];
  const addEl = (el: LensflareElement) => {
    els.push({ el, c: el.color.clone().multiplyScalar(1 / Math.max(1e-3, p.intensity as number)) });
    flare.addElement(el);
  };
  addEl(new LensflareElement(t.glow, base, 0, col));
  const ghosts = Math.round(p.ghosts as number);
  const r = rng(13);
  for (let i = 0; i < ghosts; i++) {
    const d = 0.2 + (i / Math.max(1, ghosts)) * 0.9;
    const c = col.clone().multiplyScalar(0.25 + r() * 0.25).offsetHSL(r() * 0.1 - 0.05, 0, 0);
    addEl(new LensflareElement(i % 2 ? t.ring : t.hex, base * (0.15 + r() * 0.35), d, c));
  }
  return {
    object: flare,
    update: (pp) => {
      for (const e of els) e.el.color.copy(e.c).multiplyScalar(pp.intensity as number);
      flare.visible = (pp.intensity as number) > 0.001;
    },
    dispose: () => flare.dispose(),
  };
}
