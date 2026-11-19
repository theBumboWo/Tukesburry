/**
 * The authoritative engine. Every client (editor GUI, MCP server, scripts)
 * mutates the project exclusively through these commands. Each command is
 * validated, runs inside a transaction (all-or-nothing) and is undoable.
 */
import { ValidationError, coerceField, defaultsFor, normalizeProps, validatePatch } from './fields';
import type { Field } from './fields';
import { isValidId, newId, slugify } from './ids';
import { lookAtRotation, matrixToTransform, worldMatrix, worldPosition } from './math';
import { createEmptyProject, defaultRect, emptyScene, normalizeProject } from './project';
import { ANIMATABLE_KINDS, BLOCKS, COMPONENTS, ENVIRONMENT_FIELDS, MATERIAL_FIELDS, THEME_FIELDS, UI_ELEMENTS } from './registry';
import type {
  Action, AnimationClip, Asset, Block, Component, Easing, Keyframe, KeyValue, NavItem, Page, Prefab, Project, RectTransform,
  Scene, SceneObject, Section, Transform, UIComponentDef, UIElement, Vec2, Vec3,
} from './types';
import { ACTION_TYPES, EASINGS } from './types';
import { Matrix4 } from 'three';

export { ValidationError };

export class NotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what} "${id}" not found`);
    this.name = 'NotFoundError';
  }
}

export interface ChangeEvent {
  revision: number;
  label: string;
}

export interface Issue {
  severity: 'error' | 'warning' | 'info';
  where: string;
  message: string;
}

type Listener = (e: ChangeEvent) => void;

const clone = <T>(v: T): T => structuredClone(v);

function req<T>(v: T | undefined | null, what: string, id: string): T {
  if (v === undefined || v === null) throw new NotFoundError(what, id);
  return v;
}

function checkVec(v: unknown, n: number, where: string): number[] {
  if (!Array.isArray(v) || v.length !== n || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new ValidationError(`${where}: expected an array of ${n} finite numbers, got ${JSON.stringify(v)}`);
  }
  return [...v];
}

function checkRange(v: unknown, where: string): Vec2 {
  const r = checkVec(v, 2, where) as Vec2;
  if (r[0] < 0 || r[1] > 1 || r[0] > r[1]) throw new ValidationError(`${where}: expected 0 <= start <= end <= 1, got ${JSON.stringify(v)}`);
  return r;
}

function checkAction(a: unknown, where: string): Action {
  if (!a || typeof a !== 'object') throw new ValidationError(`${where}: expected { type, target }`);
  const x = a as Action;
  if (!ACTION_TYPES.includes(x.type)) throw new ValidationError(`${where}.type: expected one of ${ACTION_TYPES.join(', ')}`);
  return { type: x.type, target: String(x.target ?? '') };
}

function checkRect(r: unknown, base: RectTransform, where: string): RectTransform {
  if (!r || typeof r !== 'object') throw new ValidationError(`${where}: expected a rect object`);
  const x = r as Partial<RectTransform>;
  const out = clone(base);
  for (const k of ['anchorMin', 'anchorMax', 'pivot', 'offset', 'size'] as const) {
    if (x[k] !== undefined) out[k] = checkVec(x[k], 2, `${where}.${k}`) as Vec2;
  }
  return out;
}

/** Commands exposed to the GUI, MCP batch tool and scripts. Kept explicit so nothing internal leaks. */
export const COMMANDS = [
  'updateProject', 'createScene', 'updateScene', 'duplicateScene', 'deleteScene', 'setDefaultScene', 'updateEnvironment',
  'createObject', 'updateObject', 'deleteObject', 'duplicateObject', 'reparentObject', 'addComponent', 'updateComponent', 'removeComponent',
  'createPrefab', 'instantiatePrefab', 'updatePrefab', 'applyPrefab', 'unpackPrefab', 'deletePrefab',
  'createCamera', 'lookAt', 'setActiveCamera', 'createLight',
  'createMaterial', 'updateMaterial', 'deleteMaterial', 'duplicateMaterial',
  'updateAsset', 'removeAsset',
  'createClip', 'updateClip', 'deleteClip', 'setTrack', 'addKeyframe', 'removeKeyframe', 'removeTrack',
  'updateSite', 'createPage', 'updatePage', 'deletePage', 'createSection', 'updateSection', 'deleteSection', 'moveSection',
  'addBlock', 'updateBlock', 'deleteBlock', 'moveBlock',
  'addUIElement', 'updateUIElement', 'deleteUIElement', 'createUIComponent', 'updateUIComponent', 'deleteUIComponent',
  'updateExportSettings',
] as const;
export type CommandName = (typeof COMMANDS)[number];

export class Engine {
  project: Project;
  revision = 0;
  dirty = false;
  private undoStack: { label: string; snapshot: string; key?: string; at?: number }[] = [];
  private redoStack: { label: string; snapshot: string }[] = [];
  private coalesceKey: string | null = null;

  /** Runs fn so that consecutive calls with the same key within 2.5 s form a single undo step. */
  coalesce<T>(key: string | null | undefined, fn: () => T): T {
    if (!key) return fn();
    this.coalesceKey = key;
    try {
      return fn();
    } finally {
      this.coalesceKey = null;
    }
  }
  private depth = 0;
  private listeners: Listener[] = [];
  private pendingLabel = '';

  constructor(project?: Project) {
    this.project = project ?? createEmptyProject('Untitled');
  }

  static fromJSON(raw: unknown): Engine {
    return new Engine(normalizeProject(raw));
  }

  toJSON(): Project {
    return clone(this.project);
  }

  on(fn: Listener): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  /** Replace the whole document (open project). Clears history. */
  load(project: Project) {
    this.project = normalizeProject(project);
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.bump('load');
  }

  markSaved() {
    this.dirty = false;
  }

  private bump(label: string) {
    this.revision++;
    const e = { revision: this.revision, label };
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        /* listener errors never break commands */
      }
    }
  }

  /** Runs fn atomically: on any error the project is restored exactly. Nested calls join the outer transaction. */
  transact<T>(label: string, fn: () => T): T {
    if (this.depth > 0) return fn();
    const snapshot = JSON.stringify(this.project);
    this.depth++;
    this.pendingLabel = label;
    try {
      const result = fn();
      this.depth--;
      const top = this.undoStack[this.undoStack.length - 1];
      const now = Date.now();
      if (this.coalesceKey && top && top.key === this.coalesceKey && now - (top.at ?? 0) < 2500) {
        // continuous edit (e.g. scrubbing a value): keep the snapshot from before the gesture
        top.at = now;
      } else {
        this.undoStack.push({ label, snapshot, key: this.coalesceKey ?? undefined, at: now });
      }
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
      this.project.updatedAt = new Date().toISOString();
      this.dirty = true;
      this.bump(label);
      return result;
    } catch (err) {
      this.depth--;
      this.project = JSON.parse(snapshot);
      throw err;
    }
  }

  undo(): string | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ label: e.label, snapshot: JSON.stringify(this.project) });
    this.project = JSON.parse(e.snapshot);
    this.dirty = true;
    this.bump(`undo ${e.label}`);
    return e.label;
  }

  redo(): string | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ label: e.label, snapshot: JSON.stringify(this.project) });
    this.project = JSON.parse(e.snapshot);
    this.dirty = true;
    this.bump(`redo ${e.label}`);
    return e.label;
  }

  history() {
    return { undo: this.undoStack.map((e) => e.label), redo: this.redoStack.map((e) => e.label) };
  }

  /** True when an undo/redo snapshot still mentions the id (its data must survive clean-ups). */
  referencedInHistory(id: string): boolean {
    const needle = `"${id}"`;
    return this.undoStack.some((e) => e.snapshot.includes(needle)) || this.redoStack.some((e) => e.snapshot.includes(needle));
  }

  /** Dispatch by name, used by HTTP and MCP. */
  execute(method: string, args: unknown): unknown {
    if (!(COMMANDS as readonly string[]).includes(method)) {
      throw new ValidationError(`Unknown command "${method}". Available: ${COMMANDS.join(', ')}`);
    }
    const fn = (this as unknown as Record<string, (a: unknown) => unknown>)[method];
    return fn.call(this, args ?? {});
  }

  /** Runs several commands as one undoable, all-or-nothing transaction. */
  batch(ops: { method: string; args?: unknown }[], label = 'batch'): unknown[] {
    return this.transact(label, () =>
      ops.map((op, i) => {
        try {
          return this.execute(op.method, op.args ?? {});
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const err = e instanceof ValidationError || e instanceof NotFoundError ? e : new Error(msg);
          err.message = `operation ${i} (${op.method}) failed: ${msg}`;
          throw err;
        }
      }),
    );
  }

  // ─────────────────────────── lookups ───────────────────────────

  private newOrGivenId(prefix: string, id: string | undefined, exists: (id: string) => boolean): string {
    if (id === undefined) return newId(prefix);
    if (!isValidId(id)) throw new ValidationError(`Invalid id "${id}": use 1-64 letters, digits, "_" or "-"`);
    if (exists(id)) throw new ValidationError(`Id "${id}" already exists`);
    return id;
  }

  private anyIdExists = (id: string): boolean => {
    const p = this.project;
    if (p.scenes.some((s) => s.id === id || s.objects.some((o) => o.id === id || o.components.some((c) => c.id === id)))) return true;
    if (p.materials.some((m) => m.id === id) || p.assets.some((a) => a.id === id) || p.animations.some((c) => c.id === id || c.tracks.some((t) => t.id === id))) return true;
    if (p.prefabs.some((f) => f.id === id || f.objects.some((o) => o.id === id))) return true;
    for (const pg of p.site.pages) {
      if (pg.id === id || pg.overlay.some((e) => e.id === id)) return true;
      for (const s of pg.sections) if (s.id === id || s.blocks.some((b) => b.id === id)) return true;
    }
    return p.site.uiComponents.some((c) => c.id === id || c.elements.some((e) => e.id === id));
  };

  scene(sceneId?: string | null): Scene {
    const id = sceneId ?? this.project.settings.defaultSceneId ?? this.project.scenes[0]?.id;
    if (!id) throw new ValidationError('Project has no scenes; create one with createScene');
    return req(this.project.scenes.find((s) => s.id === id), 'Scene', id);
  }

  findObject(objectId: string): { scene: Scene; object: SceneObject } {
    for (const scene of this.project.scenes) {
      const object = scene.objects.find((o) => o.id === objectId);
      if (object) return { scene, object };
    }
    throw new NotFoundError('Object', objectId);
  }

  material(id: string) {
    return req(this.project.materials.find((m) => m.id === id), 'Material', id);
  }

  asset(id: string) {
    return req(this.project.assets.find((a) => a.id === id), 'Asset', id);
  }

  clip(id: string) {
    return req(this.project.animations.find((c) => c.id === id), 'Animation clip', id);
  }

  page(id: string) {
    return req(this.project.site.pages.find((p) => p.id === id || p.slug === id), 'Page', id);
  }

  findSection(sectionId: string): { page: Page; section: Section } {
    for (const page of this.project.site.pages) {
      const section = page.sections.find((s) => s.id === sectionId);
      if (section) return { page, section };
    }
    throw new NotFoundError('Section', sectionId);
  }

  findBlock(blockId: string): { page: Page; section: Section; block: Block; index: number } {
    for (const page of this.project.site.pages)
      for (const section of page.sections) {
        const index = section.blocks.findIndex((b) => b.id === blockId);
        if (index >= 0) return { page, section, block: section.blocks[index], index };
      }
    throw new NotFoundError('Block', blockId);
  }

  findUIElement(elementId: string): { list: UIElement[]; element: UIElement; owner: Page | UIComponentDef } {
    for (const page of this.project.site.pages) {
      const element = page.overlay.find((e) => e.id === elementId);
      if (element) return { list: page.overlay, element, owner: page };
    }
    for (const c of this.project.site.uiComponents) {
      const element = c.elements.find((e) => e.id === elementId);
      if (element) return { list: c.elements, element, owner: c };
    }
    throw new NotFoundError('UI element', elementId);
  }

  uiComponent(id: string) {
    return req(this.project.site.uiComponents.find((c) => c.id === id), 'UI component', id);
  }

  descendants(scene: Scene, id: string): string[] {
    const out: string[] = [];
    const walk = (pid: string) => {
      for (const o of scene.objects) if (o.parentId === pid) {
        out.push(o.id);
        walk(o.id);
      }
    };
    walk(id);
    return out;
  }

  // ─────────────────────────── project ───────────────────────────

  updateProject(a: { name?: string }) {
    return this.transact('update project', () => {
      if (a.name !== undefined) {
        if (!a.name.trim()) throw new ValidationError('name must not be empty');
        this.project.name = a.name;
      }
      return { name: this.project.name };
    });
  }

  // ─────────────────────────── scenes ───────────────────────────

  createScene(a: { name: string; id?: string; template?: 'empty' | 'basic' }) {
    return this.transact('create scene', () => {
      const id = this.newOrGivenId('scn', a.id, this.anyIdExists);
      const scene = emptyScene(a.name || 'Scene', id);
      this.project.scenes.push(scene);
      if (!this.project.settings.defaultSceneId) this.project.settings.defaultSceneId = scene.id;
      if ((a.template ?? 'basic') === 'basic') {
        const ground = this.createMaterial({ name: `${scene.name} Ground`, props: { color: '#2a2c31', roughness: 0.9 } });
        const accent = this.createMaterial({ name: `${scene.name} Accent`, props: { color: '#d9d4c7', roughness: 0.35, metalness: 0.1 } });
        this.createCamera({ sceneId: scene.id, name: 'Main Camera', position: [0, 1.6, 6], lookAt: [0, 0.6, 0], setActive: true });
        this.createLight({ sceneId: scene.id, name: 'Sun', kind: 'directional', position: [4, 8, 3], intensity: 2.5, castShadow: true });
        this.createLight({ sceneId: scene.id, name: 'Sky Light', kind: 'hemisphere', position: [0, 5, 0], intensity: 0.6, color: '#c9d6ff', groundColor: '#1a1410' });
        this.createObject({ sceneId: scene.id, name: 'Ground', transform: { rotation: [-90, 0, 0] }, components: [{ type: 'mesh', props: { geometry: 'plane', size: [40, 40, 1], materialId: ground.id, castShadow: false } }] });
        this.createObject({ sceneId: scene.id, name: 'Cube', transform: { position: [0, 0.5, 0] }, components: [{ type: 'mesh', props: { geometry: 'box', materialId: accent.id } }] });
      }
      return clone(this.scene(scene.id));
    });
  }

  updateScene(a: { sceneId: string; name?: string; activeCameraId?: string | null }) {
    return this.transact('update scene', () => {
      const s = this.scene(a.sceneId);
      if (a.name !== undefined) s.name = a.name;
      if (a.activeCameraId !== undefined) this.setActiveCamera({ sceneId: s.id, cameraId: a.activeCameraId });
      return { id: s.id, name: s.name, activeCameraId: s.activeCameraId };
    });
  }

  duplicateScene(a: { sceneId: string; name?: string }) {
    return this.transact('duplicate scene', () => {
      const src = this.scene(a.sceneId);
      const map = new Map<string, string>();
      for (const o of src.objects) map.set(o.id, newId('obj'));
      const copy: Scene = clone(src);
      copy.id = newId('scn');
      copy.name = a.name ?? `${src.name} Copy`;
      for (const o of copy.objects) {
        o.id = map.get(o.id)!;
        if (o.parentId) o.parentId = map.get(o.parentId) ?? null;
        for (const c of o.components) {
          c.id = newId('cmp');
          if (c.type === 'camera' && typeof c.props.lookAtObjectId === 'string') c.props.lookAtObjectId = map.get(c.props.lookAtObjectId) ?? null;
        }
      }
      copy.activeCameraId = src.activeCameraId ? map.get(src.activeCameraId) ?? null : null;
      this.project.scenes.push(copy);
      // duplicate clips that target the scene
      for (const clip of this.project.animations.filter((c) => c.sceneId === src.id)) {
        const cc = clone(clip);
        cc.id = newId('clip');
        cc.sceneId = copy.id;
        cc.name = `${clip.name} (${copy.name})`;
        for (const t of cc.tracks) {
          t.id = newId('trk');
          if (map.has(t.objectId)) t.objectId = map.get(t.objectId)!;
        }
        this.project.animations.push(cc);
      }
      return { id: copy.id, name: copy.name, objectIdMap: Object.fromEntries(map) };
    });
  }

  deleteScene(a: { sceneId: string }) {
    return this.transact('delete scene', () => {
      const s = this.scene(a.sceneId);
      const pages = this.project.site.pages.filter((p) => p.sceneId === s.id);
      if (pages.length) throw new ValidationError(`Scene is used by page(s) ${pages.map((p) => p.slug).join(', ')}; reassign them first`);
      this.project.scenes = this.project.scenes.filter((x) => x.id !== s.id);
      this.project.animations = this.project.animations.filter((c) => c.sceneId !== s.id);
      if (this.project.settings.defaultSceneId === s.id) this.project.settings.defaultSceneId = this.project.scenes[0]?.id ?? null;
      return { deleted: s.id };
    });
  }

  setDefaultScene(a: { sceneId: string }) {
    return this.transact('set default scene', () => {
      this.project.settings.defaultSceneId = this.scene(a.sceneId).id;
      return { defaultSceneId: a.sceneId };
    });
  }

  updateEnvironment(a: { sceneId?: string; patch: Record<string, unknown> }) {
    return this.transact('update environment', () => {
      const s = this.scene(a.sceneId);
      Object.assign(s.environment, validatePatch(ENVIRONMENT_FIELDS, a.patch ?? {}, 'environment'));
      this.checkRefs(ENVIRONMENT_FIELDS, s.environment, 'environment');
      return clone(s.environment);
    });
  }

  // ─────────────────────────── objects ───────────────────────────

  private checkRefs(fields: readonly Field[], props: Record<string, unknown>, where: string, scene?: Scene) {
    for (const f of fields) {
      if (f.kind !== 'ref') continue;
      const v = props[f.key];
      if (v === null || v === undefined || v === '') continue;
      const id = v as string;
      let ok = true;
      switch (f.refType) {
        case 'material': ok = this.project.materials.some((m) => m.id === id); break;
        case 'asset': {
          const asset = this.project.assets.find((x) => x.id === id);
          ok = !!asset;
          if (asset && f.assetKind && asset.kind !== f.assetKind && !(f.assetKind === 'texture' && asset.kind === 'video')) {
            throw new ValidationError(`${where}.${f.key}: asset "${id}" is a ${asset.kind}, expected ${f.assetKind}`);
          }
          break;
        }
        case 'object': ok = scene ? scene.objects.some((o) => o.id === id) : true; break;
        case 'uicomponent': ok = this.project.site.uiComponents.some((c) => c.id === id); break;
        case 'prefab': ok = this.project.prefabs.some((p) => p.id === id); break;
        default: break;
      }
      if (!ok) throw new ValidationError(`${where}.${f.key}: ${f.refType} "${id}" does not exist`);
    }
  }

  private makeComponent(scene: Scene, type: string, props: Record<string, unknown> | undefined, enabled = true): Component {
    const def = COMPONENTS[type];
    if (!def) throw new ValidationError(`Unknown component type "${type}". Available: ${Object.keys(COMPONENTS).join(', ')}`);
    const p = { ...defaultsFor(def.fields), ...validatePatch(def.fields, props ?? {}, type) };
    this.checkRefs(def.fields, p, type, scene);
    return { id: newId('cmp'), type, enabled, props: p };
  }

  private applyTransform(o: SceneObject, t: Partial<Transform> | undefined, where: string) {
    if (!t) return;
    if (t.position !== undefined) o.transform.position = checkVec(t.position, 3, `${where}.position`) as Vec3;
    if (t.rotation !== undefined) o.transform.rotation = checkVec(t.rotation, 3, `${where}.rotation`) as Vec3;
    if (t.scale !== undefined) o.transform.scale = checkVec(t.scale, 3, `${where}.scale`) as Vec3;
  }

  createObject(a: {
    sceneId?: string; name?: string; id?: string; parentId?: string | null; index?: number;
    transform?: Partial<Transform>; visible?: boolean; enabled?: boolean; tags?: string[];
    components?: { type: string; props?: Record<string, unknown>; enabled?: boolean }[];
  }): SceneObject {
    return this.transact('create object', () => {
      const scene = this.scene(a.sceneId);
      if (a.parentId && !scene.objects.some((o) => o.id === a.parentId)) throw new NotFoundError('Parent object', a.parentId);
      const o: SceneObject = {
        id: this.newOrGivenId('obj', a.id, this.anyIdExists),
        name: a.name ?? 'Object',
        parentId: a.parentId ?? null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        visible: a.visible ?? true,
        enabled: a.enabled ?? true,
        tags: a.tags ?? [],
        components: [],
        prefabId: null,
      };
      this.applyTransform(o, a.transform, 'transform');
      const seen = new Set<string>();
      // object refs may point at the object itself or siblings created earlier
      scene.objects.push(o);
      for (const c of a.components ?? []) {
        if (seen.has(c.type)) throw new ValidationError(`Duplicate component type "${c.type}" on one object`);
        seen.add(c.type);
        o.components.push(this.makeComponent(scene, c.type, c.props, c.enabled ?? true));
      }
      if (a.index !== undefined) {
        scene.objects.pop();
        scene.objects.splice(Math.max(0, Math.min(a.index, scene.objects.length)), 0, o);
      }
      if (o.components.some((c) => c.type === 'camera') && !scene.activeCameraId) scene.activeCameraId = o.id;
      return clone(o);
    });
  }

  updateObject(a: {
    objectId: string; name?: string; transform?: Partial<Transform>; visible?: boolean; enabled?: boolean; tags?: string[];
    components?: Record<string, Record<string, unknown>>;
  }): SceneObject {
    return this.transact('update object', () => {
      const { scene, object: o } = this.findObject(a.objectId);
      if (a.name !== undefined) o.name = String(a.name);
      this.applyTransform(o, a.transform, 'transform');
      if (a.visible !== undefined) o.visible = !!a.visible;
      if (a.enabled !== undefined) o.enabled = !!a.enabled;
      if (a.tags !== undefined) o.tags = a.tags.map(String);
      for (const [key, props] of Object.entries(a.components ?? {})) {
        this.patchComponent(scene, o, key, props);
      }
      return clone(o);
    });
  }

  private resolveComponent(o: SceneObject, key: string): Component {
    const c = o.components.find((x) => x.id === key) ?? o.components.find((x) => x.type === key);
    if (!c) throw new ValidationError(`Object "${o.name}" (${o.id}) has no component "${key}". It has: ${o.components.map((x) => x.type).join(', ') || 'none'}`);
    return c;
  }

  private patchComponent(scene: Scene, o: SceneObject, key: string, props: Record<string, unknown>, enabled?: boolean) {
    const c = this.resolveComponent(o, key);
    const def = COMPONENTS[c.type];
    if (def) {
      Object.assign(c.props, validatePatch(def.fields, props ?? {}, c.type));
      this.checkRefs(def.fields, c.props, c.type, scene);
    } else Object.assign(c.props, props);
    if (enabled !== undefined) c.enabled = enabled;
    return c;
  }

  deleteObject(a: { objectId: string }) {
    return this.transact('delete object', () => {
      const { scene, object } = this.findObject(a.objectId);
      const ids = new Set([object.id, ...this.descendants(scene, object.id)]);
      scene.objects = scene.objects.filter((o) => !ids.has(o.id));
      if (scene.activeCameraId && ids.has(scene.activeCameraId)) {
        scene.activeCameraId = scene.objects.find((o) => o.components.some((c) => c.type === 'camera'))?.id ?? null;
      }
      for (const o of scene.objects)
        for (const c of o.components) if (c.type === 'camera' && ids.has(c.props.lookAtObjectId as string)) c.props.lookAtObjectId = null;
      for (const clip of this.project.animations) clip.tracks = clip.tracks.filter((t) => !ids.has(t.objectId));
      return { deleted: [...ids] };
    });
  }

  duplicateObject(a: { objectId: string; name?: string; offset?: Vec3 }) {
    return this.transact('duplicate object', () => {
      const { scene, object } = this.findObject(a.objectId);
      const ids = [object.id, ...this.descendants(scene, object.id)];
      const map = new Map(ids.map((id) => [id, newId('obj')]));
      const copies = ids.map((id) => {
        const c = clone(scene.objects.find((o) => o.id === id)!);
        c.id = map.get(id)!;
        if (c.parentId && map.has(c.parentId)) c.parentId = map.get(c.parentId)!;
        for (const comp of c.components) comp.id = newId('cmp');
        return c;
      });
      copies[0].name = a.name ?? `${object.name} Copy`;
      if (a.offset) {
        const off = checkVec(a.offset, 3, 'offset');
        copies[0].transform.position = copies[0].transform.position.map((v, i) => v + off[i]) as Vec3;
      }
      const at = scene.objects.indexOf(object) + 1;
      scene.objects.splice(at, 0, ...copies);
      return { id: copies[0].id, objectIdMap: Object.fromEntries(map) };
    });
  }

  reparentObject(a: { objectId: string; parentId: string | null; index?: number; keepWorldTransform?: boolean }) {
    return this.transact('reparent object', () => {
      const { scene, object } = this.findObject(a.objectId);
      const newParent = a.parentId ? scene.objects.find((o) => o.id === a.parentId) : null;
      if (a.parentId && !newParent) throw new NotFoundError('Parent object', a.parentId);
      if (a.parentId && (a.parentId === object.id || this.descendants(scene, object.id).includes(a.parentId))) {
        throw new ValidationError('Cannot parent an object to itself or one of its descendants');
      }
      if (a.keepWorldTransform ?? true) {
        const world = worldMatrix(scene, object);
        const parentWorld = newParent ? worldMatrix(scene, newParent) : new Matrix4();
        object.transform = matrixToTransform(parentWorld.invert().multiply(world));
      }
      object.parentId = a.parentId ?? null;
      if (a.index !== undefined) {
        // index among siblings of the new parent
        scene.objects.splice(scene.objects.indexOf(object), 1);
        const siblings = scene.objects.filter((o) => o.parentId === object.parentId);
        const anchor = siblings[a.index];
        const at = anchor ? scene.objects.indexOf(anchor) : siblings.length ? scene.objects.indexOf(siblings[siblings.length - 1]) + 1 : scene.objects.length;
        scene.objects.splice(at, 0, object);
      }
      return clone(object);
    });
  }

  addComponent(a: { objectId: string; type: string; props?: Record<string, unknown> }) {
    return this.transact('add component', () => {
      const { scene, object } = this.findObject(a.objectId);
      if (object.components.some((c) => c.type === a.type)) throw new ValidationError(`Object already has a "${a.type}" component; use updateComponent`);
      const c = this.makeComponent(scene, a.type, a.props);
      object.components.push(c);
      if (c.type === 'camera' && !scene.activeCameraId) scene.activeCameraId = object.id;
      return clone(c);
    });
  }

  updateComponent(a: { objectId: string; component: string; props?: Record<string, unknown>; enabled?: boolean }) {
    return this.transact('update component', () => {
      const { scene, object } = this.findObject(a.objectId);
      return clone(this.patchComponent(scene, object, a.component, a.props ?? {}, a.enabled));
    });
  }

  removeComponent(a: { objectId: string; component: string }) {
    return this.transact('remove component', () => {
      const { scene, object } = this.findObject(a.objectId);
      const c = this.resolveComponent(object, a.component);
      object.components = object.components.filter((x) => x !== c);
      if (c.type === 'camera' && scene.activeCameraId === object.id) {
        scene.activeCameraId = scene.objects.find((o) => o.components.some((x) => x.type === 'camera'))?.id ?? null;
      }
      return { removed: c.id };
    });
  }

  // ─────────────────────────── cameras & lights ───────────────────────────

  // ─────────────────────────── prefabs ───────────────────────────

  prefab(id: string): Prefab {
    return req(this.project.prefabs.find((p) => p.id === id), 'Prefab', id);
  }

  /** True when prefab `p` (transitively) contains an instance of prefab `id`. */
  private prefabContains(p: Prefab, id: string, depth = 0): boolean {
    if (depth > 16) return true;
    return p.objects.some((o) => o.prefabId === id || (o.prefabId ? this.prefabContains(this.prefab(o.prefabId), id, depth + 1) : false));
  }

  /** Copies an object subtree into prefab-local objects (fresh ids, root at the origin). */
  private captureSubtree(scene: Scene, root: SceneObject): SceneObject[] {
    const ids = [root.id, ...this.descendants(scene, root.id)];
    const map = new Map(ids.map((id) => [id, newId('pfo')]));
    return ids.map((id) => {
      const c = clone(scene.objects.find((o) => o.id === id)!);
      c.id = map.get(id)!;
      c.parentId = id === root.id ? null : c.parentId && map.has(c.parentId) ? map.get(c.parentId)! : null;
      for (const comp of c.components) {
        comp.id = newId('cmp');
        // object references inside the subtree follow the copy; references outside it are dropped
        for (const [k, v] of Object.entries(comp.props)) if (typeof v === 'string' && scene.objects.some((o) => o.id === v)) comp.props[k] = map.get(v) ?? null;
      }
      if (id === root.id) c.transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
      return c;
    });
  }

  /** Replaces an object's subtree by a prefab instance. The root keeps its id, name, transform and place. */
  private makeInstance(scene: Scene, root: SceneObject, prefabId: string) {
    const kids = new Set(this.descendants(scene, root.id));
    scene.objects = scene.objects.filter((o) => !kids.has(o.id));
    for (const clip of this.project.animations) clip.tracks = clip.tracks.filter((t) => !kids.has(t.objectId));
    root.components = [];
    root.prefabId = prefabId;
  }

  createPrefab(a: { objectId: string; name?: string; id?: string; replace?: boolean }) {
    return this.transact('create prefab', () => {
      const { scene, object } = this.findObject(a.objectId);
      const prefab: Prefab = { id: this.newOrGivenId('pfb', a.id, this.anyIdExists), name: a.name ?? object.name, objects: this.captureSubtree(scene, object) };
      this.project.prefabs.push(prefab);
      if (a.replace ?? true) this.makeInstance(scene, object, prefab.id);
      return { prefab: clone(prefab), instanceId: a.replace ?? true ? object.id : null };
    });
  }

  instantiatePrefab(a: { prefabId: string; sceneId?: string; parentId?: string | null; name?: string; id?: string; transform?: Partial<Transform>; index?: number }) {
    return this.transact('instantiate prefab', () => {
      const prefab = this.prefab(a.prefabId);
      const o = this.createObject({ sceneId: a.sceneId, parentId: a.parentId, name: a.name ?? prefab.name, id: a.id, transform: a.transform, index: a.index });
      const { object } = this.findObject(o.id);
      object.prefabId = prefab.id;
      return clone(object);
    });
  }

  updatePrefab(a: { prefabId: string; name?: string }) {
    return this.transact('update prefab', () => {
      const p = this.prefab(a.prefabId);
      if (a.name !== undefined) p.name = String(a.name);
      return { id: p.id, name: p.name, objects: p.objects.length };
    });
  }

  /** Overwrites a prefab with an object's subtree (e.g. after unpacking and editing); every instance updates. */
  applyPrefab(a: { objectId: string; prefabId: string; replace?: boolean }) {
    return this.transact('apply prefab', () => {
      const { scene, object } = this.findObject(a.objectId);
      const prefab = this.prefab(a.prefabId);
      const objects = this.captureSubtree(scene, object);
      if (objects.some((o) => o.prefabId === prefab.id || (o.prefabId && this.prefabContains(this.prefab(o.prefabId), prefab.id)))) {
        throw new ValidationError('A prefab cannot contain an instance of itself');
      }
      prefab.objects = objects;
      if (a.replace ?? true) this.makeInstance(scene, object, prefab.id);
      return { id: prefab.id, objects: prefab.objects.length };
    });
  }

  /** Turns a prefab instance into ordinary objects that can be edited one by one. */
  unpackPrefab(a: { objectId: string }) {
    return this.transact('unpack prefab', () => {
      const { scene, object } = this.findObject(a.objectId);
      if (!object.prefabId) throw new ValidationError(`"${object.name}" is not a prefab instance`);
      const prefab = this.prefab(object.prefabId);
      const [root, ...rest] = prefab.objects;
      const map = new Map(prefab.objects.map((o) => [o.id, o === root ? object.id : newId('obj')]));
      for (const c of root?.components ?? []) if (!object.components.some((x) => x.type === c.type)) object.components.push({ ...clone(c), id: newId('cmp') });
      const at = scene.objects.indexOf(object) + 1;
      const copies = rest.map((o) => {
        const c = clone(o);
        c.id = map.get(o.id)!;
        c.parentId = o.parentId ? (map.get(o.parentId) ?? object.id) : object.id;
        for (const comp of c.components) {
          comp.id = newId('cmp');
          for (const [k, v] of Object.entries(comp.props)) if (typeof v === 'string' && map.has(v)) comp.props[k] = map.get(v)!;
        }
        return c;
      });
      scene.objects.splice(at, 0, ...copies);
      object.prefabId = null;
      return { id: object.id, created: copies.map((c) => c.id) };
    });
  }

  deletePrefab(a: { prefabId: string; force?: boolean }) {
    return this.transact('delete prefab', () => {
      const p = this.prefab(a.prefabId);
      const users = this.project.scenes.flatMap((s) => s.objects.filter((o) => o.prefabId === p.id).map((o) => ({ s, o })));
      const nested = this.project.prefabs.filter((q) => q !== p && q.objects.some((o) => o.prefabId === p.id));
      if ((users.length || nested.length) && !a.force) {
        throw new ValidationError(`Prefab "${p.name}" has ${users.length} instance(s)${nested.length ? ` and is nested in ${nested.map((q) => q.name).join(', ')}` : ''}. Pass force: true to unpack them first.`);
      }
      for (const { o } of users) this.unpackPrefab({ objectId: o.id });
      for (const q of nested) for (const o of q.objects) if (o.prefabId === p.id) o.prefabId = null;
      this.project.prefabs = this.project.prefabs.filter((q) => q !== p);
      return { deleted: p.id, unpacked: users.map((u) => u.o.id) };
    });
  }

  createCamera(a: {
    sceneId?: string; name?: string; id?: string; parentId?: string | null; position?: Vec3; rotation?: Vec3; lookAt?: Vec3;
    setActive?: boolean; props?: Record<string, unknown>;
  }) {
    return this.transact('create camera', () => {
      const scene = this.scene(a.sceneId);
      const o = this.createObject({
        sceneId: scene.id, name: a.name ?? 'Camera', id: a.id, parentId: a.parentId,
        transform: { position: a.position ?? [0, 1.6, 6], rotation: a.rotation ?? [0, 0, 0] },
        components: [{ type: 'camera', props: a.props }],
      });
      if (a.lookAt) this.lookAt({ objectId: o.id, target: a.lookAt });
      if (a.setActive) scene.activeCameraId = o.id;
      return clone(this.findObject(o.id).object);
    });
  }

  createLight(a: {
    sceneId?: string; name?: string; id?: string; kind: string; position?: Vec3; color?: string; intensity?: number;
    castShadow?: boolean; target?: Vec3; groundColor?: string; props?: Record<string, unknown>;
  }) {
    return this.transact('create light', () => {
      const props: Record<string, unknown> = { kind: a.kind, ...(a.props ?? {}) };
      if (a.color !== undefined) props.color = a.color;
      if (a.intensity !== undefined) props.intensity = a.intensity;
      if (a.castShadow !== undefined) props.castShadow = a.castShadow;
      if (a.target !== undefined) props.target = a.target;
      if (a.groundColor !== undefined) props.groundColor = a.groundColor;
      return this.createObject({ sceneId: a.sceneId, name: a.name ?? `${a.kind} light`, id: a.id, transform: { position: a.position ?? [0, 3, 0] }, components: [{ type: 'light', props }] });
    });
  }

  /** Rotates an object (cameras look down -Z, others face +Z) towards a world point or another object. */
  lookAt(a: { objectId: string; target: Vec3 | string }) {
    return this.transact('look at', () => {
      const { scene, object } = this.findObject(a.objectId);
      let target: Vec3;
      if (typeof a.target === 'string') {
        const t = scene.objects.find((o) => o.id === a.target);
        if (!t) throw new NotFoundError('Target object', a.target);
        target = worldPosition(scene, t);
      } else target = checkVec(a.target, 3, 'target') as Vec3;
      const isCam = object.components.some((c) => c.type === 'camera' || (c.type === 'light' && c.props.kind === 'spot'));
      object.transform.rotation = lookAtRotation(scene, object, target, isCam);
      return { rotation: object.transform.rotation };
    });
  }

  setActiveCamera(a: { sceneId?: string; cameraId: string | null }) {
    return this.transact('set active camera', () => {
      const scene = this.scene(a.sceneId);
      if (a.cameraId !== null) {
        const o = scene.objects.find((x) => x.id === a.cameraId);
        if (!o || !o.components.some((c) => c.type === 'camera')) throw new ValidationError(`"${a.cameraId}" is not a camera in scene ${scene.id}`);
      }
      scene.activeCameraId = a.cameraId;
      return { activeCameraId: scene.activeCameraId };
    });
  }

  // ─────────────────────────── materials ───────────────────────────

  createMaterial(a: { name?: string; id?: string; props?: Record<string, unknown> }) {
    return this.transact('create material', () => {
      const m = {
        id: this.newOrGivenId('mat', a.id, this.anyIdExists),
        name: a.name ?? 'Material',
        props: { ...defaultsFor(MATERIAL_FIELDS), ...validatePatch(MATERIAL_FIELDS, a.props ?? {}, 'material') },
      };
      this.checkRefs(MATERIAL_FIELDS, m.props, 'material');
      this.project.materials.push(m);
      return clone(m);
    });
  }

  updateMaterial(a: { materialId: string; name?: string; props?: Record<string, unknown> }) {
    return this.transact('update material', () => {
      const m = this.material(a.materialId);
      if (a.name !== undefined) m.name = a.name;
      Object.assign(m.props, validatePatch(MATERIAL_FIELDS, a.props ?? {}, 'material'));
      this.checkRefs(MATERIAL_FIELDS, m.props, 'material');
      return clone(m);
    });
  }

  duplicateMaterial(a: { materialId: string; name?: string }) {
    return this.transact('duplicate material', () => {
      const m = this.material(a.materialId);
      return this.createMaterial({ name: a.name ?? `${m.name} Copy`, props: clone(m.props) });
    });
  }

  deleteMaterial(a: { materialId: string; force?: boolean }) {
    return this.transact('delete material', () => {
      const m = this.material(a.materialId);
      const refs = this.references(m.id);
      if (refs.length && !a.force) throw new ValidationError(`Material is used by ${refs.join('; ')}. Pass force: true to clear those references.`);
      this.clearReferences(m.id);
      this.project.materials = this.project.materials.filter((x) => x.id !== m.id);
      return { deleted: m.id, clearedReferences: refs };
    });
  }

  // ─────────────────────────── assets ───────────────────────────

  /** Called by the host after the file was copied into the project. */
  registerAsset(asset: Omit<Asset, 'id'> & { id?: string }): Asset {
    return this.transact('import asset', () => {
      const a: Asset = { ...asset, id: this.newOrGivenId('ast', asset.id, this.anyIdExists) } as Asset;
      this.project.assets.push(a);
      return clone(a);
    });
  }

  updateAsset(a: { assetId: string; name?: string; folder?: string; meta?: Record<string, unknown> }) {
    return this.transact('update asset', () => {
      const x = this.asset(a.assetId);
      if (a.name !== undefined) x.name = a.name;
      if (a.folder !== undefined) x.folder = a.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (a.meta !== undefined) Object.assign(x.meta, a.meta);
      return clone(x);
    });
  }

  removeAsset(a: { assetId: string; force?: boolean }) {
    return this.transact('remove asset', () => {
      const x = this.asset(a.assetId);
      const refs = this.references(x.id);
      if (refs.length && !a.force) throw new ValidationError(`Asset is used by ${refs.join('; ')}. Pass force: true to clear those references.`);
      this.clearReferences(x.id);
      this.project.assets = this.project.assets.filter((y) => y.id !== x.id);
      return { removed: clone(x), clearedReferences: refs };
    });
  }

  /** Human readable list of places referencing an id (materials, assets, components, pages...). */
  references(id: string): string[] {
    const out: string[] = [];
    const scan = (props: Record<string, unknown>, where: string) => {
      for (const [k, v] of Object.entries(props)) {
        if (v === id) out.push(`${where}.${k}`);
        else if (v && typeof v === 'object') {
          const s = JSON.stringify(v);
          if (s.includes(`"${id}"`)) out.push(`${where}.${k}`);
        }
      }
    };
    const p = this.project;
    for (const s of p.scenes) {
      scan(s.environment, `scene ${s.name}.environment`);
      for (const o of s.objects) {
        if (o.prefabId === id) out.push(`object ${o.name}.prefabId`);
        for (const c of o.components) scan(c.props, `object ${o.name}.${c.type}`);
      }
    }
    for (const f of p.prefabs) for (const o of f.objects) {
      if (o.prefabId === id) out.push(`prefab ${f.name}/${o.name}.prefabId`);
      for (const c of o.components) scan(c.props, `prefab ${f.name}/${o.name}.${c.type}`);
    }
    for (const m of p.materials) scan(m.props, `material ${m.name}`);
    scan(p.site.theme, 'site.theme');
    for (const pg of p.site.pages) {
      if (pg.sceneId === id) out.push(`page ${pg.slug}.sceneId`);
      if (pg.clipId === id) out.push(`page ${pg.slug}.clipId`);
      if (pg.introClipId === id) out.push(`page ${pg.slug}.introClipId`);
      scan(pg.theme, `page ${pg.slug}.theme`);
      for (const s of pg.sections) for (const b of s.blocks) scan(b.props, `page ${pg.slug}/${s.slug}.${b.type}`);
      for (const e of pg.overlay) scan(e.props, `page ${pg.slug}.overlay.${e.name}`);
    }
    for (const c of p.site.uiComponents) for (const e of c.elements) scan(e.props, `ui component ${c.name}.${e.name}`);
    return out;
  }

  private clearReferences(id: string) {
    const clear = (props: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(props)) if (v === id) props[k] = null;
    };
    const p = this.project;
    for (const s of p.scenes) {
      clear(s.environment);
      for (const o of s.objects) for (const c of o.components) clear(c.props);
    }
    for (const f of p.prefabs) for (const o of f.objects) for (const c of o.components) clear(c.props);
    for (const m of p.materials) clear(m.props);
    clear(p.site.theme);
    for (const pg of p.site.pages) {
      for (const s of pg.sections) for (const b of s.blocks) clear(b.props);
      for (const e of pg.overlay) clear(e.props);
    }
    for (const c of p.site.uiComponents) for (const e of c.elements) clear(e.props);
  }

  // ─────────────────────────── animation ───────────────────────────

  createClip(a: { sceneId?: string; name?: string; id?: string; duration?: number; loop?: boolean }) {
    return this.transact('create clip', () => {
      const scene = this.scene(a.sceneId);
      const duration = a.duration ?? 10;
      if (!(duration > 0)) throw new ValidationError('duration must be > 0 seconds');
      const clip: AnimationClip = { id: this.newOrGivenId('clip', a.id, this.anyIdExists), name: a.name ?? 'Clip', sceneId: scene.id, duration, loop: !!a.loop, tracks: [] };
      this.project.animations.push(clip);
      return clone(clip);
    });
  }

  updateClip(a: { clipId: string; name?: string; duration?: number; loop?: boolean }) {
    return this.transact('update clip', () => {
      const c = this.clip(a.clipId);
      if (a.name !== undefined) c.name = a.name;
      if (a.duration !== undefined) {
        if (!(a.duration > 0)) throw new ValidationError('duration must be > 0');
        c.duration = a.duration;
      }
      if (a.loop !== undefined) c.loop = !!a.loop;
      return clone(c);
    });
  }

  deleteClip(a: { clipId: string }) {
    return this.transact('delete clip', () => {
      const c = this.clip(a.clipId);
      this.project.animations = this.project.animations.filter((x) => x.id !== c.id);
      for (const pg of this.project.site.pages) {
        if (pg.clipId === c.id) pg.clipId = null;
        if (pg.introClipId === c.id) pg.introClipId = null;
      }
      return { deleted: c.id };
    });
  }

  /** Returns the field descriptor that defines the value type of an animatable property path. */
  propertyField(scene: Scene, objectId: string, property: string): Field {
    if (objectId === '$env') {
      const f = ENVIRONMENT_FIELDS.find((x) => x.key === property);
      if (!f || !ANIMATABLE_KINDS.has(f.kind)) throw new ValidationError(`"${property}" is not an animatable environment field`);
      return f;
    }
    if (objectId === '$scene') {
      if (property !== 'activeCameraId') throw new ValidationError('Only "activeCameraId" is animatable on $scene');
      return { key: 'activeCameraId', kind: 'string', default: '' };
    }
    const o = scene.objects.find((x) => x.id === objectId);
    if (!o) throw new NotFoundError(`Object in scene ${scene.id}`, objectId);
    if (property === 'position' || property === 'rotation' || property === 'scale') return { key: property, kind: 'vec3', default: [0, 0, 0] };
    if (property === 'visible') return { key: 'visible', kind: 'boolean', default: true };
    const [head, field] = property.split('.');
    if (!field) throw new ValidationError(`Property "${property}" must be position|rotation|scale|visible|<component>.<field>|material.<field>`);
    if (head === 'material') {
      if (!o.components.some((c) => c.type === 'mesh' || c.type === 'model')) throw new ValidationError(`Object ${o.name} has no mesh/model to animate a material on`);
      const f = MATERIAL_FIELDS.find((x) => x.key === field);
      if (!f || !ANIMATABLE_KINDS.has(f.kind)) throw new ValidationError(`material.${field} is not animatable`);
      return f;
    }
    const def = COMPONENTS[head];
    if (!def) throw new ValidationError(`Unknown component "${head}" in property "${property}"`);
    if (!o.components.some((c) => c.type === head)) throw new ValidationError(`Object ${o.name} has no "${head}" component`);
    const f = def.fields.find((x) => x.key === field);
    if (!f || !ANIMATABLE_KINDS.has(f.kind)) throw new ValidationError(`${head}.${field} is not animatable`);
    return f;
  }

  private checkKey(scene: Scene, objectId: string, property: string, k: Partial<Keyframe>, i: number): Keyframe {
    if (typeof k.time !== 'number' || !(k.time >= 0)) throw new ValidationError(`keyframes[${i}].time must be a number >= 0`);
    const easing = (k.easing ?? 'easeInOut') as Easing;
    if (!EASINGS.includes(easing)) throw new ValidationError(`keyframes[${i}].easing must be one of ${EASINGS.join(', ')}`);
    const f = this.propertyField(scene, objectId, property);
    const value = (objectId === '$scene' ? String(k.value) : coerceField(f, k.value, `keyframes[${i}]`)) as KeyValue;
    return { time: k.time, value, easing };
  }

  setTrack(a: { clipId: string; objectId: string; property: string; keyframes: Partial<Keyframe>[] }) {
    return this.transact('set track', () => {
      const clip = this.clip(a.clipId);
      const scene = this.scene(clip.sceneId);
      const keys = (a.keyframes ?? []).map((k, i) => this.checkKey(scene, a.objectId, a.property, k, i)).sort((x, y) => x.time - y.time);
      let t = clip.tracks.find((x) => x.objectId === a.objectId && x.property === a.property);
      if (!t) {
        if (!keys.length) this.propertyField(scene, a.objectId, a.property);
        t = { id: newId('trk'), objectId: a.objectId, property: a.property, keyframes: [] };
        clip.tracks.push(t);
      }
      t.keyframes = keys;
      const maxT = keys.length ? keys[keys.length - 1].time : 0;
      if (maxT > clip.duration) clip.duration = maxT;
      return clone(t);
    });
  }

  addKeyframe(a: { clipId: string; objectId: string; property: string; time: number; value: KeyValue; easing?: Easing }) {
    return this.transact('add keyframe', () => {
      const clip = this.clip(a.clipId);
      const existing = clip.tracks.find((x) => x.objectId === a.objectId && x.property === a.property);
      const keys = existing ? existing.keyframes.filter((k) => Math.abs(k.time - a.time) > 1e-6) : [];
      keys.push({ time: a.time, value: a.value, easing: a.easing ?? 'easeInOut' });
      return this.setTrack({ clipId: clip.id, objectId: a.objectId, property: a.property, keyframes: keys });
    });
  }

  removeKeyframe(a: { clipId: string; trackId: string; index: number }) {
    return this.transact('remove keyframe', () => {
      const clip = this.clip(a.clipId);
      const t = req(clip.tracks.find((x) => x.id === a.trackId), 'Track', a.trackId);
      if (!(a.index >= 0 && a.index < t.keyframes.length)) throw new ValidationError(`index ${a.index} out of range (0..${t.keyframes.length - 1})`);
      t.keyframes.splice(a.index, 1);
      return clone(t);
    });
  }

  removeTrack(a: { clipId: string; trackId: string }) {
    return this.transact('remove track', () => {
      const clip = this.clip(a.clipId);
      req(clip.tracks.find((x) => x.id === a.trackId), 'Track', a.trackId);
      clip.tracks = clip.tracks.filter((x) => x.id !== a.trackId);
      return { removed: a.trackId };
    });
  }

  // ─────────────────────────── website ───────────────────────────

  updateSite(a: { title?: string; description?: string; lang?: string; author?: string; homePageId?: string | null; theme?: Record<string, unknown>; nav?: NavItem[] }) {
    return this.transact('update site', () => {
      const s = this.project.site;
      if (a.title !== undefined) s.title = a.title;
      if (a.description !== undefined) s.description = a.description;
      if (a.lang !== undefined) s.lang = a.lang;
      if (a.author !== undefined) s.author = a.author;
      if (a.homePageId !== undefined) s.homePageId = a.homePageId === null ? null : this.page(a.homePageId).id;
      if (a.theme) {
        Object.assign(s.theme, validatePatch(THEME_FIELDS, a.theme, 'theme'));
        this.checkRefs(THEME_FIELDS, s.theme, 'theme');
      }
      if (a.nav) {
        if (!Array.isArray(a.nav)) throw new ValidationError('nav must be an array of { label, action }');
        s.nav = a.nav.map((n, i) => ({ label: String(n.label ?? ''), action: checkAction(n.action, `nav[${i}].action`) }));
      }
      const { pages, uiComponents, ...rest } = s;
      return { ...clone(rest), pageCount: pages.length, uiComponentCount: uiComponents.length };
    });
  }

  private pageFields(p: Page, a: Partial<Page>) {
    if (a.slug !== undefined) {
      const slug = slugify(a.slug);
      if (this.project.site.pages.some((x) => x !== p && x.slug === slug)) throw new ValidationError(`Page slug "${slug}" already exists`);
      p.slug = slug;
    }
    if (a.title !== undefined) p.title = a.title;
    if (a.description !== undefined) p.description = a.description;
    if (a.summary !== undefined) p.summary = a.summary;
    if (a.tags !== undefined) p.tags = a.tags.map(String);
    if (a.kind !== undefined) {
      if (!['main', 'project', 'document'].includes(a.kind)) throw new ValidationError('kind must be main | project | document');
      p.kind = a.kind;
    }
    if (a.mode !== undefined) {
      if (!['scroll', 'explore', 'document'].includes(a.mode)) throw new ValidationError('mode must be scroll | explore | document');
      p.mode = a.mode;
    }
    if (a.sceneId !== undefined) p.sceneId = a.sceneId === null ? null : this.scene(a.sceneId).id;
    if (a.clipId !== undefined) p.clipId = a.clipId === null ? null : this.clip(a.clipId).id;
    if (a.introClipId !== undefined) p.introClipId = a.introClipId === null ? null : this.clip(a.introClipId).id;
    if (a.scrollLength !== undefined) {
      if (!(a.scrollLength >= 1 && a.scrollLength <= 100)) throw new ValidationError('scrollLength must be 1..100 viewport heights');
      p.scrollLength = a.scrollLength;
    }
    if (a.theme !== undefined) {
      p.theme = { ...p.theme, ...validatePatch(THEME_FIELDS, a.theme, 'page.theme') };
      this.checkRefs(THEME_FIELDS, p.theme, 'page.theme');
    }
    if (a.gate !== undefined) {
      if (!['none', 'sound'].includes(a.gate)) throw new ValidationError('gate must be none | sound');
      p.gate = a.gate;
    }
    if (a.gateEnter !== undefined) p.gateEnter = String(a.gateEnter);
    if (a.gateMuted !== undefined) p.gateMuted = String(a.gateMuted);
    if (a.scrollSnap !== undefined) p.scrollSnap = !!a.scrollSnap;
  }

  createPage(a: Partial<Page> & { title: string }) {
    return this.transact('create page', () => {
      const p: Page = {
        id: this.newOrGivenId('page', a.id, this.anyIdExists),
        slug: '',
        title: a.title,
        description: '',
        kind: 'main',
        sceneId: null,
        mode: 'scroll',
        clipId: null,
        scrollLength: 6,
        introClipId: null,
        sections: [],
        overlay: [],
        theme: {},
        summary: '',
        tags: [],
        gate: 'none',
        gateEnter: 'Enter with sound',
        gateMuted: 'Continue in silence',
        scrollSnap: false,
      };
      this.project.site.pages.push(p);
      const { id: _id, sections: _s, overlay: _o, ...rest } = a;
      this.pageFields(p, { ...rest, slug: a.slug ?? (this.project.site.pages.length === 1 ? 'index' : a.title) });
      if (!this.project.site.homePageId) this.project.site.homePageId = p.id;
      return clone(p);
    });
  }

  updatePage(a: Partial<Page> & { pageId: string }) {
    return this.transact('update page', () => {
      const p = this.page(a.pageId);
      const { pageId: _p, id: _i, sections: _s, overlay: _o, ...rest } = a;
      this.pageFields(p, rest);
      return clone(p);
    });
  }

  deletePage(a: { pageId: string }) {
    return this.transact('delete page', () => {
      const p = this.page(a.pageId);
      this.project.site.pages = this.project.site.pages.filter((x) => x !== p);
      if (this.project.site.homePageId === p.id) this.project.site.homePageId = this.project.site.pages[0]?.id ?? null;
      this.project.site.nav = this.project.site.nav.filter((n) => !(n.action.type === 'page' && n.action.target === p.id));
      return { deleted: p.id };
    });
  }

  private sectionFields(page: Page, s: Section, a: Partial<Section>) {
    if (a.title !== undefined) s.title = a.title;
    if (a.navLabel !== undefined) s.navLabel = a.navLabel;
    if (a.slug !== undefined) {
      const slug = slugify(a.slug);
      if (page.sections.some((x) => x !== s && x.slug === slug)) throw new ValidationError(`Section slug "${slug}" already exists on page ${page.slug}`);
      s.slug = slug;
    }
    if (a.range !== undefined) s.range = checkRange(a.range, 'range');
    if (a.layout !== undefined) {
      if (!['left', 'right', 'center', 'wide', 'full'].includes(a.layout)) throw new ValidationError('layout must be left | right | center | wide | full');
      s.layout = a.layout;
    }
    if (a.panel !== undefined) {
      if (!['none', 'glass', 'solid'].includes(a.panel)) throw new ValidationError('panel must be none | glass | solid');
      s.panel = a.panel;
    }
    if (a.cameraId !== undefined) {
      if (a.cameraId !== null) {
        const { object } = this.findObject(a.cameraId);
        if (!object.components.some((c) => c.type === 'camera')) throw new ValidationError(`${a.cameraId} is not a camera`);
      }
      s.cameraId = a.cameraId;
    }
    const pick = <K extends 'reveal' | 'backdrop' | 'textTheme' | 'textAnimation'>(k: K, opts: readonly string[]) => {
      if (a[k] === undefined) return;
      if (!opts.includes(a[k] as string)) throw new ValidationError(`${k} must be one of ${opts.join(' | ')}`);
      (s as unknown as Record<string, unknown>)[k] = a[k];
    };
    pick('reveal', ['fade', 'rise', 'blur', 'none']);
    pick('backdrop', ['none', 'solid', 'diagonal', 'circle']);
    pick('textTheme', ['auto', 'light', 'dark']);
    pick('textAnimation', ['none', 'words', 'letters']);
    if (a.backdropColor !== undefined) {
      const c = coerceField({ key: 'backdropColor', kind: 'color', default: '#ffffff' }, a.backdropColor, 'section') as string;
      s.backdropColor = c;
    }
  }

  private makeBlock(type: string, props: Record<string, unknown> | undefined, id?: string): Block {
    const def = BLOCKS[type];
    if (!def) throw new ValidationError(`Unknown block type "${type}". Available: ${Object.keys(BLOCKS).join(', ')}`);
    const p = { ...defaultsFor(def.fields), ...validatePatch(def.fields, props ?? {}, `block ${type}`) };
    this.checkRefs(def.fields, p, `block ${type}`);
    return { id: this.newOrGivenId('blk', id, this.anyIdExists), type, props: p };
  }

  createSection(a: Partial<Section> & { pageId: string; title: string; index?: number; blocks?: { type: string; props?: Record<string, unknown>; id?: string }[] }) {
    return this.transact('create section', () => {
      const page = this.page(a.pageId);
      const s: Section = {
        id: this.newOrGivenId('sec', a.id, this.anyIdExists),
        slug: '',
        title: a.title,
        navLabel: a.navLabel ?? a.title,
        range: [0, 1],
        layout: 'left',
        panel: 'glass',
        blocks: [],
        cameraId: null,
        reveal: 'rise',
        backdrop: 'none',
        backdropColor: '#d6d6d6',
        textTheme: 'auto',
        textAnimation: 'none',
      };
      const at = a.index === undefined ? page.sections.length : Math.max(0, Math.min(a.index, page.sections.length));
      page.sections.splice(at, 0, s);
      const { pageId: _p, id: _i, blocks: _b, index: _x, ...rest } = a;
      this.sectionFields(page, s, { ...rest, slug: a.slug ?? a.title });
      s.blocks = (a.blocks ?? []).map((b) => this.makeBlock(b.type, b.props, b.id));
      return clone(s);
    });
  }

  updateSection(a: Partial<Section> & { sectionId: string }) {
    return this.transact('update section', () => {
      const { page, section } = this.findSection(a.sectionId);
      const { sectionId: _s, id: _i, blocks: _b, ...rest } = a;
      this.sectionFields(page, section, rest);
      return clone(section);
    });
  }

  deleteSection(a: { sectionId: string }) {
    return this.transact('delete section', () => {
      const { page, section } = this.findSection(a.sectionId);
      page.sections = page.sections.filter((s) => s !== section);
      return { deleted: section.id };
    });
  }

  moveSection(a: { sectionId: string; index: number }) {
    return this.transact('move section', () => {
      const { page, section } = this.findSection(a.sectionId);
      page.sections.splice(page.sections.indexOf(section), 1);
      page.sections.splice(Math.max(0, Math.min(a.index, page.sections.length)), 0, section);
      return { order: page.sections.map((s) => s.id) };
    });
  }

  addBlock(a: { sectionId: string; type: string; props?: Record<string, unknown>; index?: number; id?: string }) {
    return this.transact('add block', () => {
      const { section } = this.findSection(a.sectionId);
      const b = this.makeBlock(a.type, a.props, a.id);
      const at = a.index === undefined ? section.blocks.length : Math.max(0, Math.min(a.index, section.blocks.length));
      section.blocks.splice(at, 0, b);
      return clone(b);
    });
  }

  updateBlock(a: { blockId: string; props: Record<string, unknown> }) {
    return this.transact('update block', () => {
      const { block } = this.findBlock(a.blockId);
      const def = BLOCKS[block.type];
      Object.assign(block.props, validatePatch(def.fields, a.props ?? {}, `block ${block.type}`));
      this.checkRefs(def.fields, block.props, `block ${block.type}`);
      return clone(block);
    });
  }

  deleteBlock(a: { blockId: string }) {
    return this.transact('delete block', () => {
      const { section, index } = this.findBlock(a.blockId);
      section.blocks.splice(index, 1);
      return { deleted: a.blockId };
    });
  }

  moveBlock(a: { blockId: string; index: number; sectionId?: string }) {
    return this.transact('move block', () => {
      const found = this.findBlock(a.blockId);
      found.section.blocks.splice(found.index, 1);
      const target = a.sectionId ? this.findSection(a.sectionId).section : found.section;
      target.blocks.splice(Math.max(0, Math.min(a.index, target.blocks.length)), 0, found.block);
      return { sectionId: target.id, order: target.blocks.map((b) => b.id) };
    });
  }

  // ─────────────────────────── UI canvas ───────────────────────────

  private uiFields(list: UIElement[], e: UIElement, a: Partial<UIElement>) {
    if (a.name !== undefined) e.name = a.name;
    if (a.parentId !== undefined) {
      if (a.parentId !== null) {
        const parent = list.find((x) => x.id === a.parentId);
        if (!parent) throw new NotFoundError('Parent UI element', a.parentId);
        let cur: UIElement | undefined = parent;
        while (cur) {
          if (cur.id === e.id) throw new ValidationError('Cannot parent a UI element to itself or a descendant');
          cur = cur.parentId ? list.find((x) => x.id === cur!.parentId) : undefined;
        }
      }
      e.parentId = a.parentId;
    }
    if (a.rect !== undefined) e.rect = checkRect(a.rect, e.rect, 'rect');
    if (a.mobileRect !== undefined) e.mobileRect = a.mobileRect === null ? null : checkRect(a.mobileRect, e.mobileRect ?? e.rect, 'mobileRect');
    if (a.hideOnMobile !== undefined) e.hideOnMobile = !!a.hideOnMobile;
    if (a.visibleRange !== undefined) e.visibleRange = checkRange(a.visibleRange, 'visibleRange');
    if (a.action !== undefined) e.action = checkAction(a.action, 'action');
    if (a.props !== undefined) {
      const def = UI_ELEMENTS[e.type];
      Object.assign(e.props, validatePatch(def.fields, a.props, `ui ${e.type}`));
      this.checkRefs(def.fields, e.props, `ui ${e.type}`);
    }
  }

  addUIElement(a: Partial<UIElement> & { pageId?: string; componentId?: string; type: string }) {
    return this.transact('add ui element', () => {
      if (!!a.pageId === !!a.componentId) throw new ValidationError('Provide exactly one of pageId (page overlay) or componentId (reusable UI component)');
      const list = a.pageId ? this.page(a.pageId).overlay : this.uiComponent(a.componentId!).elements;
      const def = UI_ELEMENTS[a.type];
      if (!def) throw new ValidationError(`Unknown UI element type "${a.type}". Available: ${Object.keys(UI_ELEMENTS).join(', ')}`);
      const e: UIElement = {
        id: this.newOrGivenId('ui', a.id, this.anyIdExists),
        name: a.name ?? def.label,
        parentId: null,
        type: a.type,
        rect: defaultRect(),
        mobileRect: null,
        hideOnMobile: false,
        props: defaultsFor(def.fields),
        visibleRange: [0, 1],
        action: { type: 'none', target: '' },
      };
      list.push(e);
      const { pageId: _p, componentId: _c, id: _i, type: _t, ...rest } = a;
      this.uiFields(list, e, rest);
      if (e.type === 'instance' && a.componentId && e.props.componentId === a.componentId) throw new ValidationError('A UI component cannot contain an instance of itself');
      return clone(e);
    });
  }

  updateUIElement(a: Partial<UIElement> & { elementId: string }) {
    return this.transact('update ui element', () => {
      const { list, element } = this.findUIElement(a.elementId);
      const { elementId: _e, id: _i, type: _t, ...rest } = a;
      this.uiFields(list, element, rest);
      return clone(element);
    });
  }

  deleteUIElement(a: { elementId: string }) {
    return this.transact('delete ui element', () => {
      const { list, element } = this.findUIElement(a.elementId);
      const remove = new Set([element.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const e of list) if (e.parentId && remove.has(e.parentId) && !remove.has(e.id)) {
          remove.add(e.id);
          grew = true;
        }
      }
      for (let i = list.length - 1; i >= 0; i--) if (remove.has(list[i].id)) list.splice(i, 1);
      return { deleted: [...remove] };
    });
  }

  createUIComponent(a: { name: string; id?: string; params?: { key: string; default?: string }[]; size?: Vec2 }) {
    return this.transact('create ui component', () => {
      const c: UIComponentDef = {
        id: this.newOrGivenId('uic', a.id, this.anyIdExists),
        name: a.name,
        params: (a.params ?? []).map((p) => ({ key: String(p.key), default: String(p.default ?? '') })),
        size: a.size ? (checkVec(a.size, 2, 'size') as Vec2) : [320, 120],
        elements: [],
      };
      this.project.site.uiComponents.push(c);
      return clone(c);
    });
  }

  updateUIComponent(a: { componentId: string; name?: string; params?: { key: string; default?: string }[]; size?: Vec2 }) {
    return this.transact('update ui component', () => {
      const c = this.uiComponent(a.componentId);
      if (a.name !== undefined) c.name = a.name;
      if (a.params !== undefined) c.params = a.params.map((p) => ({ key: String(p.key), default: String(p.default ?? '') }));
      if (a.size !== undefined) c.size = checkVec(a.size, 2, 'size') as Vec2;
      return clone(c);
    });
  }

  deleteUIComponent(a: { componentId: string; force?: boolean }) {
    return this.transact('delete ui component', () => {
      const c = this.uiComponent(a.componentId);
      const refs = this.references(c.id);
      if (refs.length && !a.force) throw new ValidationError(`UI component is used by ${refs.join('; ')}. Pass force: true to clear.`);
      this.clearReferences(c.id);
      this.project.site.uiComponents = this.project.site.uiComponents.filter((x) => x !== c);
      return { deleted: c.id };
    });
  }

  // ─────────────────────────── export ───────────────────────────

  updateExportSettings(a: Partial<Project['export']>) {
    return this.transact('update export settings', () => {
      const e = this.project.export;
      for (const [k, v] of Object.entries(a)) {
        if (!(k in e)) throw new ValidationError(`Unknown export setting "${k}". Valid: ${Object.keys(e).join(', ')}`);
        const cur = (e as unknown as Record<string, unknown>)[k];
        if (typeof cur !== typeof v) throw new ValidationError(`export.${k}: expected ${typeof cur}`);
        (e as unknown as Record<string, unknown>)[k] = v;
      }
      return clone(e);
    });
  }

  // ─────────────────────────── inspection ───────────────────────────

  summary() {
    const p = this.project;
    return {
      id: p.id,
      name: p.name,
      revision: this.revision,
      dirty: this.dirty,
      defaultSceneId: p.settings.defaultSceneId,
      scenes: p.scenes.map((s) => ({ id: s.id, name: s.name, objects: s.objects.length, activeCameraId: s.activeCameraId })),
      materials: p.materials.map((m) => ({ id: m.id, name: m.name, type: m.props.type })),
      assets: p.assets.map((a) => ({ id: a.id, name: a.name, kind: a.kind, file: a.file })),
      animations: p.animations.map((c) => ({ id: c.id, name: c.name, sceneId: c.sceneId, duration: c.duration, tracks: c.tracks.length })),
      site: {
        title: p.site.title,
        homePageId: p.site.homePageId,
        pages: p.site.pages.map((pg) => ({ id: pg.id, slug: pg.slug, title: pg.title, kind: pg.kind, mode: pg.mode, sceneId: pg.sceneId, sections: pg.sections.length })),
        uiComponents: p.site.uiComponents.map((c) => ({ id: c.id, name: c.name })),
      },
    };
  }

  sceneTree(sceneId?: string) {
    const s = this.scene(sceneId);
    const build = (pid: string | null): unknown[] =>
      s.objects.filter((o) => o.parentId === pid).map((o) => ({
        id: o.id,
        name: o.name,
        components: o.components.map((c) => c.type),
        position: o.transform.position,
        ...(o.visible ? {} : { visible: false }),
        ...(o.enabled ? {} : { enabled: false }),
        children: build(o.id),
      }));
    return { id: s.id, name: s.name, activeCameraId: s.activeCameraId, environment: s.environment, objects: build(null) };
  }

  /** Referential-integrity and quality checks shared by the editor, MCP and exporter. */
  validate(): Issue[] {
    const issues: Issue[] = [];
    const p = this.project;
    const add = (severity: Issue['severity'], where: string, message: string) => issues.push({ severity, where, message });
    const matIds = new Set(p.materials.map((m) => m.id));
    const assetIds = new Set(p.assets.map((a) => a.id));
    const clipIds = new Set(p.animations.map((c) => c.id));
    const pageIds = new Set(p.site.pages.map((x) => x.id));
    const sectionIds = new Set(p.site.pages.flatMap((x) => x.sections.map((s) => s.id)));
    const checkActionRef = (a: Action, where: string) => {
      if (a.type === 'page' && !pageIds.has(a.target) && !p.site.pages.some((x) => x.slug === a.target)) add('error', where, `links to missing page "${a.target}"`);
      if (a.type === 'section' && !sectionIds.has(a.target)) add('error', where, `links to missing section "${a.target}"`);
      if (a.type === 'playClip' && !clipIds.has(a.target)) add('error', where, `plays missing clip "${a.target}"`);
      if (a.type === 'url' && !/^(https?:|mailto:|\/|#|\.)/.test(a.target)) add('warning', where, `URL "${a.target}" should start with https://, mailto:, / or #`);
    };
    for (const s of p.scenes) {
      const ids = new Set(s.objects.map((o) => o.id));
      if (!s.activeCameraId) add('warning', `scene ${s.name}`, 'has no active camera');
      else if (!ids.has(s.activeCameraId)) add('error', `scene ${s.name}`, `active camera "${s.activeCameraId}" missing`);
      for (const o of s.objects) {
        if (o.parentId && !ids.has(o.parentId)) add('error', `object ${o.name}`, `parent "${o.parentId}" missing`);
        for (const c of o.components) {
          const def = COMPONENTS[c.type];
          if (!def) {
            add('warning', `object ${o.name}`, `unknown component type "${c.type}" (ignored by runtime)`);
            continue;
          }
          for (const f of def.fields) {
            if (f.kind !== 'ref') continue;
            const v = c.props[f.key] as string | null;
            if (!v) continue;
            if (f.refType === 'material' && !matIds.has(v)) add('error', `object ${o.name}.${c.type}.${f.key}`, `material "${v}" missing`);
            if (f.refType === 'asset' && !assetIds.has(v)) add('error', `object ${o.name}.${c.type}.${f.key}`, `asset "${v}" missing`);
            if (f.refType === 'object' && !ids.has(v)) add('error', `object ${o.name}.${c.type}.${f.key}`, `object "${v}" missing`);
          }
          if (c.type === 'model' && !c.props.assetId) add('warning', `object ${o.name}`, 'model component has no asset');
          if (c.type === 'hotspot') checkActionRef({ type: c.props.actionType as Action['type'], target: c.props.actionTarget as string }, `object ${o.name}.hotspot`);
          if (c.type === 'audio' && !c.props.assetId) add('warning', `object ${o.name}`, 'audio component has no asset');
        }
      }
    }
    for (const m of p.materials) {
      for (const k of ['map', 'normalMap', 'roughnessMap', 'emissiveMap', 'shaderAssetId']) {
        const v = m.props[k] as string | null;
        if (v && !assetIds.has(v)) add('error', `material ${m.name}.${k}`, `asset "${v}" missing`);
      }
      if (m.props.type === 'shader' && !m.props.shaderAssetId) add('warning', `material ${m.name}`, 'shader material has no shader asset');
    }
    for (const c of p.animations) {
      const scene = p.scenes.find((s) => s.id === c.sceneId);
      if (!scene) {
        add('error', `clip ${c.name}`, `scene "${c.sceneId}" missing`);
        continue;
      }
      for (const t of c.tracks) {
        try {
          this.propertyField(scene, t.objectId, t.property);
        } catch (e) {
          add('error', `clip ${c.name} track ${t.objectId}.${t.property}`, (e as Error).message);
        }
      }
    }
    if (!p.site.pages.length) add('info', 'site', 'has no pages');
    else if (!p.site.homePageId || !pageIds.has(p.site.homePageId)) add('error', 'site', 'home page missing');
    p.site.nav.forEach((n, i) => checkActionRef(n.action, `site.nav[${i}]`));
    const slugs = new Set<string>();
    for (const pg of p.site.pages) {
      if (slugs.has(pg.slug)) add('error', `page ${pg.slug}`, 'duplicate slug');
      slugs.add(pg.slug);
      if (pg.sceneId && !p.scenes.some((s) => s.id === pg.sceneId)) add('error', `page ${pg.slug}`, `scene "${pg.sceneId}" missing`);
      if (pg.clipId && !clipIds.has(pg.clipId)) add('error', `page ${pg.slug}`, `clip "${pg.clipId}" missing`);
      if (pg.clipId && pg.sceneId && p.animations.find((c) => c.id === pg.clipId)?.sceneId !== pg.sceneId) add('error', `page ${pg.slug}`, 'clip belongs to a different scene');
      if (!pg.description && !pg.summary) add('warning', `page ${pg.slug}`, 'no description (used for search engines and link previews)');
      if (!pg.sections.length) add('warning', `page ${pg.slug}`, 'has no sections');
      if (!pg.sections.some((s) => s.blocks.some((b) => b.type === 'heading' && b.props.level === '1'))) add('warning', `page ${pg.slug}`, 'has no level-1 heading (accessibility / SEO)');
      for (const s of pg.sections) {
        for (const b of s.blocks) {
          const where = `page ${pg.slug}/${s.slug}.${b.type}`;
          if (b.type === 'image') {
            if (!b.props.assetId) add('warning', where, 'image has no asset');
            else if (!assetIds.has(b.props.assetId as string)) add('error', where, 'image asset missing');
            if (!String(b.props.alt ?? '').trim()) add('warning', where, 'image has no alt text');
          }
          if (b.type === 'video' && !b.props.assetId && !b.props.url) add('warning', where, 'video has no source');
          if (b.type === 'video' && b.props.assetId && !assetIds.has(b.props.assetId as string)) add('error', where, 'video asset missing');
          if (b.type === 'button') checkActionRef({ type: b.props.actionType as Action['type'], target: b.props.actionTarget as string }, where);
          if (b.type === 'projectIndex') for (const id of (b.props.pageIds as string[]) ?? []) if (!pageIds.has(id)) add('error', where, `page "${id}" missing`);
          if (b.type === 'gallery') for (const it of (b.props.items as { assetId?: string; alt?: string }[]) ?? []) {
            if (it.assetId && !assetIds.has(it.assetId)) add('error', where, `asset "${it.assetId}" missing`);
            if (!it.alt) add('warning', where, 'gallery image has no alt text');
          }
          if (b.type === 'links') for (const it of (b.props.items as { url?: string }[]) ?? []) {
            if (it.url && /\[|replace|todo/i.test(it.url)) add('warning', where, `placeholder link "${it.url}"`);
          }
        }
      }
      for (const e of pg.overlay) {
        checkActionRef(e.action, `page ${pg.slug}.overlay.${e.name}`);
        if (e.type === 'instance' && e.props.componentId && !p.site.uiComponents.some((c) => c.id === e.props.componentId)) add('error', `page ${pg.slug}.overlay.${e.name}`, 'UI component missing');
      }
    }
    return issues;
  }
}
