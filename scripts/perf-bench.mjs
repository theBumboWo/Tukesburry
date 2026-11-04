// Frame-rate benchmark of an exported site on the real GPU (not SwiftShader).
// Serves a build folder, opens it in Chrome with vsync and the frame-rate limit off, steps through
// scroll positions and reports uncapped FPS, frame-time percentiles, CPU time per frame and, when the
// browser exposes EXT_disjoint_timer_query_webgl2, GPU time per frame.
//
// Usage: node scripts/perf-bench.mjs [buildDir] [--gpu high|low] [--dpr 1] [--size 1920x1080]
//        [--quality high|medium|low|auto] [--seconds 3] [--json out.json]
import puppeteer from 'puppeteer-core';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
// watchdog: a hung GPU process must not hang the caller
const watchdog = setTimeout(() => {
  console.log('FAIL  benchmark watchdog: no result after 5 minutes');
  process.exit(2);
}, 300000);
watchdog.unref();
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const dir = resolve(args[0] && !args[0].startsWith('--') ? args[0] : '.tk-cache/forest-project/build');
const gpu = opt('gpu', 'high');
const dpr = parseFloat(opt('dpr', '1'));
const [vw, vh] = opt('size', '1920x1080').split('x').map(Number);
const quality = opt('quality', 'high');
const seconds = parseFloat(opt('seconds', '3'));
const points = (opt('points', '0,0.12,0.23,0.41,0.59,0.77,0.96')).split(',').map(Number);

const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = join(dir, p);
    if (!file.startsWith(dir)) throw new Error('outside');
    await stat(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;

const exe = process.env.TK_BROWSER ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => { try { return statSync(p).isFile(); } catch { return false; } });
const browser = await puppeteer.launch({
  executablePath: exe,
  headless: true,
  args: [
    '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-webgl-draft-extensions',
    gpu === 'low' ? '--force_low_power_gpu' : '--force_high_performance_gpu',
    `--window-size=${vw},${vh}`,
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: vw, height: vh, deviceScaleFactor: dpr });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const warnings = new Map();
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  if (m.type() === 'warn' || m.type() === 'warning') warnings.set(m.text(), (warnings.get(m.text()) ?? 0) + 1);
});
const stages = args.includes('--stages');
const hide = (opt('hide', '') || '').split(',').filter(Boolean);
await page.evaluateOnNewDocument((s, h, ev) => {
  window.__stages = s;
  window.__hide = h;
  window.__eval = ev;
}, stages, hide, opt('eval', ''));
await page.evaluateOnNewDocument(() => {
  for (const k of ['home']) {
    sessionStorage.setItem(`tk-gate-${k}`, '1');
    sessionStorage.setItem(`tk-intro-${k}`, '1');
  }
});
const q = quality === 'auto' ? '' : `&quality=${quality}`;
const t0 = Date.now();
await page.goto(`http://127.0.0.1:${port}/index.html?bench=1${q}${opt('query', '')}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__tkReady === true, { timeout: 120000 });
const readyMs = Date.now() - t0;

const disable = (opt('disable', '') || '').split(',').filter(Boolean);
const info = await page.evaluate((dis) => {
  const app = window.__tkApp;
  const gl = app.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const timer = !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
  // instrument renderFrame: CPU time, and GPU time with a timer query when available
  // per-stage timing (--stages) uses the same query type, which cannot nest with a whole-frame query
  // (and in auto mode the runtime's own adaptive controller already owns the frame query)
  const auto = !new URLSearchParams(location.search).has('quality');
  const ext = window.__stages || auto ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const orig = app.renderFrame.bind(app);
  const st = (window.__bench = { cpu: [], gpu: [], pending: [], frames: [], calls: 0, tris: 0 });
  const rinfo = app.renderer.info;
  rinfo.autoReset = false;
  app.renderFrame = (now) => {
    rinfo.reset();
    let qy = null;
    if (ext && st.pending.length < 4) {
      qy = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, qy);
    }
    const a = performance.now();
    orig(now);
    st.cpu.push(performance.now() - a);
    st.calls = rinfo.render.calls;
    st.tris = rinfo.render.triangles;
    if (qy) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      st.pending.push(qy);
    }
    st.pending = st.pending.filter((p) => {
      if (!gl.getQueryParameter(p, gl.QUERY_RESULT_AVAILABLE)) return true;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) st.gpu.push(gl.getQueryParameter(p, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(p);
      return false;
    });
  };
  for (const f of dis) app.post.debugDisable.add(f);
  // --eval "<js>": run profiling code with `app` in scope (e.g. "app.rt.scene.environment = null")
  if (window.__eval) new Function('app', window.__eval)(app);
  // --hide id,id: hide scene objects (profiling which objects cost the most)
  for (const id of window.__hide ?? []) {
    const l = app.rt.live.get(id);
    if (l) l.def.visible = false;
  }
  return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), timer, stats: window.__tkStats, dpr: app.dpr, quality: app.quality };
}, disable);

const pct = (a, p) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const rows = [];
// --profile <progress>: CPU-profile the render loop at one scroll position and print the hottest functions
const prof = opt('profile');
if (prof !== undefined) {
  await page.evaluate((pp) => window.__tkApp.scrollToProgress(pp, true), parseFloat(prof));
  await new Promise((r) => setTimeout(r, 2000));
  const cdp = await page.createCDPSession();
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
  await cdp.send('Profiler.start');
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const { profile } = await cdp.send('Profiler.stop');
  const self = new Map();
  const total = profile.samples.length;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const counts = new Map();
  for (const s of profile.samples) counts.set(s, (counts.get(s) ?? 0) + 1);
  for (const [id, c] of counts) {
    const n = byId.get(id);
    const key = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`;
    self.set(key, (self.get(key) ?? 0) + c);
  }
  console.log(`CPU profile at progress ${prof} (${total} samples, self time):`);
  for (const [k, c] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`${((c / total) * 100).toFixed(1).padStart(5)}%  ${k}`);
}
for (const p of prof !== undefined ? [] : points) {
  await page.evaluate((pp) => window.__tkApp.scrollToProgress(pp, true), p);
  await new Promise((r) => setTimeout(r, 1800)); // camera damping settles, shaders compile
  const r = await page.evaluate((ms) => new Promise((done) => {
    const st = window.__bench;
    st.cpu = [];
    st.gpu = [];
    if (window.__stages) window.__tkApp.post.enableTimings();
    const times = [];
    let last = performance.now();
    const end = last + ms;
    const tick = (now) => {
      times.push(now - last);
      last = now;
      if (now < end) requestAnimationFrame(tick);
      else done({ adapt: window.__tkApp.adaptState, stages: window.__stages ? window.__tkApp.post.timings() : null, times, cpu: st.cpu, gpu: st.gpu.length ? st.gpu : (window.__tkApp.post.gpuHistory ?? []).slice(-Math.min(120, times.length)), info: { calls: st.calls, triangles: st.tris }, dpr: window.__tkApp.dpr, pq: `${window.__tkApp.post.quality} L${window.__tkApp.level}` });
    };
    requestAnimationFrame(tick);
  }), seconds * 1000);
  const shot = opt('shot');
  if (shot) await page.screenshot({ path: shot.replace('{p}', String(p)), type: 'jpeg', quality: 90 });
  const ft = r.times.slice(2);
  // With vsync off Chrome may drop frames when the GPU is the bottleneck, so rAF-based fps can
  // overstate a GPU-bound page; "bound" is the honest throughput limit 1000 / max(gpu, cpu) ms.
  const gpuMs = r.gpu.length ? pct(r.gpu, 0.5) : NaN;
  const bound = Math.min(1000 / avg(ft), 1000 / Math.max(Number.isNaN(gpuMs) ? 0 : gpuMs, avg(r.cpu)));
  rows.push({
    progress: p,
    bound: +bound.toFixed(1),
    fps: +(1000 / avg(ft)).toFixed(1),
    p50: +pct(ft, 0.5).toFixed(2),
    p95: +pct(ft, 0.95).toFixed(2),
    p99: +pct(ft, 0.99).toFixed(2),
    cpu: +avg(r.cpu).toFixed(2),
    gpu: r.gpu.length ? +avg(r.gpu).toFixed(2) : null,
    draws: r.info.calls,
    tris: r.info.triangles,
    dpr: r.dpr,
    post: r.pq,
    stages: r.stages,
    adapt: r.adapt,
  });
}
const levelLog = await page.evaluate(() => window.__tkApp.levelLog ?? []);
const diag = await page.evaluate(() => ({ shadowRenders: window.__tkApp.rt.shadowRenders, batchedMeshes: window.__tkApp.rt.batchedMeshes }));
console.log(`shadow-map renders during the whole run: ${diag.shadowRenders}  meshes merged by static batching: ${diag.batchedMeshes}`);
await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
server.close();

