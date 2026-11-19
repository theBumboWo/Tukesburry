/**
 * Headless stillframe renderer, loaded by the host inside a Chrome instance.
 * Renders a scene from a scene camera through the exact same runtime and
 * post-processing as the exported website.
 */
import * as THREE from 'three';
import { FONT_STACKS } from '../core/registry';
import type { Project } from '../core/types';
import { clearAssetCaches } from './loaders';
import { PostPipeline } from './post';
import { type Quality, SceneRuntime } from './scene';

export interface RenderRequest {
  project: Project;
  sceneId?: string | null;
  cameraId?: string | null;
  width: number;
  height: number;
  clipId?: string | null;
  /** Clip time in seconds. */
  time?: number;
  /** Alternative to time: 0..1 progress through the clip. */
  progress?: number;
  /** Ambient time (particles, motion) in seconds. */
  ambientTime?: number;
  quality?: Quality;
  format?: 'png' | 'jpeg' | 'webp';
  assetBase: string;
}

export interface SheetRequest extends RenderRequest {
  frames: number;
  columns: number;
}

let renderer: THREE.WebGLRenderer | null = null;
let canvas: HTMLCanvasElement | null = null;

function getRenderer(w: number, h: number) {
  if (!renderer) {
    canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(1);
  }
  renderer.setSize(w, h, false);
  return renderer;
}

async function prepare(req: RenderRequest) {
  const r = getRenderer(req.width, req.height);
  const t = req.project.site.theme;
  const rt = new SceneRuntime(req.project, req.sceneId ?? null, {
    renderer: r,
    assetUrl: (a) => req.assetBase + a.file,
    quality: req.quality ?? 'high',
    fonts: { display: FONT_STACKS[t.fontDisplay as string], body: FONT_STACKS[t.fontBody as string], mono: FONT_STACKS[t.fontMono as string] },
  });
  await rt.ready();
  const post = new PostPipeline(r, req.quality ?? 'high');
  post.setSize(req.width, req.height);
  return { r, rt, post };
}

function frame(rt: SceneRuntime, post: PostPipeline, req: RenderRequest, clipTime: number) {
  const clip = req.clipId ? req.project.animations.find((c) => c.id === req.clipId) : null;
  if (req.clipId && !clip) throw new Error(`clip ${req.clipId} not found`);
  rt.applyClip(clip, clipTime);
  const ambient = req.ambientTime ?? 0;
  rt.update(ambient, req.height, 1);
  const cam = rt.camera(req.cameraId ?? null, req.width / req.height);
  post.render(rt, cam, ambient);
  return cam;
}

function clipTimeOf(req: RenderRequest): number {
  const clip = req.clipId ? req.project.animations.find((c) => c.id === req.clipId) : null;
  if (req.progress !== undefined && clip) return req.progress * clip.duration;
  return req.time ?? 0;
}

async function tkRender(req: RenderRequest) {
  const { rt, post } = await prepare(req);
  try {
    if (req.cameraId && !rt.live.get(req.cameraId)?.camera) throw new Error(`"${req.cameraId}" is not a camera in this scene`);
    const r = renderer!;
    r.info.autoReset = false;
    r.info.reset();
    const cam = frame(rt, post, req, clipTimeOf(req));
    // what was actually drawn after culling and LOD selection (includes the few post-processing quads)
    const rendered = { calls: r.info.render.calls, triangles: r.info.render.triangles };
    r.info.autoReset = true;
    const fmt = req.format ?? 'png';
    const dataUrl = canvas!.toDataURL(`image/${fmt}`, 0.9);
    const p = new THREE.Vector3();
    cam.getWorldPosition(p);
    return {
      dataUrl,
      stats: { ...rt.stats(), rendered },
      camera: { id: (cam.userData.tkId as string) ?? null, position: p.toArray(), fallback: !cam.userData.tkId },
      warnings: rt.errors,
    };
  } finally {
    post.dispose();
    rt.dispose();
  }
}

/** Contact sheet of an animation: N evenly spaced frames in a grid, each labelled with its time. */
async function tkRenderSheet(req: SheetRequest) {
  const clip = req.project.animations.find((c) => c.id === req.clipId);
  if (!clip) throw new Error(`clip ${req.clipId} not found`);
  const { rt, post } = await prepare(req);
  try {
    const cols = Math.max(1, req.columns);
    const rows = Math.ceil(req.frames / cols);
    const sheet = document.createElement('canvas');
    sheet.width = cols * req.width;
    sheet.height = rows * req.height;
    const g = sheet.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, sheet.width, sheet.height);
    for (let i = 0; i < req.frames; i++) {
      const t = req.frames === 1 ? 0 : (i / (req.frames - 1)) * clip.duration;
      frame(rt, post, { ...req, ambientTime: req.ambientTime ?? t }, t);
      const x = (i % cols) * req.width;
      const y = Math.floor(i / cols) * req.height;
      g.drawImage(canvas!, x, y);
      g.fillStyle = 'rgba(0,0,0,.6)';
      g.fillRect(x + 6, y + 6, 92, 22);
      g.fillStyle = '#fff';
      g.font = '13px monospace';
      g.fillText(`${t.toFixed(2)}s  #${i}`, x + 12, y + 22);
    }
    return { dataUrl: sheet.toDataURL(`image/${req.format ?? 'png'}`, 0.9), times: Array.from({ length: req.frames }, (_, i) => (req.frames === 1 ? 0 : (i / (req.frames - 1)) * clip.duration)) };
  } finally {
    post.dispose();
    rt.dispose();
  }
}

