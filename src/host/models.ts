/**
 * Import-time model optimisation ("bake once, ship small"), run on every imported model:
 *
 *  1. Any format → GLB (FBX/OBJ/DAE/STL/PLY are converted in Chrome with three's loaders, animations kept).
 *  2. Clean-up: dedup (shared accessors/materials/textures), prune (unused data), weld (merge vertices),
 *     resample (drop redundant animation keys).
 *  3. Draw-call reduction for static models: flatten the hierarchy and join meshes that share a material.
 *  4. LODs: meshoptimizer simplification into LOD1/LOD2 children of every mesh node (skinned meshes keep
 *     their skin; the runtime switches by on-screen size).
 *  5. Vertex-cache/fetch reordering, quantisation (KHR_mesh_quantization) and meshopt compression
 *     (EXT_meshopt_compression), typically 4-10× smaller geometry.
 *  6. Textures above the size budget are downscaled and re-encoded as WebP (EXT_texture_webp) in Chrome.
 *
 * The result replaces the original file in the project (the source is kept next to it for re-optimising).
 */
import { Document, NodeIO, type Node as GNode, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { dedup, dequantize, flatten, join, meshopt, prune, quantize, reorder, resample, simplifyPrimitive, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

export interface ModelOptions {
  /** LOD reduction ratios (fraction of triangles kept per level). [] disables LODs. */
  lods: number[];
  /** Meshes below this many triangles get no LODs. */
  lodMinTriangles: number;
  /** Textures larger than this (px) are downscaled. */
  maxTextureSize: number;
  /** meshopt compression + quantisation. */
  compress: boolean;
  /** Join meshes of static models that share a material. */
  join: boolean;
}

export const DEFAULT_MODEL_OPTIONS: ModelOptions = { lods: [0.5, 0.2], lodMinTriangles: 800, maxTextureSize: 2048, compress: true, join: true };

export type ImageEncoder = (bytes: Uint8Array, mime: string, maxSize: number) => Promise<{ bytes: Uint8Array; width: number; height: number } | null>;

let ready: Promise<NodeIO> | null = null;
function io(): Promise<NodeIO> {
  ready ??= (async () => {
    await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
    return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  })();
  return ready;
}

function triangles(p: Primitive): number {
  const idx = p.getIndices();
  const pos = p.getAttribute('POSITION');
  return Math.floor((idx ? idx.getCount() : (pos?.getCount() ?? 0)) / 3);
}

/** Statistics of a GLB (after optimisation), stored in the asset's meta. */
export async function modelStats(buf: Uint8Array): Promise<Record<string, unknown>> {
  const doc = await (await io()).readBinary(buf);
  const root = doc.getRoot();
  let tris = 0;
  let prims = 0;
  const lodTris: number[] = [];
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const lvl = (node.getExtras() as { tkLod?: number }).tkLod ?? 0;
    let t = 0;
    for (const p of mesh.listPrimitives()) t += triangles(p);
    lodTris[lvl] = (lodTris[lvl] ?? 0) + t;
    if (lvl === 0) {
      tris += t;
      prims += mesh.listPrimitives().length;
    }
  }
  const textures = root.listTextures();
  let skinned = false;
  for (const n of root.listNodes()) if (n.getSkin()) skinned = true;
  return {
    triangles: tris,
    drawCalls: prims,
    lodTriangles: lodTris.map((v) => v ?? 0),
    lodLevels: lodTris.length,
    materials: root.listMaterials().length,
    textures: textures.length,
    textureSizes: textures.map((t) => t.getSize()?.join('x') ?? '?'),
    animations: root.listAnimations().map((a, i) => a.getName() || `animation_${i}`),
    skinned,
    bones: root.listSkins().reduce((n, s) => n + s.listJoints().length, 0),
    extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName),
  };
}

/**
 * One primitive per mesh node: multi-primitive meshes are split into child nodes, so every mesh the
 * runtime sees maps to exactly one node (and its extras). Then each mesh node is tagged with a LOD
 * key (tkLodKey) and level (tkLod).
 */
function splitAndTag(doc: Document) {
  const root = doc.getRoot();
  let k = 0;
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const prims = mesh.listPrimitives();
    for (let i = 1; i < prims.length; i++) {
      mesh.removePrimitive(prims[i]);
      const m = doc.createMesh(`${mesh.getName()}_p${i}`).addPrimitive(prims[i]).setWeights(mesh.getWeights());
      const child = doc.createNode(`${node.getName()}_p${i}`).setMesh(m).setExtras({ tkLod: 0, tkLodKey: `k${k++}` });
      const skin = node.getSkin();
      if (skin) child.setSkin(skin);
      node.addChild(child);
    }
    node.setExtras({ ...(node.getExtras() as object), tkLod: 0, tkLodKey: `k${k++}` });
  }
}

