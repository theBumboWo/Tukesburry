/**
 * Viewport controller. "scene" = editable workspace with an editor-only
 * camera, grid, gizmos, helpers, picking and box selection (Unity Scene view).
 * "game" = the real output of a scene camera through the runtime's
 * post-processing (Unity Game view). Editor navigation never touches scene cameras.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { ViewHelper } from 'three/examples/jsm/helpers/ViewHelper.js';
import { FONT_STACKS } from '../core/registry';
import type { Project, Vec3 } from '../core/types';
import { PostPipeline } from '../runtime/post';
import { ownerId } from '../core/prefabs';
import { BrushController } from './brush';
import { SceneRuntime } from '../runtime/scene';
import { batch, cmd, currentClip, getState, setState, subscribe } from './store';

const R2D = THREE.MathUtils.RAD2DEG;
const round = (v: number) => Math.round(v * 1e4) / 1e4;

export class Viewport {
  renderer: THREE.WebGLRenderer;
  rt: SceneRuntime | null = null;
  post: PostPipeline;
  editorCam = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
  orbit: OrbitControls | null = null;
  gizmo: TransformControls | null = null;
  viewHelper: ViewHelper | null = null;
  helpers = new THREE.Group();
  /** Drawn after post-processing so gizmos and bounds are never fogged or graded. */
  overlay = new THREE.Scene();
  private volumeBoxes: { node: THREE.Object3D; size: THREE.Vector3; line: THREE.LineSegments }[] = [];
  private builtFor = '';
  private needs = true;
  private raf = 0;
  private unsub: () => void;
  private ro: ResizeObserver;
  private dragging = false;
  private dragStart: { id: string; position: Vec3; rotation: Vec3; scale: Vec3 }[] = [];
  private fly = { active: false, keys: new Set<string>(), last: 0, moved: false };
  private down: { x: number; y: number; button: number; alt: boolean; onGizmo: boolean } | null = null;
  private marquee: HTMLDivElement | null = null;
  private clock = new THREE.Clock();
  cameraId: string | null = null;
  aspect: number | null = null;
  private viewFor: string | null = null;
  /** Orbit/pan/fly in progress (Scene view renders effects at reduced resolution meanwhile). */
  private interacting = false;
  onStats?: (s: Record<string, number>) => void;
  /** Terrain / instance / object brushes (Scene view only). */
  brush: BrushController | null = null;
  private frames = 0;
  private fpsAt = performance.now();
  fps = 0;

  constructor(private host: HTMLElement, private mode: 'scene' | 'game') {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.domElement.tabIndex = -1;
    host.appendChild(this.renderer.domElement);
    this.post = new PostPipeline(this.renderer, 'high');
    this.post.writeDepth = mode === 'scene';
    this.editorCam.position.set(6, 5, 9);
    if (mode === 'scene') {
      this.setupSceneTools([0, 0.5, 0]);
      this.brush = new BrushController(this);
    }
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.unsub = subscribe(() => this.sync());
    this.sync();
    this.loop();
  }

  private setupSceneTools(target: Vec3) {
    const dom = this.renderer.domElement;
    const orbit = new OrbitControls(this.editorCam, dom);
    orbit.target.set(...target);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.2;
    orbit.zoomToCursor = true;
    orbit.screenSpacePanning = true;
    this.applyMouseButtons(false);
    // interactive resolution: navigate at reduced resolution, settle on a full-resolution frame
    orbit.addEventListener('start', () => (this.interacting = true));
    orbit.addEventListener('end', () => {
      this.interacting = false;
      this.needs = true;
    });
    orbit.addEventListener('change', () => {
      this.needs = true;
      if (this.viewFor) localStorage.setItem(`tk-editor-cam:${this.viewFor}`, JSON.stringify({ p: this.editorCam.position.toArray(), t: orbit.target.toArray() }));
    });
    this.orbit = orbit;
    this.applyMouseButtons(false);

    const gizmo = new TransformControls(this.editorCam, dom);
    gizmo.size = 0.9;
    gizmo.addEventListener('dragging-changed', (e) => {
      orbit.enabled = !e.value;
      this.dragging = !!e.value;
      if (e.value) this.beginDrag();
      else this.commitDrag();
    });
    gizmo.addEventListener('objectChange', () => this.liveDrag());
    gizmo.addEventListener('change', () => (this.needs = true));
    this.gizmo = gizmo;

    const vh = new ViewHelper(this.editorCam, dom);
    vh.center = orbit.target;
    vh.location = { top: 6, right: 6, bottom: null, left: null } as unknown as typeof vh.location;
    vh.setLabels('X', 'Y', 'Z');
    this.viewHelper = vh;

    dom.addEventListener('pointerdown', (e) => {
      this.host.focus({ preventScroll: true });
      const onGizmo = !!(gizmo as unknown as { axis: string | null }).axis;
      this.down = { x: e.clientX, y: e.clientY, button: e.button, alt: e.altKey, onGizmo };
      if (e.button === 2) {
        this.fly.active = true;
        this.fly.moved = false;
        this.fly.last = performance.now();
        dom.setPointerCapture(e.pointerId);
      }
    });
    dom.addEventListener('pointermove', (e) => {
      if (this.fly.active) {
        this.fly.moved = true;
        const eu = new THREE.Euler().setFromQuaternion(this.editorCam.quaternion, 'YXZ');
        eu.y -= e.movementX * 0.0035;
        eu.x = THREE.MathUtils.clamp(eu.x - e.movementY * 0.0035, -1.55, 1.55);
        this.editorCam.quaternion.setFromEuler(eu);
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.editorCam.quaternion);
        orbit.target.copy(this.editorCam.position).add(fwd.multiplyScalar(Math.max(1, this.editorCam.position.distanceTo(orbit.target))));
        this.needs = true;
        return;
      }
      const d = this.down;
      if (d && d.button === 0 && !d.alt && !d.onGizmo && getState().tool !== 'hand' && !this.dragging) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) this.updateMarquee(d.x, d.y, e.clientX, e.clientY);
      }
    });
    dom.addEventListener('pointerup', (e) => {
      if (e.button === 2) this.fly.active = false;
      const d = this.down;
      this.down = null;
      if (!d || e.button !== 0) return;
      if (this.marquee) {
        this.finishMarquee(d.x, d.y, e.clientX, e.clientY, e.shiftKey || e.ctrlKey);
        return;
      }
      if (this.viewHelper && this.viewHelperHit(e)) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && !d.onGizmo && !d.alt && getState().tool !== 'hand') this.pick(e);
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('wheel', () => (this.needs = true), { passive: true });
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKeyUp, true);
  }

  /** Unity mapping: LMB select (Alt+LMB orbit), MMB pan, RMB fly; hand tool makes LMB pan. */
  private applyMouseButtons(alt: boolean) {
    if (!this.orbit) return;
    const hand = getState().tool === 'hand';
    this.orbit.mouseButtons = {
      LEFT: (alt ? THREE.MOUSE.ROTATE : hand ? THREE.MOUSE.PAN : null) as unknown as THREE.MOUSE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: null as unknown as THREE.MOUSE,
    };
  }

  private viewHelperHit(e: PointerEvent): boolean {
    const vh = this.viewHelper!;
    const r = this.renderer.domElement.getBoundingClientRect();
    if (e.clientX < r.right - 128 || e.clientY > r.top + 128) return false;
    const hit = vh.handleClick(e);
    if (hit) this.needs = true;
    return hit;
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Alt') this.applyMouseButtons(true);
    if (this.fly.active && /^[wasdqe]$/i.test(e.key)) {
      this.fly.keys.add(e.key.toLowerCase());
      e.preventDefault();
      e.stopPropagation();
    }
    if (e.key === 'Shift') this.fly.keys.add('shift');
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Alt') this.applyMouseButtons(false);
    this.fly.keys.delete(e.key.toLowerCase());
  };

  private updateMarquee(x0: number, y0: number, x1: number, y1: number) {
    const r = this.host.getBoundingClientRect();
    if (!this.marquee) {
      this.marquee = document.createElement('div');
      this.marquee.className = 'marquee';
      this.host.appendChild(this.marquee);
    }
    Object.assign(this.marquee.style, { left: `${Math.min(x0, x1) - r.left}px`, top: `${Math.min(y0, y1) - r.top}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
  }

  private finishMarquee(x0: number, y0: number, x1: number, y1: number, additive: boolean) {
    this.marquee?.remove();
    this.marquee = null;
    if (!this.rt) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const [lx, hx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ly, hy] = [Math.min(y0, y1), Math.max(y0, y1)];
    const ids: string[] = [];
    for (const l of this.rt.live.values()) {
      if (!l.node.visible) continue;
      const p = l.node.getWorldPosition(new THREE.Vector3()).project(this.editorCam);
      if (p.z > 1) continue;
      const sx = r.left + ((p.x + 1) / 2) * r.width;
      const sy = r.top + ((1 - p.y) / 2) * r.height;
      if (sx >= lx && sx <= hx && sy >= ly && sy <= hy) ids.push(l.def.id);
    }
    const s = getState();
    setState({ selection: additive ? [...new Set([...s.selection, ...ids])] : ids, inspect: null });
  }

  private viewSize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    if (this.mode === 'scene' || !this.aspect) return { w, h, x: 0, y: 0 };
    let vw = w;
    let vh = w / this.aspect;
    if (vh > h) {
      vh = h;
      vw = h * this.aspect;
    }
    return { w: Math.floor(vw), h: Math.floor(vh), x: Math.floor((w - vw) / 2), y: Math.floor((h - vh) / 2) };
  }

  resize() {
    const { w, h, x, y } = this.viewSize();
    this.renderer.setSize(w, h, false);
    const c = this.renderer.domElement;
    Object.assign(c.style, { width: `${w}px`, height: `${h}px`, position: 'absolute', left: `${x}px`, top: `${y}px` });
    this.post.setSize(w, h);
    this.editorCam.aspect = w / h;
    this.editorCam.updateProjectionMatrix();
    this.needs = true;
    this.render();
  }

  /** Rebuilds when the project changed (held while a gizmo drag or brush stroke previews live). */
  sync() {
    const s = getState();
    const key = `${s.revision}|${s.sceneId}|${this.mode === 'scene' ? `${s.grid}|${s.gridSize}|${s.gizmos}` : ''}`;
    if (s.project && s.sceneId && key !== this.builtFor && !this.dragging && !this.brush?.busy) {
      this.builtFor = key;
      this.rebuild(s.project, s.sceneId);
    }
    this.applyMouseButtons(false);
    this.updateGizmo();
    this.needs = true;
  }

  /**
   * The previous runtime stays alive until the new one has rendered once: its materials keep
   * three's compiled shader programs referenced, so the rebuilt scene picks them up from the
   * program cache instead of recompiling every shader after each edit.
   */
  private retired: SceneRuntime | null = null;

  private rebuild(project: Project, sceneId: string) {
    this.retired?.dispose();
    this.retired = this.rt;
    this.rt = null;
    const t = project.site.theme;
    try {
      this.rt = new SceneRuntime(project, sceneId, {
        renderer: this.renderer,
        assetUrl: (a) => `/project-assets/${a.file}`,
        editor: this.mode === 'scene',
        fonts: { display: FONT_STACKS[t.fontDisplay as string], body: FONT_STACKS[t.fontBody as string], mono: FONT_STACKS[t.fontMono as string] },
        onChange: () => (this.needs = true),
      });
    } catch {
      this.rt = null;
      return;
    }
    if (this.mode === 'scene') {
      const viewKey = `${getState().dir ?? ''}|${sceneId}`;
      if (viewKey !== this.viewFor) this.restoreView(viewKey);
      this.buildHelpers();
    }
  }

  /** Scene-view camera per project and scene: the saved view, else the scene's active camera, else a default. */
  private restoreView(viewKey: string) {
    const orbit = this.orbit;
    const rt = this.rt;
    if (!orbit || !rt) return;
    this.viewFor = null; // don't persist while repositioning
    let saved: { p: Vec3; t: Vec3 } | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(`tk-editor-cam:${viewKey}`) ?? 'null');
    } catch {
      saved = null;
    }
    if (saved?.p && saved?.t) {
      this.editorCam.position.set(...saved.p);
      orbit.target.set(...saved.t);
    } else if (rt.activeCameraId && rt.live.get(rt.activeCameraId)?.camera) {
      // resolve the camera at the current clip time (path / look-at), as the Game view would show it
      const s = getState();
      rt.applyClip(currentClip(s), s.time);
      rt.update(0, this.viewSize().h, this.renderer.getPixelRatio());
      const cam = rt.camera(null, this.editorCam.aspect || 16 / 9);
      rt.scene.updateMatrixWorld(true);
      cam.updateMatrixWorld(true);
      const pos = cam.getWorldPosition(new THREE.Vector3());
      const dir = cam.getWorldDirection(new THREE.Vector3());
      this.editorCam.position.copy(pos);
      orbit.target.copy(pos).addScaledVector(dir, 10);
      if (cam instanceof THREE.PerspectiveCamera) {
        this.editorCam.fov = cam.fov;
        this.editorCam.updateProjectionMatrix();
      }
    } else {
      this.editorCam.position.set(6, 5, 9);
      orbit.target.set(0, 0.5, 0);
    }
    this.editorCam.lookAt(orbit.target);
    orbit.update();
    this.viewFor = viewKey;
    this.needs = true;
  }

  private buildHelpers() {
    const rt = this.rt!;
    const s = getState();
    this.helpers.clear();
    rt.scene.add(this.helpers);
    this.overlay.clear();
    this.volumeBoxes = [];
    if (this.gizmo) this.overlay.add(this.gizmo.getHelper());
    if (s.grid) {
      const size = 100;
      const grid = new THREE.GridHelper(size, Math.round(size / s.gridSize), 0x6a6a6a, 0x3a3a3a);
      const m = grid.material as THREE.Material;
      m.transparent = true;
      m.opacity = 0.5;
      m.depthWrite = false;
      this.helpers.add(grid);
    }
    if (!s.gizmos) return;
    const proxyMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.55, depthTest: false });
    for (const l of rt.live.values()) {
      const comps = l.def.components.map((c) => c.type);
      const hasGeometry = comps.some((c) => ['mesh', 'model', 'text', 'path', 'particles', 'terrain', 'forest', 'smoke', 'stars', 'weather'].includes(c));
      if (!hasGeometry) {
        const color = comps.includes('light') ? 0xffd27a : comps.includes('camera') ? 0x9cc8ff : comps.includes('audio') ? 0x9cff9c : 0xbbbbbb;
        const icon = new THREE.Mesh(comps.includes('camera') ? new THREE.ConeGeometry(0.16, 0.28, 4) : new THREE.OctahedronGeometry(0.12), proxyMat.clone());
        (icon.material as THREE.MeshBasicMaterial).color.set(color);
        if (comps.includes('camera')) icon.rotation.x = Math.PI / 2;
        icon.userData.tkId = l.def.id;
        icon.userData.proxy = true;
        icon.renderOrder = 999;
        l.node.add(icon);
      }
      for (const vt of ['fogVolume', 'postVolume'] as const) {
        const vp = l.props.get(vt);
        if (!vp || (vt === 'postVolume' && vp.global)) continue;
        const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
        const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: vt === 'fogVolume' ? 0x9fc3e6 : 0x8fe0a0, transparent: true, opacity: 0.6 }));
        line.matrixAutoUpdate = false;
        this.overlay.add(line);
        this.volumeBoxes.push({ node: l.node, size: new THREE.Vector3(...(vp.size as Vec3)), line });
      }
      if (l.camera) {
        const p = l.props.get('camera')!;
        const path = (p.path as Vec3[]) ?? [];
        if (path.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(path.map((v) => new THREE.Vector3(...v)), false, 'centripetal');
          const g = new THREE.BufferGeometry().setFromPoints(curve.getPoints(200));
          const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0x9cc8ff, dashSize: 0.2, gapSize: 0.12, transparent: true, opacity: 0.7 }));
          line.computeLineDistances();
          this.helpers.add(line);
          for (const v of path) {
            const dot = new THREE.Mesh(new THREE.SphereGeometry(0.05), new THREE.MeshBasicMaterial({ color: 0x9cc8ff }));
            dot.position.set(...v);
            this.helpers.add(dot);
          }
        }
      }
    }
  }

  private cameraHelpers: THREE.CameraHelper[] = [];

  private updateCameraHelpers() {
    for (const h of this.cameraHelpers) {
      h.parent?.remove(h);
      h.dispose();
    }
    this.cameraHelpers = [];
    if (!this.rt || !getState().gizmos) return;
    const sel = new Set(getState().selection);
    for (const id of this.rt.cameraIds()) {
      const cam = this.rt.camera(id, 16 / 9) as THREE.PerspectiveCamera;
      const far = cam.far;
      cam.far = Math.min(far, sel.has(id) ? 6 : 1.2);
      cam.updateProjectionMatrix();
      const h = new THREE.CameraHelper(cam);
      const c = new THREE.Color(sel.has(id) ? 0xffffff : 0x8c8c8c);
      h.setColors(c, c, c, c, new THREE.Color(0x444444));
      h.update();
      cam.far = far;
      cam.updateProjectionMatrix();
      this.overlay.add(h);
      this.cameraHelpers.push(h);
    }
  }

  private selBoxes: THREE.BoxHelper[] = [];

  private updateGizmo() {
    if (this.mode !== 'scene' || !this.rt || !this.gizmo) return;
    const s = getState();
    for (const b of this.selBoxes) {
      b.parent?.remove(b);
      b.dispose();
    }
    this.selBoxes = [];
    const primary = s.selection[s.selection.length - 1];
    const node = primary ? this.rt.live.get(primary)?.node : undefined;
    // brushes own the left mouse button: no transform gizmo meanwhile (Unity terrain tools)
    if (node && s.tool !== 'hand' && !s.brush) {
      if (this.gizmo.object !== node) this.gizmo.attach(node);
      this.gizmo.setMode(s.tool as 'translate' | 'rotate' | 'scale');
    } else this.gizmo.detach();
    this.gizmo.setSpace(s.space);
    this.gizmo.setTranslationSnap(s.snap ? s.snapTranslate : null);
    this.gizmo.setRotationSnap(s.snap ? THREE.MathUtils.degToRad(s.snapRotate) : null);
    this.gizmo.setScaleSnap(s.snap ? s.snapScale : null);
    for (const id of s.selection) {
      const n = this.rt.live.get(id)?.node;
      if (!n) continue;
      const b = new THREE.BoxHelper(n, id === primary ? 0xff9a2e : 0xd8a36a);
      this.overlay.add(b);
      this.selBoxes.push(b);
    }
  }

  private beginDrag() {
    const s = getState();
    this.dragStart = s.selection
      .map((id) => this.rt!.live.get(id))
      .filter((l): l is NonNullable<typeof l> => !!l)
      .map((l) => ({ id: l.def.id, position: [...l.position] as Vec3, rotation: [...l.rotation] as Vec3, scale: [...l.scale] as Vec3 }));
  }

  private nodeTransform(n: THREE.Object3D) {
    const e = new THREE.Euler().setFromQuaternion(n.quaternion, 'XYZ');
    return {
      position: n.position.toArray().map(round) as Vec3,
      rotation: [e.x * R2D, e.y * R2D, e.z * R2D].map(round) as Vec3,
      scale: n.scale.toArray().map(round) as Vec3,
    };
  }

  private liveDrag() {
    const n = this.gizmo?.object;
    if (!n || !this.rt) return;
    const id = n.userData.tkId as string;
    const t = this.nodeTransform(n);
    this.rt.setLiveTransform(id, t);
    const start = this.dragStart.find((d) => d.id === id);
    if (start) {
      const tool = getState().tool;
      for (const d of this.dragStart) {
        if (d.id === id) continue;
        if (tool === 'translate') this.rt.setLiveTransform(d.id, { position: d.position.map((v, i) => round(v + t.position[i] - start.position[i])) as Vec3 });
        if (tool === 'scale') this.rt.setLiveTransform(d.id, { scale: d.scale.map((v, i) => round(v * (t.scale[i] / (start.scale[i] || 1)))) as Vec3 });
        if (tool === 'rotate') this.rt.setLiveTransform(d.id, { rotation: d.rotation.map((v, i) => round(v + t.rotation[i] - start.rotation[i])) as Vec3 });
      }
    }
    for (const b of this.selBoxes) b.update();
    this.needs = true;
  }

  private async commitDrag() {
    const rt = this.rt;
    if (!rt) return;
    const s = getState();
    const clip = currentClip(s);
    const ops: { method: string; args: Record<string, unknown> }[] = [];
    for (const d of this.dragStart) {
      const l = rt.live.get(d.id);
      if (!l) continue;
      for (const prop of ['position', 'rotation', 'scale'] as const) {
        const changed = l[prop].some((v, i) => Math.abs(v - d[prop][i]) > 1e-6);
        if (!changed) continue;
        const animated = !!clip?.tracks.some((t) => t.objectId === d.id && t.property === prop);
        if ((s.recording || animated) && clip) ops.push({ method: 'addKeyframe', args: { clipId: clip.id, objectId: d.id, property: prop, time: +(Math.round(s.time * 60) / 60).toFixed(4), value: l[prop] } });
        else ops.push({ method: 'updateObject', args: { objectId: d.id, transform: { [prop]: l[prop] } } });
      }
    }
    if (ops.length) await batch(ops, `${s.tool} ${this.dragStart.length} object(s)`).catch(() => undefined);
  }

  /** Requests a redraw on the next animation frame. */
  invalidate() {
    this.needs = true;
  }

  get canvas() {
    return this.renderer.domElement;
  }

  private pick(e: PointerEvent) {
    if (!this.rt) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.editorCam);
    const targets: THREE.Object3D[] = [];
    this.rt.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.userData.tkId && o.visible) targets.push(o);
    });
    const hits = ray.intersectObjects(targets, false);
    const hit = hits.find((h) => h.object.userData.proxy) ?? hits[0];
    // objects inside a prefab instance select the instance
    let id = hit ? ownerId(String(hit.object.userData.tkId)) : undefined;
    const s = getState();
    // clicking a child of the current selection's root selects the root first (Unity picks the prefab root)
    if (!id) {
      if (!e.shiftKey && !e.ctrlKey) setState({ selection: [], inspect: null });
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) setState({ selection: s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id], inspect: null });
    else setState({ selection: [id], inspect: null });
    id = undefined;
  }

  frameSelection() {
    if (!this.rt || !this.orbit) return;
    const s = getState();
    const box = new THREE.Box3();
    for (const id of s.selection) {
      const n = this.rt.live.get(id)?.node;
      if (n) box.expandByObject(n);
    }
    if (box.isEmpty()) for (const id of s.selection) {
      const n = this.rt.live.get(id)?.node;
      if (n) box.expandByPoint(n.getWorldPosition(new THREE.Vector3()));
    }
    if (box.isEmpty()) box.setFromObject(this.rt.scene);
    if (box.isEmpty() || !Number.isFinite(box.min.x)) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = Math.max(1, box.getSize(new THREE.Vector3()).length());
    const dir = this.editorCam.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(center);
    this.editorCam.position.copy(center).add(dir.multiplyScalar(Math.min(size * 1.2, 200)));
    this.orbit.update();
    this.needs = true;
  }

  /** Unity "Align With View": moves the selected object to the editor camera pose. */
  async alignWithView() {
    const s = getState();
    const id = s.selection[s.selection.length - 1];
    const l = id ? this.rt?.live.get(id) : undefined;
    if (!l) throw new Error('Select an object first');
    const pos = this.editorCam.position.clone();
    const q = this.editorCam.quaternion.clone();
    if (!l.camera) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    if (l.node.parent && l.node.parent !== this.rt!.scene) {
      l.node.parent.worldToLocal(pos);
      q.premultiply(l.node.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    }
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    await cmd('updateObject', {
      objectId: id,
      transform: { position: pos.toArray().map(round), rotation: [e.x * R2D, e.y * R2D, e.z * R2D].map(round) },
      ...(l.camera ? { components: { camera: { lookAtMode: 'none', fov: round(this.editorCam.fov) } } } : {}),
    });
  }

  /** Unity "Move To View": moves the selection to the pivot of the scene view. */
  async moveToView() {
    const s = getState();
    if (!this.orbit || !s.selection.length) return;
    const t = this.orbit.target;
    await batch(s.selection.map((id) => ({ method: 'updateObject', args: { objectId: id, transform: { position: [round(t.x), round(t.y), round(t.z)] } } })), 'move to view');
  }

  /** Points the editor camera along a world axis (view gizmo / numpad behaviour). */
  setView(dir: Vec3) {
    if (!this.orbit) return;
    const dist = this.editorCam.position.distanceTo(this.orbit.target);
    this.editorCam.position.copy(this.orbit.target).add(new THREE.Vector3(...dir).normalize().multiplyScalar(dist));
    this.editorCam.lookAt(this.orbit.target);
    this.orbit.update();
    this.needs = true;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const s = getState();
    const delta = this.clock.getDelta();
    if (this.fly.active && this.fly.keys.size) {
      const speed = (this.fly.keys.has('shift') ? 14 : 4) * Math.min(0.05, delta);
      const v = new THREE.Vector3();
      if (this.fly.keys.has('w')) v.z -= 1;
      if (this.fly.keys.has('s')) v.z += 1;
      if (this.fly.keys.has('a')) v.x -= 1;
      if (this.fly.keys.has('d')) v.x += 1;
      if (this.fly.keys.has('e')) v.y += 1;
      if (this.fly.keys.has('q')) v.y -= 1;
      if (v.lengthSq()) {
        v.normalize().multiplyScalar(speed).applyQuaternion(this.editorCam.quaternion);
        this.editorCam.position.add(v);
        this.orbit?.target.add(v);
        this.needs = true;
      }
    }
    if (this.viewHelper?.animating) {
      this.viewHelper.update(delta);
      this.needs = true;
    }
    if (this.orbit && !this.fly.active) this.orbit.update();
    if (this.host.offsetParent === null) return; // hidden tab: don't render
    if (!this.needs && !s.playing && !this.dragging && !(this.mode === 'game' && s.playMode)) return;
    this.needs = false;
    const moving = this.mode === 'scene' && (this.interacting || this.dragging || (this.fly.active && this.fly.keys.size > 0));
    const scale = moving ? 0.5 : 1;
    // (orbit 'end' requests the settling frame, which then renders at full resolution)
    this.post.renderScale = scale;
    this.render();
  };

  render() {
    this.renderFrame();
    if (this.retired) {
      this.retired.dispose();
      this.retired = null;
    }
  }

  private renderFrame() {
    const rt = this.rt;
    if (!rt) {
      this.renderer.setClearColor(0x1e1e1e);
      this.renderer.clear();
      return;
    }
    const s = getState();
    const clip = currentClip(s);
    if (!this.dragging) rt.applyClip(clip, s.time);
    const { w, h } = this.viewSize();
    rt.update(this.mode === 'game' ? s.time : 0, h, this.renderer.getPixelRatio());
    if (this.mode === 'scene') {
      this.updateCameraHelpers();
      for (const b of this.selBoxes) b.update();
      if (s.sceneFx) this.post.render(rt, this.editorCam, 0);
      else {
        rt.configureRenderer(this.renderer);
        rt.faceCamera(this.editorCam);
        rt.cull(this.editorCam, false);
        this.renderer.autoClear = true;
        this.renderer.setRenderTarget(null);
        this.renderer.render(rt.scene, this.editorCam);
      }
      for (const vb of this.volumeBoxes) {
        vb.line.matrix.copy(vb.node.matrixWorld).multiply(new THREE.Matrix4().makeScale(vb.size.x, vb.size.y, vb.size.z));
        vb.line.matrixWorldNeedsUpdate = true;
      }
      this.renderer.autoClear = false;
      const tm0 = this.renderer.toneMapping;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.render(this.overlay, this.editorCam);
      this.renderer.toneMapping = tm0;
      this.renderer.autoClear = true;
      if (this.viewHelper) {
        this.renderer.autoClear = false;
        const tm = this.renderer.toneMapping;
        this.renderer.toneMapping = THREE.NoToneMapping;
        this.viewHelper.render(this.renderer);
        this.renderer.toneMapping = tm;
        this.renderer.autoClear = true;
      }
    } else {
      const cam = rt.camera(this.cameraId, w / h);
      this.post.render(rt, cam, s.time);
      this.frames++;
      const now = performance.now();
      if (now - this.fpsAt > 500) {
        this.fps = Math.round((this.frames * 1000) / (now - this.fpsAt));
        this.frames = 0;
        this.fpsAt = now;
        const { instancers: _i, ...st } = rt.stats();
        this.onStats?.({ ...st, fps: this.fps });
      }
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.unsub();
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    this.brush?.dispose();
    this.gizmo?.dispose();
    this.orbit?.dispose();
    this.viewHelper?.dispose();
    this.rt?.dispose();
    this.retired?.dispose();
    this.post.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
