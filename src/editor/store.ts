/**
 * Editor client state. The engine host is authoritative: this mirrors it over
 * WebSocket and sends commands over HTTP. UI-only state (layout, selection,
 * tools, timeline) lives here too.
 */
import { useSyncExternalStore } from 'react';
import type { Project } from '../core/types';

export type PanelId = 'hierarchy' | 'scene' | 'game' | 'inspector' | 'project' | 'console' | 'animation' | 'website' | 'uicanvas';
export type GroupId = 'left' | 'center' | 'right' | 'bottom';
export type Tool = 'hand' | 'translate' | 'rotate' | 'scale';

export type InspectTarget =
  | { kind: 'material' | 'asset' | 'scene' | 'page' | 'section' | 'block' | 'ui' | 'uicomponent' | 'clip'; id: string }
  | { kind: 'site' }
  | null;

/** Scene-view brush: terrain sculpt/paint/trees/details, object placement, GPU instance painting. */
export type BrushKind = 'sculpt' | 'paint' | 'trees' | 'details' | 'objects' | 'instances';

export interface BrushState {
  /** Terrain or instancer being edited (objects brush: the terrain whose tools opened it). */
  objectId: string;
  kind: BrushKind;
  /** sculpt: raise|lower|set|smooth|flatten|noise · trees/details/objects: paint|erase · instances: paint|volume|erase */
  op: string;
  /** World metres. */
  radius: number;
  strength: number;
  hardness: number;
  /** "set" sculpt target height (world Y). */
  target: number;
  noiseScale: number;
  layer: number;
  prototype: number;
  /** Instances per 100 m² per dab (volume: per 1000 m³). */
  density: number;
  /** Minimum distance between placed instances. */
  spacing: number;
  scaleMin: number;
  scaleMax: number;
  alignToNormal: number;
  /** Degrees; steeper surfaces get nothing. */
  maxSlope: number;
  /** Objects brush source. */
  source: { type: 'model'; assetId: string } | { type: 'prefab'; prefabId: string } | null;
}

export const DEFAULT_BRUSH: Omit<BrushState, 'objectId' | 'kind' | 'op'> = {
  radius: 4, strength: 0.25, hardness: 0.3, target: 0, noiseScale: 8, layer: 0, prototype: 0,
  density: 4, spacing: 1, scaleMin: 0.8, scaleMax: 1.2, alignToNormal: 0, maxSlope: 40, source: null,
};

export interface LogEntry {
  id: number;
  level: 'info' | 'warn' | 'error';
  text: string;
  time: number;
  count: number;
}

export interface Layout {
  groups: Record<GroupId, { tabs: PanelId[]; active: PanelId | null }>;
  left: number;
  right: number;
  bottom: number;
}

export const DEFAULT_LAYOUT: Layout = {
  groups: {
    left: { tabs: ['hierarchy'], active: 'hierarchy' },
    center: { tabs: ['scene', 'game', 'website', 'uicanvas'], active: 'scene' },
    right: { tabs: ['inspector'], active: 'inspector' },
    bottom: { tabs: ['project', 'animation', 'console'], active: 'project' },
  },
  left: 270,
  right: 340,
  bottom: 280,
};

export const PANEL_HOME: Record<PanelId, GroupId> = {
  hierarchy: 'left', scene: 'center', game: 'center', website: 'center', uicanvas: 'center', inspector: 'right', project: 'bottom', animation: 'bottom', console: 'bottom',
};

export interface EditorState {
  project: Project | null;
  revision: number;
  dir: string | null;
  dirty: boolean;
  history: { undo: string[]; redo: string[] };
  connected: boolean;
  hostUrl: string;
  mcpSessions: number;
  sceneId: string | null;
  selection: string[];
  inspect: InspectTarget;
  tool: Tool;
  space: 'world' | 'local';
  pivot: 'pivot' | 'center';
  snap: boolean;
  snapTranslate: number;
  snapRotate: number;
  snapScale: number;
  grid: boolean;
  gridSize: number;
  gizmos: boolean;
  sceneFx: boolean;
  clipId: string | null;
  time: number;
  playing: boolean;
  recording: boolean;
  playMode: boolean;
  paused: boolean;
  pageId: string | null;
  uiTarget: { pageId?: string; componentId?: string } | null;
  logs: LogEntry[];
  exportProgress: { stage: string; progress: number; message?: string } | null;
  layout: Layout;
  focusedPanel: PanelId | null;
  assetFolder: string;
  extraFolders: string[];
  brush: BrushState | null;
}

function loadLayout(): Layout {
  try {
    const l = JSON.parse(localStorage.getItem('tk-layout-v2') ?? 'null') as Layout | null;
    if (l?.groups?.center) return l;
  } catch {
    /* ignore */
  }
  return structuredClone(DEFAULT_LAYOUT);
}

