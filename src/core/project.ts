import { defaultsFor, normalizeProps } from './fields';
import { newId } from './ids';
import { BLOCKS, COMPONENTS, ENVIRONMENT_FIELDS, MATERIAL_FIELDS, THEME_FIELDS, UI_ELEMENTS } from './registry';
import type { ExportSettings, Page, Project, RectTransform, Scene, SceneObject, Site, UIElement } from './types';
import { EASINGS, PROJECT_FORMAT, PROJECT_VERSION } from './types';

export const DEFAULT_EXPORT: ExportSettings = {
  outDir: 'build',
  siteUrl: '',
  minify: true,
  poster: true,
  maxDpr: 2,
  mobileDpr: 1.5,
  shadowsOnMobile: false,
  postOnMobile: true,
  budgetTriangles: 500_000,
  budgetDownloadMB: 12,
  budgetTextureSize: 2048,
  budgetLights: 6,
};

export function defaultRect(): RectTransform {
  return { anchorMin: [0, 0], anchorMax: [0, 0], pivot: [0, 0], offset: [24, 24], size: [200, 40] };
}

export function emptySite(name: string): Site {
  return {
    title: name,
    description: '',
    lang: 'en',
    author: '',
    homePageId: null,
    theme: defaultsFor(THEME_FIELDS),
    nav: [],
    pages: [],
    uiComponents: [],
  };
}

export function emptyScene(name: string, id?: string): Scene {
  return { id: id ?? newId('scn'), name, objects: [], environment: defaultsFor(ENVIRONMENT_FIELDS), activeCameraId: null };
}

export function createEmptyProject(name: string): Project {
  const now = new Date().toISOString();
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: newId('prj'),
    name,
    createdAt: now,
    updatedAt: now,
    settings: { defaultSceneId: null, units: 'meters' },
    scenes: [],
    materials: [],
    assets: [],
    prefabs: [],
    animations: [],
    site: emptySite(name),
    export: { ...DEFAULT_EXPORT },
  };
}

function normRect(r: Partial<RectTransform> | undefined | null): RectTransform {
  const d = defaultRect();
  if (!r) return d;
  return {
    anchorMin: (r.anchorMin ?? d.anchorMin) as [number, number],
    anchorMax: (r.anchorMax ?? d.anchorMax) as [number, number],
    pivot: (r.pivot ?? d.pivot) as [number, number],
    offset: (r.offset ?? d.offset) as [number, number],
    size: (r.size ?? d.size) as [number, number],
  };
}

function normUI(e: UIElement): UIElement {
  const def = UI_ELEMENTS[e.type];
  return {
    id: e.id,
    name: e.name ?? e.type,
    parentId: e.parentId ?? null,
    type: e.type,
    rect: normRect(e.rect),
    mobileRect: e.mobileRect ? normRect(e.mobileRect) : null,
    hideOnMobile: !!e.hideOnMobile,
    props: def ? normalizeProps(def.fields, e.props) : (e.props ?? {}),
    visibleRange: e.visibleRange ?? [0, 1],
    action: e.action ?? { type: 'none', target: '' },
  };
}

export function normObject(o: SceneObject): SceneObject {
  return {
    id: o.id,
    name: o.name ?? 'Object',
    parentId: o.parentId ?? null,
    prefabId: o.prefabId ?? null,
    transform: {
      position: o.transform?.position ?? [0, 0, 0],
      rotation: o.transform?.rotation ?? [0, 0, 0],
      scale: o.transform?.scale ?? [1, 1, 1],
    },
    visible: o.visible ?? true,
    enabled: o.enabled ?? true,
    tags: o.tags ?? [],
    components: (o.components ?? []).map((c) => {
      const def = COMPONENTS[c.type];
      return { id: c.id ?? newId('cmp'), type: c.type, enabled: c.enabled ?? true, props: def ? normalizeProps(def.fields, c.props) : (c.props ?? {}) };
    }),
  };
}