/** Adds LOD1..n children (simplified copies) under every mesh node with enough triangles. */
function generateLods(doc: Document, o: ModelOptions): number {
  let made = 0;
  const root = doc.getRoot();
  const nodes = root.listNodes().filter((n) => n.getMesh() && ((n.getExtras() as { tkLod?: number }).tkLod ?? 0) === 0);
  for (const node of nodes) {
    const mesh = node.getMesh()!;
    const base = mesh.listPrimitives().reduce((t, p) => t + triangles(p), 0);
    if (base < o.lodMinTriangles) continue;
    // skip morph-target meshes: simplification would break the targets
    if (mesh.listPrimitives().some((p) => p.listTargets().length)) continue;
    const key = (node.getExtras() as { tkLodKey?: string }).tkLodKey;
    let prev = base;
    o.lods.forEach((ratio, i) => {
      const lm = doc.createMesh(`${mesh.getName() || node.getName() || 'mesh'}_LOD${i + 1}`);
      let t = 0;
      for (const p of mesh.listPrimitives()) {
        const c = p.clone();
        // error grows with the level so silhouettes hold up at the distance the level is shown
        simplifyPrimitive(c, { simplifier: MeshoptSimplifier, ratio, error: 0.004 * (i + 1) ** 2, lockBorder: false });
        t += triangles(c);
        lm.addPrimitive(c);
      }
      if (t > prev * 0.85 || t === 0) {
        lm.listPrimitives().forEach((p) => p.dispose());
        lm.dispose();
        return;
      }
      prev = t;
      const child = doc.createNode(`${node.getName() || 'node'}_LOD${i + 1}`).setMesh(lm).setExtras({ tkLod: i + 1, tkLodKey: key });
      const skin = node.getSkin();
      if (skin) child.setSkin(skin);
      node.addChild(child);
      made++;
    });
  }
  return made;
}

export interface OptimizeResult {
  glb: Uint8Array;
  stats: Record<string, unknown>;
  report: string[];
}

export async function optimizeModel(input: Uint8Array, o: ModelOptions = DEFAULT_MODEL_OPTIONS, encodeImage?: ImageEncoder): Promise<OptimizeResult> {
  const nio = await io();
  const doc = await nio.readBinary(input);
  const root = doc.getRoot();
  const report: string[] = [];
  const before = (await modelStats(input)) as { triangles: number; drawCalls: number };
  // compressed input (already meshopt-decoded by the reader): dequantise so every step works on floats
  if (root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_quantization')) await doc.transform(dequantize());
  for (const ext of root.listExtensionsUsed()) if (ext.extensionName === 'EXT_meshopt_compression' || ext.extensionName === 'KHR_mesh_quantization') ext.dispose();
  const animated = root.listAnimations().length > 0;
  const skinned = root.listNodes().some((n) => n.getSkin());
  await doc.transform(dedup(), prune(), weld());
  if (animated) await doc.transform(resample());
  if (o.join && !animated && !skinned) {
    await doc.transform(flatten(), join({ keepNamed: false }), prune());
    report.push('static model: hierarchy flattened, meshes sharing a material joined');
  }
  splitAndTag(doc);
  if (o.lods.length) {
    const n = generateLods(doc, o);
    if (n) report.push(`${n} LOD mesh(es) generated (ratios ${o.lods.join(', ')})`);
  }
  // textures: downscale + WebP
  if (encodeImage) {
    let webp = false;
    for (const t of root.listTextures()) {
      const img = t.getImage();
      const size = t.getSize();
      const mime = t.getMimeType();
      if (!img || !size) continue;
      const big = Math.max(size[0], size[1]) > o.maxTextureSize;
      if (!big && (mime === 'image/webp' || img.byteLength < 200 * 1024)) continue;
      const r = await encodeImage(img, mime, o.maxTextureSize).catch(() => null);
      if (r && (big || r.bytes.byteLength < img.byteLength * 0.9)) {
        t.setImage(r.bytes).setMimeType('image/webp');
        if (t.getURI()) t.setURI(t.getURI().replace(/\.\w+$/, '.webp'));
        webp = true;
        report.push(`texture ${t.getName() || '?'} ${size.join('x')} ${mime} → ${r.width}x${r.height} webp`);
      }
    }
    if (webp) doc.createExtension(EXTTextureWebP).setRequired(true);
  }
  if (o.compress) {
    await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    report.push('meshopt compression + quantisation');
  }
  await doc.transform(prune());
  const glb = await nio.writeBinary(doc);
  const stats = await modelStats(glb);
  report.unshift(`${before.triangles} tris / ${before.drawCalls} draws → ${stats.triangles} tris / ${stats.drawCalls} draws, ${(input.byteLength / 1024).toFixed(0)} KB → ${(glb.byteLength / 1024).toFixed(0)} KB`);
  return { glb, stats, report };
}

export type { GNode };
