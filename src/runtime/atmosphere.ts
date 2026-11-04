/**
 * Atmosphere: analytic exponential height fog with sun in-scattering, and ray-marched
 * volumetric fog volumes (drifting 3D noise, height falloff, Henyey-Greenstein scattering,
 * cheap self-shadowing).
 *
 * Performance design:
 * - The 3D noise is BAKED once into a tiling 64³ texture (base octave + 3-octave fbm), so a
 *   ray-march step costs one texture fetch instead of ~24 hash evaluations.
 * - Fog volumes are marched at reduced resolution (1/2 or 1/4) into a small target holding
 *   (in-scattered light, transmittance), then upsampled with a depth-aware 4-tap filter in the
 *   final composite, so silhouettes stay sharp.
 * - Height fog is analytic and is evaluated directly in the composite pass (no extra pass).
 * - Volumes that are invisible, empty or outside the view frustum are skipped on the CPU; the
 *   march stops early once the ray is opaque.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

export const MAX_VOLUMES = 6;

export interface VolumeUniform {
  inv: THREE.Matrix4;
  size: THREE.Vector3;
  color: THREE.Color;
  opacity: number;
  density: number;
  noiseScale: number;
  noiseStrength: number;
  heightFalloff: number;
  edgeFade: number;
  g: number;
  absorption: number;
  ambient: number;
  wind: THREE.Vector3;
  steps: number;
  lightDir: THREE.Vector3;
  lightColor: THREE.Color;
  /** World-space bounds, used to skip volumes outside the view. */
  bounds: THREE.Box3;
}

// ───────────────────────────── baked noise ─────────────────────────────

const NOISE_RES = 64;
/** Base-octave cells across the noise texture (the texture tiles every NOISE_CELLS noise units). */
export const NOISE_CELLS = 8;
let noiseTex: THREE.Data3DTexture | null = null;

/**
 * Tiling 3D value noise baked into an RG8 64³ texture: R = one octave, G = 3-octave fbm.
 * Built once per page (~260k texels from small random lattices, a few tens of milliseconds).
 */
export function bakedNoise3D(): THREE.Data3DTexture {
  if (noiseTex) return noiseTex;
  const N = NOISE_RES;
  // random lattices per octave (periods 8, 16, 32 cells), deterministic
  let s = 0x9e3779b9;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const lattice = (p: number) => {
    const a = new Float32Array(p * p * p);
    for (let i = 0; i < a.length; i++) a[i] = rand();
    return a;
  };
  const periods = [NOISE_CELLS, NOISE_CELLS * 2, NOISE_CELLS * 4];
  const lats = periods.map(lattice);
  const fade = (t: number) => t * t * (3 - 2 * t);
  const sample = (lat: Float32Array, P: number, x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = fade(x - xi), fy = fade(y - yi), fz = fade(z - zi);
    const at = (i: number, j: number, k: number) => lat[(((i % P) + P) % P) + ((((j % P) + P) % P) + (((k % P) + P) % P) * P) * P];
    const x0 = xi, x1 = xi + 1, y0 = yi, y1 = yi + 1, z0 = zi, z1 = zi + 1;
    const c00 = at(x0, y0, z0) + (at(x1, y0, z0) - at(x0, y0, z0)) * fx;
    const c10 = at(x0, y1, z0) + (at(x1, y1, z0) - at(x0, y1, z0)) * fx;
    const c01 = at(x0, y0, z1) + (at(x1, y0, z1) - at(x0, y0, z1)) * fx;
    const c11 = at(x0, y1, z1) + (at(x1, y1, z1) - at(x0, y1, z1)) * fx;
    const c0 = c00 + (c10 - c00) * fy;
    const c1 = c01 + (c11 - c01) * fy;
    return c0 + (c1 - c0) * fz;
  };
  const data = new Uint8Array(N * N * N * 2);
  const k = NOISE_CELLS / N;
  let o = 0;
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const px = (x + 0.5) * k, py = (y + 0.5) * k, pz = (z + 0.5) * k;
        const n1 = sample(lats[0], periods[0], px, py, pz);
        const n2 = sample(lats[1], periods[1], px * 2, py * 2, pz * 2);
        const n3 = sample(lats[2], periods[2], px * 4, py * 4, pz * 4);
        const f = (0.5 * n1 + 0.25 * n2 + 0.125 * n3) / 0.875;
        data[o++] = Math.round(n1 * 255);
        data[o++] = Math.round(f * 255);
      }
    }
  }
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RGFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  noiseTex = t;
  return t;
}

// ───────────────────────────── shared GLSL ─────────────────────────────

