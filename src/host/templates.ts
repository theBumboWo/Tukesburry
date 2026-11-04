/**
 * Starter templates built entirely through engine commands (the same API agents use).
 * "forest": an atmospheric scroll site — misty procedural forest, volumetric fog, chimney smoke,
 * day → night transition, rain with lightning, post-process volume, sound gate, section backdrops.
 */
import type { Session } from './session';

function noiseWav(seconds: number, kind: 'wind' | 'rain', rate = 22050): Buffer {
  const n = seconds * rate;
  const data = Buffer.alloc(44 + n * 2);
  let s1 = 0;
  let s2 = 0;
  let seed = kind === 'wind' ? 7 : 13;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  const fadeN = rate * 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const w = rand();
    let v: number;
    if (kind === 'wind') {
      // brown-ish noise with slow gusts (loop-safe: gust LFO completes whole cycles)
      s1 += (w - s1) * 0.02;
      s2 += (s1 - s2) * 0.05;
      const gust = 0.55 + 0.45 * Math.sin((2 * Math.PI * 2 * t) / seconds) * Math.sin((2 * Math.PI * 3 * t) / seconds + 1);
      v = s2 * 9 * gust;
    } else {
      // rain: brighter noise plus sparse droplets
      s1 += (w - s1) * 0.35;
      v = s1 * 0.5 + (rand() > 0.9985 ? rand() * 0.8 : 0);
    }
    // crossfade the loop seam
    if (i < fadeN) v *= i / fadeN;
    if (i > n - fadeN) v *= (n - i) / fadeN;
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * 0.5)) * 32767), 44 + i * 2);
  }
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + n * 2, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(n * 2, 40);
  return data;
}

