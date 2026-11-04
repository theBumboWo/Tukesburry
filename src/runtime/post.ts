/**
 * Post-processing pipeline driven by scene environment settings, post-process volumes and the
 * quality tier.
 *
 * Frame layout (only the stages that are enabled run):
 *   1. scene        → sceneRT (HDR colour + depth texture), at renderScale × canvas resolution
 *   2. volumes      → volume RT (1/2, 1/3 or 1/4 res): ray-marched fog volumes (atmosphere.ts)
 *   3. half         → halfRT (1/2 res): fogged colour + circle of confusion, the shared source
 *                     for depth of field and bloom (only when one of them is on)
 *   4. dof          → dofRT (1/2 res): single-pass spiral gather using the depth texture
 *                     (no second scene render, unlike three's BokehPass)
 *   5. bloom        → dual-filter downsample/upsample chain from 1/2 to 1/32 res
 *   6. composite    → canvas: height fog + depth-aware volume upsample + DOF mix + bloom +
 *                     exposure/tone mapping + sRGB + grading, vignette, grain, chromatic aberration
 *                     in ONE full-resolution pass.
 * When no effect is active the scene renders straight to the canvas.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { FOG_GLSL, FULLSCREEN_VERT, RAY_GLSL, VolumePass, fogUniforms, rayUniforms, setFogUniforms, setRayUniforms, type VolumeUniform } from './atmosphere';
import type { Quality, SceneRuntime } from './scene';

const TONE_DEFINES: [THREE.ToneMapping, string][] = [
  [THREE.LinearToneMapping, 'LINEAR_TONE_MAPPING'],
  [THREE.ReinhardToneMapping, 'REINHARD_TONE_MAPPING'],
  [THREE.CineonToneMapping, 'CINEON_TONE_MAPPING'],
  [THREE.ACESFilmicToneMapping, 'ACES_FILMIC_TONE_MAPPING'],
  [THREE.AgXToneMapping, 'AGX_TONE_MAPPING'],
  [THREE.NeutralToneMapping, 'NEUTRAL_TONE_MAPPING'],
];

/** Shared fog evaluation for the half-res prepass and the composite. */
const APPLY_FOG = /* glsl */ `
vec3 applyAtmosphere(vec3 rgb, vec2 uv, float depth) {
  #if defined(HEIGHT_FOG) || defined(VOLUMES)
    vec3 dv = viewDir(uv);
    float sd = rayDistance(depth, dv);
  #endif
  #ifdef HEIGHT_FOG
    vec3 dir = normalize((uCamWorld * vec4(dv, 0.0)).xyz);
    rgb = heightFog(rgb, dir, sd);
  #endif
  #ifdef VOLUMES
    vec4 vol = volumesAt(uv, linearZ(depth));
    rgb = rgb * vol.a + vol.rgb;
  #endif
  return rgb;
}
float cocPixels(float depth) {
  float z = linearZ(depth);
  return min(abs(uFocus - z) * uAperture, uMaxBlur) * uCocScale;
}
`;

const HALF_FRAG = /* glsl */ `
#include <packing>
${RAY_GLSL}
${FOG_GLSL}
uniform sampler2D tScene;
uniform float uFocus;
uniform float uAperture;
uniform float uMaxBlur;
uniform float uCocScale;
varying vec2 vUv;
${APPLY_FOG}
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float depth = texture2D(tDepth, vUv).x;
  c = applyAtmosphere(c, vUv, depth);
  gl_FragColor = vec4(c, cocPixels(depth));
}`;

