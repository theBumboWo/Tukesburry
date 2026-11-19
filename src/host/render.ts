/** Render service: real WebGL stillframes, contact sheets and website page captures. */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { ValidationError } from '../core/engine';
import { slugify } from '../core/ids';
import { PageLane, getBrowser } from './browser';
import type { Session } from './session';

export interface FrameOptions {
  sceneId?: string | null;
  cameraId?: string | null;
  width?: number;
  height?: number;
  clipId?: string | null;
  time?: number;
  progress?: number;
  ambientTime?: number;
  quality?: 'high' | 'medium' | 'low';
  format?: 'png' | 'jpeg' | 'webp';
  name?: string;
  save?: boolean;
}

export interface RenderResult {
  file: string | null;
  mime: string;
  base64: string;
  width: number;
  height: number;
  info: Record<string, unknown>;
}

function decode(dataUrl: string) {
  const m = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
  if (!m) throw new Error('renderer returned no image');
  return { mime: m[1], base64: m[2] };
}

export class RenderService {
  private lane: PageLane;
  constructor(private session: Session, private baseUrl: () => string) {
    this.lane = new PageLane(() => `${this.baseUrl()}/render.html`);
  }

  private dims(o: FrameOptions) {
    const width = Math.round(o.width ?? 1280);
    const height = Math.round(o.height ?? 720);
    if (width < 16 || height < 16 || width > 4096 || height > 4096) throw new ValidationError('width/height must be 16..4096');
    return { width, height };
  }