/** Camera ray reconstruction + depth helpers. Needs <packing>. */
export const RAY_GLSL = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform float uNear;
uniform float uFar;
uniform float uTime;
vec3 viewDir(vec2 uv) {
  vec4 vp = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  return normalize(vp.xyz / vp.w);
}
float linearZ(float depth) { return -perspectiveDepthToViewZ(depth, uNear, uFar); }
/** Distance along the (normalised) view ray to the scene surface; 1e6 for sky. */
float rayDistance(float depth, vec3 dirView) {
  return depth < 0.99999 ? perspectiveDepthToViewZ(depth, uNear, uFar) / dirView.z : 1e6;
}
`;

/** Height fog + volume upsampling, used by the composite (and the half-res prepass). */
export const FOG_GLSL = /* glsl */ `
uniform sampler3D tNoise;
uniform float uHFDensity;
uniform float uHFBase;
uniform float uHFFalloff;
uniform float uHFNoise;
uniform vec3 uFogColor;
uniform float uSun;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform sampler2D tVol;
uniform vec2 uVolRes;
vec3 heightFog(vec3 rgb, vec3 dir, float sceneDist) {
  float dist = min(sceneDist, uFar * 4.0);
  float h0 = uCamPos.y - uHFBase;
  float fdy = uHFFalloff * dir.y;
  float integ = exp(-uHFFalloff * h0) * (abs(fdy) > 1e-4 ? (1.0 - exp(-fdy * dist)) / fdy : dist);
  vec3 wp = uCamPos + dir * min(dist, 120.0);
  float n = texture(tNoise, vec3(wp.xz * 0.06 + uTime * vec2(0.03, 0.017), uTime * 0.02) * ${(1 / NOISE_CELLS).toFixed(6)}).r;
  float dens = uHFDensity * max(0.0, 1.0 + (n - 0.5) * 2.0 * uHFNoise);
  float amount = 1.0 - exp(-dens * integ);
  float sun = pow(max(dot(dir, uSunDir), 0.0), 8.0) * uSun;
  return mix(rgb, uFogColor + uSunColor * sun, clamp(amount, 0.0, 1.0));
}
/** Depth-aware upsample of the low-resolution volume buffer (rgb = in-scatter, a = transmittance). */
vec4 volumesAt(vec2 uv, float linZ) {
  vec2 p = uv * uVolRes - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  vec4 plain = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(float(i - (i / 2) * 2), float(i / 2));
    vec2 c = (b + o + 0.5) / uVolRes;
    float bw = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y);
    vec4 v = texture(tVol, c);
    float dz = linearZ(texture(tDepth, c).x);
    float rel = abs(dz - linZ) / max(linZ, 0.05);
    float w = bw / (0.01 + rel);
    acc += v * w;
    wsum += w;
    plain += v * bw;
  }
  return wsum > 1e-4 ? acc / wsum : plain;
}
`;

// ───────────────────────────── volume march ─────────────────────────────

const VOL_FRAG = /* glsl */ `
#include <packing>
#define MAXV ${MAX_VOLUMES}
${RAY_GLSL}
uniform sampler3D tNoise;
uniform float uStepScale;
uniform float uFrame;
uniform int uVolCount;
uniform mat4 uVolInv[MAXV];
uniform vec3 uVolSize[MAXV];
uniform vec4 uVolColor[MAXV];
uniform vec4 uVolA[MAXV];
uniform vec4 uVolB[MAXV];
uniform vec4 uVolWind[MAXV];
uniform vec3 uVolLightDir[MAXV];
uniform vec3 uVolLightColor[MAXV];
varying vec2 vUv;
float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.566 * pow(max(1e-4, 1.0 + g2 - 2.0 * g * c), 1.5));
}
void main() {
  vec3 dirView = viewDir(vUv);
  vec3 dir = normalize((uCamWorld * vec4(dirView, 0.0)).xyz);
  float sceneDist = rayDistance(texture(tDepth, vUv).x, dirView);
  // interleaved gradient noise + golden-ratio offset per frame: even dithering of the step offsets
  // in space and (with temporal accumulation) in time
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float jitter = fract(ign + uFrame * 0.61803399);
  vec3 Lacc = vec3(0.0);
  float Tacc = 1.0;
  for (int v = 0; v < MAXV; v++) {
    if (v >= uVolCount) break;
    vec3 o = (uVolInv[v] * vec4(uCamPos, 1.0)).xyz;
    vec3 d = (uVolInv[v] * vec4(dir, 0.0)).xyz;
    vec3 inv = 1.0 / d;
    vec3 ta = (-0.5 - o) * inv;
    vec3 tb = (0.5 - o) * inv;
    vec3 tmn = min(ta, tb);
    vec3 tmx = max(ta, tb);
    float t0 = max(max(max(tmn.x, tmn.y), tmn.z), 0.0);
    float t1 = min(min(min(tmx.x, tmx.y), tmx.z), sceneDist);
    if (t1 <= t0) continue;
    vec4 A = uVolA[v];
    vec4 B = uVolB[v];
    vec3 size = uVolSize[v];
    int steps = int(max(4.0, uVolWind[v].w * uStepScale));
    float dt = (t1 - t0) / float(steps);
    float T = 1.0;
    vec3 L = vec3(0.0);
    float phase = hg(dot(dir, uVolLightDir[v]), B.y);
    vec3 windOff = uVolWind[v].xyz * uTime;
    vec3 lit = uVolColor[v].rgb * (uVolLightColor[v] * phase * 6.0);
    vec3 amb = uVolColor[v].rgb * B.w;
    float invEdge = 1.0 / max(B.x, 1e-3);
    for (int k = 0; k < 160; k++) {
      if (k >= steps) break;
      float t = t0 + (float(k) + jitter) * dt;
      vec3 lp = o + d * t;
      vec3 e3 = 0.5 - abs(lp);
      float edge = clamp(min(min(e3.x, e3.y), e3.z) * invEdge, 0.0, 1.0);
      edge = edge * edge * (3.0 - 2.0 * edge);
      float h = clamp(lp.y + 0.5, 0.0, 1.0);
      float n = texture(tNoise, (lp * size - windOff) * A.y * ${(1 / NOISE_CELLS).toFixed(6)}).g;
      float shaped = clamp((n - 0.32) * 2.4, 0.0, 1.0) * 1.5;
      float dens = A.x * mix(1.0, shaped, A.z) * exp(-A.w * h * 3.0) * edge;
      if (dens <= 1e-5) continue;
      float ts = exp(-dens * dt);
      float shadow = exp(-B.z * dens * (1.0 - h) * size.y * 0.25);
      L += T * (1.0 - ts) * (amb + lit * shadow);
      T *= ts;
      if (T < 0.02) break;
    }
    // compose this volume over the previous ones (same order as authored)
    float a = uVolColor[v].a;
    float tv = 1.0 - a + a * T;
    Lacc = Lacc * tv + a * L;
    Tacc *= tv;
    if (Tacc < 0.01) break;
  }
  gl_FragColor = vec4(Lacc, Tacc);
}`;

export const FULLSCREEN_VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/**
 * Temporal accumulation of the volume march (TAA-style): the current, sparsely sampled march is
 * blended with last frame's result reprojected through the scene depth, and the history is clamped
 * to the current 3×3 neighbourhood so moving fog and camera cuts do not ghost.
 */
const RESOLVE_FRAG = /* glsl */ `
#include <packing>
${RAY_GLSL}
uniform sampler2D tCur;
uniform sampler2D tHist;
uniform mat4 uPrevViewProj;
uniform vec2 uTexel;
uniform float uBlend;
varying vec2 vUv;
void main() {
  vec4 cur = texture2D(tCur, vUv);
  vec4 mn = cur;
  vec4 mx = cur;
  for (int i = 0; i < 9; i++) {
    if (i == 4) continue;
    vec2 o = vec2(float(i - (i / 3) * 3) - 1.0, float(i / 3) - 1.0);
    vec4 s = texture2D(tCur, vUv + o * uTexel);
    mn = min(mn, s);
    mx = max(mx, s);
  }
  vec3 dv = viewDir(vUv);
  vec3 dir = normalize((uCamWorld * vec4(dv, 0.0)).xyz);
  float sd = min(rayDistance(texture2D(tDepth, vUv).x, dv), 80.0);
  vec4 prev = uPrevViewProj * vec4(uCamPos + dir * sd, 1.0);
  vec2 puv = prev.xy / prev.w * 0.5 + 0.5;
  if (prev.w <= 0.0 || puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) {
    gl_FragColor = cur;
    return;
  }
  vec4 hist = clamp(texture2D(tHist, puv), mn, mx);
  gl_FragColor = mix(hist, cur, uBlend);
}`;

/** Sets the camera/ray uniforms shared by every atmosphere-aware pass. */
export function setRayUniforms(u: Record<string, THREE.IUniform>, camera: THREE.Camera, depth: THREE.Texture | null, time: number) {
  const cam = camera as THREE.PerspectiveCamera;
  u.tDepth.value = depth;
  (u.uProjInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
  (u.uCamWorld.value as THREE.Matrix4).copy(cam.matrixWorld);
  (u.uCamPos.value as THREE.Vector3).setFromMatrixPosition(cam.matrixWorld);
  u.uNear.value = cam.near;
  u.uFar.value = cam.far;
  u.uTime.value = time;
}

export function rayUniforms(): Record<string, THREE.IUniform> {
  return {
    tDepth: { value: null },
    uProjInv: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uCamPos: { value: new THREE.Vector3() },
    uNear: { value: 0.1 },
    uFar: { value: 500 },
    uTime: { value: 0 },
  };
}

export function fogUniforms(): Record<string, THREE.IUniform> {
  return {
    tNoise: { value: null },
    uHFDensity: { value: 0.03 },
    uHFBase: { value: 0 },
    uHFFalloff: { value: 0.15 },
    uHFNoise: { value: 0.3 },
    uFogColor: { value: new THREE.Color() },
    uSun: { value: 0 },
    uSunColor: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 0.3, -1) },
    tVol: { value: null },
    uVolRes: { value: new THREE.Vector2(1, 1) },
  };
}

const tmpColor = new THREE.Color();
const tmpDir = new THREE.Vector3();

/** Copies the environment's height-fog settings into fog uniforms. */
export function setFogUniforms(u: Record<string, THREE.IUniform>, env: Record<string, unknown>) {
  u.tNoise.value = bakedNoise3D();
  u.uHFDensity.value = env.fogDensity;
  u.uHFBase.value = env.heightFogBase;
  u.uHFFalloff.value = Math.max(0.001, env.heightFogFalloff as number);
  u.uHFNoise.value = env.heightFogNoise;
  (u.uFogColor.value as THREE.Color).copy(tmpColor.set(env.fogColor as string).convertSRGBToLinear());
  u.uSun.value = env.fogSun;
  (u.uSunColor.value as THREE.Color).copy(tmpColor.set(env.fogSunColor as string).convertSRGBToLinear());
  const d = (env.fogSunDirection as [number, number, number]) ?? [0, 0.3, -1];
  (u.uSunDir.value as THREE.Vector3).copy(tmpDir.set(d[0], d[1], d[2]).normalize());
}

/**
 * Transmittance (0..1) of the height fog between `from` and `to`, matching the shader with the
 * noise at its thinnest. Used on the CPU to cull objects that are completely fogged out.
 */
export function heightFogTransmittance(env: Record<string, unknown>, from: THREE.Vector3, to: THREE.Vector3): number {
  const dens = (env.fogDensity as number) * Math.max(0, 1 - (env.heightFogNoise as number));
  if (dens <= 0) return 1;
  const fall = Math.max(0.001, env.heightFogFalloff as number);
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-4) return 1;
  const h0 = from.y - (env.heightFogBase as number);
  const fdy = (fall * dy) / dist;
  const integ = Math.exp(-fall * h0) * (Math.abs(fdy) > 1e-4 ? (1 - Math.exp(-fdy * dist)) / fdy : dist);
  return Math.exp(-dens * integ);
}

/** Ray-marches the fog volumes into a reduced-resolution target, optionally accumulated over frames. */
export class VolumePass {
  material: THREE.ShaderMaterial;
  /** Raw march of the current frame. */
  target: THREE.WebGLRenderTarget;
  /**
   * Temporal accumulation: march ~40% of the steps per frame and blend with the reprojected
   * history (for continuous rendering; single-frame captures keep it off).
   */
  temporal = false;
  private quad: FullScreenQuad;
  private frame = 0;
  private hist: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private histIdx = 0;
  private hasHistory = false;
  private prevViewProj = new THREE.Matrix4();
  private viewProj = new THREE.Matrix4();
  private resolve: THREE.ShaderMaterial;
  private resolveQuad: FullScreenQuad;

  /** The texture the composite should read (accumulated when temporal, raw otherwise). */
  get output(): THREE.WebGLRenderTarget {
    return this.temporal ? this.hist[this.histIdx] : this.target;
  }

  /** The pass's shader materials (for precompilation). */
  materials(): THREE.ShaderMaterial[] {
    return [this.material, this.resolve];
  }

  /** Drops the accumulated history (camera cut, resize, volumes appearing). */
  resetHistory() {
    this.hasHistory = false;
  }

  constructor() {
    const arr = <T>(f: () => T) => Array.from({ length: MAX_VOLUMES }, f);
    this.material = new THREE.ShaderMaterial({
      name: 'TkVolumes',
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: VOL_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...rayUniforms(),
        tNoise: { value: null },
        uStepScale: { value: 1 },
        uFrame: { value: 0 },
        uVolCount: { value: 0 },
        uVolInv: { value: arr(() => new THREE.Matrix4()) },
        uVolSize: { value: arr(() => new THREE.Vector3(1, 1, 1)) },
        uVolColor: { value: arr(() => new THREE.Vector4(1, 1, 1, 1)) },
        uVolA: { value: arr(() => new THREE.Vector4()) },
        uVolB: { value: arr(() => new THREE.Vector4()) },
        uVolWind: { value: arr(() => new THREE.Vector4()) },
        uVolLightDir: { value: arr(() => new THREE.Vector3(0, 1, 0)) },
        uVolLightColor: { value: arr(() => new THREE.Color(1, 1, 1)) },
      },
    });
    this.quad = new FullScreenQuad(this.material);
    const rtOpts = { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter };
    this.target = new THREE.WebGLRenderTarget(1, 1, rtOpts);
    const histOpts = { ...rtOpts, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter };
    this.hist = [new THREE.WebGLRenderTarget(1, 1, histOpts), new THREE.WebGLRenderTarget(1, 1, histOpts)];
    this.resolve = new THREE.ShaderMaterial({
      name: 'TkVolumeResolve',
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: RESOLVE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: { ...rayUniforms(), tCur: { value: null }, tHist: { value: null }, uPrevViewProj: { value: new THREE.Matrix4() }, uTexel: { value: new THREE.Vector2() }, uBlend: { value: 1 } },
    });
    this.resolveQuad = new FullScreenQuad(this.resolve);
  }

  setSize(w: number, h: number) {
    if (this.target.width === w && this.target.height === h) return;
    this.target.setSize(w, h);
    for (const t of this.hist) t.setSize(w, h);
    this.hasHistory = false;
  }

  private clearColor = new THREE.Color();

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, depth: THREE.Texture, volumes: VolumeUniform[], time: number, stepScale: number) {
    if (!volumes.length) {
      // nothing in view: no in-scatter, full transmittance
      renderer.getClearColor(this.clearColor);
      const a = renderer.getClearAlpha();
      renderer.setRenderTarget(this.output);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
      renderer.setClearColor(this.clearColor, a);
      this.hasHistory = false;
      return;
    }
    const u = this.material.uniforms;
    setRayUniforms(u, camera, depth, time);
    u.tNoise.value = bakedNoise3D();
    u.uStepScale.value = stepScale * (this.temporal ? 0.4 : 1);
    u.uFrame.value = this.frame++ % 64;
    const n = Math.min(MAX_VOLUMES, volumes.length);
    u.uVolCount.value = n;
    for (let i = 0; i < n; i++) {
      const v = volumes[i];
      u.uVolInv.value[i].copy(v.inv);
      u.uVolSize.value[i].copy(v.size);
      u.uVolColor.value[i].set(v.color.r, v.color.g, v.color.b, v.opacity);
      u.uVolA.value[i].set(v.density, v.noiseScale, v.noiseStrength, v.heightFalloff);
      u.uVolB.value[i].set(v.edgeFade, v.g, v.absorption, v.ambient);
      u.uVolWind.value[i].set(v.wind.x, v.wind.y, v.wind.z, v.steps);
      u.uVolLightDir.value[i].copy(v.lightDir);
      u.uVolLightColor.value[i].copy(v.lightColor);
    }
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
    if (!this.temporal) return;
    // resolve: blend with last frame's accumulated result, reprojected
    const cam = camera as THREE.PerspectiveCamera;
    this.viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const r = this.resolve.uniforms;
    setRayUniforms(r, camera, depth, time);
    const prev = this.hist[this.histIdx];
    const next = this.hist[1 - this.histIdx];
    r.tCur.value = this.target.texture;
    r.tHist.value = prev.texture;
    (r.uPrevViewProj.value as THREE.Matrix4).copy(this.hasHistory ? this.prevViewProj : this.viewProj);
    (r.uTexel.value as THREE.Vector2).set(1 / this.target.width, 1 / this.target.height);
    r.uBlend.value = this.hasHistory ? 0.2 : 1;
    renderer.setRenderTarget(next);
    this.resolveQuad.render(renderer);
    this.histIdx = 1 - this.histIdx;
    this.prevViewProj.copy(this.viewProj);
    this.hasHistory = true;
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
    this.target.dispose();
    for (const t of this.hist) t.dispose();
    this.resolve.dispose();
    this.resolveQuad.dispose();
  }
}
