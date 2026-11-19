/** Shared, cached asset loading for every runtime (editor, renderer, exported site). */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Asset } from '../core/types';

export type AssetUrl = (a: Asset) => string;

const textureCache = new Map<string, Promise<THREE.Texture>>();
const gltfCache = new Map<string, Promise<GLTF>>();
const textCache = new Map<string, Promise<string>>();

const texLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

export function loadTexture(url: string, srgb: boolean, video: boolean): Promise<THREE.Texture> {
  const key = `${url}|${srgb}`;
  let p = textureCache.get(key);
  if (!p) {
    if (video) {
      p = new Promise((resolve, reject) => {
        const v = document.createElement('video');
        v.src = url;
        v.crossOrigin = 'anonymous';
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        v.preload = 'auto';
        const done = () => {
          const t = new THREE.VideoTexture(v);
          if (srgb) t.colorSpace = THREE.SRGBColorSpace;
          v.play().catch(() => undefined);
          resolve(t);
        };
        v.addEventListener('loadeddata', done, { once: true });
        v.addEventListener('error', () => reject(new Error(`video failed: ${url}`)), { once: true });
        v.load();
      });
    } else {
      p = texLoader.loadAsync(url).then((t) => {
        if (srgb) t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        return t;
      });
    }
    textureCache.set(key, p);
    p.catch(() => textureCache.delete(key));
  }
  return p;
}

export function loadGLTF(url: string): Promise<GLTF> {
  let p = gltfCache.get(url);
  if (!p) {
    p = gltfLoader.loadAsync(url);
    gltfCache.set(url, p);
    p.catch(() => gltfCache.delete(url));
  }
  return p;
}

const binaryCache = new Map<string, Promise<ArrayBuffer>>();

/** Engine data assets (heightmaps, splatmaps, instance lists). Immutable per file name, so cached forever. */
export function loadBinary(url: string): Promise<ArrayBuffer> {
  let p = binaryCache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.arrayBuffer();
    });
    binaryCache.set(url, p);
    p.catch(() => binaryCache.delete(url));
  }
  return p;
}

/** Seeds the binary cache (the editor already holds the bytes it just committed). */
export function primeBinary(url: string, data: ArrayBuffer) {
  binaryCache.set(url, Promise.resolve(data));
}

export function loadText(url: string): Promise<string> {
  let p = textCache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.text();
    });
    textCache.set(url, p);
    p.catch(() => textCache.delete(url));
  }
  return p;
}

export function clearAssetCaches() {
  textureCache.clear();
  gltfCache.clear();
  textCache.clear();
}

/** Deterministic PRNG so scatter/particles look identical in the editor, renders and export. */
export function rng(seed: number) {
  let s = (Math.floor(seed) * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
