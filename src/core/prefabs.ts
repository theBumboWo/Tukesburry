import type { Prefab, SceneObject } from './types';

/** Separator in ids of objects that come from a prefab: "<instanceId>/<prefabObjectId>". */
export const PREFAB_SEP = '/';

/**
 * Expands prefab instances into plain objects for building a scene: the prefab root's components
 * join the instance object, the other prefab objects become (virtual) children with path ids.
 * Nested prefabs expand recursively (depth-limited). The project document is never changed.
 */
export function expandPrefabs(objects: SceneObject[], prefabs: Prefab[], depth = 0): SceneObject[] {
  if (!prefabs.length || !objects.some((o) => o.prefabId)) return objects;
  const out: SceneObject[] = [];
  for (const o of objects) {
    const p = o.prefabId ? prefabs.find((x) => x.id === o.prefabId) : undefined;
    if (!p || depth > 8) {
      out.push(o);
      continue;
    }
    const [root, ...rest] = p.objects;
    const types = new Set(o.components.map((c) => c.type));
    out.push({ ...o, prefabId: null, components: [...o.components, ...(root?.components ?? []).filter((c) => !types.has(c.type))] });
    const map = new Map(p.objects.map((x) => [x.id, x === root ? o.id : `${o.id}${PREFAB_SEP}${x.id}`]));
    const inner = rest.map((x) => ({
      ...x,
      id: map.get(x.id)!,
      parentId: x.parentId ? (map.get(x.parentId) ?? o.id) : o.id,
      components: x.components.map((c) => ({ ...c, props: remapRefs(c.props, map) })),
    }));
    out.push(...expandPrefabs(inner, prefabs, depth + 1));
  }
  return out;
}

function remapRefs(props: Record<string, unknown>, map: Map<string, string>) {
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'string' && map.has(v)) {
      out[k] = map.get(v);
      changed = true;
    } else out[k] = v;
  }
  return changed ? out : props;
}

/** The scene object an expanded (virtual) prefab object belongs to. */
export function ownerId(id: string): string {
  const i = id.indexOf(PREFAB_SEP);
  return i < 0 ? id : id.slice(0, i);
}
