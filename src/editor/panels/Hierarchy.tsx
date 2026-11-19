import { useMemo, useState } from 'react';
import type { SceneObject } from '../../core/types';
import { copySelection, createMenu, createPrefabFromSelection, deleteSelection, duplicateSelection, groupSelection, paste, setActiveCamera, setProp, unpackSelection, viewports } from '../commands';
import { Icon, objectIcon } from '../icons';
import { batch, cmd, currentScene, setState, useStore } from '../store';
import { DRAG_MIME, IconButton, SearchField } from '../ui/controls';
import { anchorOf, openContextMenu, openMenu, type MenuItem } from '../ui/overlay';
import { Tree, type TreeNode } from '../ui/tree';

export function Hierarchy() {
  const scene = useStore((s) => currentScene(s));
  const selection = useStore((s) => s.selection);
  const inspect = useStore((s) => s.inspect);
  const [filter, setFilter] = useState('');
  const [renameId, setRenameId] = useState<string | null>(null);

  const nodes = useMemo<TreeNode[]>(() => {
    if (!scene) return [];
    const build = (pid: string | null): TreeNode[] =>
      scene.objects.filter((o) => o.parentId === pid).map((o) => ({
        id: o.id,
        label: o.name,
        // prefab instances show the prefab icon (Unity's blue cube)
        icon: o.prefabId ? 'cube' : objectIcon(o.components.map((c) => c.type)),
        dim: !o.enabled,
        accent: !!o.prefabId,
        children: build(o.id),
        right: (
          <button className={`row-eye${o.visible ? '' : ' off'}`} tabIndex={-1} title={o.visible ? 'Hide' : 'Show'} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => {
            e.stopPropagation();
            setProp(o.id, 'visible', !o.visible);
          }}><Icon name={o.visible ? 'eye' : 'eyeOff'} size={12} /></button>
        ),
      }));
    return [{ id: `scene:${scene.id}`, label: scene.name, icon: 'scene', bold: true, draggable: false, children: build(null) }];
  }, [scene]);

  if (!scene) return <div className="empty-state">No scene open.</div>;
  const sceneNode = `scene:${scene.id}`;
  const sel = inspect?.kind === 'scene' ? [sceneNode] : selection;

  const menuFor = (id: string | null): MenuItem[] => {
    const o = id && id !== sceneNode ? scene.objects.find((x) => x.id === id) : null;
    const items: MenuItem[] = [];
    if (o) {
      items.push(
        { label: 'Copy', shortcut: 'Ctrl+C', action: copySelection },
        { label: 'Paste', shortcut: 'Ctrl+V', action: paste },
        { separator: true },
        { label: 'Rename', shortcut: 'F2', action: () => setRenameId(o.id) },
        { label: 'Duplicate', shortcut: 'Ctrl+D', action: duplicateSelection },
        { label: 'Delete', shortcut: 'Delete', action: deleteSelection },
        { separator: true },
        { label: 'Group Selection', action: groupSelection },
        { label: 'Frame Selected', shortcut: 'F', action: () => viewports.scene?.frameSelection() },
      );
      if (o.components.some((c) => c.type === 'camera')) items.push({ label: 'Set as Active Camera', icon: 'camera', disabled: scene.activeCameraId === o.id, action: setActiveCamera });
      items.push({ separator: true });
      if (o.prefabId) items.push({ label: 'Unpack Prefab', icon: 'cube', action: unpackSelection });
      else items.push({ label: 'Create Prefab', icon: 'cube', action: createPrefabFromSelection });
      if (o.parentId) items.push({ label: 'Unparent', action: () => cmd('reparentObject', { objectId: o.id, parentId: null }) });
      items.push({ separator: true }, { header: 'Create Child' });
    } else items.push({ label: 'Paste', shortcut: 'Ctrl+V', action: paste }, { separator: true });
    items.push(...createMenu(o?.id ?? null));
    return items;
  };

  const onDrop = async (ids: string[], target: string | null, pos: 'before' | 'inside' | 'after', e: React.DragEvent) => {
    // materials dragged from the Project window onto an object assign the material
    const ext = e.dataTransfer.getData(DRAG_MIME);
    if (ext) {
      const d = JSON.parse(ext) as { kind: string; id: string };
      const o = target ? scene.objects.find((x) => x.id === target) : null;
      if (d.kind === 'material' && o) {
        const comp = o.components.find((c) => c.type === 'mesh' || c.type === 'path') ?? o.components.find((c) => c.type === 'model');
        if (comp) cmd('updateComponent', { objectId: o.id, component: comp.id, props: { [comp.type === 'model' ? 'materialOverrideId' : 'materialId']: d.id } });
      }
      return;
    }
    if (!ids.length) return;
    const tgt = target && target !== sceneNode ? scene.objects.find((x) => x.id === target) : null;
    let parentId: string | null = null;
    let index: number | undefined;
    if (tgt && pos === 'inside') parentId = tgt.id;
    else if (tgt) {
      parentId = tgt.parentId;
      const siblings = scene.objects.filter((o) => o.parentId === parentId && !ids.includes(o.id));
      const i = siblings.indexOf(tgt);
      index = pos === 'before' ? i : i + 1;
    }
    await batch(ids.map((id, k) => ({ method: 'reparentObject', args: { objectId: id, parentId, index: index === undefined ? undefined : index + k, keepWorldTransform: true } })), 'reparent').catch(() => undefined);
  };

  return (
    <div className="panel-col">
      <div className="ptool">
        <button className="ibtn" title="Create" aria-label="Create" onClick={(e) => openMenu(anchorOf(e.currentTarget), createMenu(null))}><Icon name="plus" size={13} /><Icon name="chevronDown" size={9} /></button>
        <SearchField value={filter} onChange={setFilter} placeholder="Search" />
        <IconButton icon="more" title="Scene options" onClick={(e) => openContextMenu(e, menuFor(sceneNode))} />
      </div>
      <Tree
        ariaLabel="Hierarchy"
        nodes={nodes}
        selected={sel}
        filter={filter}
        storageKey={`hier-${scene.id}`}
        dragMime="application/x-tk-object"
        acceptExternal={(e) => e.dataTransfer.types.includes(DRAG_MIME)}
        renameId={renameId}
        onRenameDone={() => setRenameId(null)}
        onSelect={(ids) => {
          if (ids.includes(sceneNode)) setState({ selection: [], inspect: { kind: 'scene', id: scene.id } });
          else setState({ selection: ids, inspect: null });
        }}
        onActivate={(id) => (id === sceneNode ? setState({ inspect: { kind: 'scene', id: scene.id } }) : viewports.scene?.frameSelection())}
        onRename={(id, name) => (id === sceneNode ? cmd('updateScene', { sceneId: scene.id, name }) : cmd('updateObject', { objectId: id, name }))}
        onDelete={(ids) => !ids.includes(sceneNode) && deleteSelection()}
        onDuplicate={() => duplicateSelection()}
        onDrop={onDrop}
        onContextMenu={(id, e) => openContextMenu(e, menuFor(id))}
        emptyText="No objects"
      />
    </div>
  );
}

export type { SceneObject };
