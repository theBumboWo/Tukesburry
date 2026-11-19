/**
 * Website runtime. Progressively enhances the static HTML produced by
 * site/html.ts: scroll-driven camera choreography, intro clips, explorable
 * scenes, hotspots, UI canvas behaviour, sound, adaptive quality and
 * accessibility fallbacks (reduced motion, text view, no-WebGL).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FONT_STACKS } from '../core/registry';
import type { Action, AnimationClip, Page, Project, Section } from '../core/types';
import { PostPipeline } from '../runtime/post';
import { type Quality, SceneRuntime, nodeWorldPosition } from '../runtime/scene';

interface Config {
  pageId: string;
  root: string;
  data: string;
  preview: boolean;
}

declare global {
  interface Window {
    __tkReady?: boolean;
    __tkStats?: Record<string, unknown>;
    __tkErrors?: string[];
  }
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a || 1e-6));
  return t * t * (3 - 2 * t);
};

/** Integrated / low-power GPUs (by WebGL renderer string): start them on the medium scene tier. */
function weakGpu(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    if (/swiftshader|llvmpipe|basic render|software/i.test(name)) return true;
    // Intel UHD/HD/Iris (not Arc), AMD APU "Radeon(TM) Graphics"/Vega iGPUs, Mali, Adreno, PowerVR
    return /intel(?!.*\barc\b)|\bUHD\b|\bIris\b|Radeon\(TM\) Graphics|Radeon Vega|Mali|Adreno|PowerVR/i.test(name);
  } catch {
    return false;
  }
}

function pickQuality(params: URLSearchParams, mobile: boolean, gl2: boolean, gl: WebGLRenderingContext | WebGL2RenderingContext): Quality {
  const q = params.get('quality');
  if (q === 'high' || q === 'medium' || q === 'low') return q;
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (!gl2 || nav.connection?.saveData || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)) return 'low';
  if (mobile) return (navigator.hardwareConcurrency ?? 4) <= 4 ? 'low' : 'medium';
  return weakGpu(gl) ? 'medium' : 'high';
}

class SiteApp {
  cfg: Config;
  project!: Project;
  page!: Page;
  html = document.documentElement;
  params = new URLSearchParams(location.search);
  capture = this.params.has('capture');
  reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || this.params.get('motion') === 'reduced';
  mobile = matchMedia('(max-width: 720px), (pointer: coarse)').matches;
  main = document.getElementById('content') as HTMLElement;
  sections: { def: Section; el: HTMLElement }[] = [];
  uiEls: { el: HTMLElement; range: [number, number] }[] = [];
  progress = 0;
  camProgress = 0;
  activeIndex = -1;
  // 3D
  renderer: THREE.WebGLRenderer | null = null;
  rt: SceneRuntime | null = null;
  post: PostPipeline | null = null;
  quality: Quality = 'high';
  dpr = 1;
  started = false;
  running = false;
  last = performance.now();
  t0 = performance.now();
  frameTimes: number[] = [];
  // intro / clips
  intro: { clip: AnimationClip; start: number } | null = null;
  override: { clip: AnimationClip; start: number } | null = null;
  // explore
  controls: OrbitControls | null = null;
  exploreCam: THREE.PerspectiveCamera | null = null;
  tween: { from: THREE.Vector3; to: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; start: number; dur: number } | null = null;
  // hotspots / audio
  hotspotEls: { el: HTMLButtonElement; idx: number }[] = [];
  sound = false;
  audioEls: { el: HTMLAudioElement; idx: number; vol: number }[] = [];

  constructor() {
    this.cfg = JSON.parse(document.getElementById('tk-config')!.textContent!);
  }