  private async persist(base64: string, mime: string, name: string | undefined, save: boolean): Promise<string | null> {
    if (!save || !this.session.dir) return null;
    const dir = join(this.session.dir, 'renders');
    await mkdir(dir, { recursive: true });
    const ext = mime.split('/')[1] === 'jpeg' ? 'jpg' : mime.split('/')[1];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `${name ? slugify(name) : 'render'}-${stamp}.${ext}`);
    await writeFile(file, Buffer.from(base64, 'base64'));
    return file;
  }

  async info() {
    return this.lane.run((page) => page.evaluate(() => (window as any).tkInfo()));
  }

  async frame(o: FrameOptions): Promise<RenderResult> {
    const { width, height } = this.dims(o);
    const project = this.session.engine.toJSON();
    const sceneId = o.sceneId ?? project.settings.defaultSceneId ?? project.scenes[0]?.id;
    if (!sceneId || !project.scenes.some((s) => s.id === sceneId)) throw new ValidationError(`Scene "${sceneId}" not found`);
    const req = {
      project, sceneId, cameraId: o.cameraId ?? null, width, height, clipId: o.clipId ?? null, time: o.time, progress: o.progress,
      ambientTime: o.ambientTime, quality: o.quality ?? 'high', format: o.format ?? 'png', assetBase: `${this.baseUrl()}/project-assets/`,
    };
    const out = await this.lane.run((page) => page.evaluate((r) => (window as any).tkRender(r), req as any));
    const { mime, base64 } = decode(out.dataUrl);
    const file = await this.persist(base64, mime, o.name, o.save ?? true);
    return { file, mime, base64, width, height, info: { sceneId, ...out.stats, camera: out.camera, warnings: out.warnings } };
  }

  async sheet(o: FrameOptions & { frames?: number; columns?: number }): Promise<RenderResult & { times: number[] }> {
    const frames = Math.max(1, Math.min(36, Math.round(o.frames ?? 8)));
    const columns = Math.max(1, Math.min(8, Math.round(o.columns ?? 4)));
    const width = Math.round(o.width ?? 480);
    const height = Math.round(o.height ?? 270);
    const project = this.session.engine.toJSON();
    const clip = project.animations.find((c) => c.id === o.clipId);
    if (!clip) throw new ValidationError(`Clip "${o.clipId}" not found`);
    const req = { project, sceneId: clip.sceneId, cameraId: o.cameraId ?? null, width, height, clipId: clip.id, frames, columns, quality: o.quality ?? 'medium', format: o.format ?? 'jpeg', assetBase: `${this.baseUrl()}/project-assets/` };
    const out = await this.lane.run((page) => page.evaluate((r) => (window as any).tkRenderSheet(r), req as any));
    const { mime, base64 } = decode(out.dataUrl);
    const file = await this.persist(base64, mime, o.name ?? `${clip.name}-sheet`, o.save ?? true);
    return { file, mime, base64, width: width * columns, height: height * Math.ceil(frames / columns), times: out.times, info: { clipId: clip.id, frames, columns } };
  }

  /** Screenshot of a website page (HTML + 3D) at a scroll progress, from the live preview or an export. */
  async capturePage(o: { url: string; width?: number; height?: number; mobile?: boolean; reducedMotion?: boolean; save?: boolean; name?: string; fullPage?: boolean }) {
    const browser = await getBrowser();
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String((e as Error).message ?? e)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    try {
      const width = o.width ?? (o.mobile ? 390 : 1440);
      const height = o.height ?? (o.mobile ? 844 : 900);
      await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: !!o.mobile, hasTouch: !!o.mobile });
      if (o.reducedMotion) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.goto(o.url, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction('window.__tkReady === true', { timeout: 60000 });
      const state = await page.evaluate(() => ({ stats: (window as any).__tkStats ?? null, runtimeErrors: (window as any).__tkErrors ?? [], scrollY, title: document.title }));
      const buf = (await page.screenshot({ type: 'jpeg', quality: 85, fullPage: !!o.fullPage })) as Uint8Array;
      const base64 = Buffer.from(buf).toString('base64');
      const file = await this.persist(base64, 'image/jpeg', o.name ?? 'page', o.save ?? true);
      return { file, mime: 'image/jpeg', base64, width, height, info: { url: o.url, ...state, consoleErrors: errors } };
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  async listRenders() {
    if (!this.session.dir) return [];
    const dir = join(this.session.dir, 'renders');
    if (!existsSync(dir)) return [];
    const files = await readdir(dir);
    const out = [];
    for (const f of files) {
      const st = await stat(join(dir, f));
      out.push({ file: join(dir, f), bytes: st.size, createdAt: st.mtime.toISOString() });
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async readRender(file: string) {
    const dir = join(this.session.requireDir(), 'renders');
    const p = resolve(dir, file);
    if (relative(dir, p).startsWith('..')) throw new ValidationError('Path must be inside the project renders/ folder');
    const buf = await readFile(p);
    const mime = p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    return { file: p, mime, base64: buf.toString('base64') };
  }

  /** Re-encodes an image in Chrome (resize + WebP). Used by the exporter. */
  async optimizeImage(url: string, maxSize: number, quality = 0.86): Promise<{ base64: string; width: number; height: number } | null> {
    return this.lane.run((page) =>
      page.evaluate(
        async (u, max, q) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.src = u;
          await img.decode();
          const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(1, Math.round(img.naturalWidth * s));
          const h = Math.max(1, Math.round(img.naturalHeight * s));
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          c.getContext('2d')!.drawImage(img, 0, 0, w, h);
          const d = c.toDataURL('image/webp', q);
          if (!d.startsWith('data:image/webp')) return null;
          return { base64: d.split(',')[1], width: w, height: h };
        },
        url,
        maxSize,
        quality,
      ),
    );
  }

  /** Converts a model file (served at `url`) to GLB in Chrome, keeping animations. */
  async convertModel(url: string, ext: string, unitScale: number | 'auto' = 'auto'): Promise<{ glb: Buffer; animations: string[]; missing: string[]; unitScale: number; size: number[] }> {
    const r = await this.lane.run((page) => page.evaluate((req) => (window as any).tkConvertModel(req), { url, ext, unitScale } as any));
    return { glb: Buffer.from(r.base64, 'base64'), animations: r.animations, missing: r.missing, unitScale: r.unitScale, size: r.size };
  }

  async reset() {
    await this.lane.reset();
  }
}
