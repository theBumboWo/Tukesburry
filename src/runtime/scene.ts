/**
 * SceneRuntime turns a project scene into a live three.js scene graph.
 * The same class powers the editor viewports, the headless stillframe
 * renderer and the exported website, so what agents render is what visitors see.
 */
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LightProbeGenerator } from 'three/examples/jsm/lights/LightProbeGenerator.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { lerpValue, sampleClip } from '../core/animation';
import { worldMatrix } from '../core/math';
import { terrainHeight } from '../core/noise';
import { expandPrefabs } from '../core/prefabs';
import { heightFogTransmittance, type VolumeUniform } from './atmosphere';
import { type Built, buildForest, buildLensFlare, buildSmoke, buildStars, buildTerrain, buildWeather, lightningAt, type PlaceOn, plantPrototype, SHADOW_ONLY_LAYER, terrainParams } from './nature';
import { DEFAULT_THRESHOLDS, InstanceSet, type Prototype, lodFor, lodSlot, matricesFromRows, prototypeFromObject } from './instances';
import { TerrainView } from './terrain';
import { type Heightmap, type InstanceList, INSTANCE_STRIDE, type Splatmap, appendInstances, decodeHeightmap, decodeInstances, decodeSplatmap, emptyInstances, instanceRow, seeded } from '../core/terrain';
import { FONT_STACKS } from '../core/registry';
import type { AnimationClip, Asset, KeyValue, Material as MatDef, Project, Scene, SceneObject, Vec3 } from '../core/types';
import { type AssetUrl, loadBinary, loadGLTF, loadText, loadTexture, rng } from './loaders';

export type Quality = 'high' | 'medium' | 'low';

export interface RuntimeOptions {
  renderer: THREE.WebGLRenderer;
  assetUrl: AssetUrl;
  quality?: Quality;
  /** Editor mode: no ambient motion unless playing, markers always visible. */
  editor?: boolean;
  reducedMotion?: boolean;
  fonts?: { display: string; body: string; mono: string };
  onChange?: () => void;
}

export interface HotspotInfo {
  objectId: string;
  node: THREE.Object3D;
  props: Record<string, unknown>;
}

export interface AudioInfo {
  objectId: string;
  node: THREE.Object3D;
  props: Record<string, unknown>;
  asset: Asset;
}

const D2R = THREE.MathUtils.DEG2RAD;

/** Baked environment irradiance (spherical harmonics) by environment key; shared by every runtime. */
const SH_CACHE = new Map<string, THREE.SphericalHarmonics3>();
/** Baked (PMREM) environment maps per renderer and environment key. */
const ENV_CACHE = new WeakMap<THREE.WebGLRenderer, Map<string, THREE.WebGLRenderTarget>>();

interface Live {
  def: SceneObject;
  node: THREE.Group;
  /** Live transform (base or animated). */
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  props: Map<string, Record<string, unknown>>;
  updaters: Map<string, (props: Record<string, unknown>) => void>;
  meshes: THREE.Mesh[];
  /** Per-object material instance created when a material property is animated. */
  materialInstance?: THREE.Material;
  materialProps?: Record<string, unknown>;
  camera?: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  mixer?: THREE.AnimationMixer;
  /** Drives the model animation for an ambient time (speed, offset, loop mode or timeline). */
  animate?: (time: number) => void;
}

function softDiscTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const PARTICLE_VERT = /* glsl */ `
uniform float uTime; uniform float uSize; uniform float uSpeed; uniform float uPixelRatio; uniform float uViewport;
attribute float aSeed;
varying float vAlpha;
void main() {
  vec3 p = position;
  float t = uTime * uSpeed;
  p += vec3(sin(t * 0.7 + aSeed * 12.0), sin(t * 0.5 + aSeed * 7.0), cos(t * 0.6 + aSeed * 9.0)) * 0.35;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uSize * uPixelRatio * uViewport / max(0.001, -mv.z);
  vAlpha = 0.55 + 0.45 * sin(uTime * 1.7 + aSeed * 40.0);
}`;
const PARTICLE_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; uniform sampler2D uMap;
varying float vAlpha;
void main() {
  vec4 m = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(uColor, m.a * uOpacity * vAlpha);
  #include <colorspace_fragment>
}`;

const SHADER_VERT = /* glsl */ `
varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

export class SceneRuntime {
  readonly scene = new THREE.Scene();
  readonly sceneDef: Scene;
  readonly project: Project;
  readonly live = new Map<string, Live>();
  readonly hotspots: HotspotInfo[] = [];
  readonly audios: AudioInfo[] = [];
  env: Record<string, unknown>;
  activeCameraId: string | null;
  private baseEnv: Record<string, unknown>;
  private baseActiveCamera: string | null;
  private opts: Required<Omit<RuntimeOptions, 'onChange' | 'fonts'>> & Pick<RuntimeOptions, 'onChange' | 'fonts'>;
  private materials = new Map<string, THREE.Material>();
  private pending: Promise<unknown>[] = [];
  private disposables: { dispose(): void }[] = [];
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private sky: Sky | null = null;
  private time = 0;
  private particles: THREE.ShaderMaterial[] = [];
  private textBillboards: THREE.Mesh[] = [];
  private fallbackCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  readonly fogVolumes: { live: Live; props: Record<string, unknown> }[] = [];
  readonly postVolumes: { live: Live; props: Record<string, unknown> }[] = [];
  private weathers: { live: Live; props: Record<string, unknown> }[] = [];
  private ticks: ((t: number, cam?: THREE.Camera) => void)[] = [];