/** Spiral gather (after Dennis Gustafsson's single-pass bokeh), sized by the per-pixel circle of confusion. */
const DOF_FRAG = /* glsl */ `
uniform sampler2D tHalf;
uniform vec2 uTexel;
uniform float uMaxRadius;
varying vec2 vUv;
const float GOLDEN = 2.39996323;
void main() {
  vec4 centre = texture2D(tHalf, vUv);
  float cs = centre.a;
  vec3 col = centre.rgb;
  float tot = 1.0;
  if (cs < 0.25) { gl_FragColor = centre; return; }
  float radius = 0.5;
  // radius² grows by 2k per tap, so 28 taps always reach the largest blur radius
  float k = max(0.5, uMaxRadius * uMaxRadius / 56.0);
  for (int i = 0; i < 28; i++) {
    float ang = float(i) * GOLDEN;
    radius += k / radius;
    if (radius > uMaxRadius) break;
    vec4 s = texture2D(tHalf, vUv + vec2(cos(ang), sin(ang)) * uTexel * radius);
    float ss = s.a;
    // a sharper sample behind a blurred centre may not bleed further than twice the centre's size
    if (ss > cs) ss = clamp(ss, 0.0, cs * 2.0);
    float m = smoothstep(radius - 0.5, radius + 0.5, ss);
    col += mix(col / tot, s.rgb, m);
    tot += 1.0;
  }
  gl_FragColor = vec4(col / tot, cs);
}`;

const BLOOM_PRE_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-0.5, -0.5)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.5, -0.5)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2(-0.5, 0.5)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.5, 0.5)).rgb;
  c *= 0.25;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor = vec4(c * smoothstep(uThreshold, uThreshold + 0.05, l), 1.0);
}`;

/** Dual-filter (Kawase) downsample: centre + 4 diagonal taps. */
const BLOOM_DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c * 0.125, 1.0);
}`;

