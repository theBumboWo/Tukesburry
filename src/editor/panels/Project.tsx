import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project as ProjectDoc } from '../../core/types';
import { addToInstancer, createClipFor, createMaterial, importAssets, openScene, pickAndImport, placeInScene, showPanel } from '../commands';
import { ASSET_ICON, Icon, type IconName } from '../icons';
import { materialPreview } from '../preview';
import { api, batch, cmd, desktop, getState, setState, useStore } from '../store';
import { DRAG_MIME, SearchField } from '../ui/controls';
import { confirmDialog, openContextMenu, promptDialog, type MenuItem } from '../ui/overlay';
import { Tree, type TreeNode } from '../ui/tree';

type Kind = 'folder' | 'asset' | 'material' | 'scene' | 'clip' | 'uicomponent' | 'prefab';
interface Item {
  key: string;
  kind: Kind;
  id: string;
  name: string;
  icon: IconName;
  thumb?: string;
  sub?: string;
}

const VIRTUAL: { id: string; label: string; icon: IconName }[] = [
  { id: 'v:scenes', label: 'Scenes', icon: 'scene' },
  { id: 'v:materials', label: 'Materials', icon: 'material' },
  { id: 'v:animations', label: 'Animations', icon: 'clip' },
  { id: 'v:ui', label: 'UI Components', icon: 'ui' },
  { id: 'v:prefabs', label: 'Prefabs', icon: 'cube' },
];

/** Engine-managed folders (terrain/instance data, original model files) stay out of the browser. */
const hidden = (folder: string) => folder.split('/').some((p) => p.startsWith('.'));

function folderTree(paths: string[]): TreeNode[] {
  const root: TreeNode[] = [];
  const map = new Map<string, TreeNode>();
  for (const p of [...new Set(paths)].sort()) {
    const parts = p.split('/');
    let acc = '';
    let level = root;
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let n = map.get(acc);
      if (!n) {
        n = { id: `f:${acc}`, label: part, icon: 'folder', children: [] };
        map.set(acc, n);
        level.push(n);
      }
      level = n.children!;
    }
  }
  return root;
}

function itemsFor(project: ProjectDoc, folder: string, extra: string[], q: string, thumbs: Record<string, string>): Item[] {
  const all: Item[] = [];
  const assetItem = (a: ProjectDoc['assets'][number]): Item => ({ key: `asset:${a.id}`, kind: 'asset', id: a.id, name: a.name, icon: ASSET_ICON[a.kind], thumb: a.kind === 'texture' ? `/project-assets/${a.file}` : undefined, sub: a.kind });
  const matItem = (m: ProjectDoc['materials'][number]): Item => ({ key: `material:${m.id}`, kind: 'material', id: m.id, name: m.name, icon: 'material', thumb: thumbs[m.id], sub: 'material' });
  const sceneItem = (s: ProjectDoc['scenes'][number]): Item => ({ key: `scene:${s.id}`, kind: 'scene', id: s.id, name: s.name, icon: 'scene', sub: 'scene' });
  const clipItem = (c: ProjectDoc['animations'][number]): Item => ({ key: `clip:${c.id}`, kind: 'clip', id: c.id, name: c.name, icon: 'clip', sub: 'animation' });
  const uiItem = (c: ProjectDoc['site']['uiComponents'][number]): Item => ({ key: `uicomponent:${c.id}`, kind: 'uicomponent', id: c.id, name: c.name, icon: 'ui', sub: 'ui component' });
  const prefabItem = (p: ProjectDoc['prefabs'][number]): Item => ({ key: `prefab:${p.id}`, kind: 'prefab', id: p.id, name: p.name, icon: 'cube', sub: 'prefab' });
  if (q) {
    all.push(...project.scenes.map(sceneItem), ...project.materials.map(matItem), ...project.animations.map(clipItem), ...project.site.uiComponents.map(uiItem), ...project.prefabs.map(prefabItem), ...project.assets.filter((a) => !hidden(a.folder)).map(assetItem));
    return all.filter((i) => i.name.toLowerCase().includes(q.toLowerCase()));
  }
  if (folder === 'v:scenes') return project.scenes.map(sceneItem);
  if (folder === 'v:materials') return project.materials.map(matItem);
  if (folder === 'v:animations') return project.animations.map(clipItem);
  if (folder === 'v:ui') return project.site.uiComponents.map(uiItem);
  if (folder === 'v:prefabs') return project.prefabs.map(prefabItem);
  const path = folder.replace(/^f:/, '');
  const folders = [...new Set([...project.assets.map((a) => a.folder), ...extra].filter((f) => f && !hidden(f)))];
  const sub = new Set<string>();
  for (const f of folders) {
    if (path === '' ? true : f.startsWith(`${path}/`)) {
      const rest = path === '' ? f : f.slice(path.length + 1);
      if (rest) sub.add(rest.split('/')[0]);
    }
  }
  if (path === '') all.push(...VIRTUAL.map((v) => ({ key: v.id, kind: 'folder' as Kind, id: v.id, name: v.label, icon: v.icon })));
  all.push(...[...sub].sort().map((s) => ({ key: `f:${path ? `${path}/` : ''}${s}`, kind: 'folder' as Kind, id: `f:${path ? `${path}/` : ''}${s}`, name: s, icon: 'folder' as IconName })));
  all.push(...project.assets.filter((a) => a.folder === path).map(assetItem));
  return all;
}