  private attachBuilt(l: Live, type: string, b: Built) {
    b.object.userData.tkId = l.def.id;
    b.object.traverse((o) => (o.userData.tkId = l.def.id));
    l.node.add(b.object);
    b.object.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.userData.shadowProxy) l.meshes.push(o as THREE.Mesh);
    });
    if (b.cull) this.cullers.push(b.cull);
    if (b.tick) this.ticks.push(b.tick);
    if (b.update) l.updaters.set(type, b.update);
    this.disposables.push({ dispose: b.dispose });
  }

  /**
   * LOD group for one model: every slot (a mesh and its LOD1..n versions) shows the level that fits
   * the model's on-screen size; below cullSize the whole model is hidden.
   */
  private attachModelLod(l: Live, holder: THREE.Object3D, root: THREE.Object3D, slots: THREE.Object3D[][], props: Record<string, unknown>) {
    const levels = Math.max(1, ...slots.map((s) => s.length));
    if (levels === 1 && !((props.cullSize as number) > 0)) return;
    holder.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(root, true).applyMatrix4(holder.matrixWorld.clone().invert());
    const sphere = box.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 1) : box.getBoundingSphere(new THREE.Sphere());
    const thresholds = DEFAULT_THRESHOLDS.slice(0, levels - 1);
    const c = new THREE.Vector3();
    const camPos = new THREE.Vector3();
    let shown = -2;
    this.cullers.push((camera) => {
      const pp = l.props.get('model') ?? props;
      holder.updateWorldMatrix(true, false);
      c.copy(sphere.center).applyMatrix4(holder.matrixWorld);
      const r = sphere.radius * holder.matrixWorld.getMaxScaleOnAxis();
      const d = Math.max(1e-3, c.distanceTo(camPos.setFromMatrixPosition(camera.matrixWorld)));
      const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
      const size = persp ? (2 * r) / (d * 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2)) : 1;
      const lv = lodFor(size, thresholds, pp.lodBias as number, pp.cullSize as number);
      if (lv === shown) return;
      shown = lv;
      holder.visible = lv >= 0;
      if (lv < 0) return;
      for (const s of slots) s.forEach((m, i) => (m.visible = i === Math.min(lv, s.length - 1)));
    });
  }

  /** Height sampler that places an object's children on another object's Terrain surface. */
  private placementFor(l: Live, terrainId: string | null): PlaceOn | null {
    const t = terrainId ? this.sceneDef.objects.find((o) => o.id === terrainId) : null;
    const tc = t?.components.find((c) => c.type === 'terrain' && c.enabled);
    if (!t || !tc) return null;
    const mf = worldMatrix(this.sceneDef, l.def);
    const mt = worldMatrix(this.sceneDef, t);
    const mtInv = mt.clone().invert();
    const mfInv = mf.clone().invert();
    const tp = terrainParams(tc.props);
    const view = () => this.terrains.get(t.id);
    const local = new THREE.Vector3();
    return {
      heightAt: (x, z) => {
        const lp = local.set(x, 0, z).applyMatrix4(mf).applyMatrix4(mtInv);
        // sculpted terrains sample their heightmap; procedural ones the noise function
        const v = view();
        const h = v ? v.heightAt(lp.x, lp.z) : terrainHeight(tp, lp.x, lp.z);
        return lp.set(lp.x, h, lp.z).applyMatrix4(mt).applyMatrix4(mfInv).y;
      },
    };
  }

  /** Built terrains by object id (sculpted heightmap, splat layers, trees and details). */
  readonly terrains = new Map<string, TerrainView>();
  /** Resolves once a terrain's data assets have loaded and it is built. */
  private terrainReady = new Map<string, Promise<void>>();
  /** Builds that depend on a terrain's surface and run after it is ready. */
  private afterBuild: (() => void)[] = [];
  private plantUniforms: { uTime: { value: number } }[] = [];
  private protoCache = new Map<string, Promise<Prototype | null>>();

  private dataUrl(id: unknown): string | null {
    const a = this.assetById(id);
    return a ? this.opts.assetUrl(a) : null;
  }

  /** Prototype for instancing: a procedural plant, an imported model (with its LODs) or a prefab. */
  prototypeFor(def: Record<string, unknown>, castShadow: boolean, wind = 0.4): Promise<Prototype | null> {
    const key = `${JSON.stringify(def)}|${castShadow}|${wind}`;
    let p = this.protoCache.get(key);
    if (p) return p;
    p = (async (): Promise<Prototype | null> => {
      if (def.type === 'plant') {
        const pp = plantPrototype(String(def.plant ?? 'pine'), String(def.detail ?? 'medium'), new THREE.Color(String(def.color ?? '#2a2f2b')), new THREE.Color(String(def.trunkColor ?? '#2b231d')), Number(def.seed ?? 3), wind, (this.env.wind as Vec3) ?? [1, 0, 0], this.lambertOk(), this.opts.quality, castShadow);
        this.plantUniforms.push(pp.uniforms);
        this.disposables.push(pp);
        return pp.proto;
      }
      if (def.type === 'model') {
        const asset = this.assetById(def.assetId);
        if (!asset) return null;
        const gltf = await loadGLTF(this.opts.assetUrl(asset));
        return prototypeFromObject(gltf.scene, castShadow);
      }
      if (def.type === 'prefab') {
        const root = await this.buildPrefabObject(String(def.prefabId ?? ''), 0);
        return root ? prototypeFromObject(root, castShadow) : null;
      }
      return null;
    })().catch((e) => {
      this.errors.push(`prototype ${JSON.stringify(def)}: ${(e as Error).message}`);
      return null;
    });
    this.protoCache.set(key, p);
    return p;
  }

  /** Static geometry of a prefab (meshes, models, nested prefabs) for instancing. */
  private async buildPrefabObject(prefabId: string, depth: number): Promise<THREE.Object3D | null> {
    const prefab = this.project.prefabs?.find((x) => x.id === prefabId);
    if (!prefab || depth > 8) return null;
    const nodes = new Map<string, THREE.Object3D>();
    const root = new THREE.Group();
    for (const o of prefab.objects) {
      const n = new THREE.Group();
      n.position.set(...o.transform.position);
      n.rotation.set(o.transform.rotation[0] * D2R, o.transform.rotation[1] * D2R, o.transform.rotation[2] * D2R);
      n.scale.set(...o.transform.scale);
      if (o === prefab.objects[0]) n.matrix.identity();
      nodes.set(o.id, n);
    }
    for (const o of prefab.objects) {
      const n = nodes.get(o.id)!;
      (o.parentId ? nodes.get(o.parentId) ?? root : root).add(n);
      if (!o.enabled || !o.visible) continue;
      for (const c of o.components) {
        if (!c.enabled) continue;
        if (c.type === 'mesh') n.add(new THREE.Mesh(this.geometry(c.props), this.material(c.props.materialId)));
        if (c.type === 'model') {
          const asset = this.assetById(c.props.assetId);
          if (asset) n.add((await loadGLTF(this.opts.assetUrl(asset))).scene.clone());
        }
      }
      if (o.prefabId) {
        const inner = await this.buildPrefabObject(o.prefabId, depth + 1);
        if (inner) n.add(inner);
      }
    }
    return root;
  }

  /** True when the scene has fog volumes at all (keeps the composite shader variant stable while scrolling). */
  hasFogVolumes(): boolean {
    return this.fogVolumes.some((v) => v.live.def.enabled);
  }

  private frustum = new THREE.Frustum();
  private projView = new THREE.Matrix4();

  /** Fog volumes in world space for the atmosphere pass; empty and off-screen volumes are skipped. */
  volumeUniforms(camera?: THREE.Camera): VolumeUniform[] {
    const out: VolumeUniform[] = [];
    const stepScale = this.opts.quality === 'high' ? 1 : this.opts.quality === 'medium' ? 0.6 : 0.35;
    if (camera) {
      camera.updateMatrixWorld();
      this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projView);
    }
    for (const v of this.fogVolumes) {
      if (!v.live.node.visible || !v.live.def.enabled) continue;
      const p = v.props;
      if ((p.opacity as number) <= 0.001 || (p.density as number) <= 0) continue;
      const size = new THREE.Vector3(...(p.size as Vec3));
      const m = v.live.node.matrixWorld.clone().multiply(new THREE.Matrix4().makeScale(size.x, size.y, size.z));
      const bounds = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)).applyMatrix4(m);
      if (camera && !this.frustum.intersectsBox(bounds)) continue;
      const ws = new THREE.Vector3();
      m.decompose(new THREE.Vector3(), new THREE.Quaternion(), ws);
      out.push({
        bounds,
        inv: m.invert(),
        size: ws,
        color: new THREE.Color(p.color as string).convertSRGBToLinear(),
        opacity: p.opacity as number,
        density: p.density as number,
        noiseScale: p.noiseScale as number,
        noiseStrength: p.noiseStrength as number,
        heightFalloff: p.heightFalloff as number,
        edgeFade: p.edgeFade as number,
        g: p.scattering as number,
        absorption: p.absorption as number,
        ambient: p.ambient as number,
        wind: new THREE.Vector3(...(p.wind as Vec3)),
        steps: Math.round((p.steps as number) * stepScale),
        lightDir: new THREE.Vector3(...(p.lightDirection as Vec3)).normalize(),
        lightColor: new THREE.Color(p.lightColor as string).convertSRGBToLinear(),
      });
    }
    return out;
  }

  /**
   * Blends post-process volume overrides into the environment for this camera
   * (called once per rendered frame, after applyClip).
   */
  applyVolumes(camera: THREE.Camera) {
    if (!this.postVolumes.length) return;
    const cam = camera.getWorldPosition(new THREE.Vector3());
    const vols = [...this.postVolumes].filter((v) => v.live.def.enabled).sort((a, b) => (a.props.priority as number) - (b.props.priority as number));
    let changed = false;
    for (const v of vols) {
      const p = v.props;
      let w = p.weight as number;
      if (!p.global) {
        const local = v.live.node.worldToLocal(cam.clone());
        const half = new THREE.Vector3(...(p.size as Vec3)).multiplyScalar(0.5);
        const q = new THREE.Vector3(Math.max(0, Math.abs(local.x) - half.x), Math.max(0, Math.abs(local.y) - half.y), Math.max(0, Math.abs(local.z) - half.z));
        const outside = q.length();
        const blend = p.blendDistance as number;
        w *= outside <= 0 ? 1 : blend > 0 ? Math.max(0, 1 - outside / blend) : 0;
      }
      if (w <= 0) continue;
      const ov = (p.overrides ?? {}) as Record<string, unknown>;
      for (const [k, target] of Object.entries(ov)) {
        if (!(k in this.env)) continue;
        this.env[k] = lerpValue(this.env[k] as KeyValue, target as KeyValue, w);
        changed = true;
      }
    }
    if (changed) this.updateEnvScalars();
  }
  private disc: THREE.Texture | null = null;
  readonly errors: string[] = [];

  constructor(project: Project, sceneId: string | null, opts: RuntimeOptions) {
    this.project = project;
    const s = project.scenes.find((x) => x.id === (sceneId ?? project.settings.defaultSceneId)) ?? project.scenes[0];
    if (!s) throw new Error('Project has no scenes');
    // prefab instances are expanded into (virtual) child objects with "<instance>/<prefabObject>" ids
    this.sceneDef = { ...s, objects: expandPrefabs(s.objects, project.prefabs ?? []) };
    this.opts = { quality: 'high', editor: false, reducedMotion: false, ...opts };
    this.env = { ...s.environment };
    this.baseEnv = { ...s.environment };
    this.activeCameraId = s.activeCameraId;
    this.baseActiveCamera = s.activeCameraId;
    this.fallbackCamera.position.set(0, 2, 8);
    this.fallbackCamera.lookAt(0, 0, 0);
    this.build();
    this.applyEnvironment();
    if (!this.opts.editor) this.batchStatic();
  }

  /** Number of meshes merged away by static batching (diagnostics). */
  batchedMeshes = 0;

  /**
   * Static batching (like Unity's): meshes that can never move or change — no animation track,
   * no motion/hotspot/camera on themselves or an ancestor — and share a material and shadow flags
   * are baked into one world-space geometry, so they cost one draw call. The editor keeps the
   * individual meshes (they are selectable and editable there).
   */
  private batchStatic() {
    const animated = new Set<string>();
    for (const c of this.project.animations) if (c.sceneId === this.sceneDef.id) for (const t of c.tracks) animated.add(t.objectId);
    const isStatic = (def: SceneObject): boolean => {
      for (let o: SceneObject | undefined = def; o; o = o.parentId ? this.live.get(o.parentId)?.def : undefined) {
        if (animated.has(o.id) || !o.enabled || !o.visible) return false;
        if (o.components.some((c) => c.enabled && (c.type === 'motion' || c.type === 'hotspot' || c.type === 'camera'))) return false;
      }
      return true;
    };
    this.scene.updateMatrixWorld(true);
    const groups = new Map<string, THREE.Mesh[]>();
    for (const l of this.live.values()) {
      if (!l.props.has('mesh') || l.props.has('scatter') || !isStatic(l.def)) continue;
      for (const m of l.meshes) {
        if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || m.parent !== l.node) continue;
        const mat = m.material as THREE.Material;
        if (Array.isArray(mat) || mat.transparent || m.matrixWorld.determinant() <= 0) continue;
        const key = `${mat.uuid}|${m.castShadow}|${m.receiveShadow}`;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = []));
        g.push(m);
      }
    }
    for (const meshes of groups.values()) {
      if (meshes.length < 2) continue;
      const geoms = meshes.map((m) => {
        const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()) as THREE.BufferGeometry;
        for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        g.morphAttributes = {};
        return g.applyMatrix4(m.matrixWorld);
      });
      const merged = mergeGeometries(geoms, false);
      geoms.forEach((g) => g.dispose());
      if (!merged) continue;
      merged.computeBoundingSphere();
      const batch = new THREE.Mesh(merged, meshes[0].material);
      batch.castShadow = meshes[0].castShadow;
      batch.receiveShadow = meshes[0].receiveShadow;
      batch.matrixAutoUpdate = false;
      batch.userData.staticBatch = true;
      batch.name = `static batch (${meshes.length})`;
      this.scene.add(batch);
      for (const m of meshes) {
        m.visible = false;
        m.userData.batched = true;
      }
      this.disposables.push(merged);
      this.batchedMeshes += meshes.length - 1;
    }
    if (this.batchedMeshes) this.invalidateShadows();
  }

  get quality() {
    return this.opts.quality;
  }

  /** Resolves once every texture, model and shader has loaded (or failed). */
  async ready(): Promise<void> {
    let n = -1;
    while (n !== this.pending.length) {
      n = this.pending.length;
      await Promise.allSettled(this.pending);
    }
    if (typeof document !== 'undefined' && document.fonts) await document.fonts.ready.catch(() => undefined);
  }

  private settled = 0;

  /** 0..1 fraction of async resources (textures, models, shaders) that have settled. */
  loadProgress(): number {
    return this.pending.length ? this.settled / this.pending.length : 1;
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.push(p);
    p.then(
      () => {
        this.settled++;
        this.opts.onChange?.();
      },
      (e) => {
        this.settled++;
        this.errors.push(String(e?.message ?? e));
        this.opts.onChange?.();
      },
    );
    return p;
  }

  private assetById(id: unknown): Asset | undefined {
    return typeof id === 'string' ? this.project.assets.find((a) => a.id === id) : undefined;
  }

  // ─────────────────────────── materials ───────────────────────────

  buildMaterial(def: MatDef['props'], extra?: { color?: string }): THREE.Material {
    const p = def;
    const side = p.side === 'back' ? THREE.BackSide : p.side === 'double' ? THREE.DoubleSide : THREE.FrontSide;
    const common = {
      transparent: !!p.transparent || (p.opacity as number) < 1,
      opacity: p.opacity as number,
      side,
      wireframe: !!p.wireframe,
      fog: p.fog !== false,
      depthWrite: p.depthWrite !== false,
    };
    let m: THREE.Material;
    if (p.type === 'shader') {
      const mat = new THREE.ShaderMaterial({
        vertexShader: SHADER_VERT,
        fragmentShader: 'uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor,1.0); }',
        uniforms: {
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(extra?.color ?? (p.color as string)) },
          uEmissive: { value: new THREE.Color(p.emissive as string) },
          uOpacity: { value: p.opacity },
          uResolution: { value: new THREE.Vector2(1, 1) },
        },
        ...common,
      });
      const asset = this.assetById(p.shaderAssetId);
      if (asset) {
        this.track(
          loadText(this.opts.assetUrl(asset)).then((src) => {
            const body = /void\s+main\s*\(/.test(src) ? src : `void main(){ ${src} }`;
            mat.fragmentShader = `precision highp float;\nuniform float uTime; uniform vec3 uColor; uniform vec3 uEmissive; uniform float uOpacity; uniform vec2 uResolution;\nvarying vec2 vUv; varying vec3 vNormal; varying vec3 vWorldPos;\n${body}`;
            mat.needsUpdate = true;
          }),
        );
      }
      this.particles.push(mat);
      m = mat;
    } else if (p.type === 'basic') {
      m = new THREE.MeshBasicMaterial({ color: extra?.color ?? (p.color as string), ...common });
    } else {
      const Ctor = p.type === 'physical' ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
      const mat = new Ctor({
        color: extra?.color ?? (p.color as string),
        metalness: p.metalness as number,
        roughness: p.roughness as number,
        emissive: new THREE.Color(p.emissive as string),
        emissiveIntensity: p.emissiveIntensity as number,
        flatShading: !!p.flatShading,
        envMapIntensity: p.envMapIntensity as number,
        ...common,
      });
      if (mat instanceof THREE.MeshPhysicalMaterial) {
        mat.clearcoat = p.clearcoat as number;
        // transmission is expensive; drop it on the low tier
        mat.transmission = this.opts.quality === 'low' ? 0 : (p.transmission as number);
        mat.ior = p.ior as number;
        mat.thickness = p.thickness as number;
      }
      const uv = (p.uvScale as [number, number]) ?? [1, 1];
      const maps: [keyof THREE.MeshStandardMaterial, unknown, boolean][] = [
        ['map', p.map, true],
        ['emissiveMap', p.emissiveMap, true],
        ['normalMap', p.normalMap, false],
        ['roughnessMap', p.roughnessMap, false],
      ];
      for (const [slot, id, srgb] of maps) {
        const asset = this.assetById(id);
        if (!asset) continue;
        this.track(
          loadTexture(this.opts.assetUrl(asset), srgb, asset.kind === 'video').then((tex) => {
            const t = uv[0] !== 1 || uv[1] !== 1 ? tex.clone() : tex;
            if (t !== tex) {
              t.wrapS = t.wrapT = THREE.RepeatWrapping;
              t.repeat.set(uv[0], uv[1]);
              t.needsUpdate = true;
            }
            (mat as unknown as Record<string, unknown>)[slot as string] = t;
            if (slot === 'emissiveMap' && mat.emissive.getHex() === 0) mat.emissive.set('#ffffff');
            mat.needsUpdate = true;
          }),
        );
      }
      m = mat;
    }
    this.disposables.push(m);
    return m;
  }

  private material(id: unknown): THREE.Material {
    const key = typeof id === 'string' ? id : '__default';
    let m = this.materials.get(key);
    if (!m) {
      const def = this.project.materials.find((x) => x.id === id);
      m = this.buildMaterial(def?.props ?? { type: 'standard', color: '#b8b8b8', metalness: 0, roughness: 0.6, emissive: '#000000', emissiveIntensity: 1, opacity: 1, envMapIntensity: 1 });
      this.materials.set(key, m);
    }
    return m;
  }

  // ─────────────────────────── build ───────────────────────────

  private build() {
    const s = this.sceneDef;
    for (const o of s.objects) {
      const node = new THREE.Group();
      node.name = o.name;
      node.userData.tkId = o.id;
      const l: Live = {
        def: o,
        node,
        position: [...o.transform.position] as Vec3,
        rotation: [...o.transform.rotation] as Vec3,
        scale: [...o.transform.scale] as Vec3,
        visible: o.visible,
        props: new Map(),
        updaters: new Map(),
        meshes: [],
      };
      this.live.set(o.id, l);
    }
    for (const o of s.objects) {
      const l = this.live.get(o.id)!;
      const parent = o.parentId ? this.live.get(o.parentId)?.node : undefined;
      (parent ?? this.scene).add(l.node);
      if (!o.enabled) {
        l.node.visible = false;
        continue;
      }
      for (const c of o.components) {
        if (!c.enabled) continue;
        const props = { ...c.props };
        l.props.set(c.type, props);
        try {
          this.buildComponent(l, c.type, props);
        } catch (e) {
          this.errors.push(`${o.name}.${c.type}: ${(e as Error).message}`);
        }
      }
    }
    this.syncTransforms();
    // world matrices are needed by placement (objects on terrains) in the deferred builds
    this.scene.updateMatrixWorld(true);
    const deferred = this.afterBuild;
    this.afterBuild = [];
    for (const f of deferred) {
      try {
        f();
      } catch (e) {
        this.errors.push((e as Error).message);
      }
    }
  }

  // ─────────────────────────── terrain, instancer ───────────────────────────

  private buildTerrainComponent(l: Live, props: Record<string, unknown>) {
    const holder = new THREE.Group();
    l.node.add(holder);
    const urls = { h: this.dataUrl(props.heightData), s: this.dataUrl(props.splatData), t: this.dataUrl(props.treeData), d: this.dataUrl(props.detailData) };
    const treeDefs = (props.trees as Record<string, unknown>[]) ?? [];
    const detailDefs = (props.details as Record<string, unknown>[]) ?? [];
    const shadows = this.shadowsAllowed();
    const make = (h: Heightmap | null, s: Splatmap | null, tl: InstanceList | null, dl: InstanceList | null, tp: (Prototype | null)[], dp: (Prototype | null)[]) => {
      const view = new TerrainView({
        props,
        quality: this.opts.quality,
        material: props.materialId ? this.material(props.materialId) : null,
        lambert: this.lambertOk(),
        heightmap: h,
        splatmap: s,
        layerTexture: (id) => {
          const a = this.assetById(id);
          return a ? loadTexture(this.opts.assetUrl(a), true, false).catch(() => null) : Promise.resolve(null);
        },
        trees: { protos: tp, list: tl },
        details: { protos: dp, list: dl },
        shadows,
      });
      view.object.traverse((o) => {
        o.userData.tkId = l.def.id;
        if ((o as THREE.Mesh).isMesh && o.userData.terrainChunk) l.meshes.push(o as THREE.Mesh);
      });
      holder.add(view.object);
      this.terrains.set(l.def.id, view);
      this.cullers.push((cam, frustum, ctx) => {
        view.cull(cam, frustum, ctx);
        // chunks created lazily by LOD changes are pickable too
        view.object.children.forEach((o) => (o.userData.tkId = l.def.id));
      });
      this.disposables.push(view);
      this.invalidateShadows();
      return view;
    };
    if (!urls.h && !urls.s && !urls.t && !urls.d && !treeDefs.length && !detailDefs.length) {
      make(null, null, null, null, [], []);
      return;
    }
    const bin = (u: string | null) => (u ? loadBinary(u) : Promise.resolve(null));
    const ready = (async () => {
      const [hb, sb, tb, db] = await Promise.all([bin(urls.h), bin(urls.s), bin(urls.t), bin(urls.d)]);
      const tp = await Promise.all(treeDefs.map((d) => this.prototypeFor(d, true, props.treeWind as number)));
      const dp = await Promise.all(detailDefs.map((d) => this.prototypeFor(d, false, props.treeWind as number)));
      make(hb ? decodeHeightmap(hb) : null, sb ? decodeSplatmap(sb) : null, tb ? decodeInstances(tb) : null, db ? decodeInstances(db) : null, tp, dp);
    })();
    this.terrainReady.set(l.def.id, ready);
    this.track(ready);
  }

  /** GPU instancer: painted instances (data asset) or a procedural volume scatter. */
  private buildInstancer(l: Live, props: Record<string, unknown>) {
    const defs = ((props.prototypes as Record<string, unknown>[]) ?? []).slice(0, 64);
    if (!defs.length) return;
    const terrainId = props.mode === 'volume' ? (props.terrainObjectId as string | null) : null;
    const wait = terrainId ? this.terrainReady.get(terrainId) : undefined;
    const url = props.mode === 'painted' ? this.dataUrl(props.data) : null;
    const shadows = this.shadowsAllowed() && !!props.castShadow;
    this.track(
      (async () => {
        if (wait) await wait;
        const protos = await Promise.all(defs.map((d) => this.prototypeFor(d, shadows, props.wind as number)));
        let rows: InstanceList;
        if (props.mode === 'painted') rows = url ? decodeInstances(await loadBinary(url)) : emptyInstances();
        else rows = this.volumeRows(l, props, defs.length, terrainId);
        const usable = protos.map((p) => p ?? { parts: [], center: new THREE.Vector3(), radius: 1, thresholds: [] });
        const { mats, proto } = matricesFromRows(rows.data, rows.count, INSTANCE_STRIDE, usable.length);
        const set = new InstanceSet(usable, { castShadow: shadows, receiveShadow: !!props.receiveShadow && this.shadowsAllowed(), lodBias: props.lodBias as number, cullSize: props.cullSize as number });
        set.setInstances(mats, proto, new Float32Array(proto.length * 3).fill(1));
        set.object.traverse((o) => (o.userData.tkId = l.def.id));
        l.node.add(set.object);
        this.instanceSets.set(l.def.id, set);
        this.cullers.push((c, f, ctx) => set.cull(c, f, ctx));
        this.disposables.push(set);
        this.invalidateShadows();
      })(),
    );
  }

  /** Instance sets by instancer object id (diagnostics, editor brush preview). */
  readonly instanceSets = new Map<string, InstanceSet>();

  /** Deterministic volume scatter (optionally dropped onto a terrain, with a slope limit). */
  private volumeRows(l: Live, props: Record<string, unknown>, protoCount: number, terrainId: string | null): InstanceList {
    const size = props.volumeSize as Vec3;
    const count = Math.floor((props.count as number) * (this.opts.quality === 'low' ? 0.5 : this.opts.quality === 'medium' ? 0.75 : 1));
    const rand = seeded(props.seed as number);
    const place = terrainId ? this.placementFor(l, terrainId) : null;
    const maxSlope = Math.cos(((props.maxSlope as number) * Math.PI) / 180);
    const rows: number[][] = [];
    const sMin = props.scaleMin as number;
    const sMax = props.scaleMax as number;
    for (let i = 0; i < count * 3 && rows.length < count; i++) {
      const x = (rand() - 0.5) * size[0];
      const y0 = (rand() - 0.5) * size[1];
      const z = (rand() - 0.5) * size[2];
      const yaw = rand();
      const sc = sMin + rand() * (sMax - sMin);
      const pi = rows.length % protoCount;
      let y = y0;
      let n: [number, number, number] = [0, 1, 0];
      if (place) {
        y = place.heightAt(x, z);
        const e = 0.5;
        const dx = place.heightAt(x + e, z) - place.heightAt(x - e, z);
        const dz = place.heightAt(x, z + e) - place.heightAt(x, z - e);
        const nl = Math.hypot(dx, 2 * e, dz);
        n = [-dx / nl, (2 * e) / nl, -dz / nl];
        if (n[1] < maxSlope) continue;
      }
      rows.push(instanceRow(pi, [x, y, z], props.randomYaw ? yaw * Math.PI * 2 : 0, n, place ? (props.alignToNormal as number) : 0, sc));
    }
    return appendInstances(emptyInstances(), rows);
  }

  private shadowsAllowed() {
    return this.env.shadows !== false && this.opts.quality !== 'low';
  }

  private buildComponent(l: Live, type: string, props: Record<string, unknown>) {
    const node = l.node;
    switch (type) {
      case 'mesh': {
        if (l.props.has('scatter')) return; // handled by scatter
        const geom = this.geometry(props);
        const mesh = new THREE.Mesh(geom, this.material(props.materialId));
        mesh.castShadow = !!props.castShadow && this.shadowsAllowed();
        mesh.receiveShadow = !!props.receiveShadow && this.shadowsAllowed();
        mesh.userData.tkId = l.def.id;
        node.add(mesh);
        l.meshes.push(mesh);
        break;
      }
      case 'scatter': {
        const meshProps = l.def.components.find((c) => c.type === 'mesh' && c.enabled)?.props;
        if (!meshProps) {
          this.errors.push(`${l.def.name}: scatter needs a mesh component`);
          return;
        }
        const geom = this.geometry(meshProps);
        const count = Math.floor((props.count as number) * (this.opts.quality === 'low' ? 0.4 : this.opts.quality === 'medium' ? 0.7 : 1));
        const inst = new THREE.InstancedMesh(geom, this.material(meshProps.materialId), Math.max(1, count));
        const r = rng(props.seed as number);
        const area = props.area as Vec3;
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const e = new THREE.Euler();
        for (let i = 0; i < count; i++) {
          const sc = (props.scaleMin as number) + r() * ((props.scaleMax as number) - (props.scaleMin as number));
          if (props.randomRotation) e.set(r() * Math.PI * 2, r() * Math.PI * 2, r() * Math.PI * 2);
          else e.set(0, r() * Math.PI * 2, 0);
          q.setFromEuler(e);
          m.compose(new THREE.Vector3((r() - 0.5) * area[0], (r() - 0.5) * area[1], (r() - 0.5) * area[2]), q, new THREE.Vector3(sc, sc, sc));
          inst.setMatrixAt(i, m);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        inst.castShadow = !!meshProps.castShadow && this.shadowsAllowed();
        inst.receiveShadow = !!meshProps.receiveShadow && this.shadowsAllowed();
        inst.userData.tkId = l.def.id;
        node.add(inst);
        l.meshes.push(inst);
        break;
      }
      case 'model': {
        const asset = this.assetById(props.assetId);
        if (!asset) return;
        const holder = new THREE.Group();
        node.add(holder);
        this.track(
          loadGLTF(this.opts.assetUrl(asset)).then((gltf) => {
            const root = cloneSkinned(gltf.scene);
            const override = props.materialOverrideId ? this.material(props.materialOverrideId) : null;
            const slots = new Map<string, THREE.Object3D[]>();
            root.traverse((child) => {
              const mesh = child as THREE.Mesh;
              if (!mesh.isMesh) return;
              mesh.castShadow = !!props.castShadow && this.shadowsAllowed();
              mesh.receiveShadow = !!props.receiveShadow && this.shadowsAllowed();
              mesh.userData.tkId = l.def.id;
              if (override) mesh.material = override;
              const { level, key } = lodSlot(mesh, root);
              const arr = slots.get(key) ?? [];
              arr[level] = mesh;
              slots.set(key, arr);
              // LOD1+ meshes are shown by the LOD controller; only LOD0 is pickable/selectable
              if (level === 0) l.meshes.push(mesh);
              else mesh.visible = false;
            });
            holder.add(root);
            // LOD meshes nested under another LOD-switched mesh would vanish with it: lift them to the
            // nearest ancestor that is not switched (world transform kept)
            const switched = new Set<THREE.Object3D>();
            for (const a of slots.values()) if (a.filter(Boolean).length > 1) a.forEach((m) => m && switched.add(m));
            if (switched.size) {
              root.updateMatrixWorld(true);
              for (const m of switched) {
                let p = m.parent;
                while (p && p !== root && switched.has(p)) p = p.parent;
                if (p && p !== m.parent) p.attach(m);
              }
            }
            this.invalidateShadows(); // new casters: re-bake the cached shadow maps
            this.attachModelLod(l, holder, root, [...slots.values()].map((a) => a.filter(Boolean)), props);
            const animName = String(props.animation ?? '');
            if (animName && gltf.animations.length) {
              const clip = animName === '*' ? gltf.animations[0] : gltf.animations.find((a) => a.name === animName);
              if (clip) {
                const mixer = new THREE.AnimationMixer(root);
                const action = mixer.clipAction(clip);
                const mode = String(props.animationMode ?? 'loop');
                action.setLoop(mode === 'once' ? THREE.LoopOnce : mode === 'pingpong' ? THREE.LoopPingPong : THREE.LoopRepeat, Infinity);
                action.clampWhenFinished = true;
                action.play();
                l.mixer = mixer;
                const dur = Math.max(1e-3, clip.duration);
                l.animate = (time) => {
                  const pp = l.props.get('model') ?? props;
                  const t = pp.animationMode === 'timeline' ? (pp.animationTime as number) : time * (pp.animationSpeed as number) + (pp.animationOffset as number);
                  // clamp "once" at the end instead of letting the mixer wrap a large absolute time
                  mixer.setTime(pp.animationMode === 'once' ? Math.min(t, dur - 1e-4) : Math.max(0, t));
                };
              }
            }
          }),
        );
        break;
      }
      case 'text': {
        const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
        mesh.userData.tkId = l.def.id;
        node.add(mesh);
        l.meshes.push(mesh);
        this.disposables.push(mat, mesh.geometry);
        let key = '';
        const draw = (pp: Record<string, unknown>) => {
          const k = [pp.text, pp.font, pp.weight, pp.align, pp.letterSpacing, pp.height].join('|');
          if (k !== key) {
            key = k;
            const tex = this.textTexture(pp);
            mat.map?.dispose();
            mat.map = tex.texture;
            mat.needsUpdate = true;
            mesh.scale.set(tex.aspect * (pp.height as number) * tex.lines, (pp.height as number) * tex.lines, 1);
            if (pp.align === 'left') mesh.position.x = mesh.scale.x / 2;
            else if (pp.align === 'right') mesh.position.x = -mesh.scale.x / 2;
            else mesh.position.x = 0;
          }
          mat.color.set(pp.color as string).multiplyScalar(pp.glow as number);
          mat.opacity = pp.opacity as number;
        };
        draw(props);
        if (props.billboard) this.textBillboards.push(mesh);
        if (typeof document !== 'undefined' && document.fonts) {
          this.track(document.fonts.ready.then(() => {
            key = '';
            draw(l.props.get('text') ?? props);
          }));
        }
        l.updaters.set('text', draw);
        break;
      }
      case 'path': {
        const pts = (props.points as Vec3[]).map((p) => new THREE.Vector3(...p));
        if (pts.length < 2) return;
        const curve = new THREE.CatmullRomCurve3(pts, !!props.closed, 'centripetal');
        const segs = Math.floor(props.segments as number);
        const radial = 8;
        const geom = new THREE.TubeGeometry(curve, segs, props.radius as number, radial, !!props.closed);
        let mat: THREE.Material;
        let basic: THREE.MeshBasicMaterial | null = null;
        if (props.materialId) mat = this.material(props.materialId);
        else {
          basic = new THREE.MeshBasicMaterial({ toneMapped: false });
          mat = basic;
          this.disposables.push(basic);
        }
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData.tkId = l.def.id;
        mesh.frustumCulled = false;
        node.add(mesh);
        l.meshes.push(mesh);
        this.disposables.push(geom);
        const update = (pp: Record<string, unknown>) => {
          const prog = Math.max(0, Math.min(1, pp.progress as number));
          geom.setDrawRange(0, Math.round(prog * segs) * radial * 6);
          if (basic) basic.color.set(pp.color as string).multiplyScalar(pp.glow as number);
        };
        update(props);
        l.updaters.set('path', update);
        break;
      }
      case 'light': {
        let light: THREE.Light;
        const kind = props.kind;
        if (kind === 'directional') {
          const d = new THREE.DirectionalLight(props.color as string, props.intensity as number);
          this.scene.add(d.target);
          const a = props.shadowArea as number;
          Object.assign(d.shadow.camera, { left: -a, right: a, top: a, bottom: -a, near: 0.1, far: a * 6 });
          light = d;
        } else if (kind === 'spot') {
          const sp = new THREE.SpotLight(props.color as string, props.intensity as number, props.distance as number, (props.angle as number) * D2R, props.penumbra as number, props.decay as number);
          this.scene.add(sp.target);
          light = sp;
        } else if (kind === 'ambient') light = new THREE.AmbientLight(props.color as string, props.intensity as number);
        else if (kind === 'hemisphere') light = new THREE.HemisphereLight(props.color as string, props.groundColor as string, props.intensity as number);
        else light = new THREE.PointLight(props.color as string, props.intensity as number, props.distance as number, props.decay as number);
        const shadow = (light as THREE.DirectionalLight).shadow as THREE.LightShadow | undefined;
        if (shadow && props.castShadow && this.shadowsAllowed()) {
          light.castShadow = true;
          // shadow maps also see the low-detail shadow proxies of instanced vegetation
          shadow.camera.layers.enable(SHADOW_ONLY_LAYER);
          const size = this.opts.quality === 'high' ? 2048 : 1024;
          shadow.mapSize.set(size, size);
          shadow.bias = props.shadowBias as number;
          shadow.normalBias = 0.02;
        }
        node.add(light);
        // a dark point/spot light still costs its full per-pixel evaluation: switch it off while it
        // is dark (both light-count shader variants are precompiled, so this never stalls)
        const toggles = !light.castShadow && (light instanceof THREE.PointLight || light instanceof THREE.SpotLight);
        if (toggles) this.toggledLights.push(light);
        const update = (pp: Record<string, unknown>) => {
          light.color.set(pp.color as string);
          light.intensity = pp.intensity as number;
          if (toggles) light.visible = light.intensity > 0;
          if (light instanceof THREE.HemisphereLight) light.groundColor.set(pp.groundColor as string);
          if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) {
            light.distance = pp.distance as number;
            light.decay = pp.decay as number;
          }
          if (light instanceof THREE.SpotLight) {
            light.angle = (pp.angle as number) * D2R;
            light.penumbra = pp.penumbra as number;
          }
          if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight) {
            light.target.position.set(...(pp.target as Vec3));
            light.target.updateMatrixWorld();
          }
        };
        update(props);
        l.updaters.set('light', update);
        break;
      }
      case 'camera': {
        const cam = props.projection === 'orthographic' ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500) : new THREE.PerspectiveCamera(50, 1, 0.1, 500);
        cam.userData.tkId = l.def.id;
        node.add(cam);
        l.camera = cam;
        break;
      }
      case 'particles': {
        const count = Math.floor((props.count as number) * (this.opts.quality === 'low' ? 0.35 : this.opts.quality === 'medium' ? 0.65 : 1));
        const r = rng(props.seed as number);
        const area = props.area as Vec3;
        const pos = new Float32Array(count * 3);
        const seeds = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          pos[i * 3] = (r() - 0.5) * area[0];
          pos[i * 3 + 1] = (r() - 0.5) * area[1];
          pos[i * 3 + 2] = (r() - 0.5) * area[2];
          seeds[i] = r();
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
        this.disc ??= softDiscTexture();
        const mat = new THREE.ShaderMaterial({
          vertexShader: PARTICLE_VERT,
          fragmentShader: PARTICLE_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          uniforms: {
            uTime: { value: 0 },
            uSize: { value: props.size },
            uSpeed: { value: props.speed },
            uPixelRatio: { value: 1 },
            uViewport: { value: 800 },
            uColor: { value: new THREE.Color(props.color as string).multiplyScalar(props.glow as number) },
            uOpacity: { value: props.opacity },
            uMap: { value: this.disc },
          },
        });
        const pts = new THREE.Points(g, mat);
        pts.frustumCulled = false;
        node.add(pts);
        this.particles.push(mat);
        this.disposables.push(g, mat);
        l.updaters.set('particles', (pp) => {
          mat.uniforms.uSize.value = pp.size;
          mat.uniforms.uSpeed.value = pp.speed;
          mat.uniforms.uOpacity.value = pp.opacity;
          (mat.uniforms.uColor.value as THREE.Color).set(pp.color as string).multiplyScalar(pp.glow as number);
        });
        break;
      }
      case 'hotspot': {
        this.hotspots.push({ objectId: l.def.id, node, props });
        if (props.showMarker) {
          const ring = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.1, 32), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }));
          ring.position.set(...(props.offset as Vec3));
          ring.userData.billboard = true;
          ring.userData.tkId = l.def.id;
          node.add(ring);
          this.textBillboards.push(ring);
          this.disposables.push(ring.geometry, ring.material as THREE.Material);
        }
        break;
      }
      case 'audio': {
        const asset = this.assetById(props.assetId);
        if (asset) this.audios.push({ objectId: l.def.id, node, props, asset });
        break;
      }
      case 'fogVolume':
        this.fogVolumes.push({ live: l, props });
        break;
      case 'postVolume':
        this.postVolumes.push({ live: l, props });
        break;
      case 'terrain': {
        this.buildTerrainComponent(l, props);
        break;
      }
      case 'instancer': {
        this.afterBuild.push(() => this.buildInstancer(l, props));
        break;
      }
      case 'forest': {
        const build = () => {
          const b = buildForest(props, this.opts.quality, (this.env.wind as Vec3) ?? [1, 0, 0], this.placementFor(l, props.terrainObjectId as string | null), this.lambertOk());
          this.attachBuilt(l, 'forest', b);
        };
        // on a sculpted terrain the plants wait for its heightmap
        this.afterBuild.push(() => {
          const ready = this.terrainReady.get(props.terrainObjectId as string);
          if (ready) this.track(ready.then(build));
          else build();
        });
        break;
      }
      case 'stars':
        this.attachBuilt(l, 'stars', buildStars(props, this.opts.quality));
        break;
      case 'smoke':
        this.attachBuilt(l, 'smoke', buildSmoke(props, this.opts.quality, this.env.fog !== 'none' || this.env.heightFog ? (this.env.fogColor as string) : null, (this.env.wind as Vec3) ?? [1, 0, 0]));
        break;
      case 'weather': {
        this.attachBuilt(l, 'weather', buildWeather(props, this.opts.quality, (this.env.wind as Vec3) ?? [1, 0, 0]));
        this.weathers.push({ live: l, props });
        break;
      }
      case 'lensFlare':
        this.attachBuilt(l, 'lensFlare', buildLensFlare(props, 900));
        break;
      default:
        break;
    }
  }

  private geometry(p: Record<string, unknown>): THREE.BufferGeometry {
    const seg = Math.max(3, Math.floor(p.segments as number));
    const segQ = this.opts.quality === 'low' ? Math.max(8, Math.floor(seg / 2)) : seg;
    const r = p.radius as number;
    const h = p.height as number;
    const s = p.size as Vec3;
    let g: THREE.BufferGeometry;
    switch (p.geometry) {
      case 'sphere': g = new THREE.SphereGeometry(r, segQ, Math.max(4, Math.floor(segQ * 0.75))); break;
      case 'plane': g = new THREE.PlaneGeometry(s[0], s[1]); break;
      case 'cylinder': g = new THREE.CylinderGeometry(r, r, h, segQ); break;
      case 'cone': g = new THREE.ConeGeometry(r, h, segQ); break;
      case 'torus': g = new THREE.TorusGeometry(r, p.tube as number, Math.max(6, Math.floor(segQ / 2)), segQ * 2); break;
      case 'torusKnot': g = new THREE.TorusKnotGeometry(r, p.tube as number, segQ * 4, Math.max(6, Math.floor(segQ / 3))); break;
      case 'icosahedron': g = new THREE.IcosahedronGeometry(r, Math.floor(p.detail as number)); break;
      case 'octahedron': g = new THREE.OctahedronGeometry(r, Math.floor(p.detail as number)); break;
      case 'capsule': g = new THREE.CapsuleGeometry(r, h, Math.max(2, Math.floor(segQ / 4)), segQ); break;
      case 'ring': g = new THREE.RingGeometry(p.tube as number, r, segQ); break;
      case 'circle': g = new THREE.CircleGeometry(r, segQ); break;
      default: g = new THREE.BoxGeometry(s[0], s[1], s[2]); break;
    }
    this.disposables.push(g);
    return g;
  }

  private textTexture(p: Record<string, unknown>) {
    const fonts = this.opts.fonts ?? { display: FONT_STACKS.grotesk, body: FONT_STACKS.sans, mono: FONT_STACKS.mono };
    const family = fonts[p.font as 'display' | 'body' | 'mono'] ?? fonts.display;
    const lines = String(p.text).split('\n');
    const px = 128;
    const c = document.createElement('canvas');
    const g = c.getContext('2d')!;
    const font = `${p.weight} ${px}px ${family}`;
    g.font = font;
    const spacing = (p.letterSpacing as number) * px;
    const measure = (line: string) => g.measureText(line).width + Math.max(0, line.length - 1) * spacing;
    const widths = lines.map(measure);
    const w = Math.max(...widths, 1);
    const pad = px * 0.2;
    c.width = Math.min(4096, Math.ceil(w + pad * 2));
    c.height = Math.ceil(px * 1.25 * lines.length + pad * 2);
    g.font = font;
    g.fillStyle = '#ffffff';
    g.textBaseline = 'middle';
    if ('letterSpacing' in g) (g as unknown as { letterSpacing: string }).letterSpacing = `${spacing}px`;
    lines.forEach((line, i) => {
      const lw = widths[i];
      const x = p.align === 'left' ? pad : p.align === 'right' ? c.width - pad - lw : (c.width - lw) / 2;
      g.fillText(line, x, pad + px * 1.25 * (i + 0.5));
    });
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    // aspect of one line so that scale = (aspect * lineHeight * lines, lineHeight * lines)
    return { texture, aspect: c.width / c.height, lines: lines.length };
  }

  // ─────────────────────────── environment ───────────────────────────

  private applyEnvironment() {
    const e = this.env;
    const renderer = this.opts.renderer;
    // background
    this.scene.background = null;
    if (this.sky) {
      this.scene.remove(this.sky);
      this.sky = null;
    }
    if (e.background === 'color') this.scene.background = new THREE.Color(e.backgroundColor as string);
    else if (e.background === 'gradient') {
      const c = document.createElement('canvas');
      c.width = 2;
      c.height = 256;
      const g = c.getContext('2d')!;
      const grd = g.createLinearGradient(0, 0, 0, 256);
      grd.addColorStop(0, e.gradientTop as string);
      grd.addColorStop(1, e.gradientBottom as string);
      g.fillStyle = grd;
      g.fillRect(0, 0, 2, 256);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      this.scene.background = t;
      this.disposables.push(t);
    } else if (e.background === 'sky') {
      const sky = new Sky();
      sky.scale.setScalar(4000);
      const u = sky.material.uniforms;
      u.turbidity.value = e.skyTurbidity;
      u.rayleigh.value = 2;
      u.mieCoefficient.value = 0.005;
      u.mieDirectionalG.value = 0.8;
      const sun = new THREE.Vector3().setFromSphericalCoords(1, (90 - (e.sunElevation as number)) * D2R, (e.sunAzimuth as number) * D2R);
      u.sunPosition.value.copy(sun);
      this.sky = sky;
      this.scene.add(sky);
    } else if (e.background === 'texture') {
      const asset = this.assetById(e.backgroundTexture);
      if (asset) {
        this.track(loadTexture(this.opts.assetUrl(asset), true, false).then((t) => {
          t.mapping = THREE.EquirectangularReflectionMapping;
          this.scene.background = t;
          if (e.environmentLighting === 'background') this.scene.environment = t;
        }));
      }
    }
    // image-based lighting
    this.scene.environment = null;
    this.envTarget?.dispose();
    this.envTarget = null;
    if (this.probe) {
      this.scene.remove(this.probe);
      this.probe = null;
    }
    const ibl = e.environmentLighting === 'studio' || (e.environmentLighting === 'background' && e.background === 'sky');
    if (ibl && this.diffuseOnlyScene()) {
      // Baked irradiance: every surface is rough and non-metallic, so the environment's diffuse
      // part is all that is visible. Nine spherical-harmonic coefficients (a light probe) replace
      // the environment map: no texture fetches per pixel. Cached across rebuilds.
      const key = e.environmentLighting === 'studio' ? 'studio' : `sky|${e.skyTurbidity}|${e.sunElevation}|${e.sunAzimuth}`;
      const probe = new THREE.LightProbe(undefined, e.environmentIntensity as number);
      this.probe = probe;
      this.scene.add(probe);
      const cached = SH_CACHE.get(key);
      if (cached) probe.sh.copy(cached);
      else {
        this.track(
          this.bakeProbe(renderer, e).then((sh) => {
            SH_CACHE.set(key, sh);
            probe.sh.copy(sh);
          }),
        );
      }
    } else if (ibl) {
      // Baked environment maps are cached per renderer and environment: rebuilding a scene (every
      // edit in the editor) reuses them instead of re-running PMREM and recompiling its shaders.
      const key = e.environmentLighting === 'studio' ? 'studio' : `sky|${e.skyTurbidity}|${e.sunElevation}|${e.sunAzimuth}`;
      let cache = ENV_CACHE.get(renderer);
      if (!cache) ENV_CACHE.set(renderer, (cache = new Map()));
      let target = cache.get(key) ?? null;
      if (!target) {
        const pm = new THREE.PMREMGenerator(renderer);
        if (e.environmentLighting === 'studio') {
          const room = new RoomEnvironment();
          target = pm.fromScene(room, 0.04);
          room.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.geometry.dispose();
              (m.material as THREE.Material).dispose();
            }
          });
        } else if (this.sky) {
          const tmp = new THREE.Scene();
          const s2 = new Sky();
          s2.scale.setScalar(1000);
          for (const k of Object.keys(this.sky.material.uniforms)) s2.material.uniforms[k].value = this.sky.material.uniforms[k].value;
          tmp.add(s2);
          target = pm.fromScene(tmp);
          s2.geometry.dispose();
          s2.material.dispose();
        }
        pm.dispose();
        if (target) {
          cache.set(key, target);
          // keep a handful (sky edits create new keys)
          while (cache.size > 4) {
            const [k0, t0] = cache.entries().next().value!;
            if (t0 === target) break;
            t0.dispose();
            cache.delete(k0);
          }
        }
      }
      if (target) this.scene.environment = target.texture;
    }
    this.updateEnvScalars();
  }

  private probe: THREE.LightProbe | null = null;

  /**
   * Built-in rough surfaces (terrain, vegetation) may use the cheaper Lambert model when the
   * ambient light reaches them the same way: through a baked probe or plain lights. (Lambert
   * ignores an environment map, which non-diffuse scenes keep.)
   */
  private lambertOk(): boolean {
    const e = this.env;
    const ibl = e.environmentLighting === 'studio' || (e.environmentLighting === 'background' && (e.background === 'sky' || e.background === 'texture'));
    return !ibl || (e.background !== 'texture' && this.diffuseOnlyScene());
  }

  /**
   * True when the environment may be baked into a diffuse light probe: medium/low tiers, all
   * materials rough dielectrics, and no glTF models (which bring their own materials).
   */
  private diffuseOnlyScene(): boolean {
    // the high tier keeps the environment map: even rough (0.8-0.95) surfaces pick up visible,
    // view-dependent sheen from it, which the diffuse-only probe cannot reproduce
    if (this.opts.quality === 'high') return false;
    for (const m of this.project.materials) {
      const p = m.props;
      if (p.type === 'physical') return false;
      if (p.type === 'standard' && ((p.metalness as number) > 0.15 || (p.roughness as number) < 0.55)) return false;
    }
    return !this.sceneDef.objects.some((o) => o.enabled && o.components.some((c) => c.enabled && c.type === 'model'));
  }

  /** Renders the environment into a small cube map and projects it onto spherical harmonics. */
  private async bakeProbe(renderer: THREE.WebGLRenderer, e: Record<string, unknown>): Promise<THREE.SphericalHarmonics3> {
    const env = new THREE.Scene();
    let room: RoomEnvironment | null = null;
    if (e.environmentLighting === 'studio') {
      room = new RoomEnvironment();
      env.add(room);
    } else if (this.sky) {
      const s2 = new Sky();
      s2.scale.setScalar(1000);
      for (const k of Object.keys(this.sky.material.uniforms)) s2.material.uniforms[k].value = this.sky.material.uniforms[k].value;
      env.add(s2);
    }
    // 128²: the studio room's small, very bright light panels must not alias away at bake time
    const cube = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType });
    const cam = new THREE.CubeCamera(0.1, 1000, cube);
    const prevTarget = renderer.getRenderTarget();
    const prevTone = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
    cam.update(renderer, env);
    renderer.toneMapping = prevTone;
    renderer.setRenderTarget(prevTarget);
    try {
      const probe = await LightProbeGenerator.fromCubeRenderTarget(renderer, cube);
      return probe.sh;
    } finally {
      cube.dispose();
      env.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          (m.material as THREE.Material).dispose();
        }
      });
    }
  }

  private updateEnvScalars() {
    const e = this.env;
    this.scene.environmentIntensity = e.environmentIntensity as number;
    if (this.probe) this.probe.intensity = e.environmentIntensity as number;
    if (e.fog === 'linear') this.scene.fog = new THREE.Fog(e.fogColor as string, e.fogNear as number, e.fogFar as number);
    else if (e.fog === 'exp2') this.scene.fog = new THREE.FogExp2(e.fogColor as string, e.fogDensity as number);
    else this.scene.fog = null;
    if (e.background === 'color' && this.scene.background instanceof THREE.Color) this.scene.background.set(e.backgroundColor as string);
  }

  /** Renderer-level settings that depend on the scene (tone mapping, exposure, shadows). */
  configureRenderer(renderer: THREE.WebGLRenderer) {
    const tm: Record<string, THREE.ToneMapping> = {
      none: THREE.NoToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, cineon: THREE.CineonToneMapping,
    };
    renderer.toneMapping = tm[this.env.toneMapping as string] ?? THREE.AgXToneMapping;
    renderer.toneMappingExposure = this.env.exposure as number;
    const shadows = this.shadowsAllowed();
    if (renderer.shadowMap.enabled !== shadows) this.shadowSig = NaN;
    renderer.shadowMap.enabled = shadows;
    // PCFSoftShadowMap was removed from three (it warned every frame); PCF is the same cost class
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // Baked (cached) shadow maps: re-render only when a caster or a shadow light changes.
    renderer.shadowMap.autoUpdate = false;
    if (shadows) {
      const sig = this.shadowSignature();
      if (sig !== this.shadowSig || renderer !== this.shadowRenderer) {
        this.shadowSig = sig;
        this.shadowRenderer = renderer;
        renderer.shadowMap.needsUpdate = true;
        this.shadowRenders++;
      }
    }
  }

  private shadowSig = NaN;
  private shadowRenderer: THREE.WebGLRenderer | null = null;
  /** How many times the shadow maps were re-rendered (diagnostics). */
  shadowRenders = 0;
  private casters: THREE.Object3D[] | null = null;
  private shadowLights: THREE.Light[] = [];

  /** Forces the cached shadow maps to re-render on the next frame. */
  invalidateShadows() {
    this.casters = null;
    this.shadowSig = NaN;
  }

  /** A number that changes whenever anything that affects a shadow map changes. */
  private shadowSignature(): number {
    if (!this.casters) {
      this.casters = [];
      this.shadowLights = [];
      this.scene.traverse((o) => {
        if ((o as THREE.Light).isLight && o.castShadow) this.shadowLights.push(o as THREE.Light);
        else if (o.castShadow && ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints)) this.casters!.push(o);
      });
    }
    let sig = this.casters.length * 7.31 + this.shadowLights.length * 3.17;
    const add = (o: THREE.Object3D, k: number) => {
      let vis = true;
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) { vis = false; break; }
      if (!vis) return;
      const e = o.matrixWorld.elements;
      let s = 0;
      for (let i = 0; i < 16; i++) s += e[i] * (i + 1.37);
      sig += s * k + k * 0.618;
      const im = (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh) : null;
      if (im) sig += im.count * 0.013 * k + im.instanceMatrix.version * 0.71;
    };
    this.casters.forEach((o, i) => add(o, i + 1.11));
    this.shadowLights.forEach((l, i) => {
      add(l, 1000 + i);
      const t = (l as THREE.DirectionalLight).target;
      if (t) sig += t.position.x * 1.3 + t.position.y * 2.9 + t.position.z * 4.1;
    });
    return sig;
  }

  /** Point/spot lights that are switched off while their intensity is 0. */
  readonly toggledLights: THREE.Light[] = [];

  private cullers: NonNullable<Built['cull']>[] = [];
  private camWorld = new THREE.Vector3();

  /**
   * Per-frame visibility work for the camera about to render: per-instance frustum culling,
   * LOD selection and (when `fog` is true and height fog is on) skipping plants that the fog
   * hides completely.
   */
  cull(camera: THREE.Camera, fog = true) {
    if (!this.cullers.length) return;
    camera.updateMatrixWorld();
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const camPos = this.camWorld.setFromMatrixPosition(camera.matrixWorld);
    const env = this.env;
    const ctx = {
      // 1/400 transmittance is below one 8-bit step: hiding those plants changes no pixel
      seenThroughFog: fog && env.heightFog && (env.fogDensity as number) > 0 ? (p: THREE.Vector3) => heightFogTransmittance(env, camPos, p) > 0.0025 : null,
      // quantised (≈0.5% steps): scroll-damped fog values drift by tiny amounts every frame
      fogKey: Math.round(Math.log(1e-6 + (env.fogDensity as number)) * 200) * 1013 + Math.round((env.heightFogBase as number) * 20) * 7.7 + Math.round(Math.log(1e-6 + (env.heightFogFalloff as number)) * 200) * 31.3 + Math.round((env.heightFogNoise as number) * 200) * 3.1,
    };
    for (const c of this.cullers) c(camera, this.frustum, ctx);
  }

  // ─────────────────────────── animation & update ───────────────────────────

  /** Resets every animated value to the authored base state. */
  resetPose() {
    for (const l of this.live.values()) {
      const o = l.def;
      l.position = [...o.transform.position] as Vec3;
      l.rotation = [...o.transform.rotation] as Vec3;
      l.scale = [...o.transform.scale] as Vec3;
      l.visible = o.visible;
      for (const c of o.components) {
        const cur = l.props.get(c.type);
        if (!cur) continue;
        let changed = false;
        for (const [k, v] of Object.entries(c.props)) if (cur[k] !== v) {
          cur[k] = v;
          changed = true;
        }
        if (changed) l.updaters.get(c.type)?.(cur);
      }
      if (l.materialInstance && l.materialProps) {
        const mdef = this.project.materials.find((m) => m.id === l.def.components.find((c) => c.type === 'mesh')?.props.materialId);
        if (mdef) this.applyMaterialProps(l.materialInstance, mdef.props);
      }
    }
    let envChanged = false;
    for (const [k, v] of Object.entries(this.baseEnv)) if (this.env[k] !== v) {
      this.env[k] = v;
      envChanged = true;
    }
    if (envChanged) this.updateEnvScalars();
    this.activeCameraId = this.baseActiveCamera;
  }

  private applyMaterialProps(m: THREE.Material, p: Record<string, unknown>) {
    const mm = m as THREE.MeshStandardMaterial;
    if (p.color !== undefined && mm.color) mm.color.set(p.color as string);
    if (p.emissive !== undefined && mm.emissive) mm.emissive.set(p.emissive as string);
    if (p.emissiveIntensity !== undefined && 'emissiveIntensity' in mm) mm.emissiveIntensity = p.emissiveIntensity as number;
    if (p.opacity !== undefined) {
      mm.opacity = p.opacity as number;
      if ((p.opacity as number) < 1 && !mm.transparent) {
        mm.transparent = true;
        mm.needsUpdate = true;
      }
    }
    if (p.metalness !== undefined && 'metalness' in mm) mm.metalness = p.metalness as number;
    if (p.roughness !== undefined && 'roughness' in mm) mm.roughness = p.roughness as number;
    const sm = m as THREE.ShaderMaterial;
    if (sm.isShaderMaterial && sm.uniforms?.uColor && p.color) (sm.uniforms.uColor.value as THREE.Color).set(p.color as string);
  }

  /** Applies sampled clip values on top of the base pose. */
  applyClip(clip: AnimationClip | undefined | null, time: number) {
    this.resetPose();
    if (!clip || clip.sceneId !== this.sceneDef.id) return;
    let envDirty = false;
    const dirtyComps = new Set<string>();
    for (const v of sampleClip(clip, time)) {
      if (v.objectId === '$env') {
        this.env[v.property] = v.value;
        envDirty = true;
        continue;
      }
      if (v.objectId === '$scene') {
        if (v.property === 'activeCameraId' && typeof v.value === 'string' && this.live.get(v.value)?.camera) this.activeCameraId = v.value;
        continue;
      }
      const l = this.live.get(v.objectId);
      if (!l) continue;
      if (v.property === 'position') l.position = v.value as Vec3;
      else if (v.property === 'rotation') l.rotation = v.value as Vec3;
      else if (v.property === 'scale') l.scale = v.value as Vec3;
      else if (v.property === 'visible') l.visible = !!v.value;
      else {
        const [comp, field] = v.property.split('.');
        if (comp === 'material') {
          if (!l.materialInstance && l.meshes.length) {
            const src = l.meshes[0].material as THREE.Material;
            l.materialInstance = src.clone();
            this.disposables.push(l.materialInstance);
            for (const m of l.meshes) m.material = l.materialInstance;
            l.materialProps = {};
          }
          if (l.materialInstance) this.applyMaterialProps(l.materialInstance, { [field]: v.value });
          continue;
        }
        const props = l.props.get(comp);
        if (props) {
          props[field] = v.value;
          dirtyComps.add(`${v.objectId}|${comp}`);
        }
      }
    }
    for (const key of dirtyComps) {
      const [id, comp] = key.split('|');
      const l = this.live.get(id)!;
      l.updaters.get(comp)?.(l.props.get(comp)!);
    }
    if (envDirty) this.updateEnvScalars();
  }

  /** Editor hook: set the live transform while a gizmo is dragging. */
  setLiveTransform(objectId: string, t: { position?: Vec3; rotation?: Vec3; scale?: Vec3 }) {
    const l = this.live.get(objectId);
    if (!l) return;
    if (t.position) l.position = t.position;
    if (t.rotation) l.rotation = t.rotation;
    if (t.scale) l.scale = t.scale;
  }

  private syncTransforms() {
    for (const l of this.live.values()) {
      l.node.position.set(...l.position);
      l.node.rotation.set(l.rotation[0] * D2R, l.rotation[1] * D2R, l.rotation[2] * D2R, 'XYZ');
      l.node.scale.set(...l.scale);
      l.node.visible = l.visible && l.def.enabled;
    }
  }

  /**
   * Advances ambient motion/particles to absolute time `time` (seconds) and resolves cameras.
   * Deterministic: the same time always produces the same frame.
   */
  update(time: number, viewportHeight = 800, pixelRatio = 1) {
    const dt = time - this.time;
    this.time = time;
    const ambient = this.opts.reducedMotion ? 0 : time;
    this.syncTransforms();
    for (const l of this.live.values()) {
      const m = l.props.get('motion');
      if (m && !this.opts.editor) {
        const axis = new THREE.Vector3(...(m.spinAxis as Vec3));
        if (axis.lengthSq() > 0 && m.spinSpeed) {
          axis.normalize();
          l.node.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, (m.spinSpeed as number) * D2R * ambient));
        }
        if (m.floatAmplitude) l.node.position.y += (m.floatAmplitude as number) * Math.sin(ambient * (m.floatSpeed as number) * Math.PI * 2 + (m.phase as number));
      }
      if (l.animate && !this.opts.reducedMotion) l.animate(time);
      else if (l.mixer && !this.opts.reducedMotion) l.mixer.setTime(time);
    }
    for (const mat of this.particles) {
      if (mat.uniforms.uTime) mat.uniforms.uTime.value = ambient;
      if (mat.uniforms.uPixelRatio) mat.uniforms.uPixelRatio.value = pixelRatio;
      if (mat.uniforms.uViewport) mat.uniforms.uViewport.value = viewportHeight;
    }
    this.ambientTime = ambient;
    for (const u of this.plantUniforms) u.uTime.value = ambient;
    for (const t of this.ticks) t(ambient);
    for (const w of this.weathers) {
      const f = lightningAt(ambient, w.props.lightning as number, w.props.seed as number);
      if (f > 0) this.env.exposure = (this.env.exposure as number) * (1 + f * (w.props.lightningIntensity as number));
    }
    this.scene.updateMatrixWorld(true);
    // cameras after all other nodes so look-at targets are current
    for (const l of this.live.values()) if (l.camera) this.resolveCamera(l, ambient);
    this.scene.updateMatrixWorld(true);
    void dt;
  }

  /** Camera splines by their (immutable) point arrays: built once instead of every frame. */
  private curves = new WeakMap<Vec3[], THREE.CatmullRomCurve3>();
  private curveFor(points: Vec3[]): THREE.CatmullRomCurve3 {
    let c = this.curves.get(points);
    if (!c) {
      c = new THREE.CatmullRomCurve3(points.map((v) => new THREE.Vector3(...v)), false, 'centripetal');
      this.curves.set(points, c);
    }
    return c;
  }

  private resolveCamera(l: Live, ambient: number) {
    const p = l.props.get('camera')!;
    const node = l.node;
    const path = (p.path as Vec3[]) ?? [];
    const prog = Math.max(0, Math.min(1, p.pathProgress as number));
    if (path.length >= 2) {
      const curve = this.curveFor(path);
      // getPoint (not getPointAt): progress i/(n-1) lands exactly on control point i
      const world = curve.getPoint(prog);
      if (node.parent && node.parent !== this.scene) node.parent.worldToLocal(world);
      node.position.copy(world);
      node.updateMatrixWorld(true);
    }
    let target: THREE.Vector3 | null = null;
    if (p.lookAtMode === 'point') target = new THREE.Vector3(...(p.lookAtPoint as Vec3));
    else if (p.lookAtMode === 'object' && p.lookAtObjectId) {
      const t = this.live.get(p.lookAtObjectId as string);
      if (t) target = t.node.getWorldPosition(new THREE.Vector3());
    } else if (p.lookAtMode === 'path') {
      const tp = (p.pathTargets as Vec3[]) ?? [];
      if (tp.length >= 2) target = this.curveFor(tp).getPoint(prog);
      else if (tp.length === 1) target = new THREE.Vector3(...tp[0]);
      else if (path.length >= 2) target = this.curveFor(path).getPoint(Math.min(1, prog + 0.02));
    }
    if (target) {
      const eye = node.getWorldPosition(new THREE.Vector3());
      if (eye.distanceToSquared(target) > 1e-10) {
        const m = new THREE.Matrix4().lookAt(eye, target, new THREE.Vector3(0, 1, 0));
        const q = new THREE.Quaternion().setFromRotationMatrix(m);
        if (node.parent) {
          const pq = node.parent.getWorldQuaternion(new THREE.Quaternion());
          q.premultiply(pq.invert());
        }
        node.quaternion.copy(q);
      }
    }
    if (p.roll) node.rotateZ((p.roll as number) * D2R);
    const shake = p.shake as number;
    if (shake > 0 && ambient > 0) {
      node.rotateX(Math.sin(ambient * 1.3) * 0.004 * shake + Math.sin(ambient * 3.1) * 0.0015 * shake);
      node.rotateY(Math.sin(ambient * 0.9 + 1.0) * 0.005 * shake);
    }
  }

  /** Returns a configured camera for rendering at `aspect`. */
  camera(objectId: string | null | undefined, aspect: number): THREE.Camera {
    const id = objectId ?? this.activeCameraId;
    const l = id ? this.live.get(id) : undefined;
    const cam = l?.camera;
    if (!cam || !l) {
      this.fallbackCamera.aspect = aspect;
      this.fallbackCamera.updateProjectionMatrix();
      return this.fallbackCamera;
    }
    const p = l.props.get('camera')!;
    const a = (p.aspect as number) > 0 ? (p.aspect as number) : aspect;
    if (cam instanceof THREE.PerspectiveCamera) {
      let fov = p.fov as number;
      if (p.portraitFit !== false && a < 1) {
        // keep roughly the horizontal coverage of a landscape frame on tall screens
        const k = Math.min(1.9, 1 / a) * 0.8;
        fov = Math.min(100, 2 * THREE.MathUtils.RAD2DEG * Math.atan(Math.tan((fov * D2R) / 2) * Math.max(1, k)));
      }
      cam.fov = fov;
      cam.aspect = a;
    } else {
      const h = p.orthoSize as number;
      cam.left = -h * a;
      cam.right = h * a;
      cam.top = h;
      cam.bottom = -h;
    }
    cam.near = p.near as number;
    cam.far = p.far as number;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    return cam;
  }

  cameraIds(): string[] {
    return [...this.live.values()].filter((l) => l.camera).map((l) => l.def.id);
  }

  cameraProps(objectId: string | null | undefined): Record<string, unknown> | undefined {
    const id = objectId ?? this.activeCameraId;
    return id ? this.live.get(id)?.props.get('camera') : undefined;
  }

  /** Orients billboards (text with billboard, hotspot markers) towards the camera. */
  ambientTime = 0;

  faceCamera(camera: THREE.Camera) {
    for (const t of this.ticks) t(this.ambientTime, camera);
    const q = camera.getWorldQuaternion(new THREE.Quaternion());
    for (const m of this.textBillboards) {
      const pq = m.parent ? m.parent.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion();
      m.quaternion.copy(pq.multiply(q));
    }
  }

  stats() {
    let triangles = 0;
    let drawCalls = 0;
    let lights = 0;
    let shadowCasters = 0;
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (o.userData.shadowProxy) {
        shadowCasters++;
        return;
      }
      if (o.userData.batched) return; // drawn by its static batch
      if (mesh.isMesh) {
        drawCalls++;
        const g = mesh.geometry;
        const tris = g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
        const inst = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
        triangles += tris * inst;
        if (mesh.castShadow) shadowCasters++;
      }
      if ((o as THREE.Points).isPoints) drawCalls++;
      if ((o as THREE.Light).isLight && !(o as THREE.AmbientLight).isAmbientLight && !(o as THREE.HemisphereLight).isHemisphereLight) lights++;
    });
    const instancers = [...this.instanceSets].map(([id, s]) => ({ id, instances: s.instanceCount, drawn: s.drawn }));
    return { triangles: Math.round(triangles), drawCalls, lights, shadowCasters, ...(instancers.length && { instancers }) };
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.envTarget?.dispose();
    this.disc?.dispose();
    this.scene.clear();
  }
}

/** World-space position of an object's node (after update()). */
export function nodeWorldPosition(node: THREE.Object3D, offset?: Vec3): THREE.Vector3 {
  const v = offset ? new THREE.Vector3(...offset) : new THREE.Vector3();
  return node.localToWorld(v);
}
