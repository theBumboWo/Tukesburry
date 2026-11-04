import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { Scene, SceneObject, Transform, Vec3 } from './types';

const D2R = MathUtils.DEG2RAD;
const R2D = MathUtils.RAD2DEG;

export function transformToMatrix(t: Transform): Matrix4 {
  const q = new Quaternion().setFromEuler(new Euler(t.rotation[0] * D2R, t.rotation[1] * D2R, t.rotation[2] * D2R, 'XYZ'));
  return new Matrix4().compose(new Vector3(...t.position), q, new Vector3(...t.scale));
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

export function matrixToTransform(m: Matrix4): Transform {
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  m.decompose(p, q, s);
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return {
    position: [round(p.x), round(p.y), round(p.z)],
    rotation: [round(e.x * R2D), round(e.y * R2D), round(e.z * R2D)],
    scale: [round(s.x), round(s.y), round(s.z)],
  };
}

export function worldMatrix(scene: Scene, obj: SceneObject): Matrix4 {
  const chain: SceneObject[] = [];
  let cur: SceneObject | undefined = obj;
  let guard = 0;
  while (cur && guard++ < 1000) {
    chain.unshift(cur);
    cur = cur.parentId ? scene.objects.find((o) => o.id === cur!.parentId) : undefined;
  }
  const m = new Matrix4();
  for (const o of chain) m.multiply(transformToMatrix(o.transform));
  return m;
}

export function worldPosition(scene: Scene, obj: SceneObject): Vec3 {
  const v = new Vector3().setFromMatrixPosition(worldMatrix(scene, obj));
  return [v.x, v.y, v.z];
}

/**
 * Rotation (degrees, local to the parent) that makes `obj` face `target`.
 * Cameras look down -Z (three.js convention); other objects face +Z.
 */
export function lookAtRotation(scene: Scene, obj: SceneObject, target: Vec3, cameraConvention: boolean): Vec3 {
  const eye = new Vector3(...worldPosition(scene, obj));
  const tgt = new Vector3(...target);
  const m = new Matrix4();
  if (cameraConvention) m.lookAt(eye, tgt, new Vector3(0, 1, 0));
  else m.lookAt(tgt, eye, new Vector3(0, 1, 0));
  const worldQ = new Quaternion().setFromRotationMatrix(m);
  let localQ = worldQ;
  if (obj.parentId) {
    const parent = scene.objects.find((o) => o.id === obj.parentId);
    if (parent) {
      const pq = new Quaternion();
      worldMatrix(scene, parent).decompose(new Vector3(), pq, new Vector3());
      localQ = pq.invert().multiply(worldQ);
    }
  }
  const e = new Euler().setFromQuaternion(localQ, 'XYZ');
  return [round(e.x * R2D), round(e.y * R2D), round(e.z * R2D)];
}
