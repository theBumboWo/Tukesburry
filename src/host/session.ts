/**
 * Session = the one engine instance the host serves, plus where it lives on
 * disk. The editor, every MCP connection and scripts share this object, so
 * they always see and edit the same project state.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { Engine, ValidationError } from '../core/engine';
import { slugify } from '../core/ids';
import { createEmptyProject } from '../core/project';
import { applyTemplate } from './templates';
import type { Asset, AssetKind } from '../core/types';
import { DEFAULT_MODEL_OPTIONS, type ImageEncoder, type ModelOptions, optimizeModel } from './models';
import { DataOps } from './data';

export interface ModelServices {
  convert(url: string, ext: string, unitScale: number | 'auto'): Promise<{ glb: Buffer; animations: string[]; missing: string[]; unitScale: number; size: number[] }>;
  encodeImage: ImageEncoder;
}

const KIND_BY_EXT: Record<string, AssetKind> = {
  '.glb': 'model', '.gltf': 'model', '.fbx': 'model', '.obj': 'model', '.dae': 'model', '.stl': 'model', '.ply': 'model',
  '.tkh': 'data', '.tks': 'data', '.tki': 'data',
  '.png': 'texture', '.jpg': 'texture', '.jpeg': 'texture', '.webp': 'texture', '.avif': 'texture', '.gif': 'texture',
  '.mp3': 'audio', '.ogg': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.flac': 'audio',
  '.mp4': 'video', '.webm': 'video', '.mov': 'video',
  '.woff': 'font', '.woff2': 'font', '.ttf': 'font', '.otf': 'font',
  '.glsl': 'shader', '.frag': 'shader', '.fs': 'shader',
  '.pdf': 'document', '.md': 'document', '.txt': 'document', '.ipynb': 'document', '.zip': 'other',
};

const MAX_IMPORT_BYTES = 512 * 1024 * 1024;

export function kindForFile(name: string): AssetKind {
  return KIND_BY_EXT[extname(name).toLowerCase()] ?? 'other';
}

/** Reads width/height from PNG, JPEG, GIF and WebP headers without decoding. */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

/** Inspects a GLB: mesh/material/texture counts, triangle estimate, extensions. */
export function glbInfo(buf: Buffer): Record<string, unknown> | null {
  try {
    if (buf.readUInt32LE(0) !== 0x46546c67) return null;
    const jsonLen = buf.readUInt32LE(12);
    const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
    let triangles = 0;
    for (const m of json.meshes ?? []) for (const p of m.primitives ?? []) {
      const acc = p.indices !== undefined ? json.accessors?.[p.indices] : json.accessors?.[p.attributes?.POSITION];
      if (acc) triangles += Math.floor(acc.count / 3);
    }
    return {
      meshes: json.meshes?.length ?? 0,
      materials: json.materials?.length ?? 0,
      textures: json.textures?.length ?? 0,
      animations: (json.animations ?? []).map((a: { name?: string }, i: number) => a.name || `animation_${i}`),
      triangles,
      extensionsUsed: json.extensionsUsed ?? [],
    };
  } catch {
    return null;
  }
}

export class Session {
  engine = new Engine(createEmptyProject('Untitled'));
  dir: string | null = null;
  readonly projectsRoot: string;
  private autosaveTimer: NodeJS.Timeout | null = null;
  lastSavedAt: string | null = null;

  readonly dataDir: string;

  constructor(projectsRoot: string, autosaveSeconds = 0, dataDir = join(homedir(), '.tukesburry')) {
    this.projectsRoot = resolve(projectsRoot);
    this.dataDir = dataDir;
    if (autosaveSeconds > 0) {
      this.autosaveTimer = setInterval(() => {
        if (this.dir && this.engine.dirty) this.save().catch((e) => console.error('[autosave]', e));
      }, autosaveSeconds * 1000);
      this.autosaveTimer.unref();
    }
  }

  get assetsDir() {
    return this.dir ? join(this.dir, 'assets') : null;
  }

  requireDir(): string {
    if (!this.dir) throw new ValidationError('No project is open on disk. Use project_create or project_open first.');
    return this.dir;
  }

  resolveProjectDir(dirOrName: string): string {
    return isAbsolute(dirOrName) ? dirOrName : resolve(this.projectsRoot, dirOrName);
  }

