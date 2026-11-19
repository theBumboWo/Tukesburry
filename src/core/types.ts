/** The project document. Everything the editor, MCP, preview and exporter touch lives here. */

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export const PROJECT_FORMAT = 'tukesburry.project';
export const PROJECT_VERSION = 1;

export interface Transform {
  position: Vec3;
  /** Euler XYZ in degrees. */
  rotation: Vec3;
  scale: Vec3;
}

export interface Component {
  id: string;
  type: string;
  enabled: boolean;
  props: Record<string, unknown>;
}

export interface SceneObject {
  id: string;
  name: string;
  parentId: string | null;
  transform: Transform;
  visible: boolean;
  enabled: boolean;
  tags: string[];
  components: Component[];
  /** Prefab instance: the prefab's objects are built under this object (its own components are kept too). */
  prefabId: string | null;
}

/** A reusable object hierarchy. objects[0] is the root (its transform is the prefab origin). */
export interface Prefab {
  id: string;
  name: string;
  objects: SceneObject[];
}

export interface Scene {
  id: string;
  name: string;
  /** Array order is sibling order. */
  objects: SceneObject[];
  environment: Record<string, unknown>;
  activeCameraId: string | null;
}

export interface Material {
  id: string;
  name: string;
  props: Record<string, unknown>;
}

/** "data": engine-written binary data (terrain heightmaps/splatmaps, painted instance lists); immutable per version. */
export type AssetKind = 'model' | 'texture' | 'audio' | 'video' | 'font' | 'shader' | 'document' | 'data' | 'other';

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  /** Path relative to the project's assets/ directory, forward slashes. */
  file: string;
  folder: string;
  bytes: number;
  sha1: string;
  meta: Record<string, unknown>;
}

export type Easing = 'linear' | 'step' | 'easeIn' | 'easeOut' | 'easeInOut' | 'easeInOutCubic' | 'easeOutExpo' | 'smooth';
export const EASINGS: readonly Easing[] = ['linear', 'step', 'easeIn', 'easeOut', 'easeInOut', 'easeInOutCubic', 'easeOutExpo', 'smooth'];

export type KeyValue = number | number[] | string | boolean;

export interface Keyframe {
  time: number;
  value: KeyValue;
  /** Easing applied from this key towards the next one. */
  easing: Easing;
}

/**
 * A track animates one property.
 * objectId: a scene object id, "$env" for the scene environment, or "$scene" for scene-level values.
 * property: "position" | "rotation" | "scale" | "visible" | "<componentType>.<field>" (e.g. "camera.fov",
 *           "light.intensity", "camera.pathProgress"), "<field>" for $env (e.g. "fogDensity"),
 *           "activeCameraId" for $scene, or "material.<field>" to animate the object's mesh material instance.
 */
export interface Track {
  id: string;
  objectId: string;
  property: string;
  keyframes: Keyframe[];
}

export interface AnimationClip {
  id: string;
  name: string;
  sceneId: string;
  duration: number;
  loop: boolean;
  tracks: Track[];
}

export type ActionType = 'none' | 'page' | 'section' | 'url' | 'playClip' | 'toggleAudio' | 'scrollTo' | 'focusObject';
export const ACTION_TYPES: readonly ActionType[] = ['none', 'page', 'section', 'url', 'playClip', 'toggleAudio', 'scrollTo', 'focusObject'];

export interface Action {
  type: ActionType;
  /** pageId, sectionId, url, clipId, scroll progress ("0.5") or objectId depending on type. */
  target: string;
}

export interface Block {
  id: string;
  type: string;
  props: Record<string, unknown>;
}

export interface Section {
  id: string;
  slug: string;
  title: string;
  navLabel: string;
  /** Scroll progress range [start, end] in 0..1 during which this section is presented. */
  range: Vec2;
  layout: 'left' | 'right' | 'center' | 'wide' | 'full';
  panel: 'none' | 'glass' | 'solid';
  blocks: Block[];
  /** Optional camera to cut to while this section is active (non-scroll pages / reduced motion). */
  cameraId: string | null;
  /** How the content enters while scrolling. */
  reveal: 'fade' | 'rise' | 'blur' | 'none';
  /** Animated shape layered over the 3D scene while the section is active. */
  backdrop: 'none' | 'solid' | 'diagonal' | 'circle';
  backdropColor: string;
  /** Text colour scheme for this section (and the header while it is active). */
  textTheme: 'auto' | 'light' | 'dark';
  /** Heading entrance: whole block, word by word, or letter by letter. */
  textAnimation: 'none' | 'words' | 'letters';
}

export type GateMode = 'none' | 'sound';

export interface RectTransform {
  anchorMin: Vec2;
  anchorMax: Vec2;
  pivot: Vec2;
  /** Anchored position in px (Unity's anchoredPosition, y grows downward). */
  offset: Vec2;
  /** Size in px for non-stretched axes, size delta for stretched axes (Unity's sizeDelta). */
  size: Vec2;
}

export interface UIElement {
  id: string;
  name: string;
  parentId: string | null;
  type: string;
  rect: RectTransform;
  /** Overrides applied below the mobile breakpoint. */
  mobileRect: RectTransform | null;
  hideOnMobile: boolean;
  props: Record<string, unknown>;
  /** Scroll progress range in which the element is visible. */
  visibleRange: Vec2;
  action: Action;
}

export interface UIComponentParam {
  key: string;
  default: string;
}

export interface UIComponentDef {
  id: string;
  name: string;
  params: UIComponentParam[];
  /** Root size used when previewing the component. */
  size: Vec2;
  elements: UIElement[];
}

export type PageMode = 'scroll' | 'explore' | 'document';

export interface Page {
  id: string;
  slug: string;
  title: string;
  description: string;
  kind: 'main' | 'project' | 'document';
  sceneId: string | null;
  mode: PageMode;
  /** Clip whose time is driven by scroll progress (scroll mode) or played on load. */
  clipId: string | null;
  /** Total scroll length in viewport heights. */
  scrollLength: number;
  /** Clip played once before the visitor takes control (skippable). */
  introClipId: string | null;
  sections: Section[];
  overlay: UIElement[];
  theme: Record<string, unknown>;
  /** Short summary used in indexes, cards and meta tags. */
  summary: string;
  tags: string[];
  /** Entry screen asking the visitor to start with or without sound (also unlocks audio). */
  gate: GateMode;
  gateEnter: string;
  gateMuted: string;
  /** After scrolling stops, glide to the nearest section. */
  scrollSnap: boolean;
}

export interface NavItem {
  label: string;
  action: Action;
}

export interface Site {
  title: string;
  description: string;
  lang: string;
  author: string;
  homePageId: string | null;
  theme: Record<string, unknown>;
  nav: NavItem[];
  pages: Page[];
  uiComponents: UIComponentDef[];
}

export interface ExportSettings {
  outDir: string;
  /** Public URL of the deployed site (used for canonical links and sitemap). Optional. */
  siteUrl: string;
  minify: boolean;
  poster: boolean;
  maxDpr: number;
  mobileDpr: number;
  shadowsOnMobile: boolean;
  postOnMobile: boolean;
  budgetTriangles: number;
  budgetDownloadMB: number;
  budgetTextureSize: number;
  budgetLights: number;
}

export interface Project {
  format: typeof PROJECT_FORMAT;
  version: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: { defaultSceneId: string | null; units: 'meters' };
  scenes: Scene[];
  materials: Material[];
  assets: Asset[];
  prefabs: Prefab[];
  animations: AnimationClip[];
  site: Site;
  export: ExportSettings;
}