/**
 * Converts FBX / OBJ / DAE / STL / PLY (and loose glTF) into a single GLB with its animations, so
 * the exported site only ever needs the small, fast glTF loader. FBX files authored in centimetres
 * (bounding box > 20 units, e.g. Mixamo) are scaled to metres when unitScale is "auto".
 */
async function tkConvertModel(req: { url: string; ext: string; unitScale?: number | 'auto' }) {
  const manager = new THREE.LoadingManager();
  const missing: string[] = [];
  manager.onError = (u) => missing.push(u);
  let root: THREE.Object3D;
  let animations: THREE.AnimationClip[] = [];
  const ext = req.ext.toLowerCase();
  if (ext === '.fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
    root = await new FBXLoader(manager).loadAsync(req.url);
    animations = root.animations ?? [];
  } else if (ext === '.obj') {
    const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
    root = await new OBJLoader(manager).loadAsync(req.url);
  } else if (ext === '.dae') {
    const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
    const r = await new ColladaLoader(manager).loadAsync(req.url);
    root = r!.scene;
    animations = (r!.scene as THREE.Object3D).animations ?? [];
  } else if (ext === '.stl' || ext === '.ply') {
    const geo = ext === '.stl'
      ? await new (await import('three/examples/jsm/loaders/STLLoader.js')).STLLoader(manager).loadAsync(req.url)
      : await new (await import('three/examples/jsm/loaders/PLYLoader.js')).PLYLoader(manager).loadAsync(req.url);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const vc = !!geo.attributes.color;
    // STL/PLY scans are usually Z-up
    geo.rotateX(-Math.PI / 2);
    root = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: vc ? 0xffffff : 0xb8b8b8, vertexColors: vc, roughness: 0.7 }));
  } else if (ext === '.gltf' || ext === '.glb') {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const g = await new GLTFLoader(manager).loadAsync(req.url);
    root = g.scene;
    animations = g.animations;
  } else throw new Error(`Unsupported model format ${ext}`);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  let scale = typeof req.unitScale === 'number' ? req.unitScale : 1;
  if (req.unitScale === 'auto' && (ext === '.fbx' || ext === '.dae') && Math.max(size.x, size.y, size.z) > 20) scale = 0.01;
  let out: THREE.Object3D = root;
  if (scale !== 1) {
    // a wrapper keeps the animation tracks (which address the original nodes) valid
    const wrap = new THREE.Group();
    wrap.name = 'Root';
    wrap.scale.setScalar(scale);
    wrap.add(root);
    out = wrap;
  }
  // FBX materials are Phong/Lambert: convert to PBR so lighting matches the rest of the scene
  out.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const conv = (mat: THREE.Material): THREE.Material => {
      const p = mat as THREE.MeshPhongMaterial;
      if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial || !(p.isMeshPhongMaterial || (mat as THREE.MeshLambertMaterial).isMeshLambertMaterial)) return mat;
      const s = new THREE.MeshStandardMaterial({
        name: mat.name, color: p.color, map: p.map, normalMap: p.normalMap ?? null, emissive: p.emissive, emissiveMap: p.emissiveMap ?? null,
        alphaMap: p.alphaMap ?? null, transparent: p.transparent, opacity: p.opacity, side: p.side, vertexColors: p.vertexColors,
        roughness: p.shininess !== undefined ? Math.max(0.25, 1 - Math.sqrt(p.shininess / 100)) : 0.8, metalness: 0,
      });
      return s;
    };
    m.material = Array.isArray(m.material) ? m.material.map(conv) : conv(m.material);
  });
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const glb = (await new GLTFExporter().parseAsync(out, { binary: true, animations, onlyVisible: false, embedImages: true, maxTextureSize: 4096 })) as ArrayBuffer;
  const bytes = new Uint8Array(glb);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(bin), animations: animations.map((a) => a.name), missing, unitScale: scale, size: size.multiplyScalar(scale).toArray() };
}

function tkInfo() {
  const r = getRenderer(4, 4);
  const gl = r.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    webgl2: r.capabilities.isWebGL2,
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    maxTextureSize: r.capabilities.maxTextureSize,
  };
}

Object.assign(window, { tkRender, tkRenderSheet, tkInfo, tkConvertModel, tkClearCaches: clearAssetCaches });