let state: EditorState = {
  project: null,
  revision: 0,
  dir: null,
  dirty: false,
  history: { undo: [], redo: [] },
  connected: false,
  hostUrl: location.origin,
  mcpSessions: 0,
  sceneId: null,
  selection: [],
  inspect: null,
  tool: 'translate',
  space: 'world',
  pivot: 'pivot',
  snap: false,
  snapTranslate: 0.25,
  snapRotate: 15,
  snapScale: 0.1,
  grid: true,
  gridSize: 1,
  gizmos: true,
  sceneFx: true,
  clipId: null,
  time: 0,
  playing: false,
  recording: false,
  playMode: false,
  paused: false,
  pageId: null,
  uiTarget: null,
  logs: [],
  exportProgress: null,
  layout: loadLayout(),
  focusedPanel: null,
  assetFolder: '',
  extraFolders: [],
  brush: null,
};

const listeners = new Set<() => void>();

/** Read-only state peek for automated GUI tests (scripts/editor-smoke.mjs). */
(window as unknown as { tkEditorState?: () => EditorState }).tkEditorState = () => state;

export function getState() {
  return state;
}

export function setState(patch: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if (p.layout) localStorage.setItem('tk-layout-v2', JSON.stringify(state.layout));
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Selectors must return stable references (use EMPTY for empty arrays). */
export function useStore<T>(sel: (s: EditorState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

export const EMPTY: never[] = [];

let logId = 0;
export function log(text: string, level: LogEntry['level'] = 'info') {
  setState((s) => {
    const last = s.logs[s.logs.length - 1];
    if (last && last.text === text && last.level === level) {
      return { logs: [...s.logs.slice(0, -1), { ...last, count: last.count + 1, time: Date.now() }] };
    }
    return { logs: [...s.logs.slice(-499), { id: ++logId, level, text, time: Date.now(), count: 1 }] };
  });
}

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
}

/** Runs one engine command on the host. Errors are logged to the Console and rethrown. */
export async function cmd<T = any>(method: string, args: Record<string, unknown>, coalesce?: string): Promise<T> {
  try {
    const r = await post('/api/command', { method, args, coalesce });
    return r.result as T;
  } catch (e) {
    log((e as Error).message, 'error');
    throw e;
  }
}

export async function batch<T = any>(operations: { method: string; args: Record<string, unknown> }[], label: string, coalesce?: string): Promise<T[]> {
  try {
    const r = await post('/api/batch', { operations, label, coalesce });
    return r.results as T[];
  } catch (e) {
    log((e as Error).message, 'error');
    throw e;
  }
}

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  try {
    return (await post(path, body)) as T;
  } catch (e) {
    log((e as Error).message, 'error');
    throw e;
  }
}

export async function getJson<T = any>(path: string): Promise<T> {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}

export function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => setState({ connected: true });
  ws.onclose = () => {
    setState({ connected: false });
    setTimeout(connect, 1000);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'state') {
      const project = msg.project as Project;
      setState((s) => {
        const projectChanged = s.dir !== msg.dir;
        const sceneId = !projectChanged && project.scenes.some((x) => x.id === s.sceneId) ? s.sceneId : (project.settings.defaultSceneId ?? project.scenes[0]?.id ?? null);
        const scene = project.scenes.find((x) => x.id === sceneId);
        const selection = projectChanged ? [] : s.selection.filter((id) => scene?.objects.some((o) => o.id === id));
        const clipId = project.animations.some((c) => c.id === s.clipId && c.sceneId === sceneId) ? s.clipId : (project.animations.find((c) => c.sceneId === sceneId)?.id ?? null);
        const pageId = project.site.pages.some((p) => p.id === s.pageId) ? s.pageId : (project.site.homePageId ?? project.site.pages[0]?.id ?? null);
        return {
          project, revision: msg.revision, dir: msg.dir, dirty: msg.dirty, history: msg.history, mcpSessions: msg.mcpSessions ?? 0, sceneId, selection, clipId, pageId,
          ...(projectChanged ? { inspect: null, time: 0, playing: false, recording: false, playMode: false, extraFolders: [], assetFolder: '' } : {}),
        };
      });
    } else if (msg.type === 'export-progress') setState({ exportProgress: { stage: msg.stage, progress: msg.progress, message: msg.message } });
    else if (msg.type === 'export-done') setState({ exportProgress: null });
  };
}

export function currentScene(s: EditorState = state) {
  return s.project?.scenes.find((x) => x.id === s.sceneId) ?? null;
}

export function currentClip(s: EditorState = state) {
  return s.project?.animations.find((c) => c.id === s.clipId) ?? null;
}

/** Desktop (Electron) bridge, absent in a plain browser. */
export interface DesktopBridge {
  pickFolder(defaultPath?: string): Promise<string | null>;
  pickFiles(): Promise<string[]>;
  reveal(path: string): void;
  openExternal(url: string): void;
  toggleDevTools(): void;
  quit(): void;
  version: string;
}

export const desktop: DesktopBridge | undefined = (window as unknown as { tkDesktop?: DesktopBridge }).tkDesktop;