function normPage(p: Page): Page {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title ?? p.slug,
    description: p.description ?? '',
    kind: p.kind ?? 'main',
    sceneId: p.sceneId ?? null,
    mode: p.mode ?? 'scroll',
    clipId: p.clipId ?? null,
    scrollLength: p.scrollLength ?? 6,
    introClipId: p.introClipId ?? null,
    summary: p.summary ?? '',
    tags: p.tags ?? [],
    gate: p.gate === 'sound' ? 'sound' : 'none',
    gateEnter: p.gateEnter ?? 'Enter with sound',
    gateMuted: p.gateMuted ?? 'Continue in silence',
    scrollSnap: !!p.scrollSnap,
    theme: p.theme ?? {},
    overlay: (p.overlay ?? []).map(normUI),
    sections: (p.sections ?? []).map((s) => ({
      id: s.id,
      slug: s.slug ?? s.id,
      title: s.title ?? '',
      navLabel: s.navLabel ?? s.title ?? '',
      range: s.range ?? [0, 1],
      layout: s.layout ?? 'left',
      panel: s.panel ?? 'glass',
      cameraId: s.cameraId ?? null,
      reveal: s.reveal ?? 'rise',
      backdrop: s.backdrop ?? 'none',
      backdropColor: s.backdropColor ?? '#d6d6d6',
      textTheme: s.textTheme ?? 'auto',
      textAnimation: s.textAnimation ?? 'none',
      blocks: (s.blocks ?? []).map((b) => ({ id: b.id, type: b.type, props: BLOCKS[b.type] ? normalizeProps(BLOCKS[b.type].fields, b.props) : (b.props ?? {}) })),
    })),
  };
}

/** Loads a project document from disk/network, filling defaults so older files keep working. */
export function normalizeProject(raw: unknown): Project {
  const p = raw as Project;
  if (!p || typeof p !== 'object' || p.format !== PROJECT_FORMAT) {
    throw new Error(`Not a Tukesburry project (expected format "${PROJECT_FORMAT}")`);
  }
  if (p.version > PROJECT_VERSION) throw new Error(`Project version ${p.version} is newer than this engine supports (${PROJECT_VERSION}).`);
  const site = p.site ?? emptySite(p.name);
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    settings: { defaultSceneId: p.settings?.defaultSceneId ?? null, units: 'meters' },
    scenes: (p.scenes ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      activeCameraId: s.activeCameraId ?? null,
      environment: normalizeProps(ENVIRONMENT_FIELDS, s.environment),
      objects: (s.objects ?? []).map(normObject),
    })),
    materials: (p.materials ?? []).map((m) => ({ id: m.id, name: m.name, props: normalizeProps(MATERIAL_FIELDS, m.props) })),
    assets: (p.assets ?? []).map((a) => ({ ...a, folder: a.folder ?? '', meta: a.meta ?? {} })),
    prefabs: (p.prefabs ?? []).map((f) => ({ id: f.id, name: f.name ?? 'Prefab', objects: (f.objects ?? []).map(normObject) })),
    animations: (p.animations ?? []).map((c) => ({
      ...c,
      loop: !!c.loop,
      tracks: (c.tracks ?? []).map((t) => ({
        ...t,
        keyframes: (t.keyframes ?? []).map((k) => ({ ...k, easing: EASINGS.includes(k.easing) ? k.easing : 'easeInOut' })).sort((a, b) => a.time - b.time),
      })),
    })),
    site: {
      title: site.title ?? p.name,
      description: site.description ?? '',
      lang: site.lang ?? 'en',
      author: site.author ?? '',
      homePageId: site.homePageId ?? null,
      theme: normalizeProps(THEME_FIELDS, site.theme),
      nav: site.nav ?? [],
      pages: (site.pages ?? []).map(normPage),
      uiComponents: (site.uiComponents ?? []).map((c) => ({ id: c.id, name: c.name, params: c.params ?? [], size: c.size ?? [320, 120], elements: (c.elements ?? []).map(normUI) })),
    },
    export: { ...DEFAULT_EXPORT, ...(p.export ?? {}) },
  };
}