export async function applyTemplate(session: Session, template: string) {
  if (template !== 'forest') return;
  const e = session.engine;
  const wind = await session.importAsset({ data: noiseWav(12, 'wind'), fileName: 'wind.wav', name: 'Wind', folder: 'audio', id: 'snd-wind' });
  const rain = await session.importAsset({ data: noiseWav(8, 'rain'), fileName: 'rain.wav', name: 'Rain', folder: 'audio', id: 'snd-rain' });
  const sc = 'forest';
  e.batch([
    { method: 'createScene', args: { name: 'Misty Forest', id: sc, template: 'empty' } },
    { method: 'setDefaultScene', args: { sceneId: sc } },
    { method: 'updateEnvironment', args: { sceneId: sc, patch: {
      background: 'gradient', gradientTop: '#c3c6ca', gradientBottom: '#9a9ea3', environmentLighting: 'studio', environmentIntensity: 0.35,
      heightFog: true, fogColor: '#b9bcc0', fogDensity: 0.055, heightFogBase: -2, heightFogFalloff: 0.11, heightFogNoise: 0.5, fogSun: 0.6, fogSunDirection: [0.35, 0.25, -1],
      toneMapping: 'agx', exposure: 1.1, shadows: true, dof: true, dofAperture: 0.0025, dofMaxBlur: 0.007,
      grading: true, monochrome: 0.9, contrast: 1.07, saturation: 1, grain: 0.07, grainSize: 1.4, vignette: 0.32, wind: [1, 0, 0.35],
    } } },
    { method: 'createMaterial', args: { id: 'm-wood', name: 'Weathered Wood', props: { color: '#3b3632', roughness: 0.9 } } },
    { method: 'createMaterial', args: { id: 'm-roof', name: 'Roof', props: { color: '#2a2826', roughness: 0.8 } } },
    { method: 'createMaterial', args: { id: 'm-window', name: 'Window Glow', props: { color: '#111111', emissive: '#ffcf8a', emissiveIntensity: 0 } } },
    { method: 'createObject', args: { sceneId: sc, id: 'terrain', name: 'Terrain', components: [{ type: 'terrain', props: { size: [260, 260], resolution: 180, height: 26, noiseScale: 0.016, ridge: 0.3, flattenRadius: 9, flattenHeight: 0, color: '#585b56', slopeColor: '#676561', seed: 3 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'pines', name: 'Pines', components: [{ type: 'forest', props: { kind: 'pine', count: 900, area: [240, 240], clearRadius: 14, minHeight: 7, maxHeight: 16, color: '#2a2f2b', terrainObjectId: 'terrain', wind: 0.45, seed: 31 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'firs', name: 'Firs', components: [{ type: 'forest', props: { kind: 'fir', count: 420, area: [120, 120], clearRadius: 10, minHeight: 4, maxHeight: 10, color: '#242a26', terrainObjectId: 'terrain', seed: 8 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'dead', name: 'Dead Trees', components: [{ type: 'forest', props: { kind: 'dead', count: 60, area: [90, 90], clearRadius: 10, minHeight: 5, maxHeight: 9, color: '#2b2622', trunkColor: '#2b2622', terrainObjectId: 'terrain', wind: 0.2, seed: 5 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'rocks', name: 'Rocks', components: [{ type: 'forest', props: { kind: 'rock', count: 90, area: [70, 70], clearRadius: 5, minHeight: 0.4, maxHeight: 1.8, color: '#76746e', terrainObjectId: 'terrain', wind: 0, seed: 12 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'grass', name: 'Grass', components: [{ type: 'forest', props: { kind: 'grass', count: 3000, area: [36, 36], clearRadius: 0, minHeight: 0.25, maxHeight: 0.6, color: '#4c5248', terrainObjectId: 'terrain', wind: 0.9, castShadow: false, seed: 2 } }] } },
    // a small original cabin built from primitives
    { method: 'createObject', args: { sceneId: sc, id: 'cabin', name: 'Cabin', transform: { position: [3, 0, -6], rotation: [0, -18, 0] } } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', name: 'Walls', transform: { position: [0, 1.3, 0] }, components: [{ type: 'mesh', props: { geometry: 'box', size: [5, 2.6, 4], materialId: 'm-wood' } }] } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', name: 'Roof', transform: { position: [0, 3.45, 0], rotation: [-90, 0, 0], scale: [1, 1, 0.55] }, components: [{ type: 'mesh', props: { geometry: 'cylinder', radius: 3.1, height: 4.6, segments: 3, materialId: 'm-roof' } }] } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', name: 'Chimney', transform: { position: [1.4, 4.1, 0.6] }, components: [{ type: 'mesh', props: { geometry: 'box', size: [0.5, 1.6, 0.5], materialId: 'm-roof' } }] } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', id: 'window', name: 'Window', transform: { position: [0.8, 1.4, 2.01] }, components: [{ type: 'mesh', props: { geometry: 'plane', size: [1, 0.8, 1], materialId: 'm-window', castShadow: false } }] } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', id: 'chimney-smoke', name: 'Chimney Smoke', transform: { position: [1.4, 8, 0.6] }, components: [{ type: 'smoke', props: { count: 26, area: [3, 8, 3], size: 2.6, sizeVariation: 0.4, opacity: 0.4, speed: 0.4, rise: 0.6, color: '#d8dadc', seed: 4 } }] } },
    { method: 'createObject', args: { sceneId: sc, parentId: 'cabin', id: 'lamp', name: 'Window Light', transform: { position: [0.8, 1.5, 3] }, components: [{ type: 'light', props: { kind: 'point', color: '#ffbf73', intensity: 0, distance: 14 } }] } },
    // atmosphere
    { method: 'createObject', args: { sceneId: sc, id: 'mist', name: 'Valley Mist', transform: { position: [0, 3, -30] }, components: [{ type: 'fogVolume', props: { size: [110, 12, 80], density: 0.22, color: '#d0d2d5', noiseScale: 0.05, noiseStrength: 0.85, heightFalloff: 0.7, wind: [0.7, 0.03, 0.25], scattering: 0.5 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'banks', name: 'Mist Banks', transform: { position: [0, 1.5, -18] }, components: [{ type: 'smoke', props: { count: 40, area: [70, 3, 50], size: 9, opacity: 0.22, speed: 0.12, color: '#d6d8da', seed: 9 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'stars', name: 'Stars', components: [{ type: 'stars', props: { opacity: 0, count: 3000 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'rain', name: 'Rain', transform: { position: [0, 10, 0] }, components: [{ type: 'weather', props: { kind: 'rain', count: 7000, area: [50, 26, 50], opacity: 0, lightning: 0, lightningIntensity: 3 } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'sun', name: 'Sun', transform: { position: [70, 45, -170] }, components: [{ type: 'light', props: { kind: 'directional', intensity: 1.5, color: '#fff3e2', castShadow: true, shadowArea: 70, target: [0, 0, -20] } }, { type: 'lensFlare', props: { intensity: 0.5, size: 0.28, ghosts: 3 } }] } },
    { method: 'createLight', args: { sceneId: sc, id: 'sky', name: 'Sky Light', kind: 'hemisphere', intensity: 0.9, color: '#d3d7dd', groundColor: '#3b3b38' } },
    { method: 'createObject', args: { sceneId: sc, id: 'warm', name: 'Cabin Volume', transform: { position: [3, 2, -6] }, components: [{ type: 'postVolume', props: { size: [18, 10, 18], blendDistance: 10, overrides: { monochrome: 0.55, highlightsTint: '#ffe7c8', exposure: 1.2 } } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'amb-wind', name: 'Wind Ambience', components: [{ type: 'audio', props: { assetId: wind.id, volume: 0.45, range: [0, 0.72] } }] } },
    { method: 'createObject', args: { sceneId: sc, id: 'amb-rain', name: 'Rain Ambience', components: [{ type: 'audio', props: { assetId: rain.id, volume: 0.5, range: [0.6, 1] } }] } },
    // camera: one view per section
    { method: 'createCamera', args: { sceneId: sc, id: 'cam', name: 'Main Camera', setActive: true, position: [0, 4, 30], props: { fov: 40, near: 0.1, far: 700, focusDistance: 30, shake: 0.4, lookAtMode: 'path',
      path: [[0, 3.2, 11], [-5.5, 2.2, 5], [4.5, 1.7, 3], [0, 2.6, 0], [-3, 2, 8.5], [0, 42, 55]],
      pathTargets: [[0, 5, -40], [3.5, 1.8, -6], [-12, 9, -32], [0, 34, -70], [3, 1.8, -6], [0, 0, -35]] } } },
    // scroll clip: time = progress × 100
    { method: 'createClip', args: { sceneId: sc, id: 'clip-scroll', name: 'Day to Night', duration: 100 } },
  ], 'forest template');
  const k = (t: number, v: unknown, easing = 'easeInOut') => ({ time: t, value: v, easing });
  const hold = (pts: [number, number][], val: (i: number) => unknown) => pts.flatMap(([a, b], i) => [k(a, val(i), 'linear'), k(b, val(i), 'easeInOutCubic')]);
  // section holds (progress ×100) for the 6 camera states
  const holds: [number, number][] = [[0, 8], [18, 28], [36, 46], [54, 64], [72, 82], [92, 100]];
  e.batch([
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'cam', property: 'camera.pathProgress', keyframes: hold(holds, (i) => i / 5) } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'exposure', keyframes: [k(0, 1.1), k(46, 1.05), k(56, 0.55), k(70, 0.4), k(100, 0.35)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'fogColor', keyframes: [k(0, '#b9bcc0'), k(46, '#a9adb2'), k(60, '#2a2d31'), k(100, '#15171a')] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'gradientTop', keyframes: [k(0, '#c3c6ca'), k(46, '#b0b4b9'), k(60, '#0d0f13'), k(100, '#05060a')] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'gradientBottom', keyframes: [k(0, '#9a9ea3'), k(46, '#8c9095'), k(60, '#1a1c20'), k(100, '#0e0f12')] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'fogDensity', keyframes: [k(0, 0.06), k(30, 0.045), k(64, 0.035), k(100, 0.05)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: '$env', property: 'monochrome', keyframes: [k(0, 0.9), k(60, 1)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'sun', property: 'light.intensity', keyframes: [k(0, 1.5), k(48, 1.3), k(60, 0.08)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'sky', property: 'light.intensity', keyframes: [k(0, 0.9), k(50, 0.8), k(62, 0.18)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'stars', property: 'stars.opacity', keyframes: [k(52, 0), k(64, 1)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'sun', property: 'lensFlare.intensity', keyframes: [k(0, 0.5), k(46, 0.4), k(56, 0)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'rain', property: 'weather.opacity', keyframes: [k(68, 0), k(76, 0.55)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'lamp', property: 'light.intensity', keyframes: [k(50, 0), k(62, 6)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'window', property: 'material.emissiveIntensity', keyframes: [k(50, 0), k(62, 3)] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'mist', property: 'fogVolume.color', keyframes: [k(46, '#d0d2d5'), k(62, '#3a3d42')] } },
    { method: 'setTrack', args: { clipId: 'clip-scroll', objectId: 'banks', property: 'smoke.opacity', keyframes: [k(0, 0.22), k(60, 0.12)] } },
  ], 'forest choreography');
  // the weather lightning is enabled via component (constant flashes once it rains)
  e.updateComponent({ objectId: 'rain', component: 'weather', props: { lightning: 0.6 } });
  const r = (a: number, b: number): [number, number] => [a / 100, b / 100];
  e.batch([
    { method: 'createPage', args: { id: 'home', title: 'Home', slug: 'index', kind: 'main', mode: 'scroll', sceneId: sc, clipId: 'clip-scroll', scrollLength: 14, gate: 'sound', scrollSnap: true,
      description: 'A personal site set in a procedural forest.', summary: 'Replace with a one-line summary of your work.', gateEnter: 'Enter with sound', gateMuted: 'Continue in silence' } },
    { method: 'updateSite', args: { title: 'Your Name', author: 'Your Name', theme: { fontDisplay: 'grotesk', fontBody: 'sans', colorBg: '#0b0c0e', colorText: '#f2f1ee', colorAccent: '#f2f1ee', colorPanel: '#0c0d10', panelOpacity: 0.5, displayTracking: -0.01 } } },
    { method: 'createSection', args: { pageId: 'home', id: 's-hello', title: 'Hello', range: r(0, 9), layout: 'center', panel: 'none', textTheme: 'dark', textAnimation: 'letters', reveal: 'fade',
      blocks: [{ type: 'heading', props: { text: 'Your Name', level: '1', size: 'display' } }, { type: 'text', props: { text: 'Your discipline, in a few words', size: 'l' } }] } },
    { method: 'createSection', args: { pageId: 'home', id: 's-place', title: 'The place', range: r(16, 30), layout: 'left', panel: 'none', textTheme: 'dark', textAnimation: 'words', backdrop: 'diagonal', backdropColor: '#d4d4d4',
      blocks: [{ type: 'heading', props: { eyebrow: 'About', text: 'Write your opening line here.', size: 'xl' } }, { type: 'text', props: { text: 'Replace this with a sentence about you, your studio or what drives your work.' } }] } },
    { method: 'createSection', args: { pageId: 'home', id: 's-tech', title: 'Connected', range: r(34, 48), layout: 'right', panel: 'none', textTheme: 'dark', textAnimation: 'words', backdrop: 'circle', backdropColor: '#d2d2d2',
      blocks: [{ type: 'heading', props: { eyebrow: 'Approach', text: 'A second idea worth a full screen.', size: 'xl' } }] } },
    { method: 'createSection', args: { pageId: 'home', id: 's-work', title: 'Work', range: r(52, 66), layout: 'center', panel: 'none', textTheme: 'light', textAnimation: 'letters', reveal: 'blur',
      blocks: [{ type: 'heading', props: { eyebrow: 'Selected', text: 'Work', size: 'xl' } }, { type: 'button', props: { label: 'View work', actionType: 'section', actionTarget: 's-contact', style: 'ghost' } }] } },
    { method: 'createSection', args: { pageId: 'home', id: 's-dev', title: 'Development', range: r(70, 84), layout: 'center', panel: 'none', textTheme: 'light', textAnimation: 'words', reveal: 'blur',
      blocks: [{ type: 'heading', props: { eyebrow: 'Also', text: 'Experiments', size: 'xl' } }, { type: 'button', props: { label: 'View experiments', actionType: 'section', actionTarget: 's-contact', style: 'ghost' } }] } },
    { method: 'createSection', args: { pageId: 'home', id: 's-contact', title: 'Contact', range: r(90, 100), layout: 'center', panel: 'glass', textTheme: 'light',
      blocks: [{ type: 'heading', props: { text: 'Say hello', size: 'l' } }, { type: 'links', props: { items: [{ label: 'you@example.com', url: 'mailto:you@example.com', note: 'email' }] } }] } },
    { method: 'updateSite', args: { nav: [{ label: 'About', action: { type: 'section', target: 's-place' } }, { label: 'Work', action: { type: 'section', target: 's-work' } }, { label: 'Experiments', action: { type: 'section', target: 's-dev' } }, { label: 'Contact', action: { type: 'section', target: 's-contact' } }] } },
    { method: 'createUIComponent', args: { id: 'uic-scroll', name: 'Scroll Hint', params: [{ key: 'text', default: 'Scroll down' }], size: [200, 60] } },
    { method: 'addUIElement', args: { componentId: 'uic-scroll', type: 'panel', name: 'Dot', rect: { anchorMin: [0.5, 0], anchorMax: [0.5, 0], pivot: [0.5, 0], offset: [0, 0], size: [6, 6] }, props: { color: '#111111', opacity: 0.8, radius: 3, blur: 0, borderOpacity: 0 } } },
    { method: 'addUIElement', args: { componentId: 'uic-scroll', type: 'text', name: 'Label', rect: { anchorMin: [0, 0], anchorMax: [1, 0], pivot: [0.5, 0], offset: [0, 18], size: [0, 24] }, props: { text: '{{text}}', fontSize: 15, weight: '600', align: 'center', color: '#111111' } } },
    { method: 'addUIElement', args: { pageId: 'home', type: 'instance', name: 'Scroll Hint', rect: { anchorMin: [0.5, 1], anchorMax: [0.5, 1], pivot: [0.5, 1], offset: [0, -36], size: [200, 60] }, visibleRange: [0, 0.04], props: { componentId: 'uic-scroll' } } },
  ], 'forest website');
}
