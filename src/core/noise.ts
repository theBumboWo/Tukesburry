/** Deterministic value noise / FBM shared by terrain generation and scatter placement (CPU side). */

function hash2(ix: number, iz: number, seed: number) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const fade = (t: number) => t * t * (3 - 2 * t);

export function valueNoise2(x: number, z: number, seed: number) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fz = fade(z - iz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}

export function fbm2(x: number, z: number, octaves: number, seed: number) {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(x * freq, z * freq, seed + i * 17);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export interface TerrainParams {
  size: [number, number];
  height: number;
  noiseScale: number;
  octaves: number;
  seed: number;
  flattenRadius: number;
  flattenHeight: number;
  ridge: number;
}

/** Terrain height at local (x, z). Shared by the terrain mesh and objects placed on it. */
export function terrainHeight(p: TerrainParams, x: number, z: number) {
  const n = fbm2(x * p.noiseScale, z * p.noiseScale, Math.max(1, Math.round(p.octaves)), Math.round(p.seed));
  const ridged = 1 - Math.abs(n * 2 - 1);
  const v = n * (1 - p.ridge) + ridged * p.ridge;
  let h = (v - 0.35) * p.height;
  if (p.flattenRadius > 0) {
    const d = Math.hypot(x, z);
    const k = Math.min(1, Math.max(0, (d - p.flattenRadius) / Math.max(1e-3, p.flattenRadius * 0.6)));
    const s = k * k * (3 - 2 * k);
    h = p.flattenHeight + (h - p.flattenHeight) * s;
  }
  return h;
}