  async create(name: string, dir?: string, template: 'empty' | 'basic' | 'forest' = 'basic') {
    const target = this.resolveProjectDir(dir ?? slugify(name));
    if (existsSync(join(target, 'project.json'))) throw new ValidationError(`A project already exists at ${target}`);
    await mkdir(join(target, 'assets'), { recursive: true });
    const engine = new Engine(createEmptyProject(name));
    engine.load(engine.project);
    this.swap(engine, target);
    if (template === 'basic') this.engine.createScene({ name: 'Main', template: 'basic' });
    if (template === 'forest') await applyTemplate(this, 'forest');
    await this.save();
    await this.remember(target).catch(() => undefined);
    return { dir: target, project: this.engine.summary() };
  }

  async open(dir: string) {
    const target = this.resolveProjectDir(dir);
    const file = join(target, 'project.json');
    if (!existsSync(file)) throw new ValidationError(`No project.json in ${target}`);
    const engine = Engine.fromJSON(JSON.parse(await readFile(file, 'utf8')));
    this.swap(engine, target);
    await this.remember(target).catch(() => undefined);
    return { dir: target, project: this.engine.summary() };
  }

  private listeners: ((e: { revision: number; label: string }) => void)[] = [];

  /** Subscribe to changes that survive project switches. */
  onChange(fn: (e: { revision: number; label: string }) => void) {
    this.listeners.push(fn);
  }

  private swap(engine: Engine, dir: string) {
    const rev = this.engine.revision;
    engine.revision = rev;
    this.engine = engine;
    this.dir = dir;
    engine.on((e) => this.listeners.forEach((l) => l(e)));
    engine.revision++;
    this.listeners.forEach((l) => l({ revision: engine.revision, label: 'open project' }));
  }

