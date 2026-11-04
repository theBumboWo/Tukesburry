/**
 * Website exporter: validates the project, copies and optimises only the
 * assets that are referenced, renders poster images, writes static semantic
 * HTML per page plus the runtime bundle, and produces a performance report.
 * The result is a plain static folder deployable to any web host.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Issue } from '../core/engine';
import { ValidationError } from '../core/engine';
import type { Asset, Page, Project } from '../core/types';
import { renderPage, siteData } from '../site/html';
import { getBrowser } from './browser';
import { RUNTIME_SITE_JS } from './paths';
import type { RenderService } from './render';
import type { Session } from './session';

const MARKER = '.tukesburry-build';

export interface ExportProgress {
  stage: string;
  progress: number;
  message?: string;
}

export interface ExportReport {
  ok: boolean;
  outDir: string;
  startedAt: string;
  durationMs: number;
  issues: Issue[];
  pages: { slug: string; file: string; scene: string | null; stats?: Record<string, unknown>; htmlBytes: number }[];
  assets: { id: string; name: string; kind: string; file: string; bytes: number; originalBytes: number; optimized?: string }[];
  totals: { files: number; bytes: number; gzipBytes: number; initialLoadBytes: number; runtimeBytes: number; runtimeGzipBytes: number };
  warnings: string[];
}

function hash8(buf: Buffer | string) {
  return createHash('sha1').update(buf).digest('hex').slice(0, 8);
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

export class Exporter {
  lastReport: ExportReport | null = null;

  constructor(private session: Session, private renderer: RenderService, private baseUrl: () => string) {}

  outDir(): string {
    const dir = this.session.requireDir();
    const o = this.session.engine.project.export.outDir || 'build';
    return isAbsolute(o) ? o : resolve(dir, o);
  }

  /** Engine validation plus export-specific checks (files on disk, budgets). */
  async validate(): Promise<Issue[]> {
    const engine = this.session.engine;
    const p = engine.project;
    const issues = engine.validate();
    for (const a of p.assets) {
      if (!this.session.dir) break;
      if (!existsSync(this.session.assetPath(a))) issues.push({ severity: 'error', where: `asset ${a.name}`, message: `file missing on disk: assets/${a.file}` });
    }
    if (!p.site.pages.length) issues.push({ severity: 'error', where: 'site', message: 'nothing to export: create at least one page' });
    const ex = p.export;
    for (const a of p.assets) {
      if (a.kind === 'texture' && typeof a.meta.width === 'number' && Math.max(a.meta.width as number, a.meta.height as number) > ex.budgetTextureSize) {
        issues.push({ severity: 'info', where: `asset ${a.name}`, message: `${a.meta.width}x${a.meta.height} exceeds the ${ex.budgetTextureSize}px texture budget; export will downscale it` });
      }
      if (a.kind === 'model' && typeof a.meta.triangles === 'number' && (a.meta.triangles as number) > ex.budgetTriangles / 2) {
        issues.push({ severity: 'warning', where: `asset ${a.name}`, message: `${a.meta.triangles} triangles; consider decimating (e.g. gltfpack -si 0.5 -cc) - the runtime supports meshopt compression` });
      }
      if (a.kind === 'video' && a.bytes > 15 * 1024 * 1024) issues.push({ severity: 'warning', where: `asset ${a.name}`, message: `${(a.bytes / 1048576).toFixed(1)} MB video; host large videos externally or compress (H.264/VP9, ~2-4 Mbps)` });
    }
    for (const m of p.materials) {
      if ((m.props.transmission as number) > 0) issues.push({ severity: 'info', where: `material ${m.name}`, message: 'transmission (glass) renders the scene twice; disabled automatically on low-end devices' });
    }
    return issues;
  }

  private referencedAssets(project: Project): Asset[] {
    const json = JSON.stringify({ ...siteData(project), assets: [] });
    return project.assets.filter((a) => json.includes(`"${a.id}"`));
  }

  async build(opts: { force?: boolean; posters?: boolean; onProgress?: (p: ExportProgress) => void } = {}): Promise<ExportReport> {
    const t0 = Date.now();
    const startedAt = new Date().toISOString();
    const progress = (stage: string, p: number, message?: string) => opts.onProgress?.({ stage, progress: p, message });
    const project: Project = this.session.engine.toJSON();
    const ex = project.export;
    const warnings: string[] = [];

    progress('validate', 0.02);
    const issues = await this.validate();
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length && !opts.force) {
      const report: ExportReport = { ok: false, outDir: this.outDir(), startedAt, durationMs: Date.now() - t0, issues, pages: [], assets: [], totals: { files: 0, bytes: 0, gzipBytes: 0, initialLoadBytes: 0, runtimeBytes: 0, runtimeGzipBytes: 0 }, warnings: ['Build stopped: fix the errors above or pass force: true.'] };
      this.lastReport = report;
      return report;
    }
    if (!existsSync(RUNTIME_SITE_JS)) throw new Error(`Runtime bundle missing at ${RUNTIME_SITE_JS}; run "npm run build"`);

    // ── output directory (only ever wipe a folder we created) ──
    const out = this.outDir();
    const projectDir = this.session.requireDir();
    if (resolve(out) === resolve(projectDir) || !relative(out, projectDir).startsWith('..') && relative(out, projectDir) !== '') {
      throw new ValidationError('export.outDir must not be the project folder or one of its parents');
    }
    if (existsSync(out)) {
      const entries = await readdir(out);
      if (entries.length && !entries.includes(MARKER)) throw new ValidationError(`${out} is not empty and was not created by the exporter; choose another export.outDir`);
      await rm(out, { recursive: true, force: true });
    }
    await mkdir(join(out, 'assets'), { recursive: true });
    await writeFile(join(out, MARKER), `Generated by Tukesburry at ${startedAt}. This folder is replaced on every export.\n`);

    // ── assets ──
    progress('assets', 0.1);
    const used = this.referencedAssets(project);
    const assetRows: ExportReport['assets'] = [];
    const fileMap = new Map<string, string>();
    for (let i = 0; i < used.length; i++) {
      const a = used[i];
      progress('assets', 0.1 + 0.35 * (i / Math.max(1, used.length)), a.name);
      const src = this.session.assetPath(a);
      const buf = await readFile(src);
      const ext = extname(a.file).toLowerCase();
      const safe = a.file.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40);
      let outBuf = buf;
      let outExt = ext;
      let optimized: string | undefined;
      const w = a.meta.width as number | undefined;
      const h = a.meta.height as number | undefined;
      const isRaster = a.kind === 'texture' && ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
      const tooBig = !!(w && h && Math.max(w, h) > ex.budgetTextureSize);
      if (isRaster && (tooBig || (buf.length > 250 * 1024 && ext !== '.webp'))) {
        try {
          const r = await this.renderer.optimizeImage(`${this.baseUrl()}/project-assets/${a.file}`, tooBig ? ex.budgetTextureSize : Math.max(w ?? 0, h ?? 0) || 8192);
          if (r) {
            const nb = Buffer.from(r.base64, 'base64');
            if (nb.length < buf.length || tooBig) {
              outBuf = nb;
              outExt = '.webp';
              optimized = `${w}x${h} ${ext} → ${r.width}x${r.height} webp`;
            }
          }
        } catch (e) {
          warnings.push(`Could not optimise ${a.name}: ${(e as Error).message}`);
        }
      }
      const name = `${safe}.${hash8(outBuf)}${outExt}`;
      await writeFile(join(out, 'assets', name), outBuf);
      fileMap.set(a.id, name);
      assetRows.push({ id: a.id, name: a.name, kind: a.kind, file: `assets/${name}`, bytes: outBuf.length, originalBytes: buf.length, optimized });
    }

    // ── site data ──
    const data = siteData(project);
    data.assets = used.map((a) => ({ ...a, file: fileMap.get(a.id)! }));
    const dataJson = JSON.stringify(data);
    const dataName = `site.${hash8(dataJson)}.json`;
    await writeFile(join(out, dataName), dataJson);

    // ── runtime ──
    progress('runtime', 0.5);
    const runtime = await readFile(RUNTIME_SITE_JS);
    const runtimeName = `tk-runtime.${hash8(runtime)}.js`;
    await writeFile(join(out, runtimeName), runtime);

    // ── posters (real renders of each page's opening frame) ──
    const posters = new Map<string, string>();
    const pageStats = new Map<string, Record<string, unknown>>();
    const scenePages = project.site.pages.filter((p) => p.sceneId);
    if ((opts.posters ?? ex.poster) && scenePages.length) {
      for (let i = 0; i < scenePages.length; i++) {
        const p = scenePages[i];
        progress('posters', 0.52 + 0.3 * (i / scenePages.length), p.slug);
        try {
          const r = await this.renderer.frame({ sceneId: p.sceneId, clipId: p.clipId, progress: 0, width: 1600, height: 900, format: 'webp', quality: 'high', save: false });
          const buf = Buffer.from(r.base64, 'base64');
          const name = `poster-${p.slug}.${hash8(buf)}.webp`;
          await writeFile(join(out, 'assets', name), buf);
          posters.set(p.id, `assets/${name}`);
          pageStats.set(p.id, r.info);
        } catch (e) {
          warnings.push(`Poster for "${p.slug}" failed: ${(e as Error).message}`);
        }
      }
    }

    // ── HTML ──
    progress('html', 0.85);
    const pageRows: ExportReport['pages'] = [];
    const assetById = new Map(data.assets.map((a) => [a.id, a]));
    for (const p of project.site.pages) {
      const isHome = p.id === project.site.homePageId;
      const root = isHome ? '' : '../';
      const html = renderPage(data, p, {
        root,
        assetUrl: (a: Asset) => `${root}assets/${assetById.get(a.id)?.file ?? a.file}`,
        runtimeSrc: `${root}${runtimeName}`,
        dataUrl: `${root}${dataName}`,
        posterUrl: posters.has(p.id) ? `${root}${posters.get(p.id)}` : null,
        canonicalBase: ex.siteUrl || undefined,
      });
      const file = isHome ? 'index.html' : `${p.slug}/index.html`;
      await mkdir(dirname(join(out, file)), { recursive: true });
      await writeFile(join(out, file), html);
      pageRows.push({ slug: p.slug, file, scene: p.sceneId, stats: pageStats.get(p.id), htmlBytes: Buffer.byteLength(html) });
    }
    await writeFile(join(out, '404.html'), notFound(project));
    await writeFile(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n${ex.siteUrl ? `Sitemap: ${ex.siteUrl.replace(/\/$/, '')}/sitemap.xml\n` : ''}`);
    if (ex.siteUrl) {
      const base = ex.siteUrl.replace(/\/$/, '');
      const urls = project.site.pages.map((p) => `<url><loc>${base}/${p.id === project.site.homePageId ? '' : p.slug + '/'}</loc></url>`).join('');
      await writeFile(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`);
    }
    await writeFile(join(out, '.nojekyll'), '');
    await writeFile(join(out, '_headers'), `/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/tk-runtime.*\n  Cache-Control: public, max-age=31536000, immutable\n/site.*\n  Cache-Control: public, max-age=31536000, immutable\n`);

    // ── report ──
    progress('report', 0.95);
    let bytes = 0;
    let gz = 0;
    const files = await walk(out);
    for (const f of files) {
      const st = await stat(f);
      bytes += st.size;
      if (/\.(html|js|json|css|txt|xml|svg)$/.test(f)) gz += gzipSync(await readFile(f)).length;
      else gz += st.size;
    }
    const runtimeGz = gzipSync(runtime).length;
    const home = project.site.pages.find((p) => p.id === project.site.homePageId);
    const homeAssets = home ? this.pageAssetBytes(data, home, assetRows) : 0;
    const homeHtml = pageRows.find((r) => r.slug === home?.slug)?.htmlBytes ?? 0;
    const initialLoad = homeHtml + runtime.length + Buffer.byteLength(dataJson) + homeAssets + (home && posters.has(home.id) ? (await stat(join(out, posters.get(home.id)!))).size : 0);
    const budget = ex.budgetDownloadMB * 1048576;
    if (initialLoad > budget) warnings.push(`Home page download ≈ ${(initialLoad / 1048576).toFixed(1)} MB exceeds the ${ex.budgetDownloadMB} MB budget`);
    for (const r of pageRows) {
      const s = r.stats as { triangles?: number; drawCalls?: number; lights?: number; shadowCasters?: number } | undefined;
      if (!s) continue;
      if ((s.triangles ?? 0) > ex.budgetTriangles) warnings.push(`Page "${r.slug}": ${s.triangles} triangles exceeds budget ${ex.budgetTriangles}`);
      if ((s.lights ?? 0) > ex.budgetLights) warnings.push(`Page "${r.slug}": ${s.lights} dynamic lights exceeds budget ${ex.budgetLights}`);
      if ((s.drawCalls ?? 0) > 300) warnings.push(`Page "${r.slug}": ${s.drawCalls} draw calls; merge meshes or use the scatter component`);
      if ((s.shadowCasters ?? 0) > 60) warnings.push(`Page "${r.slug}": ${s.shadowCasters} shadow casters; disable castShadow on small objects`);
    }
    for (const i of issues) if (i.severity === 'warning') warnings.push(`${i.where}: ${i.message}`);

    const report: ExportReport = {
      ok: true,
      outDir: out,
      startedAt,
      durationMs: Date.now() - t0,
      issues,
      pages: pageRows,
      assets: assetRows,
      totals: { files: files.length, bytes, gzipBytes: gz, initialLoadBytes: initialLoad, runtimeBytes: runtime.length, runtimeGzipBytes: runtimeGz },
      warnings,
    };
    await writeFile(join(out, 'build-report.json'), JSON.stringify(report, null, 2));
    this.lastReport = report;
    progress('done', 1);
    return report;
  }

  private pageAssetBytes(project: Project, page: Page, rows: ExportReport['assets']): number {
    const scene = project.scenes.find((s) => s.id === page.sceneId);
    const json = JSON.stringify({ page, scene, materials: project.materials });
    let n = 0;
    for (const r of rows) if (json.includes(`"${r.id}"`) && r.kind !== 'video' && r.kind !== 'audio' && r.kind !== 'document') n += r.bytes;
    return n;
  }

  async files() {
    const out = this.outDir();
    if (!existsSync(out)) return [];
    const files = await walk(out);
    return Promise.all(files.map(async (f) => ({ path: relative(out, f).replace(/\\/g, '/'), bytes: (await stat(f)).size })));
  }

  async readFile(path: string) {
    const out = this.outDir();
    const p = resolve(out, path);
    if (relative(out, p).startsWith('..')) throw new ValidationError('Path must be inside the export folder');
    const buf = await readFile(p);
    if (/\.(png|jpe?g|webp|gif|glb|mp3|mp4|webm|woff2?)$/i.test(p)) return { path, bytes: buf.length, binary: true };
    return { path, bytes: buf.length, text: buf.toString('utf8').slice(0, 200_000) };
  }

  /**
   * Loads the exported site in real browsers (desktop, mobile, reduced motion, no-JS) served
   * from the export folder only, and reports console errors, failed requests, timings and screenshots.
   */
  async test(opts: { pages?: string[] } = {}) {
    const report = this.lastReport;
    const out = this.outDir();
    if (!existsSync(join(out, 'index.html'))) throw new ValidationError('No export found; run export_build first');
    const browser = await getBrowser();
    const base = `${this.baseUrl()}/exported/`;
    const project = this.session.engine.project;
    const pages = project.site.pages.filter((p) => !opts.pages?.length || opts.pages.includes(p.slug) || opts.pages.includes(p.id));
    const profiles = [
      { name: 'desktop', width: 1440, height: 900, mobile: false, reduced: false, js: true },
      { name: 'mobile', width: 390, height: 844, mobile: true, reduced: false, js: true },
      { name: 'reduced-motion', width: 1280, height: 800, mobile: false, reduced: true, js: true },
      { name: 'no-javascript', width: 1280, height: 800, mobile: false, reduced: false, js: false },
    ];
    const results: Record<string, unknown>[] = [];
    const shots: { label: string; base64: string }[] = [];
    for (const pg of pages) {
      const url = base + (pg.id === project.site.homePageId ? '' : `${pg.slug}/`);
      for (const prof of profiles) {
        const page = await browser.newPage();
        const consoleErrors: string[] = [];
        const failed: string[] = [];
        page.on('pageerror', (e) => consoleErrors.push(String((e as Error).message ?? e)));
        page.on('console', (m) => {
          if (m.type() === 'error') consoleErrors.push(m.text());
        });
        page.on('requestfailed', (r) => failed.push(`${r.url()} (${r.failure()?.errorText})`));
        page.on('response', (r) => {
          if (r.status() >= 400) failed.push(`${r.url()} → ${r.status()}`);
        });
        try {
          await page.setJavaScriptEnabled(prof.js);
          await page.setViewport({ width: prof.width, height: prof.height, isMobile: prof.mobile, hasTouch: prof.mobile });
          if (prof.reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
          const t = Date.now();
          await page.goto(url + '?test=1', { waitUntil: 'load', timeout: 60000 });
          const loadMs = Date.now() - t;
          let readyMs: number | null = null;
          if (prof.js) {
            await page.waitForFunction('window.__tkReady === true', { timeout: 60000 }).catch(() => consoleErrors.push('runtime never signalled ready within 60 s'));
            readyMs = Date.now() - t;
            // exercise scrolling halfway and to the end
            await page.evaluate(() => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * 0.5));
            await new Promise((r) => setTimeout(r, 600));
          }
          const state = await page.evaluate(() => {
            const main = document.querySelector('main');
            return {
              title: document.title,
              h1: document.querySelector('h1')?.textContent ?? null,
              textChars: main?.textContent?.replace(/\s+/g, ' ').trim().length ?? 0,
              links: document.querySelectorAll('a[href]').length,
              imagesMissingAlt: [...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt')).length,
              stats: (window as any).__tkStats ?? null,
              runtimeErrors: (window as any).__tkErrors ?? [],
              classes: document.documentElement.className,
            };
          });
          const buf = (await page.screenshot({ type: 'jpeg', quality: 70 })) as Uint8Array;
          if (pg.id === project.site.homePageId || pages.length <= 3) shots.push({ label: `${pg.slug} · ${prof.name}`, base64: Buffer.from(buf).toString('base64') });
          const pass = consoleErrors.length === 0 && failed.length === 0 && state.textChars > 0 && (state.runtimeErrors as string[]).length === 0;
          results.push({ page: pg.slug, profile: prof.name, pass, loadMs, readyMs, consoleErrors, failedRequests: failed, ...state });
        } catch (e) {
          results.push({ page: pg.slug, profile: prof.name, pass: false, error: (e as Error).message, consoleErrors, failedRequests: failed });
        } finally {
          await page.close().catch(() => undefined);
        }
      }
    }
    const pass = results.every((r) => r.pass);
    return { pass, servedFrom: out, url: base, buildReport: report ? { totals: report.totals, warnings: report.warnings } : null, results, screenshots: shots };
  }
}

function notFound(project: Project) {
  return `<!doctype html><html lang="${project.site.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found — ${project.site.title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:${project.site.theme.colorBg};color:${project.site.theme.colorText};font-family:system-ui,sans-serif}a{color:${project.site.theme.colorAccent}}</style></head><body><main><h1>Page not found</h1><p><a href="/">Return to ${project.site.title}</a></p></main></body></html>`;
}

export async function copyIfExists(src: string, dst: string) {
  if (existsSync(src)) await copyFile(src, dst);
}