export function ProjectPanel() {
  const project = useStore((s) => s.project);
  const dir = useStore((s) => s.dir);
  const folder = useStore((s) => s.assetFolder) || 'f:';
  const extra = useStore((s) => s.extraFolders);
  const inspect = useStore((s) => s.inspect);
  const [q, setQ] = useState('');
  const [size, setSize] = useState(() => Number(localStorage.getItem('tk-project-size') ?? 72));
  const [sel, setSel] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const grid = useRef<HTMLDivElement>(null);

  // material previews for the visible folder
  useEffect(() => {
    if (!project || (folder !== 'v:materials' && !q)) return;
    let live = true;
    (async () => {
      for (const m of project.materials) {
        const url = await materialPreview(project, m, 128).catch(() => null);
        if (!live) return;
        if (url) setThumbs((t) => (t[m.id] === url ? t : { ...t, [m.id]: url }));
      }
    })();
    return () => {
      live = false;
    };
  }, [project?.materials, folder, q]);

  const items = useMemo(() => (project ? itemsFor(project, folder, extra, q, thumbs) : []), [project, folder, extra, q, thumbs]);
  useEffect(() => {
    if (!inspect || !('id' in inspect)) return;
    const k = `${inspect.kind}:${inspect.id}`;
    if (items.some((i) => i.key === k)) setSel(k);
  }, [inspect]);

  if (!project) return null;
  const assetFolders = [...project.assets.map((a) => a.folder), ...extra].filter((f) => f && !hidden(f));
  const treeNodes: TreeNode[] = [{ id: 'f:', label: 'Assets', icon: 'folder', bold: true, children: [...VIRTUAL.map((v) => ({ id: v.id, label: v.label, icon: v.icon, container: false })), ...folderTree(assetFolders)] }];
  const goFolder = (id: string) => {
    setState({ assetFolder: id === 'f:' ? '' : id });
    setSel(null);
    setQ('');
  };
  const realFolder = folder.startsWith('f:') ? folder.slice(2) : '';

  const choose = (it: Item) => {
    setSel(it.key);
    if (it.kind === 'folder') return;
    setState({ inspect: { kind: it.kind as 'asset', id: it.id } });
  };
  const open = (it: Item) => {
    if (it.kind === 'folder') return goFolder(it.id);
    if (it.kind === 'scene') return openScene(it.id);
    if (it.kind === 'clip') {
      const c = project.animations.find((x) => x.id === it.id);
      if (c) setState({ sceneId: c.sceneId, clipId: c.id, time: 0 });
      return showPanel('animation');
    }
    if (it.kind === 'uicomponent') {
      setState({ uiTarget: { componentId: it.id } });
      return showPanel('uicanvas');
    }
    if (it.kind === 'prefab' || (it.kind === 'asset' && project.assets.find((x) => x.id === it.id)?.kind === 'model')) return placeInScene(it.kind as 'prefab', it.id);
    setState({ inspect: { kind: it.kind as 'asset', id: it.id } });
    showPanel('inspector', false);
  };
  const rename = async (it: Item) => {
    const name = await promptDialog(`Rename ${it.kind === 'folder' ? 'folder' : it.sub ?? ''}`, it.name, { label: 'Name' });
    if (!name || name === it.name) return;
    if (it.kind === 'asset') cmd('updateAsset', { assetId: it.id, name });
    if (it.kind === 'material') cmd('updateMaterial', { materialId: it.id, name });
    if (it.kind === 'scene') cmd('updateScene', { sceneId: it.id, name });
    if (it.kind === 'clip') cmd('updateClip', { clipId: it.id, name });
    if (it.kind === 'uicomponent') cmd('updateUIComponent', { componentId: it.id, name });
    if (it.kind === 'prefab') cmd('updatePrefab', { prefabId: it.id, name });
    if (it.kind === 'folder' && it.id.startsWith('f:')) {
      const from = it.id.slice(2);
      const to = [...from.split('/').slice(0, -1), name.replace(/[\\/]/g, '_')].join('/');
      const moved = project.assets.filter((a) => a.folder === from || a.folder.startsWith(`${from}/`));
      if (moved.length) await batch(moved.map((a) => ({ method: 'updateAsset', args: { assetId: a.id, folder: to + a.folder.slice(from.length) } })), 'rename folder');
      setState((s) => ({ extraFolders: s.extraFolders.map((f) => (f === from ? to : f)) }));
    }
  };
  const remove = async (it: Item) => {
    if (it.kind === 'folder') return;
    const r = await confirmDialog(`Delete ${it.sub}`, `Delete "${it.name}"?${it.kind === 'asset' ? ' The file is removed from the project folder.' : ''}`, [{ label: 'Cancel', value: 'no' }, { label: 'Delete', value: 'yes', danger: true }]);
    if (r !== 'yes') return;
    if (it.kind === 'asset') await api('/api/assets/delete', { assetId: it.id, force: true });
    if (it.kind === 'material') await cmd('deleteMaterial', { materialId: it.id, force: true });
    if (it.kind === 'scene') await cmd('deleteScene', { sceneId: it.id });
    if (it.kind === 'clip') await cmd('deleteClip', { clipId: it.id });
    if (it.kind === 'uicomponent') await cmd('deleteUIComponent', { componentId: it.id, force: true });
    if (it.kind === 'prefab') await cmd('deletePrefab', { prefabId: it.id, force: true });
    setState({ inspect: null });
  };
  const createMenu = (): MenuItem[] => [
    { label: 'Folder', icon: 'folder', action: async () => {
      const name = await promptDialog('New Folder', 'New Folder', { label: 'Folder name', ok: 'Create' });
      if (name) setState((s) => ({ extraFolders: [...s.extraFolders, [realFolder, name.replace(/[\\/]/g, '_')].filter(Boolean).join('/')] }));
    } },
    { separator: true },
    { label: 'Scene', icon: 'scene', action: async () => {
      const name = await promptDialog('New Scene', 'New Scene', { label: 'Scene name', ok: 'Create' });
      if (name) cmd('createScene', { name, template: 'basic' }).then((sc) => goFolder('v:scenes') ?? sc);
    } },
    { label: 'Material', icon: 'material', action: () => createMaterial().then(() => goFolder('v:materials')) },
    { label: 'Animation Clip', icon: 'clip', action: () => createClipFor(getState().sceneId) },
    { label: 'UI Component', icon: 'ui', action: async () => {
      const name = await promptDialog('New UI Component', 'Card', { label: 'Name', ok: 'Create' });
      if (name) cmd('createUIComponent', { name, params: [{ key: 'title', default: 'Title' }] }).then(() => goFolder('v:ui'));
    } },
  ];
  const bgMenu = (e: React.MouseEvent) => openContextMenu(e, [
    { label: 'Create', submenu: createMenu() },
    { label: 'Import New Asset…', icon: 'download', action: pickAndImport },
    ...(desktop && dir ? [{ label: 'Show in Explorer', icon: 'external' as IconName, action: () => desktop!.reveal(`${dir}/assets/${realFolder}`) }] : []),
  ]);
  const itemMenu = (e: React.MouseEvent, it: Item) => {
    choose(it);
    const a = it.kind === 'asset' ? project.assets.find((x) => x.id === it.id) : null;
    openContextMenu(e, [
      { label: 'Open', action: () => open(it) },
      ...(it.kind !== 'folder' || it.id.startsWith('f:') ? [{ label: 'Rename', shortcut: 'F2', action: () => rename(it) }] : []),
      ...(it.kind === 'material' ? [{ label: 'Duplicate', shortcut: 'Ctrl+D', action: () => cmd('duplicateMaterial', { materialId: it.id }) }] : []),
      ...(it.kind === 'scene' ? [{ label: 'Duplicate', action: () => cmd('duplicateScene', { sceneId: it.id }) }] : []),
      ...(it.kind === 'prefab' || a?.kind === 'model' ? [{ label: 'Place in Scene', icon: 'plus' as IconName, action: () => placeInScene(it.kind as 'prefab', it.id) }, { label: 'Add to GPU Instancer', icon: 'grid' as IconName, action: () => addToInstancer(it.kind as 'prefab', it.id) }] : []),
      ...(a && desktop && dir ? [{ label: 'Show in Explorer', icon: 'external' as IconName, action: () => desktop!.reveal(`${dir}/assets/${a.file}`) }] : []),
      ...(it.kind !== 'folder' ? [{ separator: true } as MenuItem, { label: 'Delete', icon: 'trash' as IconName, shortcut: 'Delete', action: () => remove(it) }] : []),
      { separator: true },
      { label: 'Create', submenu: createMenu() },
    ]);
  };
  const moveTo = async (target: string, data: string) => {
    if (!target.startsWith('f:')) return;
    try {
      const d = JSON.parse(data) as { kind: string; id: string };
      if (d.kind === 'asset') await cmd('updateAsset', { assetId: d.id, folder: target.slice(2) });
    } catch {
      /* ignore */
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    const i = items.findIndex((x) => x.key === sel);
    const cols = Math.max(1, Math.floor((grid.current?.clientWidth ?? 400) / (size + 16)));
    const go = (j: number) => {
      const it = items[Math.max(0, Math.min(items.length - 1, j))];
      if (it) choose(it);
    };
    const cur = items[i];
    if (e.key === 'ArrowRight') go(i + 1);
    else if (e.key === 'ArrowLeft') go(i - 1);
    else if (e.key === 'ArrowDown') go(i < 0 ? 0 : i + cols);
    else if (e.key === 'ArrowUp') go(i - cols);
    else if (e.key === 'Enter' && cur) open(cur);
    else if (e.key === 'F2' && cur) rename(cur);
    else if (e.key === 'Delete' && cur) remove(cur);
    else if (e.key === 'Backspace' && realFolder) goFolder(`f:${realFolder.split('/').slice(0, -1).join('/')}`);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const crumbs = folder.startsWith('v:') ? [['f:', 'Assets'], [folder, VIRTUAL.find((v) => v.id === folder)!.label]] : [['f:', 'Assets'], ...realFolder.split('/').filter(Boolean).map((p, i, arr) => [`f:${arr.slice(0, i + 1).join('/')}`, p])];

  return (
    <div className="projectp">
      <div className="ptool">
        <button className="ibtn" title="Create" aria-label="Create" onClick={(e) => openContextMenu(e, createMenu())}><Icon name="plus" size={13} /><Icon name="chevronDown" size={9} /></button>
        <span className="grow" />
        <SearchField value={q} onChange={setQ} placeholder="Search project" />
      </div>
      <div className="projectp-body">
        <div className="projectp-tree">
          <Tree ariaLabel="Folders" nodes={treeNodes} selected={[folder]} storageKey="project-folders" dragMime="application/x-tk-folder" acceptExternal={(e) => e.dataTransfer.types.includes(DRAG_MIME)}
            onSelect={(ids) => ids[0] && goFolder(ids[0])}
            onDrop={(_ids, target, _pos, e) => target && moveTo(target, e.dataTransfer.getData(DRAG_MIME))}
            onContextMenu={(_id, e) => bgMenu(e)} />
        </div>
        <div className="projectp-main">
          <div className="crumbs">
            {crumbs.map(([id, label], i) => (
              <span key={id}>
                {i > 0 && <Icon name="chevronRight" size={10} className="dim" />}
                <button className="crumb" onClick={() => goFolder(id)}>{label}</button>
              </span>
            ))}
            {q && <span className="dim"> · search results</span>}
          </div>
          <div
            className={`agrid${over === '__drop' ? ' over' : ''}`}
            ref={grid}
            tabIndex={0}
            role="listbox"
            aria-label="Project contents"
            style={{ ['--tile' as string]: `${size}px` }}
            onKeyDown={onKey}
            onMouseDown={(e) => e.target === e.currentTarget && setSel(null)}
            onContextMenu={(e) => e.target === e.currentTarget && bgMenu(e)}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                setOver('__drop');
              }
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              setOver(null);
              if (e.dataTransfer.files.length) {
                e.preventDefault();
                importAssets(e.dataTransfer.files, realFolder);
              }
            }}
          >
            {items.map((it) => (
              <div
                key={it.key}
                role="option"
                aria-selected={sel === it.key}
                className={`tile${sel === it.key ? ' sel' : ''}${over === it.key ? ' over' : ''}`}
                draggable={it.kind !== 'folder'}
                onDragStart={(e) => e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ kind: it.kind, id: it.id }))}
                onDragOver={(e) => {
                  if (it.kind === 'folder' && it.id.startsWith('f:') && e.dataTransfer.types.includes(DRAG_MIME)) {
                    e.preventDefault();
                    setOver(it.key);
                  }
                }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => {
                  setOver(null);
                  moveTo(it.id, e.dataTransfer.getData(DRAG_MIME));
                }}
                onMouseDown={() => choose(it)}
                onDoubleClick={() => open(it)}
                onContextMenu={(e) => itemMenu(e, it)}
                title={it.name}
              >
                <div className="tile-img">{it.thumb ? <img src={it.thumb} alt="" draggable={false} loading="lazy" /> : <Icon name={it.icon} size={Math.round(size * 0.45)} />}</div>
                <div className="tile-name">{it.name}</div>
              </div>
            ))}
            {!items.length && <div className="empty-state">{q ? 'No matches.' : folder.startsWith('f:') ? 'Drop files here to import them.' : 'Nothing here yet. Right-click to create.'}</div>}
          </div>
          <div className="pfoot">
            <span className="dim">{items.length} item{items.length === 1 ? '' : 's'}</span>
            <span className="grow" />
            <input type="range" className="sizer" aria-label="Icon size" min={48} max={140} value={size} onChange={(e) => {
              setSize(Number(e.target.value));
              localStorage.setItem('tk-project-size', e.target.value);
            }} />
          </div>
        </div>
      </div>
    </div>
  );
}