/** Dual-filter upsample (8-tap tent), added onto the next larger level. */
const BLOOM_UP_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uWeight;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-2.0, 0.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(2.0, 0.0)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2(0.0, -2.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.0, 2.0)).rgb;
  c += (texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
      + texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb) * 2.0;
  gl_FragColor = vec4(c * (uWeight / 12.0), 1.0);
}`;

const COMPOSITE_FRAG = /* glsl */ `
#include <packing>
${RAY_GLSL}
${FOG_GLSL}
#include <tonemapping_pars_fragment>
uniform sampler2D tScene;
uniform sampler2D tDof;
uniform sampler2D tBloom;
uniform float uFocus;
uniform float uAperture;
uniform float uMaxBlur;
uniform float uCocScale;
uniform float uBloomStrength;
uniform float uDof;
uniform float uSaturation, uContrast, uBrightness, uVignette, uGrain, uGrainSize, uAspect, uMono, uCA;
uniform vec3 uTint, uShadows, uHighlights;
uniform vec2 uRes;
varying vec2 vUv;
${APPLY_FOG}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
void main() {
  vec2 d = vUv - 0.5;
  vec3 c = texture2D(tScene, vUv).rgb;
  #if defined(GRADING)
    if (uCA > 0.0) {
      c.r = texture2D(tScene, vUv + d * uCA).r;
      c.b = texture2D(tScene, vUv - d * uCA).b;
    }
  #endif
  float depth = texture2D(tDepth, vUv).x;
  c = applyAtmosphere(c, vUv, depth);
  // DOF and bloom are uniform switches (not defines) so the adaptive-quality ladder never recompiles
  if (uDof > 0.5) {
    vec4 blurred = texture2D(tDof, vUv);
    float coc = cocPixels(depth);
    c = mix(c, blurred.rgb, clamp(coc * 0.5 - 0.25, 0.0, 1.0));
  }
  if (uBloomStrength > 0.0) c += texture2D(tBloom, vUv).rgb * uBloomStrength;
  // three's tone-mapping operators apply toneMappingExposure themselves
  #if defined(LINEAR_TONE_MAPPING)
    c = LinearToneMapping(c);
  #elif defined(REINHARD_TONE_MAPPING)
    c = ReinhardToneMapping(c);
  #elif defined(CINEON_TONE_MAPPING)
    c = CineonToneMapping(c);
  #elif defined(ACES_FILMIC_TONE_MAPPING)
    c = ACESFilmicToneMapping(c);
  #elif defined(AGX_TONE_MAPPING)
    c = AgXToneMapping(c);
  #elif defined(NEUTRAL_TONE_MAPPING)
    c = NeutralToneMapping(c);
  #endif
  vec4 outc = sRGBTransferOETF(vec4(c, 1.0));
  vec3 col = outc.rgb;
  #ifdef GRADING
    col *= uTint;
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l), col, uSaturation * (1.0 - uMono));
    col *= mix(uShadows, uHighlights, smoothstep(0.0, 1.0, l));
    col = (col - 0.5) * uContrast + 0.5 + uBrightness;
    vec2 dv = d * vec2(uAspect, 1.0);
    col *= 1.0 - uVignette * smoothstep(0.25, 0.95, length(dv) * 1.1);
    vec2 gp = floor(vUv * uRes / uGrainSize);
    float g = hash(gp + fract(uTime * 7.31) * 100.0) - 0.5;
    col += g * uGrain * (1.0 - l * 0.5);
  #endif
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  #ifdef WRITE_DEPTH
    // editor: hand the scene depth to the canvas so gizmos drawn afterwards are occluded correctly
    gl_FragDepth = depth;
  #endif
}`;

function target(w: number, h: number, linear = true) {
  const f = linear ? THREE.LinearFilter : THREE.NearestFilter;
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: f, magFilter: f });
}

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, name: string) {
  // toneMapped:false keeps three from injecting its own tone-mapping chunk (the composite includes it itself)
  const material = new THREE.ShaderMaterial({ name, vertexShader: FULLSCREEN_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
  return { material, quad: new FullScreenQuad(material) };
}

const BLOOM_LEVELS = 6;

/** Optional per-stage GPU timing (EXT_disjoint_timer_query_webgl2), for profiling only. */
class StageTimer {
  private gl: WebGL2RenderingContext;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private pending: { name: string; q: WebGLQuery }[] = [];
  private open: string | null = null;
  readonly totals = new Map<string, { ms: number; n: number }>();

  constructor(renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  stage(name: string | null) {
    if (!this.ext) return;
    const gl = this.gl;
    if (this.open) gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.open = null;
    if (name) {
      const q = gl.createQuery()!;
      gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
      this.pending.push({ name, q });
      this.open = name;
    }
  }

  collect() {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    this.pending = this.pending.filter(({ name, q }) => {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
      if (!disjoint) {
        const t = this.totals.get(name) ?? { ms: 0, n: 0 };
        t.ms += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        t.n++;
        this.totals.set(name, t);
      }
      gl.deleteQuery(q);
      return false;
    });
  }
}

export class PostPipeline {
  private sceneRT: THREE.WebGLRenderTarget;
  private volumes = new VolumePass();
  private halfRT = target(1, 1);
  private dofRT = target(1, 1);
  private bloomRTs = Array.from({ length: BLOOM_LEVELS }, () => target(1, 1));
  private half = pass(HALF_FRAG, { ...rayUniforms(), ...fogUniforms(), tScene: { value: null }, uFocus: { value: 8 }, uAperture: { value: 0 }, uMaxBlur: { value: 0 }, uCocScale: { value: 1 } }, 'TkHalf');
  private dof = pass(DOF_FRAG, { tHalf: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaxRadius: { value: 8 } }, 'TkDof');
  private bloomPre = pass(BLOOM_PRE_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0.85 } }, 'TkBloomPre');
  private bloomDown = pass(BLOOM_DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, 'TkBloomDown');
  private bloomUp = pass(BLOOM_UP_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } }, 'TkBloomUp');
  private composite = pass(
    COMPOSITE_FRAG,
    {
      ...rayUniforms(),
      ...fogUniforms(),
      tScene: { value: null },
      tDof: { value: null },
      tBloom: { value: null },
      uFocus: { value: 8 },
      uAperture: { value: 0 },
      uMaxBlur: { value: 0 },
      uCocScale: { value: 1 },
      uBloomStrength: { value: 0 },
      uDof: { value: 0 },
      toneMappingExposure: { value: 1 },
      uSaturation: { value: 1 },
      uContrast: { value: 1 },
      uBrightness: { value: 0 },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uShadows: { value: new THREE.Color(1, 1, 1) },
      uHighlights: { value: new THREE.Color(1, 1, 1) },
      uMono: { value: 0 },
      uCA: { value: 0 },
      uVignette: { value: 0.25 },
      uGrain: { value: 0.03 },
      uGrainSize: { value: 1 },
      uAspect: { value: 1 },
      uRes: { value: new THREE.Vector2(1, 1) },
    },
    'TkComposite',
  );
  private width = 1;
  private height = 1;
  /** Internal resolution relative to the canvas (dynamic resolution; the composite upscales). */
  renderScale = 1;
  /** Write the scene depth into the canvas depth buffer (editor: gizmos are drawn after post). */
  writeDepth = false;
  /** Fog-volume resolution divisor (2 = half res); null picks it from the quality tier. */
  volumeDivisor: number | null = null;
  /** Accumulate the fog-volume march over frames (continuous rendering only, not captures). */
  set temporal(v: boolean) {
    this.volumes.temporal = v;
  }
  get temporal() {
    return this.volumes.temporal;
  }
  private frameTimer: { gl: WebGL2RenderingContext; ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; queries: WebGLQuery[]; ms: number[] } | null = null;
  /**
   * Measures whole-frame GPU time with one timer query per frame (when the browser exposes
   * EXT_disjoint_timer_query_webgl2). Used by the adaptive-quality controller.
   */
  measureGpu() {
    if (this.frameTimer) return true;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension?.('EXT_disjoint_timer_query_webgl2');
    if (!ext) return false;
    this.frameTimer = { gl, ext, queries: [], ms: [] };
    return true;
  }
  /** True when whole-frame GPU timing is active (see measureGpu). */
  get hasGpuTimer() {
    return !!this.frameTimer;
  }
  /** The last ~240 measured frame GPU times (diagnostics). */
  readonly gpuHistory: number[] = [];
  /** GPU milliseconds of recent frames (drained on read); empty when unmeasured. */
  takeGpuTimes(): number[] {
    const t = this.frameTimer;
    if (!t) return [];
    const out = t.ms;
    t.ms = [];
    return out;
  }
  private gpuBegin() {
    const t = this.frameTimer;
    if (!t || this.timer) return false;
    const { gl, ext } = t;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    t.queries = t.queries.filter((q) => {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
        if (!disjoint) {
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        t.ms.push(ms);
        this.gpuHistory.push(ms);
        if (this.gpuHistory.length > 240) this.gpuHistory.shift();
      }
      gl.deleteQuery(q);
      return false;
    });
    if (t.queries.length > 6) return false;
    const q = gl.createQuery()!;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    t.queries.push(q);
    return true;
  }
  private gpuEnd(open: boolean) {
    if (open && this.frameTimer) this.frameTimer.gl.endQuery(this.frameTimer.ext.TIME_ELAPSED_EXT);
  }
  /** Profiling aid: features to force off ('atmo', 'volumes', 'bloom', 'dof', 'grading', 'shadows'). */
  debugDisable = new Set<string>();
  private sizes = { sw: 0, sh: 0, vd: 0 };
  /** Set to a StageTimer-backed profiler with enableTimings(); null in normal use. */
  private timer: StageTimer | null = null;

  /** Starts per-stage GPU timing; read the averages with timings(). */
  enableTimings() {
    this.timer ??= new StageTimer(this.renderer);
    this.timer.totals.clear();
  }

  timings(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.timer?.totals ?? []) out[k] = +(v.ms / Math.max(1, v.n)).toFixed(3);
    return out;
  }

  constructor(private renderer: THREE.WebGLRenderer, public quality: Quality) {
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.sceneRT.depthTexture = new THREE.DepthTexture(1, 1);
    this.sceneRT.depthTexture.type = THREE.UnsignedIntType;
  }

  setSize(w: number, h: number) {
    this.width = w;
    this.height = h;
  }

  /**
   * Compiles every scene material up front, including currently invisible ones (stars, rain,
   * smoke at opacity 0), with the same render-target settings the pipeline uses, so nothing
   * stalls on a shader compile the first time it appears while scrolling. Uses parallel shader
   * compilation where available.
   */
  async precompile(rt: SceneRuntime, camera: THREE.Camera) {
    const renderer = this.renderer;
    rt.configureRenderer(renderer);
    this.ensureSizes(this.volumeDivisor ?? 2);
    const prev = renderer.getRenderTarget();
    const jobs: Promise<unknown>[] = [];
    try {
      renderer.setRenderTarget(this.sceneRT);
      jobs.push(renderer.compileAsync(rt.scene, camera));
      // also the variant with every switchable light on (lights that are dark now light up later)
      const off = rt.toggledLights.filter((l) => !l.visible);
      if (off.length) {
        off.forEach((l) => (l.visible = true));
        jobs.push(renderer.compileAsync(rt.scene, camera));
        off.forEach((l) => (l.visible = false));
      }
      // every post stage too (with this scene's shader variants), so moving between quality
      // levels never compiles a shader mid-scroll; these render into half-float targets
      renderer.setRenderTarget(this.halfRT);
      const e = rt.env;
      const fogDefs: Record<string, string> = {};
      if (e.heightFog) fogDefs.HEIGHT_FOG = '';
      if (rt.hasFogVolumes()) fogDefs.VOLUMES = '';
      this.setDefines(this.half.material, fogDefs);
      const compDefs: Record<string, string> = { ...fogDefs };
      if (e.grading) compDefs.GRADING = '';
      const tone = TONE_DEFINES.find(([t]) => t === renderer.toneMapping);
      if (tone) compDefs[tone[1]] = '';
      this.setDefines(this.composite.material, compDefs);
      const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const geo = new THREE.PlaneGeometry(2, 2);
      for (const m of [this.half.material, this.dof.material, this.bloomPre.material, this.bloomDown.material, this.bloomUp.material, ...this.volumes.materials()]) {
        jobs.push(renderer.compileAsync(new THREE.Mesh(geo, m), quadCam));
      }
      renderer.setRenderTarget(null);
      jobs.push(renderer.compileAsync(new THREE.Mesh(geo, this.composite.material), quadCam));
    } finally {
      renderer.setRenderTarget(prev);
    }
    await Promise.allSettled(jobs);
  }

  /** Canvas size in device pixels. */
  private canvasPx() {
    const pr = this.renderer.getPixelRatio();
    return { cw: Math.max(1, Math.floor(this.width * pr)), ch: Math.max(1, Math.floor(this.height * pr)) };
  }

  private ensureSizes(volDiv: number) {
    const { cw, ch } = this.canvasPx();
    const sw = Math.max(1, Math.round(cw * this.renderScale));
    const sh = Math.max(1, Math.round(ch * this.renderScale));
    if (sw === this.sizes.sw && sh === this.sizes.sh && volDiv === this.sizes.vd) return;
    this.sizes = { sw, sh, vd: volDiv };
    this.sceneRT.setSize(sw, sh);
    this.volumes.setSize(Math.max(1, Math.ceil(sw / volDiv)), Math.max(1, Math.ceil(sh / volDiv)));
    const hw = Math.max(1, Math.ceil(sw / 2));
    const hh = Math.max(1, Math.ceil(sh / 2));
    this.halfRT.setSize(hw, hh);
    this.dofRT.setSize(hw, hh);
    // bloom levels at 1/2 … 1/32 of the frame, the same octaves as UnrealBloomPass
    let bw = hw;
    let bh = hh;
    for (const t of this.bloomRTs) {
      t.setSize(bw, bh);
      bw = Math.max(1, Math.ceil(bw / 2));
      bh = Math.max(1, Math.ceil(bh / 2));
    }
  }

  private setDefines(m: THREE.ShaderMaterial, defs: Record<string, string>) {
    const key = Object.keys(defs).sort().join(',');
    if ((m.userData.defKey as string | undefined) === key) return;
    m.userData.defKey = key;
    m.defines = defs;
    m.needsUpdate = true;
  }

  /** Renders `rt` from `camera`. Falls back to a direct render when no effects are active. */
  render(rt: SceneRuntime, camera: THREE.Camera, time: number) {
    const open = this.gpuBegin();
    try {
      this.renderFrame(rt, camera, time);
    } finally {
      this.gpuEnd(open);
    }
  }

  private renderFrame(rt: SceneRuntime, camera: THREE.Camera, time: number) {
    rt.applyVolumes(camera);
    const e = rt.env;
    const renderer = this.renderer;
    rt.configureRenderer(renderer);
    rt.faceCamera(camera);
    const off = this.debugDisable;
    rt.cull(camera, !off.has('atmo'));
    if (off.has('shadows')) renderer.shadowMap.enabled = false;
    const allowPost = this.quality !== 'low';
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const volumes = persp && rt.hasFogVolumes() && !off.has('atmo') && !off.has('volumes');
    const vols: VolumeUniform[] = volumes ? rt.volumeUniforms(camera) : [];
    // atmosphere stays on even on the low tier: the fog is part of the look, not an extra
    const heightFog = persp && !!e.heightFog && !off.has('atmo');
    const bloom = allowPost && !!e.bloom && (e.bloomStrength as number) > 0 && !off.has('bloom');
    const dof = this.quality === 'high' && !!e.dof && persp && (e.dofMaxBlur as number) > 0 && !off.has('dof');
    // grading is part of the look (monochrome, tints) and costs a few ALU ops in the composite: every tier keeps it
    const grading = !!e.grading && !off.has('grading');
    if (!bloom && !dof && !grading && !heightFog && !volumes) {
      renderer.setRenderTarget(null);
      renderer.render(rt.scene, camera);
      return;
    }
    const volDiv = this.volumeDivisor ?? (this.quality === 'high' ? 2 : this.quality === 'medium' ? 3 : 4);
    this.ensureSizes(volDiv);
    const { cw, ch } = this.canvasPx();

    const T = this.timer;
    T?.collect();
    // 1. scene (tone mapping is skipped by three when rendering into a target)
    T?.stage('scene');
    renderer.setRenderTarget(this.sceneRT);
    renderer.render(rt.scene, camera);
    const depth = this.sceneRT.depthTexture!;

    // 2. volumes at reduced resolution
    // (when every volume is off screen the target is just cleared; the shader variant stays the same)
    T?.stage('volumes');
    if (volumes) this.volumes.render(renderer, camera, depth, vols, time, this.quality === 'high' ? 1 : this.quality === 'medium' ? 0.7 : 0.5);

    const fogDefs: Record<string, string> = {};
    if (heightFog) fogDefs.HEIGHT_FOG = '';
    if (volumes) fogDefs.VOLUMES = '';
    const setFog = (u: Record<string, THREE.IUniform>) => {
      setRayUniforms(u, camera, depth, time);
      setFogUniforms(u, e);
      const vt = this.volumes.output;
      u.tVol.value = vt.texture;
      (u.uVolRes.value as THREE.Vector2).set(vt.width, vt.height);
    };
    // circle of confusion in scene-target pixels (BokehPass convention: blur in units of the frame width)
    const camProps = rt.cameraProps((camera.userData.tkId as string) ?? null);
    const focus = (camProps?.focusDistance as number) ?? 8;
    // BokehShader samples out to 0.4 × its blur value (in units of the frame width): match that radius
    const setCoc = (u: Record<string, THREE.IUniform>, pxWidth: number) => {
      u.uFocus.value = focus;
      u.uAperture.value = e.dofAperture;
      u.uMaxBlur.value = e.dofMaxBlur;
      u.uCocScale.value = pxWidth * 0.4;
    };

    // 3. half-resolution fogged source for DOF and bloom
    T?.stage('half');
    if (dof || bloom) {
      const u = this.half.material.uniforms;
      this.setDefines(this.half.material, fogDefs);
      setFog(u);
      u.tScene.value = this.sceneRT.texture;
      setCoc(u, this.halfRT.width);
      renderer.setRenderTarget(this.halfRT);
      this.half.quad.render(renderer);
    }

    // 4. depth of field
    T?.stage('dof');
    if (dof) {
      const u = this.dof.material.uniforms;
      u.tHalf.value = this.halfRT.texture;
      (u.uTexel.value as THREE.Vector2).set(1 / this.halfRT.width, 1 / this.halfRT.height);
      u.uMaxRadius.value = Math.min(24, (e.dofMaxBlur as number) * this.halfRT.width * 0.4 + 0.5);
      renderer.setRenderTarget(this.dofRT);
      this.dof.quad.render(renderer);
    }

    // 5. bloom
    T?.stage('bloom');
    if (bloom) {
      const pre = this.bloomPre.material.uniforms;
      pre.tSrc.value = this.halfRT.texture;
      (pre.uTexel.value as THREE.Vector2).set(1 / this.halfRT.width, 1 / this.halfRT.height);
      pre.uThreshold.value = e.bloomThreshold;
      renderer.setRenderTarget(this.bloomRTs[0]);
      this.bloomPre.quad.render(renderer);
      const dn = this.bloomDown.material.uniforms;
      for (let i = 1; i < BLOOM_LEVELS; i++) {
        const src = this.bloomRTs[i - 1];
        dn.tSrc.value = src.texture;
        (dn.uTexel.value as THREE.Vector2).set(0.5 / src.width, 0.5 / src.height);
        renderer.setRenderTarget(this.bloomRTs[i]);
        this.bloomDown.quad.render(renderer);
      }
      const up = this.bloomUp.material;
      up.blending = THREE.AdditiveBlending;
      up.transparent = true;
      const radius = e.bloomRadius as number;
      for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
        const src = this.bloomRTs[i];
        up.uniforms.tSrc.value = src.texture;
        (up.uniforms.uTexel.value as THREE.Vector2).set(0.5 / src.width, 0.5 / src.height);
        // UnrealBloomPass weighs its mips almost equally (radius 0.4 → 0.68…0.52); larger radius
        // shifts weight to the wide levels
        up.uniforms.uWeight.value = 0.75 + radius * 0.5;
        renderer.setRenderTarget(this.bloomRTs[i - 1]);
        renderer.autoClear = false;
        this.bloomUp.quad.render(renderer);
        renderer.autoClear = true;
      }
    }

    // 6. composite to the canvas
    const m = this.composite.material;
    const defs: Record<string, string> = { ...fogDefs };
    if (grading) defs.GRADING = '';
    if (this.writeDepth) defs.WRITE_DEPTH = '';
    m.depthWrite = this.writeDepth;
    m.depthTest = this.writeDepth;
    m.depthFunc = THREE.AlwaysDepth;
    const tone = TONE_DEFINES.find(([t]) => t === renderer.toneMapping);
    if (tone) defs[tone[1]] = '';
    this.setDefines(m, defs);
    const u = m.uniforms;
    setFog(u);
    u.tScene.value = this.sceneRT.texture;
    u.tDof.value = this.dofRT.texture;
    u.tBloom.value = this.bloomRTs[0].texture;
    setCoc(u, this.sceneRT.width);
    u.uBloomStrength.value = bloom ? (e.bloomStrength as number) * 0.62 : 0;
    u.uDof.value = dof ? 1 : 0;
    u.toneMappingExposure.value = renderer.toneMappingExposure;
    if (grading) {
      u.uSaturation.value = e.saturation;
      u.uContrast.value = e.contrast;
      u.uBrightness.value = e.brightness;
      (u.uTint.value as THREE.Color).set(e.tint as string);
      (u.uShadows.value as THREE.Color).set((e.shadowsTint as string) ?? '#ffffff');
      (u.uHighlights.value as THREE.Color).set((e.highlightsTint as string) ?? '#ffffff');
      u.uMono.value = e.monochrome ?? 0;
      u.uCA.value = e.chromaticAberration ?? 0;
      u.uVignette.value = e.vignette;
      u.uGrain.value = e.grain;
      u.uGrainSize.value = e.grainSize ?? 1;
      u.uAspect.value = this.width / Math.max(1, this.height);
      (u.uRes.value as THREE.Vector2).set(cw, ch);
    }
    T?.stage('composite');
    renderer.setRenderTarget(null);
    this.composite.quad.render(renderer);
    T?.stage(null);
  }

  dispose() {
    this.sceneRT.depthTexture?.dispose();
    this.sceneRT.dispose();
    this.volumes.dispose();
    for (const t of [this.halfRT, this.dofRT, ...this.bloomRTs]) t.dispose();
    for (const p of [this.half, this.dof, this.bloomPre, this.bloomDown, this.bloomUp, this.composite]) {
      p.material.dispose();
      p.quad.dispose();
    }
  }
}