console.log(`GPU: ${info.renderer}  timer query: ${info.timer}  viewport ${vw}x${vh} @${dpr}x  quality ${info.quality}  ready ${readyMs} ms`);
console.log('progress  bound    fps   p50ms  p95ms  p99ms  cpu ms  gpu ms  draws    tris  dpr post   (bound = min(fps, 1000/max(gpu, cpu)))');
for (const r of rows) {
  console.log(`${String(r.progress).padEnd(8)} ${String(r.bound).padStart(6)} ${String(r.fps).padStart(6)} ${String(r.p50).padStart(7)} ${String(r.p95).padStart(6)} ${String(r.p99).padStart(6)} ${String(r.cpu).padStart(7)} ${String(r.gpu ?? '-').padStart(7)} ${String(r.draws).padStart(6)} ${String(r.tris).padStart(8)} ${String(r.dpr).padStart(4)} ${r.post}`);
  if (r.stages) console.log('         stages ms: ' + Object.entries(r.stages).map(([k, v]) => `${k} ${v}`).join('  '));
  if (r.adapt && args.includes('--levels')) console.log('         controller: ' + JSON.stringify(r.adapt));
}
if (args.includes('--levels')) console.log('level log:', JSON.stringify(levelLog));
const minFps = Math.min(...rows.map((r) => r.fps));
console.log(`min fps ${minFps}  mean fps ${(avg(rows.map((r) => r.fps))).toFixed(1)}  min bound ${Math.min(...rows.map((r) => r.bound))}  errors: ${JSON.stringify(errors)}`);
if (warnings.size) console.log('warnings:', [...warnings].slice(0, 8).map(([k, n]) => `${n}x ${k.slice(0, 160)}`).join('\n  '));
const out = opt('json');
if (out) writeFileSync(out, JSON.stringify({ gpu: info.renderer, vw, vh, dpr, quality, readyMs, rows, errors }, null, 2));