  async save() {
    const dir = this.requireDir();
    await mkdir(dir, { recursive: true });
    await this.data.collectGarbage().catch(() => undefined);
    const file = join(dir, 'project.json');
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.engine.toJSON(), null, 2));
    if (existsSync(file)) await copyFile(file, `${file}.bak`);
    await rename(tmp, file);
    this.engine.markSaved();
    this.lastSavedAt = new Date().toISOString();
    return { saved: file, revision: this.engine.revision };
  }

  /** Closes the project (the caller saves first if wanted). Returns to an empty, unsaved document. */
  close() {
    const engine = new Engine(createEmptyProject('Untitled'));
    const rev = this.engine.revision;
    this.engine = engine;
    this.dir = null;
    engine.revision = rev + 1;
    engine.on((e) => this.listeners.forEach((l) => l(e)));
    this.listeners.forEach((l) => l({ revision: engine.revision, label: 'close project' }));
  }

  private recentFile() {
    return join(this.dataDir, 'recent.json');
  }

  private async readRecent(): Promise<{ dir: string; openedAt: string }[]> {
    try {
      return JSON.parse(await readFile(this.recentFile(), 'utf8'));
    } catch {
      return [];
    }
  }

  private async remember(dir: string) {
    const list = (await this.readRecent()).filter((r) => resolve(r.dir) !== resolve(dir));
    list.unshift({ dir, openedAt: new Date().toISOString() });
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(this.recentFile(), JSON.stringify(list.slice(0, 50), null, 2));
  }

  async forgetRecent(dir: string) {
    const list = (await this.readRecent()).filter((r) => resolve(r.dir) !== resolve(dir));
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(this.recentFile(), JSON.stringify(list, null, 2));
    return { removed: dir };
  }

  /** Recent projects plus projects found in the projects root, for the Hub. */
  async hubProjects() {
    const seen = new Set<string>();
    const out: { dir: string; name: string; updatedAt: string; openedAt: string | null; scenes: number; pages: number; missing: boolean }[] = [];
    const add = async (dir: string, openedAt: string | null) => {
      const key = resolve(dir).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      try {
        const j = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
        out.push({ dir, name: j.name, updatedAt: j.updatedAt, openedAt, scenes: j.scenes?.length ?? 0, pages: j.site?.pages?.length ?? 0, missing: false });
      } catch {
        if (openedAt) out.push({ dir, name: basename(dir), updatedAt: '', openedAt, scenes: 0, pages: 0, missing: true });
      }
    };
    for (const r of await this.readRecent()) await add(r.dir, r.openedAt);
    for (const p of await this.listProjects()) await add(p.dir, null);
    return out.sort((a, b) => (b.openedAt ?? b.updatedAt).localeCompare(a.openedAt ?? a.updatedAt));
  }

  async listProjects() {
    if (!existsSync(this.projectsRoot)) return [];
    const out: { dir: string; name: string; updatedAt: string }[] = [];
    for (const d of await readdir(this.projectsRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = join(this.projectsRoot, d.name, 'project.json');
      if (!existsSync(f)) continue;
      try {
        const j = JSON.parse(await readFile(f, 'utf8'));
        out.push({ dir: join(this.projectsRoot, d.name), name: j.name, updatedAt: j.updatedAt });
      } catch {
        /* skip unreadable */
      }
    }
    return out;
  }

  /** Model conversion/optimisation services (wired by the host: they need the Chrome render lane). */
  models: ModelServices | null = null;
  /** Terrain and instance data edits (sculpt, paint, place, scatter). */
  readonly data = new DataOps(this);

  /**
   * Model import: keeps the original under assets/.source/, converts it to GLB if needed and writes
   * the optimised GLB (LODs, compression, WebP textures) as the asset file.
   */
  private async prepareModel(srcRel: string, ext: string, options?: Partial<ModelOptions> & { unitScale?: number | 'auto' }): Promise<{ glb: Buffer; meta: Record<string, unknown> }> {
    const meta: Record<string, unknown> = { source: srcRel, sourceFormat: ext.slice(1) };
    const assetsDir = join(this.requireDir(), 'assets');
    let glb: Buffer = await readFile(join(assetsDir, srcRel));
    const svc = this.models;
    if (ext !== '.glb') {
      if (!svc) throw new ValidationError(`Converting ${ext} needs the host's renderer (Chrome/Edge); import a .glb instead`);
      const r = await svc.convert(`/project-assets/${srcRel.split('/').map(encodeURIComponent).join('/')}`, ext, options?.unitScale ?? 'auto');
      glb = r.glb;
      meta.unitScale = r.unitScale;
      meta.size = r.size;
      if (r.missing.length) meta.missingFiles = r.missing.slice(0, 20);
    }
    const o: ModelOptions = { ...DEFAULT_MODEL_OPTIONS, ...(options ?? {}) };
    try {
      const r = await optimizeModel(new Uint8Array(glb), o, svc?.encodeImage);
      Object.assign(meta, r.stats, { optimization: r.report, options: o });
      glb = Buffer.from(r.glb);
    } catch (e) {
      Object.assign(meta, glbInfo(glb) ?? {}, { optimizationError: (e as Error).message });
    }
    return { glb, meta };
  }

  /** Re-runs the model pipeline from the kept source file with new options (LOD ratios, texture size...). */
  async optimizeModelAsset(assetId: string, options: Partial<ModelOptions> & { unitScale?: number | 'auto' }): Promise<Asset> {
    const a = this.engine.asset(assetId);
    if (a.kind !== 'model') throw new ValidationError(`Asset ${assetId} is not a model`);
    const src = (a.meta.source as string | undefined) ?? a.file;
    const ext = extname(src).toLowerCase();
    const { glb, meta } = await this.prepareModel(src, ext, { ...((a.meta.options as object) ?? {}), ...options });
    const assetsDir = join(this.requireDir(), 'assets');
    // new file name so caches (editor, CDN) never serve the old geometry
    const stem = a.file.replace(/\.glb$/i, '').replace(/~\d+$/, '');
    let rel = `${stem}~1.glb`;
    for (let n = 2; existsSync(join(assetsDir, rel)); n++) rel = `${stem}~${n}.glb`;
    await writeFile(join(assetsDir, rel), glb);
    const old = a.file;
    const updated = this.engine.transact('optimize model', () => {
      const x = this.engine.asset(assetId);
      x.file = rel;
      x.bytes = glb.length;
      x.meta = meta;
      return structuredClone(x);
    });
    if (old !== src && old !== rel) await unlink(join(assetsDir, old)).catch(() => undefined);
    return updated;
  }

  /** Copies a file (local path, http(s) URL or raw bytes) into the project and registers it. */
  async importAsset(opts: { source?: string; data?: Buffer; fileName?: string; name?: string; folder?: string; id?: string; optimize?: Partial<ModelOptions> & { unitScale?: number | 'auto' } }): Promise<Asset> {
    const assetsDir = join(this.requireDir(), 'assets');
    let buf: Buffer;
    let fileName = opts.fileName;
    if (opts.data) buf = opts.data;
    else if (opts.source && /^https?:\/\//i.test(opts.source)) {
      const r = await fetch(opts.source);
      if (!r.ok) throw new ValidationError(`Download failed: ${r.status} ${opts.source}`);
      buf = Buffer.from(await r.arrayBuffer());
      fileName ??= basename(new URL(opts.source).pathname) || 'download';
    } else if (opts.source) {
      const p = resolve(opts.source);
      const st = await stat(p).catch(() => null);
      if (!st?.isFile()) throw new ValidationError(`File not found: ${p}`);
      if (st.size > MAX_IMPORT_BYTES) throw new ValidationError(`File too large (${st.size} bytes)`);
      buf = await readFile(p);
      fileName ??= basename(p);
    } else throw new ValidationError('Provide source (path or URL) or data');
    if (buf.length > MAX_IMPORT_BYTES) throw new ValidationError('File too large');
    fileName = (fileName ?? 'asset').replace(/[^\w.\-]+/g, '_');
    const folder = (opts.folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.\.+/g, '');
    const kind = kindForFile(fileName);
    const sha1 = createHash('sha1').update(buf).digest('hex');
    const existing = this.engine.project.assets.find((a) => a.sha1 === sha1 && a.folder === folder);
    if (existing) return existing;
    const ext = extname(fileName);
    const stem = fileName.slice(0, fileName.length - ext.length) || 'asset';
    await mkdir(join(assetsDir, folder), { recursive: true });
    if (kind === 'model') {
      // original kept for re-optimising; the optimised GLB is what scenes and exports use
      const srcDir = folder ? `.source/${folder}` : '.source';
      await mkdir(join(assetsDir, srcDir), { recursive: true });
      let srcRel = `${srcDir}/${stem}${ext}`;
      for (let n = 2; existsSync(join(assetsDir, srcRel)); n++) srcRel = `${srcDir}/${stem}-${n}${ext}`;
      await writeFile(join(assetsDir, srcRel), buf);
      const { glb, meta } = await this.prepareModel(srcRel, ext.toLowerCase(), opts.optimize);
      let rel = folder ? `${folder}/${stem}.glb` : `${stem}.glb`;
      for (let n = 2; existsSync(join(assetsDir, rel)); n++) rel = folder ? `${folder}/${stem}-${n}.glb` : `${stem}-${n}.glb`;
      await writeFile(join(assetsDir, rel), glb);
      return this.engine.registerAsset({ id: opts.id, name: opts.name ?? stem, kind, file: rel, folder, bytes: glb.length, sha1, meta });
    }
    let rel = folder ? `${folder}/${stem}${ext}` : `${stem}${ext}`;
    for (let n = 2; existsSync(join(assetsDir, rel)); n++) rel = folder ? `${folder}/${stem}-${n}${ext}` : `${stem}-${n}${ext}`;
    await writeFile(join(assetsDir, rel), buf);
    const meta: Record<string, unknown> = {};
    if (kind === 'texture') Object.assign(meta, imageSize(buf) ?? {});
    return this.engine.registerAsset({ id: opts.id, name: opts.name ?? stem, kind, file: rel, folder, bytes: buf.length, sha1, meta });
  }

  async deleteAssetFile(asset: Asset) {
    if (!this.assetsDir) return;
    const p = join(this.assetsDir, asset.file);
    if (relative(this.assetsDir, p).startsWith('..')) return;
    if (!this.engine.project.assets.some((a) => a.file === asset.file)) await unlink(p).catch(() => undefined);
  }

  assetPath(asset: Asset): string {
    const base = this.assetsDir;
    if (!base) throw new ValidationError('No project open');
    const p = resolve(base, asset.file);
    if (relative(base, p).startsWith('..')) throw new ValidationError('Invalid asset path');
    return p;
  }
}
