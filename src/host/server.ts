/**
 * Engine host: one process, one Session. Serves the editor GUI, a JSON
 * command API + WebSocket sync for the editor, MCP over Streamable HTTP,
 * live website preview, asset files and the exported site.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { NotFoundError, ValidationError } from '../core/engine';
import { listSchemas } from '../core/registry';
import { renderPage, siteData } from '../site/html';
import { Exporter } from './exporter';
import { createMcpServer, type Services } from './mcp';
import { DIST_DIR, EDITOR_DIR } from './paths';
import { RenderService } from './render';
import { Session } from './session';

export const VERSION = '0.1.0';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.glsl': 'text/plain; charset=utf-8', '.frag': 'text/plain; charset=utf-8', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.xml': 'application/xml',
};

export interface HostOptions {
  port: number;
  host?: string;
  projectsRoot: string;
  autosaveSeconds?: number;
  dataDir?: string;
  log?: (...a: unknown[]) => void;
}

export interface Host {
  session: Session;
  services: Services;
  server: Server;
  url: string;
  close(): Promise<void>;
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(data);
}

async function readBody(req: IncomingMessage, limit = 600 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new ValidationError('Request body too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<any> {
  const b = await readBody(req, 50 * 1024 * 1024);
  if (!b.length) return {};
  try {
    return JSON.parse(b.toString('utf8'));
  } catch {
    throw new ValidationError('Invalid JSON body');
  }
}

/** Serves a file with Range support (needed for video/audio seeking). */
function serveFile(req: IncomingMessage, res: ServerResponse, file: string, cache = 'no-cache') {
  const st = statSync(file);
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? parseInt(range[1], 10) : 0;
    const end = range[2] ? Math.min(parseInt(range[2], 10), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'cache-control': cache });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes', 'cache-control': cache });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function safeJoin(base: string, rel: string): string | null {
  const p = resolve(base, '.' + decodeURIComponent(rel).replace(/\\/g, '/').replace(/^\/*/, '/'));
  const r = relative(base, p);
  if (r.startsWith('..') || resolve(base, r) !== p) return null;
  return p;
}

const EDITOR_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tukesburry Editor</title><link rel="stylesheet" href="/editor/editor.css"></head><body><div id="root"></div><script src="/editor/editor.js"></script></body></html>`;

const RENDER_HTML = `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><style>html,body{margin:0;background:#000}</style></head><body><script src="/runtime/render.js"></script></body></html>`;

export async function startHost(opts: HostOptions): Promise<Host> {
  const log = opts.log ?? ((...a: unknown[]) => console.error('[tukesburry]', ...a));
  const session = new Session(opts.projectsRoot, opts.autosaveSeconds ?? 0, opts.dataDir);
  const bindHost = opts.host ?? '127.0.0.1';
  let url = `http://127.0.0.1:${opts.port}`;
  const baseUrl = () => url;
  const renderer = new RenderService(session, baseUrl);
  const exporter = new Exporter(session, renderer, baseUrl);
  session.models = {
    convert: (u, ext, unitScale) => renderer.convertModel(u, ext, unitScale),
    encodeImage: async (bytes, mime, max) => {
      const r = await renderer.optimizeImage(`data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, max);
      return r ? { bytes: new Uint8Array(Buffer.from(r.base64, 'base64')), width: r.width, height: r.height } : null;
    },
  };
  const services: Services = { session, renderer, exporter, baseUrl, version: VERSION };
  const mcpTransports = new Map<string, StreamableHTTPServerTransport>();
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(bindHost);

  // ── WebSocket fan-out of live state to editors ──
  const sockets = new Set<WebSocket>();
  let pending = false;
  const state = () => ({ type: 'state', revision: session.engine.revision, project: session.engine.project, dir: session.dir, dirty: session.engine.dirty, history: session.engine.history(), lastSavedAt: session.lastSavedAt, mcpSessions: mcpTransports.size, url });
  const broadcast = (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const s of sockets) if (s.readyState === 1) s.send(data);
  };
  session.onChange(() => {
    if (pending) return;
    pending = true;
    setImmediate(() => {
      pending = false;
      broadcast(state());
    });
  });

  const hostAllowed = (req: IncomingMessage) => {
    if (!loopback) return true;
    const h = (req.headers.host ?? '').toLowerCase();
    const okHost = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
    const origin = req.headers.origin;
    const okOrigin = !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
    return okHost && okOrigin;
  };

  const api = async (req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams) => {
    const eng = session.engine;
    const m = req.method;
    if (path === '/api/ping') return send(res, 200, { app: 'tukesburry', version: VERSION, dir: session.dir });
    if (path === '/api/state' && m === 'GET') return send(res, 200, state());
    if (path === '/api/schemas') return send(res, 200, listSchemas());
    if (path === '/api/site-data') return send(res, 200, siteData(eng.toJSON()));
    if (path === '/api/projects') return send(res, 200, { root: session.projectsRoot, projects: await session.listProjects() });
    if (path === '/api/hub') return send(res, 200, { root: session.projectsRoot, projects: await session.hubProjects(), open: session.dir });
    if (path === '/api/validate') return send(res, 200, session.dir ? await exporter.validate() : eng.validate());
    if (m !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (path === '/api/assets') {
      const data = await readBody(req);
      const asset = await session.importAsset({ data, fileName: q.get('file') ?? 'upload', name: q.get('name') ?? undefined, folder: q.get('folder') ?? undefined });
      return send(res, 200, asset);
    }
    const body = await readJson(req);
    // terrain/instance data edits (editor brushes): /api/data/<op>
    const DATA_OPS = ['terrainSculpt', 'terrainPaint', 'terrainPlace', 'terrainGenerate', 'terrainResize', 'terrainInfo', 'instancesAdd', 'instancesScatter', 'instancesErase', 'instancesClear', 'instancesInfo'] as const;
    if (path.startsWith('/api/data/')) {
      const op = path.slice('/api/data/'.length) as (typeof DATA_OPS)[number];
      if (!DATA_OPS.includes(op)) return send(res, 404, { error: `Unknown data op ${op}` });
      const r = op === 'terrainInfo' ? await session.data.terrainInfo(body.objectId, body.samples) : await (session.data[op] as (a: unknown) => Promise<unknown>).call(session.data, body);
      return send(res, 200, { result: r, revision: eng.revision });
    }
    if (path === '/api/assets/optimize') return send(res, 200, await session.optimizeModelAsset(body.assetId, body.options ?? {}));
    switch (path) {
      case '/api/command': return send(res, 200, { result: eng.coalesce(body.coalesce, () => eng.execute(body.method, body.args)), revision: eng.revision });
      case '/api/close': {
        if (body.save && session.dir && eng.dirty) await session.save();
        session.close();
        return send(res, 200, { closed: true });
      }
      case '/api/recent/remove': return send(res, 200, await session.forgetRecent(body.dir));
      case '/api/batch': return send(res, 200, { results: eng.coalesce(body.coalesce, () => eng.batch(body.operations ?? [], body.label)), revision: eng.revision });
      case '/api/undo': return send(res, 200, { undone: eng.undo() });
      case '/api/redo': return send(res, 200, { redone: eng.redo() });
      case '/api/save': return send(res, 200, await session.save());
      case '/api/open': return send(res, 200, await session.open(body.dir));
      case '/api/create': return send(res, 200, await session.create(body.name, body.dir, body.template));
      case '/api/assets/delete': {
        const r = eng.removeAsset(body);
        await session.deleteAssetFile(r.removed);
        return send(res, 200, r);
      }
      case '/api/render': {
        const r = await renderer.frame({ ...body, save: body.save ?? false });
        return send(res, 200, r);
      }
      case '/api/capture': {
        const site = eng.project.site;
        const page = body.pageId ? eng.page(body.pageId) : site.pages.find((p) => p.id === site.homePageId);
        if (!page) throw new ValidationError('No page');
        return send(res, 200, await renderer.capturePage({ url: `${url}/preview/${page.slug}/?capture=1&progress=${body.progress ?? 0}`, mobile: body.mobile, save: false }));
      }
      case '/api/export': {
        const r = await exporter.build({ force: body.force, onProgress: (p) => broadcast({ type: 'export-progress', ...p }) });
        broadcast({ type: 'export-done', ok: r.ok });
        return send(res, 200, r);
      }
      case '/api/export/test': {
        const r = await exporter.test(body);
        return send(res, 200, r);
      }
      default:
        return send(res, 404, { error: `No route ${path}` });
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const path = u.pathname;
    try {
      if ((path.startsWith('/api/') || path === '/mcp') && !hostAllowed(req)) return send(res, 403, { error: 'Forbidden host/origin' });

      if (path === '/mcp') {
        const sid = req.headers['mcp-session-id'] as string | undefined;
        if (req.method === 'POST') {
          const body = await readJson(req);
          let transport = sid ? mcpTransports.get(sid) : undefined;
          if (!transport) {
            if (sid || !isInitializeRequest(body)) return send(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Bad request: missing or unknown mcp-session-id' }, id: null });
            const t = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => {
              mcpTransports.set(id, t);
              broadcast(state());
            } });
            t.onclose = () => {
              if (t.sessionId) mcpTransports.delete(t.sessionId);
              broadcast(state());
            };
            await createMcpServer(services).connect(t);
            transport = t;
          }
          return await transport.handleRequest(req, res, body);
        }
        const t = sid ? mcpTransports.get(sid) : undefined;
        if (!t) return send(res, 400, { error: 'Unknown mcp-session-id' });
        return await t.handleRequest(req, res);
      }

      if (path.startsWith('/api/')) return await api(req, res, path, u.searchParams);

      if (path === '/' || path === '/index.html') return send(res, 200, EDITOR_HTML, MIME['.html']);
      if (path === '/render.html') return send(res, 200, RENDER_HTML, MIME['.html']);
      if (path === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }
      if (path.startsWith('/editor/') || path.startsWith('/runtime/')) {
        const f = safeJoin(path.startsWith('/editor/') ? EDITOR_DIR : join(DIST_DIR, 'runtime'), path.replace(/^\/(editor|runtime)/, ''));
        if (f && existsSync(f) && statSync(f).isFile()) return serveFile(req, res, f);
        return send(res, 404, 'Not found', 'text/plain');
      }
      if (path.startsWith('/project-assets/')) {
        const base = session.assetsDir;
        const f = base ? safeJoin(base, path.slice('/project-assets'.length)) : null;
        if (f && existsSync(f) && statSync(f).isFile()) return serveFile(req, res, f);
        return send(res, 404, 'Not found', 'text/plain');
      }
      if (path === '/preview' || path.startsWith('/preview/')) {
        const project = session.engine.toJSON();
        const slug = path.replace(/^\/preview\/?/, '').replace(/\/$/, '');
        const page = slug ? project.site.pages.find((p) => p.slug === slug) : project.site.pages.find((p) => p.id === project.site.homePageId);
        if (!page) return send(res, 404, `<!doctype html><body style="font-family:sans-serif;background:#111;color:#eee;padding:2rem">No page "${slug || 'home'}". Create pages in the Website tab or with page_create.</body>`, MIME['.html']);
        const html = renderPage(project, page, {
          root: '/preview/',
          assetUrl: (a) => `/project-assets/${a.file}`,
          runtimeSrc: '/runtime/site.js',
          dataUrl: '/api/site-data',
          posterUrl: null,
          preview: true,
        });
        return send(res, 200, html, MIME['.html']);
      }
      if (path === '/exported' || path.startsWith('/exported/')) {
        if (path === '/exported') {
          res.writeHead(302, { location: '/exported/' });
          return res.end();
        }
        const out = exporter.outDir();
        let f = safeJoin(out, path.slice('/exported'.length));
        if (f && existsSync(f) && statSync(f).isDirectory()) {
          if (!path.endsWith('/')) {
            res.writeHead(302, { location: path + '/' });
            return res.end();
          }
          f = join(f, 'index.html');
        }
        if (f && existsSync(f)) return serveFile(req, res, f);
        const nf = join(out, '404.html');
        if (existsSync(nf)) return send(res, 404, await readFile(nf), MIME['.html']);
        return send(res, 404, 'Not found', 'text/plain');
      }
      return send(res, 404, 'Not found', 'text/plain');
    } catch (e) {
      const err = e as Error;
      const status = e instanceof ValidationError ? 400 : e instanceof NotFoundError ? 404 : 500;
      if (status === 500) log('error', path, err.stack ?? err.message);
      if (!res.headersSent) send(res, status, { error: err.message, kind: err.name });
      else res.end();
    }
  };

  const server = createServer((req, res) => void handle(req, res));
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws') || !hostAllowed(req)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.send(JSON.stringify(state()));
    });
  });

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port, bindHost, () => ok());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  url = `http://${bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost.includes(':') ? `[${bindHost}]` : bindHost}:${port}`;
  return {
    session,
    services,
    server,
    get url() {
      return url;
    },
    async close() {
      for (const t of mcpTransports.values()) await t.close().catch(() => undefined);
      for (const s of sockets) s.close();
      await renderer.reset();
      await new Promise<void>((r) => server.close(() => r()));
    },
  } as Host;
}
