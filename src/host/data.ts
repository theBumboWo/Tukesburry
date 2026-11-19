/**
 * Engine data assets: terrain heightmaps/splatmaps and painted instance lists.
 *
 * Every edit (a brush stroke from the editor or an MCP call) reads the current data, applies a
 * deterministic core operation (core/terrain.ts — the editor previews with the very same code),
 * writes the result as a NEW immutable file and points the component at it, in one undoable
 * transaction. Undo simply restores the previous asset id. Unreferenced data files are cleaned up
 * on save once no undo step needs them.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Quaternion, Vector3 } from 'three';
import { NotFoundError, ValidationError } from '../core/engine';
import { worldMatrix } from '../core/math';
import { terrainHeight } from '../core/noise';
import {
  type BrushSettings, type Dab, type Heightmap, type InstanceList, INSTANCE_STRIDE, MAX_LAYERS, SCULPT_OPS, type SculptOp, type Splatmap,
  appendInstances, decodeHeightmap, densify, decodeInstances, decodeSplatmap, emptyInstances, emptySplatmap, encodeHeightmap, encodeInstances,
  encodeSplatmap, eraseInstances, heightmapFrom, instanceRow, paintSplat, resampleHeightmap, sampleHeight, sampleNormal, scatterInVolume,
  scatterOnSurface, sculpt, withLayers,
} from '../core/terrain';
import type { Asset, Scene, SceneObject, Vec3 } from '../core/types';
import type { Session } from './session';

const FOLDER = '.data';

export interface PointInput {
  points: Vec3[];
  /** "world" (default): points are world positions; "local": in the target object's space. */
  space?: 'world' | 'local';
}

export class DataOps {
  constructor(private session: Session) {}

  private get engine() {
    return this.session.engine;
  }

  // ───────────── files ─────────────

  async read(assetId: string | null | undefined): Promise<Buffer | null> {
    if (!assetId) return null;
    const a = this.engine.project.assets.find((x) => x.id === assetId);
    if (!a) return null;
    return readFile(this.session.assetPath(a));
  }

  /** Writes a new immutable data file and returns its (unregistered) asset record. */
  private async write(bytes: Uint8Array, ownerId: string, kind: 'height' | 'splat' | 'trees' | 'details' | 'instances', meta: Record<string, unknown>) {
    const dir = join(this.session.requireDir(), 'assets', FOLDER);
    await mkdir(dir, { recursive: true });
    const sha1 = createHash('sha1').update(bytes).digest('hex');
    const ext = kind === 'height' ? 'tkh' : kind === 'splat' ? 'tks' : 'tki';
    const safe = ownerId.replace(/[^\w-]+/g, '_');
    const file = `${FOLDER}/${safe}-${kind}-${sha1.slice(0, 12)}.${ext}`;
    await writeFile(join(this.session.requireDir(), 'assets', file), bytes);
    return { name: `${safe} ${kind}`, kind: 'data' as const, file, folder: FOLDER, bytes: bytes.byteLength, sha1, meta: { dataType: kind, ownerId, ...meta } };
  }

  /** Registers the data asset and points `component.prop` at it, as one undo step. */
  private commit(label: string, objectId: string, component: string, prop: string, asset: Omit<Asset, 'id'>) {
    const e = this.engine;
    return e.transact(label, () => {
      const existing = e.project.assets.find((a) => a.file === asset.file);
      const a = existing ?? e.registerAsset(asset);
      e.updateComponent({ objectId, component, props: { [prop]: a.id } });
      return a;
    });
  }

  /** Deletes data assets nobody references any more (not the project, not undo/redo). */
  async collectGarbage(): Promise<string[]> {
    const e = this.engine;
    const dead = e.project.assets.filter((a) => a.kind === 'data' && !e.references(a.id).length && !e.referencedInHistory(a.id));
    if (!dead.length) return [];
    const ids = new Set(dead.map((a) => a.id));
    e.project.assets = e.project.assets.filter((a) => !ids.has(a.id));
    for (const a of dead) await unlink(this.session.assetPath(a)).catch(() => undefined);
    return [...ids];
  }

  // ───────────── helpers ─────────────

  private object(objectId: string, type: string): { scene: Scene; object: SceneObject; props: Record<string, unknown> } {
    const { scene, object } = this.engine.findObject(objectId);
    const c = object.components.find((x) => x.type === type);
    if (!c) throw new ValidationError(`Object "${object.name}" has no ${type} component`);
    return { scene, object, props: c.props };
  }

