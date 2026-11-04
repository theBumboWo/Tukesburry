import type { AnimationClip, Easing, Keyframe, KeyValue, Track } from './types';

export function ease(e: Easing, t: number): number {
  switch (e) {
    case 'linear': return t;
    case 'step': return 0;
    case 'easeIn': return t * t;
    case 'easeOut': return 1 - (1 - t) * (1 - t);
    case 'easeInOut': return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 'easeInOutCubic': return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'easeOutExpo': return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    case 'smooth': return t * t * t * (t * (t * 6 - 15) + 10);
    default: return t;
  }
}

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function lerpValue(a: KeyValue, b: KeyValue, t: number): KeyValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((v, i) => v + ((b[i] as number) - v) * t);
  if (typeof a === 'string' && typeof b === 'string' && a.startsWith('#') && b.startsWith('#') && a.length === 7 && b.length === 7) {
    const A = hexToRgb(a);
    const B = hexToRgb(b);
    return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  return t < 1 ? a : b;
}

export function sampleTrack(track: Track, time: number): KeyValue | undefined {
  const k = track.keyframes;
  if (k.length === 0) return undefined;
  if (time <= k[0].time) return k[0].value;
  const last = k[k.length - 1];
  if (time >= last.time) return last.value;
  // keyframes are kept sorted by the engine
  let i = 0;
  while (i < k.length - 1 && k[i + 1].time <= time) i++;
  const a: Keyframe = k[i];
  const b: Keyframe = k[i + 1];
  const span = b.time - a.time;
  const raw = span <= 0 ? 1 : (time - a.time) / span;
  return lerpValue(a.value, b.value, ease(a.easing, raw));
}

export interface SampledValue {
  objectId: string;
  property: string;
  value: KeyValue;
}

export function sampleClip(clip: AnimationClip, time: number): SampledValue[] {
  const t = clip.loop && clip.duration > 0 ? ((time % clip.duration) + clip.duration) % clip.duration : Math.max(0, Math.min(clip.duration, time));
  const out: SampledValue[] = [];
  for (const tr of clip.tracks) {
    const v = sampleTrack(tr, t);
    if (v !== undefined) out.push({ objectId: tr.objectId, property: tr.property, value: v });
  }
  return out;
}
