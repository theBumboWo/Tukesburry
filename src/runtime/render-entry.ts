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
    const cam = frame(rt, post, req, clipTimeOf(req));
    const fmt = req.format ?? 'png';
    const dataUrl = canvas!.toDataURL(`image/${fmt}`, 0.9);
    const p = new THREE.Vector3();
    cam.getWorldPosition(p);
    return {
      dataUrl,
      stats: rt.stats(),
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

Object.assign(window, { tkRender, tkRenderSheet, tkInfo, tkClearCaches: clearAssetCaches });