  /** Converts input points into the object's local space. */
  private toLocal(scene: Scene, object: SceneObject, p: PointInput): Vec3[] {
    if (!Array.isArray(p.points) || !p.points.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new ValidationError('points must be [[x, y, z], ...]');
    if (p.space === 'local') return p.points;
    const inv = worldMatrix(scene, object).invert();
    return p.points.map((v) => new Vector3(...v).applyMatrix4(inv).toArray() as Vec3);
  }

  private localRadius(scene: Scene, object: SceneObject, r: number, space?: string) {
    if (space === 'local') return r;
    const s = new Vector3();
    worldMatrix(scene, object).decompose(new Vector3(), new Quaternion(), s);
    return r / Math.max(1e-6, Math.abs(s.x));
  }

  private brush(b: Partial<BrushSettings>, radius: number): BrushSettings {
    const strength = b.strength ?? 0.5;
    const hardness = b.hardness ?? 0.3;
    if (!(radius > 0)) throw new ValidationError('radius must be > 0');
    if (!Number.isFinite(strength) || !Number.isFinite(hardness)) throw new ValidationError('strength/hardness must be numbers');
    return { radius, strength, hardness: Math.min(1, Math.max(0, hardness)) };
  }

  // ───────────── terrain ─────────────

  async heightmap(objectId: string): Promise<{ h: Heightmap; size: [number, number]; props: Record<string, unknown>; baked: boolean }> {
    const { props } = this.object(objectId, 'terrain');
    const size = props.size as [number, number];
    const buf = await this.read(props.heightData as string);
    if (buf) return { h: decodeHeightmap(buf), size, props, baked: true };
    const tp = { size, height: props.height as number, noiseScale: props.noiseScale as number, octaves: props.octaves as number, seed: props.seed as number, flattenRadius: props.flattenRadius as number, flattenHeight: props.flattenHeight as number, ridge: props.ridge as number };
    const res = Math.max(9, Math.round(props.resolution as number) + 1);
    return { h: heightmapFrom(res, size, (x, z) => terrainHeight(tp, x, z)), size, props, baked: false };
  }

  async terrainInfo(objectId: string, samples?: Vec3[]) {
    const { scene, object } = this.object(objectId, 'terrain');
    const { h, size, props, baked } = await this.heightmap(objectId);
    let min = Infinity;
    let max = -Infinity;
    for (const v of h.data) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const pts = samples ? this.toLocal(scene, object, { points: samples }) : [];
    const trees = decodeOr(await this.read(props.treeData as string));
    const details = decodeOr(await this.read(props.detailData as string));
    return {
      objectId, size, resolution: h.res - 1, sculpted: baked, minHeight: min, maxHeight: max,
      layers: (props.layers as unknown[]).length, trees: trees.count, details: details.count,
      samples: pts.map((p) => ({ x: p[0], z: p[2], height: sampleHeight(h, size, p[0], p[2]), normal: sampleNormal(h, size, p[0], p[2]) })),
    };
  }

  /** Bakes the procedural generator (current noise props, optionally a new resolution) into a heightmap. */
  async terrainGenerate(a: { objectId: string; resolution?: number; noise?: Record<string, unknown> }) {
    const { props } = this.object(a.objectId, 'terrain');
    if (a.noise) this.engine.updateComponent({ objectId: a.objectId, component: 'terrain', props: a.noise });
    const res = Math.round(a.resolution ?? (props.resolution as number));
    if (res < 8 || res > 1024) throw new ValidationError('resolution must be 8..1024');
    const tp = { size: props.size as [number, number], height: props.height as number, noiseScale: props.noiseScale as number, octaves: props.octaves as number, seed: props.seed as number, flattenRadius: props.flattenRadius as number, flattenHeight: props.flattenHeight as number, ridge: props.ridge as number };
    const h = heightmapFrom(res + 1, tp.size, (x, z) => terrainHeight(tp, x, z));
    const asset = await this.write(encodeHeightmap(h), a.objectId, 'height', { res: h.res });
    return this.engine.transact('generate terrain', () => {
      this.engine.updateComponent({ objectId: a.objectId, component: 'terrain', props: { resolution: res } });
      return this.commit('generate terrain', a.objectId, 'terrain', 'heightData', asset);
    });
  }

  async terrainResize(a: { objectId: string; resolution: number }) {
    const { h, size } = await this.heightmap(a.objectId);
    const res = Math.round(a.resolution);
    if (res < 8 || res > 1024) throw new ValidationError('resolution must be 8..1024');
    const r = resampleHeightmap(h, size, res + 1);
    const asset = await this.write(encodeHeightmap(r), a.objectId, 'height', { res: r.res });
    return this.engine.transact('resize terrain', () => {
      this.engine.updateComponent({ objectId: a.objectId, component: 'terrain', props: { resolution: res } });
      return this.commit('resize terrain', a.objectId, 'terrain', 'heightData', asset);
    });
  }

  async terrainSculpt(a: PointInput & { objectId: string; op: SculptOp; radius: number; strength?: number; hardness?: number; target?: number; noiseScale?: number; seed?: number; spacing?: number }) {
    if (!SCULPT_OPS.includes(a.op)) throw new ValidationError(`op must be one of ${SCULPT_OPS.join(', ')}`);
    const { scene, object } = this.object(a.objectId, 'terrain');
    const { h, size } = await this.heightmap(a.objectId);
    const local = this.toLocal(scene, object, a);
    const dabs = densify(local.map((p) => ({ x: p[0], z: p[2] })), (a.spacing ?? 0.25) * a.radius);
    const radius = this.localRadius(scene, object, a.radius, a.space);
    const o = { ...this.brush(a, radius), op: a.op, noiseScale: a.noiseScale, seed: a.seed };
    // flatten: to the height under the first point; set: to target (world → local)
    let target = a.target;
    if (a.op === 'flatten' && target === undefined) target = sampleHeight(h, size, dabs[0].x, dabs[0].z);
    else if (target !== undefined && a.space !== 'local') target = new Vector3(0, target, 0).applyMatrix4(worldMatrix(scene, object).invert()).y;
    const rect = sculpt(h, size, dabs, { ...o, target: target ?? 0 });
    const asset = await this.write(encodeHeightmap(h), a.objectId, 'height', { res: h.res });
    const committed = this.commit(`sculpt terrain (${a.op})`, a.objectId, 'terrain', 'heightData', asset);
    return { asset: committed, rect, dabs: dabs.length };
  }

  async splatmap(objectId: string): Promise<Splatmap> {
    const { props } = this.object(objectId, 'terrain');
    const layers = Math.max(1, (props.layers as unknown[]).length);
    const buf = await this.read(props.splatData as string);
    const { h } = await this.heightmap(objectId);
    const s = buf ? decodeSplatmap(buf) : emptySplatmap(Math.min(512, h.res), layers);
    return s.layers === layers ? s : withLayers(s, layers);
  }

  async terrainPaint(a: PointInput & { objectId: string; layer: number; radius: number; strength?: number; hardness?: number; spacing?: number }) {
    const { scene, object, props } = this.object(a.objectId, 'terrain');
    const layers = (props.layers as unknown[]).length;
    if (!layers) throw new ValidationError('The terrain has no texture layers yet: set "layers" with component_update first');
    if (!(a.layer >= 0 && a.layer < Math.min(layers, MAX_LAYERS))) throw new ValidationError(`layer must be 0..${layers - 1}`);
    const s = await this.splatmap(a.objectId);
    const local = this.toLocal(scene, object, a);
    const dabs = densify(local.map((p) => ({ x: p[0], z: p[2] })), (a.spacing ?? 0.25) * a.radius);
    paintSplat(s, props.size as [number, number], dabs, Math.round(a.layer), this.brush(a, this.localRadius(scene, object, a.radius, a.space)));
    const asset = await this.write(encodeSplatmap(s), a.objectId, 'splat', { res: s.res, layers: s.layers });
    return { asset: this.commit('paint terrain', a.objectId, 'terrain', 'splatData', asset), dabs: dabs.length };
  }

  /** Tree / detail brush on a terrain (instances store a height offset: they always sit on the surface). */
  async terrainPlace(a: PointInput & {
    objectId: string; set: 'trees' | 'details'; prototype: number; radius: number; density?: number; spacing?: number;
    scaleMin?: number; scaleMax?: number; randomYaw?: boolean; seed?: number; erase?: boolean; maxSlope?: number;
  }) {
    const { scene, object, props } = this.object(a.objectId, 'terrain');
    const set = a.set === 'details' ? 'details' : 'trees';
    const protos = props[set] as unknown[];
    if (!a.erase && !(a.prototype >= 0 && a.prototype < protos.length)) throw new ValidationError(`prototype must be 0..${protos.length - 1} (add prototypes to terrain.${set} first)`);
    const prop = set === 'trees' ? 'treeData' : 'detailData';
    let list = decodeOr(await this.read(props[prop] as string));
    const local = this.toLocal(scene, object, a);
    const radius = this.localRadius(scene, object, a.radius, a.space);
    if (a.erase) list = eraseInstances(list, local.map((p) => ({ x: p[0], y: 0, z: p[2], radius })), a.prototype >= 0 ? a.prototype : null, true);
    else {
      const { h, size } = await this.heightmap(a.objectId);
      const maxSlope = Math.cos((((a.maxSlope ?? 40) as number) * Math.PI) / 180);
      const rows = scatterOnSurface(list, local.map((p) => ({ x: p[0], z: p[2] })), {
        density: a.density ?? (set === 'trees' ? 2 : 40), radius, spacing: a.spacing ?? (set === 'trees' ? 3 : 0.3),
        scaleMin: a.scaleMin ?? 0.8, scaleMax: a.scaleMax ?? 1.2, randomYaw: a.randomYaw ?? true, alignToNormal: 0, prototype: Math.round(a.prototype), seed: a.seed ?? Date.now() % 100000,
      }, (x, z) => {
        if (Math.abs(x) > size[0] / 2 || Math.abs(z) > size[1] / 2) return null;
        const n = sampleNormal(h, size, x, z);
        return n[1] < maxSlope ? null : { y: 0, normal: n };
      });
      list = appendInstances(list, rows);
    }
    const asset = await this.write(encodeInstances(list), a.objectId, set, { count: list.count });
    return { asset: this.commit(`${a.erase ? 'erase' : 'paint'} ${set}`, a.objectId, 'terrain', prop, asset), count: list.count };
  }

  // ───────────── instancer ─────────────

  private async instanceList(objectId: string): Promise<{ list: InstanceList; props: Record<string, unknown>; scene: Scene; object: SceneObject }> {
    const { scene, object, props } = this.object(objectId, 'instancer');
    if (props.mode !== 'painted') throw new ValidationError('The instancer is in "volume" mode; set mode "painted" to place instances by hand');
    return { list: decodeOr(await this.read(props.data as string)), props, scene, object };
  }

  private async saveInstances(objectId: string, list: InstanceList, label: string) {
    const asset = await this.write(encodeInstances(list), objectId, 'instances', { count: list.count });
    return { asset: this.commit(label, objectId, 'instancer', 'data', asset), count: list.count };
  }

  /** Adds explicit instances: [{position, yaw? (degrees), scale?, prototype?, normal?, align?}]. */
  async instancesAdd(a: { objectId: string; instances?: { position: Vec3; yaw?: number; scale?: number | Vec3; prototype?: number; normal?: Vec3; align?: number }[]; rows?: number[][]; space?: 'world' | 'local' }) {
    const { list, props, scene, object } = await this.instanceList(a.objectId);
    const nProto = (props.prototypes as unknown[]).length;
    // raw instancer-local rows [prototype, x, y, z, qx, qy, qz, qw, sx, sy, sz] (the editor's mesh-surface brush)
    if (a.rows) {
      if (!Array.isArray(a.rows) || !a.rows.length) throw new ValidationError('rows: provide at least one row');
      for (const r of a.rows) {
        if (!Array.isArray(r) || r.length !== INSTANCE_STRIDE || !r.every(Number.isFinite)) throw new ValidationError(`each row must be ${INSTANCE_STRIDE} finite numbers`);
        if (r[0] < 0 || Math.round(r[0]) >= nProto) throw new ValidationError(`prototype ${r[0]} out of range 0..${nProto - 1}`);
      }
      return this.saveInstances(a.objectId, appendInstances(list, a.rows), 'paint instances');
    }
    if (!Array.isArray(a.instances) || !a.instances.length) throw new ValidationError('instances: provide at least one {position}');
    const pos = this.toLocal(scene, object, { points: a.instances.map((i) => i.position), space: a.space });
    const rows = a.instances.map((i, k) => {
      const pi = Math.round(i.prototype ?? 0);
      if (pi < 0 || pi >= nProto) throw new ValidationError(`prototype ${pi} out of range 0..${nProto - 1}`);
      const s = i.scale ?? 1;
      const row = instanceRow(pi, pos[k], ((i.yaw ?? 0) * Math.PI) / 180, i.normal ?? [0, 1, 0], i.align ?? 0, typeof s === 'number' ? s : 1);
      if (Array.isArray(s)) [row[8], row[9], row[10]] = s;
      return row;
    });
    return this.saveInstances(a.objectId, appendInstances(list, rows), 'add instances');
  }

  /**
   * Brush scatter for agents: "surface" drops points onto a terrain (terrainObjectId) inside the
   * brush disc; "volume" fills spheres around the points.
   */
  async instancesScatter(a: PointInput & { objectId: string; mode: 'surface' | 'volume'; terrainObjectId?: string; radius: number; density?: number; spacing?: number; scaleMin?: number; scaleMax?: number; randomYaw?: boolean; alignToNormal?: number; prototype?: number; seed?: number; maxSlope?: number }) {
    const { list, props, scene, object } = await this.instanceList(a.objectId);
    const nProto = (props.prototypes as unknown[]).length;
    const pi = Math.round(a.prototype ?? 0);
    if (pi < 0 || pi >= nProto) throw new ValidationError(`prototype ${pi} out of range 0..${nProto - 1}`);
    const radius = this.localRadius(scene, object, a.radius, a.space);
    // a stroke: fill the gaps between points (volume strokes keep their own heights)
    const raw = this.toLocal(scene, object, a);
    const local: Vec3[] = a.mode === 'volume' ? raw : densify(raw.map((p) => ({ x: p[0], z: p[2] })), radius * 0.5).map((d) => [d.x, 0, d.z]);
    const o = { density: a.density ?? 4, radius, spacing: a.spacing ?? 0.5, scaleMin: a.scaleMin ?? 0.8, scaleMax: a.scaleMax ?? 1.2, randomYaw: a.randomYaw ?? true, alignToNormal: a.alignToNormal ?? 0, prototype: pi, seed: a.seed ?? Date.now() % 100000 };
    let rows: number[][];
    if (a.mode === 'volume') rows = scatterInVolume(local.map((p) => ({ x: p[0], y: p[1], z: p[2] })), o);
    else {
      if (!a.terrainObjectId) throw new ValidationError('surface scatter over MCP needs terrainObjectId (the editor brush also paints on any mesh)');
      const t = this.engine.findObject(a.terrainObjectId);
      const { h, size } = await this.heightmap(a.terrainObjectId);
      // instancer-local ↔ terrain-local
      const toT = worldMatrix(t.scene, t.object).invert().multiply(worldMatrix(scene, object));
      const fromT = toT.clone().invert();
      const maxSlope = Math.cos(((a.maxSlope ?? 90) * Math.PI) / 180);
      const v = new Vector3();
      rows = scatterOnSurface(list, local.map((p) => ({ x: p[0], z: p[2] })), o, (x, z) => {
        v.set(x, 0, z).applyMatrix4(toT);
        if (Math.abs(v.x) > size[0] / 2 || Math.abs(v.z) > size[1] / 2) return null;
        const n = sampleNormal(h, size, v.x, v.z);
        if (n[1] < maxSlope) return null;
        v.y = sampleHeight(h, size, v.x, v.z);
        v.applyMatrix4(fromT);
        return { y: v.y, normal: n };
      });
    }
    return this.saveInstances(a.objectId, appendInstances(list, rows), 'scatter instances');
  }

  async instancesErase(a: PointInput & { objectId: string; radius: number; prototype?: number; ignoreHeight?: boolean }) {
    const { list, scene, object } = await this.instanceList(a.objectId);
    const local = this.toLocal(scene, object, a);
    const radius = this.localRadius(scene, object, a.radius, a.space);
    const out = eraseInstances(list, local.map((p) => ({ x: p[0], y: p[1], z: p[2], radius })), a.prototype ?? null, a.ignoreHeight ?? true);
    return { removed: list.count - out.count, ...(await this.saveInstances(a.objectId, out, 'erase instances')) };
  }

  async instancesClear(a: { objectId: string }) {
    await this.instanceList(a.objectId);
    return this.saveInstances(a.objectId, emptyInstances(), 'clear instances');
  }

  async instancesInfo(a: { objectId: string }) {
    const { list, props } = await this.instanceList(a.objectId).catch(async () => {
      const { props: p } = this.object(a.objectId, 'instancer');
      return { list: emptyInstances(), props: p };
    });
    const per = new Array((props.prototypes as unknown[]).length).fill(0);
    for (let i = 0; i < list.count; i++) per[Math.round(list.data[i * INSTANCE_STRIDE])] = (per[Math.round(list.data[i * INSTANCE_STRIDE])] ?? 0) + 1;
    return { objectId: a.objectId, mode: props.mode, count: props.mode === 'painted' ? list.count : props.count, perPrototype: per };
  }

  /** Raw bytes of an object's data (editor preview needs the exact current state). */
  async raw(objectId: string, component: string, prop: string) {
    const { props } = this.object(objectId, component);
    const id = props[prop] as string | null;
    if (!id) throw new NotFoundError('Data', `${objectId}.${component}.${prop}`);
    return this.read(id);
  }
}

function decodeOr(buf: Buffer | null): InstanceList {
  return buf ? decodeInstances(buf) : emptyInstances();
}