  async boot() {
    window.__tkErrors = [];
    const res = await fetch(this.cfg.data);
    this.project = await res.json();
    const page = this.project.site.pages.find((p) => p.id === this.cfg.pageId);
    if (!page) throw new Error(`page ${this.cfg.pageId} missing from site data`);
    this.page = page;
    this.sections = page.sections.map((def) => ({ def, el: document.querySelector(`[data-sec="${def.id}"]`) as HTMLElement })).filter((s) => s.el);
    this.uiEls = [...document.querySelectorAll<HTMLElement>('.tk-overlay [data-range]')].map((el) => ({ el, range: el.dataset.range!.split(',').map(Number) as [number, number] }));
    this.splitHeadings();
    this.bindUI();
    if (this.capture) this.html.classList.add('tk-capture');
    const gate = document.getElementById('tk-gate');
    if (gate && page.gate === 'sound' && !this.capture && !location.hash && sessionStorage.getItem(`tk-gate-${page.id}`) !== '1') {
      gate.hidden = false;
      this.gated = true;
      this.html.classList.add('tk-gated');
      gate.querySelector<HTMLElement>('.tk-gate-main')?.focus({ preventScroll: true });
    }
    if (page.scrollSnap && page.mode === 'scroll') {
      let timer = 0;
      addEventListener('scroll', () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => this.snap(), 240);
      }, { passive: true });
    }
    const plain = this.html.classList.contains('tk-plain');
    if (page.sceneId && !plain) this.start3D();
    this.onScroll();
    addEventListener('scroll', () => this.onScroll(), { passive: true });
    addEventListener('resize', () => {
      this.onScroll();
      this.resize();
    });
    this.applyHash();
    if (!page.sceneId) window.__tkReady = true;
  }

  gated = false;
  pendingIntro: AnimationClip | null = null;

  /** Wraps heading words/letters in spans for staggered entrances, keeping the accessible name intact. */
  splitHeadings() {
    for (const sec of document.querySelectorAll<HTMLElement>('.tk-split-words, .tk-split-letters')) {
      const letters = sec.classList.contains('tk-split-letters');
      for (const h of sec.querySelectorAll<HTMLElement>('.tk-h')) {
        const text = h.textContent ?? '';
        if (!text.trim()) continue;
        h.setAttribute('aria-label', text);
        const wrap = document.createElement('span');
        wrap.setAttribute('aria-hidden', 'true');
        let i = 0;
        for (const part of text.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) {
            wrap.appendChild(document.createTextNode(' '));
            continue;
          }
          if (!letters) {
            const s = document.createElement('span');
            s.className = 'tk-w';
            s.style.setProperty('--i', String(i++));
            s.textContent = part;
            wrap.appendChild(s);
            continue;
          }
          // letters are grouped per word so lines only break between words
          const word = document.createElement('span');
          word.className = 'tk-word';
          for (const ch of part) {
            const s = document.createElement('span');
            s.className = 'tk-w';
            s.style.setProperty('--i', String(i++));
            s.textContent = ch;
            word.appendChild(s);
          }
          wrap.appendChild(word);
        }
        h.replaceChildren(wrap);
      }
    }
  }

  passGate(withSound: boolean) {
    if (!this.gated) return;
    this.gated = false;
    sessionStorage.setItem(`tk-gate-${this.page.id}`, '1');
    const gate = document.getElementById('tk-gate');
    if (gate) gate.hidden = true;
    this.html.classList.remove('tk-gated');
    this.toggleSound(withSound);
    if (this.pendingIntro) {
      this.startIntro(this.pendingIntro);
      this.pendingIntro = null;
    }
    this.main.focus({ preventScroll: true });
  }

  /** Glides to the nearest section once the visitor stops scrolling (like stepped camera states). */
  snap() {
    if (this.gated || this.intro || this.html.classList.contains('tk-plain') || this.reduced) return;
    let best: { p: number; d: number } | null = null;
    for (const s of this.page.sections) {
      const span = s.range[1] - s.range[0];
      const p = s.range[0] === 0 ? 0 : s.range[0] + Math.min(span * 0.3, 0.05);
      const d = Math.abs(p - this.progress);
      if (!best || d < best.d) best = { p, d };
    }
    if (best && best.d > 0.004 && best.d < 0.2) this.scrollToProgress(best.p, false);
  }

  // ─────────────────────────── UI wiring ───────────────────────────

  bindUI() {
    const dialog = document.getElementById('tk-index') as HTMLDialogElement | null;
    document.addEventListener('click', (ev) => {
      const t = ev.target as HTMLElement;
      const tk = t.closest<HTMLElement>('[data-tk]');
      if (tk) {
        const k = tk.dataset.tk;
        if (k === 'index') dialog?.showModal();
        if (k === 'index-close') dialog?.close();
        if (k === 'plain') this.togglePlain();
        if (k === 'sound') this.toggleSound();
        if (k === 'skip-intro') this.endIntro();
        if (k === 'close') this.closeSections();
        if (k === 'gate-sound') this.passGate(true);
        if (k === 'gate-muted') this.passGate(false);
      }
      const act = t.closest<HTMLElement>('[data-tk-action]');
      if (act) {
        const a = JSON.parse(act.dataset.tkAction!) as Action;
        if (this.runAction(a)) ev.preventDefault();
        if (dialog?.open && act.closest('dialog')) dialog.close();
      }
    });
    const plainBtn = document.querySelector('[data-tk="plain"]');
    plainBtn?.setAttribute('aria-pressed', String(this.html.classList.contains('tk-plain')));
    this.sound = localStorage.getItem('tk-sound') === '1' && !this.capture;
    this.syncSoundButtons();
    // keep keyboard focus visible: focusing content inside an inactive scroll section scrolls to it
    document.addEventListener('focusin', (ev) => {
      if (this.page.mode !== 'scroll' || this.html.classList.contains('tk-plain')) return;
      const sec = (ev.target as HTMLElement).closest<HTMLElement>('[data-sec]');
      if (!sec) return;
      const s = this.sections.find((x) => x.el === sec);
      if (s && !(this.progress >= s.def.range[0] && this.progress <= s.def.range[1])) this.scrollToProgress((s.def.range[0] + s.def.range[1]) / 2, true);
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') this.closeSections();
    });
    addEventListener('hashchange', () => this.applyHash());
  }

  applyHash() {
    const slug = decodeURIComponent(location.hash.slice(1));
    if (!slug) return;
    const s = this.page.sections.find((x) => x.slug === slug);
    if (s) requestAnimationFrame(() => this.goToSection(s, true));
  }

  togglePlain() {
    const on = !this.html.classList.contains('tk-plain');
    this.html.classList.toggle('tk-plain', on);
    localStorage.setItem('tk-plain', on ? '1' : '0');
    document.querySelector('[data-tk="plain"]')?.setAttribute('aria-pressed', String(on));
    if (on) {
      this.running = false;
      this.stopAudio();
    } else if (this.page.sceneId) {
      if (!this.started) this.start3D();
      else this.run();
    }
    this.onScroll();
  }

  syncSoundButtons() {
    for (const b of document.querySelectorAll<HTMLElement>('[data-tk="sound"]')) {
      b.setAttribute('aria-pressed', String(this.sound));
      b.textContent = this.sound ? b.dataset.on ?? 'Sound on' : b.dataset.off ?? 'Sound off';
    }
  }

  toggleSound(force?: boolean) {
    this.sound = force ?? !this.sound;
    localStorage.setItem('tk-sound', this.sound ? '1' : '0');
    this.syncSoundButtons();
    if (this.sound) this.startAudio();
    else this.stopAudio();
  }

  startAudio() {
    if (!this.rt || this.audioEls.length) {
      for (const a of this.audioEls) a.el.play().catch(() => undefined);
      return;
    }
    this.rt.audios.forEach((a, idx) => {
      const el = new Audio(`${this.cfg.root}assets/${a.asset.file}`);
      if (this.cfg.preview) el.src = `/project-assets/${a.asset.file}`;
      el.loop = !!a.props.loop;
      el.volume = 0;
      el.play().catch(() => undefined);
      this.audioEls.push({ el, idx, vol: 0 });
    });
  }

  stopAudio() {
    for (const a of this.audioEls) a.el.pause();
  }

  closeSections() {
    for (const s of this.sections) s.el.classList.remove('tk-open');
  }

  /** Returns true when the default link behaviour should be prevented. */
  runAction(a: Action): boolean {
    switch (a.type) {
      case 'section': {
        const s = this.page.sections.find((x) => x.id === a.target);
        if (!s) return false;
        this.goToSection(s, this.reduced);
        history.replaceState(null, '', `#${s.slug}`);
        return true;
      }
      case 'page': {
        const p = this.project.site.pages.find((x) => x.id === a.target || x.slug === a.target);
        if (p) location.href = p.id === this.project.site.homePageId ? this.cfg.root || './' : `${this.cfg.root}${p.slug}/`;
        return true;
      }
      case 'url':
        if (/^https?:/i.test(a.target)) window.open(a.target, '_blank', 'noopener');
        else location.href = a.target;
        return true;
      case 'playClip': {
        const clip = this.project.animations.find((c) => c.id === a.target);
        if (clip) this.override = { clip, start: performance.now() };
        return true;
      }
      case 'toggleAudio':
        this.toggleSound();
        return true;
      case 'scrollTo':
        this.scrollToProgress(parseFloat(a.target) || 0, this.reduced);
        return true;
      case 'focusObject':
        this.focusObject(a.target);
        return true;
      default:
        return true;
    }
  }

  goToSection(s: Section, instant: boolean) {
    const entry = this.sections.find((x) => x.def.id === s.id);
    if (!entry) return;
    if (this.html.classList.contains('tk-plain') || this.page.mode === 'document') {
      entry.el.scrollIntoView({ behavior: instant ? 'auto' : 'smooth' });
    } else if (this.page.mode === 'explore') {
      this.closeSections();
      entry.el.classList.add('tk-open');
      (entry.el.querySelector('h1,h2,h3,[tabindex]') as HTMLElement | null)?.focus?.({ preventScroll: true });
      if (s.cameraId) this.flyToCamera(s.cameraId);
    } else {
      // land slightly inside the range so the section is fully faded in
      const span = s.range[1] - s.range[0];
      this.scrollToProgress(s.range[0] + Math.min(span * 0.3, 0.05), instant);
    }
  }

  scrollable() {
    return Math.max(1, this.main.offsetHeight - innerHeight);
  }

  scrollToProgress(p: number, instant: boolean) {
    const top = this.main.getBoundingClientRect().top + scrollY;
    scrollTo({ top: top + clamp(p) * this.scrollable(), behavior: instant ? 'auto' : 'smooth' });
  }

  // ─────────────────────────── scroll & layout ───────────────────────────

  onScroll() {
    const plain = this.html.classList.contains('tk-plain');
    const top = this.main.getBoundingClientRect().top + scrollY;
    this.progress = this.page.mode === 'explore' ? 0 : clamp((scrollY - top) / this.scrollable());
    if (this.intro && scrollY > 4) this.endIntro();
    const p = this.progress;
    let active = -1;
    this.sections.forEach((s, i) => {
      const [a, b] = s.def.range;
      if (this.page.mode !== 'scroll' || plain) {
        s.el.style.removeProperty('--o');
        return;
      }
      const f = Math.min(0.035, (b - a) / 4);
      const o = Math.min(a <= 0 ? 1 : smooth(a - f * 0.2, a + f, p), b >= 1 ? 1 : 1 - smooth(b - f, b + f * 0.2, p));
      s.el.style.setProperty('--o', o.toFixed(3));
      s.el.classList.toggle('tk-active', o > 0.5);
      if (o > 0.5) active = i;
    });
    if (this.page.mode === 'document') {
      this.sections.forEach((s, i) => {
        const r = s.el.getBoundingClientRect();
        if (r.top < innerHeight * 0.5 && r.bottom > innerHeight * 0.3) active = i;
      });
    }
    if (active !== this.activeIndex) {
      this.activeIndex = active;
      const s = this.sections[active];
      const theme = s?.def.textTheme ?? 'auto';
      if (theme === 'auto') delete this.html.dataset.tkText;
      else this.html.dataset.tkText = theme;
      for (const el of document.querySelectorAll<HTMLElement>('[data-tk-sectiontitle]')) {
        if (!s) continue;
        el.textContent = el.hasAttribute('data-index') ? `${String(active + 1).padStart(2, '0')} / ${String(this.sections.length).padStart(2, '0')} — ${s.def.navLabel || s.def.title}` : s.def.navLabel || s.def.title;
      }
      for (const a of document.querySelectorAll<HTMLElement>('.tk-nav a[data-tk-action]')) {
        const act = JSON.parse(a.dataset.tkAction!) as Action;
        a.setAttribute('aria-current', String(!!s && act.type === 'section' && act.target === s.def.id));
      }
    }
    for (const u of this.uiEls) u.el.classList.toggle('tk-ui-hidden', !(p >= u.range[0] - 1e-6 && p <= u.range[1] + 1e-6));
    for (const el of document.querySelectorAll<HTMLElement>('[data-tk-progress]')) {
      el.style.setProperty('--p', p.toFixed(4));
      el.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    }
    // document mode: only render while the hero is on screen (saves battery)
    if (this.page.mode === 'document' && this.started && !plain) {
      const want = scrollY < innerHeight * 1.3;
      if (want && !this.running) this.run();
      else if (!want) this.running = false;
    }
  }

  // ─────────────────────────── 3D ───────────────────────────

  start3D() {
    const canvas = document.getElementById('tk-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    this.started = true;
    let renderer: THREE.WebGLRenderer;
    try {
      // With post-processing the canvas only receives one full-screen composite: a multisampled
      // default framebuffer would cost a resolve every frame for nothing.
      const sd = this.project.scenes.find((s) => s.id === this.page.sceneId);
      const env = (sd?.environment ?? {}) as Record<string, unknown>;
      const post = !!(env.heightFog || env.bloom || env.dof || env.grading) || !!sd?.objects.some((o) => o.components.some((c) => c.type === 'fogVolume' && c.enabled));
      renderer = new THREE.WebGLRenderer({ canvas, antialias: !this.mobile && !post, powerPreference: 'high-performance', preserveDrawingBuffer: this.capture, alpha: false, stencil: false });
    } catch (e) {
      this.html.classList.add('tk-nogl');
      window.__tkErrors!.push(`WebGL unavailable: ${(e as Error).message}`);
      window.__tkReady = true;
      return;
    }
    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      this.running = false;
      this.html.classList.add('tk-nogl');
    });
    this.renderer = renderer;
    const gl2 = renderer.capabilities.isWebGL2;
    // captures (page_capture, export posters) show the full look regardless of the capturing GPU
    this.quality = this.capture && !this.params.has('quality') ? 'high' : pickQuality(this.params, this.mobile, gl2, renderer.getContext());
    const ex = this.project.export;
    this.baseDpr = Math.min(devicePixelRatio || 1, this.mobile ? ex.mobileDpr : ex.maxDpr);
    this.dpr = this.baseDpr;
    renderer.setPixelRatio(this.dpr);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // mobile overrides from export settings
    const sceneDef = this.project.scenes.find((s) => s.id === this.page.sceneId)!;
    if (this.mobile && !ex.shadowsOnMobile) sceneDef.environment.shadows = false;
    const t = this.project.site.theme;
    const assetBase = this.cfg.preview ? '/project-assets/' : `${this.cfg.root}assets/`;
    this.rt = new SceneRuntime(this.project, this.page.sceneId, {
      renderer,
      assetUrl: (a) => assetBase + a.file,
      quality: this.quality,
      reducedMotion: this.reduced,
      fonts: { display: FONT_STACKS[t.fontDisplay as string], body: FONT_STACKS[t.fontBody as string], mono: FONT_STACKS[t.fontMono as string] },
    });
    this.post = new PostPipeline(renderer, this.mobile && !ex.postOnMobile ? 'low' : this.quality);
    // continuous rendering: accumulate the fog-volume march over frames (captures are single frames)
    this.post.temporal = !this.capture;
    if (!this.capture && !this.params.has('quality')) this.post.measureGpu();
    this.resize();
    this.applyLevel(this.post.quality === 'high' ? 0 : this.post.quality === 'medium' ? 2 : 5);
    this.buildHotspots();
    if (this.page.mode === 'explore') this.setupExplore(canvas);
    const intro = this.page.introClipId ? this.project.animations.find((c) => c.id === this.page.introClipId) : null;
    const seen = sessionStorage.getItem(`tk-intro-${this.page.id}`) === '1';
    if (intro && !this.reduced && !this.capture && !seen && scrollY < 4 && !location.hash) {
      if (this.gated) this.pendingIntro = intro;
      else this.startIntro(intro);
    }
    if (this.capture) {
      const p = parseFloat(this.params.get('progress') ?? '0');
      this.scrollToProgress(p, true);
      this.onScroll();
      this.camProgress = this.progress;
    }
    const stage = document.querySelector<HTMLElement>('.tk-stage');
    const tick = setInterval(() => stage?.style.setProperty('--tk-load', String(this.rt?.loadProgress() ?? 1)), 150);
    this.rt.ready().then(async () => {
      clearInterval(tick);
      stage?.style.setProperty('--tk-load', '1');
      this.renderFrame(performance.now());
      this.html.classList.add('tk-ready');
      if (this.sound) this.startAudio();
      window.__tkErrors!.push(...(this.rt?.errors ?? []));
      if (this.capture) {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        this.renderFrame(performance.now());
      }
      window.__tkStats = { quality: this.quality, dpr: this.dpr, ...(this.rt?.stats() ?? {}) };
      window.__tkReady = true;
      // compile the materials that are not visible yet (night sky, rain...) in the background, so
      // they don't stall a frame when they first appear; the first frame is already on screen
      if (!this.capture && this.rt && this.post) void this.post.precompile(this.rt, this.rt.camera(null, innerWidth / Math.max(1, innerHeight)));
    });
    this.run();
  }

  startIntro(intro: AnimationClip) {
    this.intro = { clip: intro, start: performance.now() };
    this.html.classList.add('tk-intro');
    const skip = document.querySelector<HTMLElement>('[data-tk="skip-intro"]');
    if (skip) skip.hidden = false;
    const end = () => this.endIntro();
    addEventListener('wheel', end, { once: true, passive: true });
    addEventListener('touchstart', end, { once: true, passive: true });
    addEventListener('keydown', end, { once: true });
  }

  endIntro() {
    if (!this.intro) return;
    this.intro = null;
    sessionStorage.setItem(`tk-intro-${this.page.id}`, '1');
    this.html.classList.remove('tk-intro');
    const skip = document.querySelector<HTMLElement>('[data-tk="skip-intro"]');
    if (skip) skip.hidden = true;
    this.main.focus({ preventScroll: true });
  }

  resize() {
    if (!this.renderer) return;
    const w = innerWidth;
    const h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h);
  }

  run() {
    if (this.running || this.capture) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      if (document.hidden) return;
      this.adapt(now - this.last, now);
      this.last = now;
      this.renderFrame(now);
    };
    requestAnimationFrame(loop);
  }

  // ───────────── adaptive quality (dynamic resolution + effect levels) ─────────────

  /** Cheapest-last ladder; each step trades a little image quality for GPU time. */
  static readonly LADDER: { q: 'high' | 'medium' | 'low'; s: number; v: number }[] = [
    { q: 'high', s: 1, v: 2 },
    { q: 'high', s: 1, v: 3 },
    { q: 'medium', s: 1, v: 3 }, // no depth of field
    { q: 'medium', s: 0.85, v: 4 },
    { q: 'medium', s: 0.75, v: 4 },
    { q: 'low', s: 0.67, v: 4 }, // no bloom
    { q: 'low', s: 0.5, v: 4 },
  ];
  level = 0;
  baseDpr = 1;
  private levelAt = 0;
  private winAt = 0;
  private gpuTimes: number[] = [];
  private slowSince = 0;
  private ceiling: { level: number; until: number } | null = null;
  private probe: { from: number; at: number } | null = null;

  applyLevel(i: number) {
    if (!this.renderer || !this.post) return;
    const L = SiteApp.LADDER[Math.max(0, Math.min(SiteApp.LADDER.length - 1, i))];
    this.level = SiteApp.LADDER.indexOf(L);
    this.post.quality = L.q;
    this.post.volumeDivisor = L.v;
    // frosted-glass UI re-blurs the moving canvas every frame: drop it on the cheaper levels
    this.html.classList.toggle('tk-lowfx', this.level >= 4);
    const dpr = Math.max(0.5, +(this.baseDpr * L.s).toFixed(3));
    if (dpr !== this.dpr) {
      this.dpr = dpr;
      this.renderer.setPixelRatio(dpr);
      this.resize();
    }
    this.levelAt = performance.now();
    this.gpuTimes = []; // samples from the previous level no longer apply
    if (this.levelLog.length < 64) this.levelLog.push([Math.round(this.levelAt), this.level, this.lastReason]);
  }

  /** Inputs of the last adaptive-quality decision (diagnostics). */
  adaptState: Record<string, number | null> = {};
  /** [time, level, reason] of recent ladder changes (diagnostics, read by the benchmark). */
  levelLog: [number, number, string][] = [];
  private lastReason = 'start';

  /**
   * Keeps frames at 60 fps or better: steps down the ladder when frames are slow and back up when
   * the GPU has headroom (measured with a GPU timer query where available, otherwise by probing).
   */
  adapt(dt: number, now: number) {
    if (this.capture || this.params.has('quality') || !this.post) return;
    if (dt > 250) return; // tab switch, breakpoint, GC storm: not representative
    this.frameTimes.push(dt);
    // GPU samples arrive late and sparsely: keep a rolling set measured at the current level
    for (const g of this.post.takeGpuTimes()) {
      this.gpuTimes.push(g);
      if (this.gpuTimes.length > 40) this.gpuTimes.shift();
    }
    if (now - this.winAt < 500) return;
    this.winAt = now;
    const frames = this.frameTimes.sort((a, b) => a - b);
    const gpus = [...this.gpuTimes].sort((a, b) => a - b);
    this.frameTimes = [];
    if (frames.length < 8 || now - this.levelAt < 700) return; // let the last change settle (and shaders compile)
    // mean, not median: a GPU-bound browser often alternates very short and very long frame intervals
    const frame = frames.reduce((a, b) => a + b, 0) / frames.length;
    const gpu = gpus.length >= 6 ? gpus[Math.floor(gpus.length * 0.75)] : null;
    this.adaptState = { frame: +frame.toFixed(2), gpu: gpu === null ? null : +gpu.toFixed(2), samples: gpus.length, level: this.level };
    // 12 ms at the 75th percentile keeps 60 fps with margin for heavier views and GPU clock dips
    const slow = frame > 1000 / 56 || (gpu !== null && gpu > 12);
    if (slow) {
      if (this.probe && now - this.probe.at < 3000) {
        // the probe up failed: go back and don't try that level again for a while
        this.ceiling = { level: this.probe.from, until: now + 30000 };
      }
      this.probe = null;
      this.slowSince = this.slowSince || now;
      this.lastReason = `slow frame ${frame.toFixed(1)} gpu ${gpu?.toFixed(1) ?? '-'}`;
      if (this.level < SiteApp.LADDER.length - 1) this.applyLevel(this.level + 1);
      return;
    }
    this.slowSince = 0;
    if (this.level === 0) return;
    const target = this.level - 1;
    if (this.ceiling && target < this.ceiling.level && now < this.ceiling.until) return;
    // GPU timer: upgrade when the next level clearly fits (never on a window without samples —
    // the timer can drop results when the GPU changes power state); without a timer at all,
    // probe after a calm period and step back if it doesn't hold
    if (gpu === null && this.post.hasGpuTimer) return;
    const fits = gpu !== null ? gpu < 7 && now - this.levelAt > 2000 : now - this.levelAt > 4000;
    if (!fits) return;
    if (gpu === null) this.probe = { from: target + 1, at: now };
    this.lastReason = `headroom frame ${frame.toFixed(1)} gpu ${gpu?.toFixed(1) ?? '-'}`;
    this.applyLevel(target);
  }

  currentClip(now: number): { clip: AnimationClip | null; time: number } {
    if (this.intro) {
      const t = (now - this.intro.start) / 1000;
      if (t >= this.intro.clip.duration) {
        this.endIntro();
      } else return { clip: this.intro.clip, time: t };
    }
    if (this.override) {
      const t = (now - this.override.start) / 1000;
      if (t <= this.override.clip.duration || this.override.clip.loop) return { clip: this.override.clip, time: t };
      this.override = null;
    }
    const clip = this.page.clipId ? this.project.animations.find((c) => c.id === this.page.clipId) ?? null : null;
    if (!clip) return { clip: null, time: 0 };
    const timeBased = this.page.mode === 'explore' || (this.page.mode === 'document' && clip.loop);
    if (timeBased) return { clip, time: this.reduced ? 0 : (now - this.t0) / 1000 };
    return { clip, time: this.camProgress * clip.duration };
  }

  renderFrame(now: number) {
    const rt = this.rt;
    const renderer = this.renderer;
    if (!rt || !renderer || !this.post) return;
    const dt = Math.min(0.1, (now - (this.lastFrame ?? now)) / 1000);
    this.lastFrame = now;
    // camera progress: damped for cinematic smoothness; snapped under reduced motion
    let target = this.progress;
    if (this.reduced && this.page.mode === 'scroll') {
      const s = this.sections[this.activeIndex]?.def;
      if (s) target = (s.range[0] + s.range[1]) / 2;
    }
    if (this.capture || this.reduced) this.camProgress = target;
    else this.camProgress += (target - this.camProgress) * (1 - Math.exp(-dt * 5));
    const { clip, time } = this.currentClip(now);
    rt.applyClip(clip, time);
    const ambient = this.capture ? parseFloat(this.params.get('time') ?? '0') : (now - this.t0) / 1000;
    rt.update(ambient, innerHeight, this.dpr);
    let camera: THREE.Camera;
    const aspect = innerWidth / Math.max(1, innerHeight);
    if (this.exploreCam && this.controls && !this.intro) {
      this.stepTween(now);
      this.controls.update();
      this.exploreCam.aspect = aspect;
      this.exploreCam.updateProjectionMatrix();
      camera = this.exploreCam;
    } else {
      let camId: string | null = null;
      const s = this.sections[this.activeIndex]?.def;
      if (!clip && s?.cameraId) camId = s.cameraId;
      camera = rt.camera(camId, aspect);
    }
    this.post.render(rt, camera, ambient);
    this.updateHotspots(camera);
    this.updateAudio(camera, dt);
  }

  lastFrame?: number;

  // ─────────────────────────── explore ───────────────────────────

  setupExplore(canvas: HTMLCanvasElement) {
    const rt = this.rt!;
    const base = rt.camera(null, innerWidth / innerHeight) as THREE.PerspectiveCamera;
    rt.update(0);
    const cam = new THREE.PerspectiveCamera(base.isPerspectiveCamera ? base.fov : 50, innerWidth / innerHeight, 0.05, 1000);
    base.getWorldPosition(cam.position);
    const dir = base.getWorldDirection(new THREE.Vector3());
    const props = rt.cameraProps(null);
    const target = props?.lookAtMode === 'point' ? new THREE.Vector3(...(props.lookAtPoint as [number, number, number])) : cam.position.clone().add(dir.multiplyScalar(6));
    this.exploreCam = cam;
    const c = new OrbitControls(cam, canvas);
    c.target.copy(target);
    c.enableDamping = true;
    c.dampingFactor = 0.08;
    c.maxPolarAngle = Math.PI * 0.52;
    c.minDistance = 0.8;
    c.maxDistance = cam.position.distanceTo(target) * 3;
    c.enablePan = !this.mobile;
    c.autoRotate = !this.reduced;
    c.autoRotateSpeed = 0.25;
    c.addEventListener('start', () => (c.autoRotate = false));
    c.keys = { LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' };
    c.listenToKeyEvents(window);
    this.controls = c;
  }

  flyTo(pos: THREE.Vector3, target: THREE.Vector3) {
    if (!this.exploreCam || !this.controls) return;
    this.controls.autoRotate = false;
    this.tween = { from: this.exploreCam.position.clone(), to: pos, fromT: this.controls.target.clone(), toT: target, start: performance.now(), dur: this.reduced ? 1 : 1400 };
  }

  flyToCamera(cameraId: string) {
    if (!this.rt) return;
    const cam = this.rt.camera(cameraId, 1);
    const pos = cam.getWorldPosition(new THREE.Vector3());
    const dir = cam.getWorldDirection(new THREE.Vector3());
    this.flyTo(pos, pos.clone().add(dir.multiplyScalar(4)));
  }

  focusObject(objectId: string) {
    const l = this.rt?.live.get(objectId);
    if (!l || !this.exploreCam || !this.controls) return;
    const target = l.node.getWorldPosition(new THREE.Vector3());
    const offset = this.exploreCam.position.clone().sub(this.controls.target).setLength(3.5);
    this.flyTo(target.clone().add(offset), target);
  }

  stepTween(now: number) {
    const tw = this.tween;
    if (!tw || !this.exploreCam || !this.controls) return;
    const k = clamp((now - tw.start) / tw.dur);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    this.exploreCam.position.lerpVectors(tw.from, tw.to, e);
    this.controls.target.lerpVectors(tw.fromT, tw.toT, e);
    if (k >= 1) this.tween = null;
  }

  // ─────────────────────────── hotspots & audio ───────────────────────────

  buildHotspots() {
    const host = document.getElementById('tk-hotspots');
    if (!host || !this.rt) return;
    this.rt.hotspots.forEach((h, idx) => {
      const b = document.createElement('button');
      b.className = 'tk-hotspot';
      b.type = 'button';
      b.textContent = String(h.props.label);
      if (h.props.description) b.title = String(h.props.description);
      b.addEventListener('click', () => this.runAction({ type: h.props.actionType as Action['type'], target: String(h.props.actionTarget) }));
      b.addEventListener('mouseenter', () => this.html.style.setProperty('cursor', 'pointer'));
      host.appendChild(b);
      this.hotspotEls.push({ el: b, idx });
    });
  }

  updateHotspots(camera: THREE.Camera) {
    if (!this.rt) return;
    const w = innerWidth;
    const h = innerHeight;
    for (const { el, idx } of this.hotspotEls) {
      const hs = this.rt.hotspots[idx];
      const range = hs.props.range as [number, number];
      const inRange = this.page.mode === 'explore' || (this.progress >= range[0] && this.progress <= range[1]);
      let visible = inRange && hs.node.visible && !this.intro;
      const p = nodeWorldPosition(hs.node, hs.props.offset as [number, number, number]).project(camera);
      if (p.z > 1 || p.z < -1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) visible = false;
      el.hidden = !visible;
      if (visible) {
        const half = el.offsetWidth / 2 + 8;
        const x = clamp(((p.x + 1) / 2) * w, half, w - half);
        el.style.transform = `translate3d(${x}px, ${((1 - p.y) / 2) * h}px, 0) translate(-50%, -150%)`;
      }
    }
  }

  updateAudio(camera: THREE.Camera, dt: number) {
    if (!this.sound || !this.rt) return;
    const camPos = camera.getWorldPosition(new THREE.Vector3());
    for (const a of this.audioEls) {
      const info = this.rt.audios[a.idx];
      const [r0, r1] = info.props.range as [number, number];
      const f = 0.04;
      let v = (info.props.volume as number) * Math.min(r0 <= 0 ? 1 : smooth(r0 - f, r0 + f, this.progress), r1 >= 1 ? 1 : 1 - smooth(r1 - f, r1 + f, this.progress));
      if (info.props.positional) {
        const d = info.node.getWorldPosition(new THREE.Vector3()).distanceTo(camPos);
        const ref = info.props.refDistance as number;
        v *= clamp(ref / Math.max(ref, d));
      }
      a.vol += (v - a.vol) * (1 - Math.exp(-dt * 3));
      a.el.volume = clamp(a.vol);
    }
  }
}

function boot() {
  const app = new SiteApp();
  // benchmark/debug hook (scripts/perf-bench.mjs); not exposed on normal visits
  if (new URLSearchParams(location.search).has('bench')) (window as unknown as { __tkApp: SiteApp }).__tkApp = app;
  app.boot().catch((e) => {
    console.error(e);
    document.documentElement.classList.add('tk-nogl');
    (window.__tkErrors ??= []).push(String(e?.message ?? e));
    window.__tkReady = true;
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
