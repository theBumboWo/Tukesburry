/** Inline SVG icon set (24×24, stroke based) so the editor has no text-glyph icons. */
const P: Record<string, string> = {
  hand: 'M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15',
  move: 'M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3',
  rotate: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  scale: 'M21 3h-6M21 3v6M21 3l-7 7M3 21h6M3 21v-6M3 21l7-7',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z',
  step: 'M5 4.5v15l10-7.5zM17 4.5h2.5v15H17z',
  record: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  first: 'M6 5v14M19 5v14l-10-7z',
  last: 'M18 5v14M5 5v14l10-7z',
  prevKey: 'M19 5v14l-9-7zM4 12l3-3 3 3-3 3z',
  nextKey: 'M5 5v14l9-7zM20 12l-3-3-3 3 3 3z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.35-4.35',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01',
  cube: 'M12 2l9 5v10l-9 5-9-5V7zM12 12l9-5M12 12v10M12 12L3 7',
  empty: 'M12 2l9 5v10l-9 5-9-5V7z',
  camera: 'M3 7h11v10H3zM14 10l7-4v12l-7-4',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  spline: 'M3 18c4 0 4-12 9-12s5 12 9 12M3 18a1.5 1.5 0 1 0 0-.01M21 18a1.5 1.5 0 1 0 0-.01',
  sparkles: 'M12 3l1.8 4.7L18.5 9l-4.7 1.8L12 15.5l-1.8-4.7L5.5 9l4.7-1.3zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9zM5 15l.6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6z',
  audio: 'M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 11.5v1',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  more: 'M12 5h.01M12 12h.01M12 19h.01',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  x: 'M6 6l12 12M18 6L6 18',
  grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  magnet: 'M6 3v8a6 6 0 0 0 12 0V3M6 3h4v8a2 2 0 0 0 4 0V3h4M6 7h4M14 7h4',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5',
  scene: 'M4 4h16v16H4zM4 15l5-5 5 5 2-2 4 4',
  material: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 8.5a5 5 0 0 1 4-2',
  clip: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
  ui: 'M3 4h18v16H3zM3 9h18M9 9v11',
  page: 'M6 3h12v18H6zM9 7h6M9 11h6M9 15h4',
  section: 'M4 5h16M4 12h16M4 19h10',
  block: 'M5 5h14v6H5zM5 15h14v4H5z',
  console: 'M4 5h16v14H4zM8 10l2 2-2 2M12 15h4',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01',
  warn: 'M12 3l10 18H2zM12 10v4M12 17.5h.01',
  error: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15 9l-6 6M9 9l6 6',
  check: 'M5 12l5 5L20 7',
  link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1',
  diamond: 'M12 4l8 8-8 8-8-8z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  download: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  hierarchy: 'M4 4h6v4H4zM14 10h6v4h-6zM14 17h6v4h-6zM7 8v11h7M7 12h7',
  inspector: 'M4 4h16v16H4zM8 8h8M8 12h8M8 16h5',
  project: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 13h8',
  plug: 'M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 14h8v7H8z',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4',
  redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h4',
  trash: 'M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  home: 'M3 11l9-8 9 8M5 9v11h14V9',
  refresh: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
  phone: 'M7 2h10v20H7zM11 18h2',
  pin: 'M12 22v-6M8 3h8l-1 7 3 3H6l3-3z',
  box: 'M3 3h18v18H3z',
  mountain: 'M2 20l7-12 4 6 3-4 6 10z',
  brush: 'M18 3l3 3-9 9-3-3zM9 12c-3 0-5 2-5 5 0 1-1 2-2 2 2 2 6 2 8 0 1.5-1.5 2-3 2-4',
  tree: 'M12 2l6 9h-3l4 6H5l4-6H6zM12 17v5',
  grass: 'M4 21c0-6 1-10 3-13M9 21c0-5 0-9-2-14M12 21c0-6 1-11 4-15M16 21c0-4 1-7 4-9',
  stamp: 'M9 3h6v6l3 3v3H6v-3l3-3zM5 19h14v2H5z',
  eraser: 'M16 3l5 5-11 11H5l-3-3zM9 9l6 6M10 21h11',
  stats: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  maximize: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  build: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
  key: 'M12 4l8 8-8 8-8-8z',
  curve: 'M3 20C8 20 9 4 14 4s4 8 7 8',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
};

export type IconName = keyof typeof P;

const FILLED = new Set(['play', 'pause', 'step', 'record', 'first', 'last', 'prevKey', 'nextKey']);

export function Icon({ name, size = 14, className, title, filled }: { name: IconName | string; size?: number; className?: string; title?: string; filled?: boolean }) {
  const d = P[name] ?? P.box;
  const fill = filled ?? FILLED.has(name);
  return (
    <svg className={`ic ${className ?? ''}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}
      fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={fill ? 0 : 1.75} strokeLinecap="round" strokeLinejoin="round">
      {title && <title>{title}</title>}
      <path d={d} />
    </svg>
  );
}

/** Icon for a scene object from its components (Unity-style). */
export function objectIcon(types: string[]): IconName {
  if (types.includes('camera')) return 'camera';
  if (types.includes('light')) return 'sun';
  if (types.includes('text')) return 'text';
  if (types.includes('path')) return 'spline';
  if (types.includes('particles')) return 'sparkles';
  if (types.includes('audio')) return 'audio';
  if (types.includes('hotspot') && !types.includes('mesh')) return 'target';
  if (types.includes('terrain')) return 'scene';
  if (types.includes('forest')) return 'spline';
  if (types.includes('fogVolume') || types.includes('postVolume')) return types.includes('postVolume') ? 'box' : 'layers';
  if (types.includes('smoke') || types.includes('weather') || types.includes('stars')) return 'sparkles';
  if (types.includes('mesh') || types.includes('model')) return 'cube';
  return 'empty';
}

export const COMPONENT_ICON: Record<string, IconName> = {
  mesh: 'cube', model: 'cube', text: 'text', path: 'spline', light: 'sun', camera: 'camera', particles: 'sparkles', scatter: 'layers', motion: 'rotate', hotspot: 'target', audio: 'audio',
  fogVolume: 'layers', smoke: 'sparkles', postVolume: 'box', lensFlare: 'sun', weather: 'sparkles', terrain: 'scene', forest: 'spline', stars: 'sparkles',
};

export const ASSET_ICON: Record<string, IconName> = {
  model: 'cube', texture: 'image', audio: 'audio', video: 'clip', font: 'text', shader: 'file', document: 'file', other: 'file',
};
