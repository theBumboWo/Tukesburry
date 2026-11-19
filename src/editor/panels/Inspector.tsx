import { useEffect, useState } from 'react';
import type { Field } from '../../core/fields';
import { BLOCKS, COMPONENTS, ENVIRONMENT_FIELDS, MATERIAL_FIELDS, THEME_FIELDS, UI_ELEMENTS } from '../../core/registry';
import type { Action, Material, Page, Project, RectTransform, SceneObject, UIElement } from '../../core/types';
import { ACTION_TYPES } from '../../core/types';
import { addKey, animatedValues, hasTrack, isAnimatable, keyAtPlayhead, setProp, showPanel, viewports } from '../commands';
import { ASSET_ICON, COMPONENT_ICON, Icon, objectIcon } from '../icons';
import { materialPreview } from '../preview';
import { api, batch, cmd, currentScene, log, setState, useStore } from '../store';
import { Foldout, type Option, type Phase, PropRow, Select, TextField, Toggle, VectorField } from '../ui/controls';
import { FieldEditor, nice } from '../ui/fieldEditor';
import { confirmDialog, openContextMenu, openMenu, anchorOf } from '../ui/overlay';
import { InstancerTools, ModelImportInfo, TerrainTools } from './BrushTools';

function useTick() {
  // re-render when the playhead / recording changes so animated values show
  useStore((s) => s.time);
  useStore((s) => s.recording);
  useStore((s) => s.clipId);
}

function Header({ icon, name, onName, enabled, onEnabled, sub, extra }: { icon: string; name: string; onName?: (v: string) => void; enabled?: boolean; onEnabled?: (v: boolean) => void; sub?: string; extra?: React.ReactNode }) {
  return (
    <div className="insp-head">
      <Icon name={icon} size={18} className="insp-icon" />
      {onEnabled && <Toggle value={!!enabled} onChange={onEnabled} label="Active" />}
      {onName ? <TextField className="insp-name" value={name} onChange={onName} /> : <span className="insp-title">{name}</span>}
      {extra}
      {sub && <span className="insp-sub" title="Stable id (used by MCP and scripts)">{sub}</span>}
    </div>
  );
}

// ───────────────────────────── GameObject ─────────────────────────────

const TRANSFORM: Field[] = [
  { key: 'position', kind: 'vec3', default: [0, 0, 0] },
  { key: 'rotation', kind: 'vec3', default: [0, 0, 0], help: 'Euler XYZ in degrees' },
  { key: 'scale', kind: 'vec3', default: [1, 1, 1] },
];

function addComponentMenu(o: SceneObject, anchor: Element) {
  const cats = [...new Set(Object.values(COMPONENTS).map((c) => c.category))];
  const have = new Set(o.components.map((c) => c.type));
  openMenu(anchorOf(anchor), cats.map((cat) => ({
    label: cat,
    submenu: Object.values(COMPONENTS).filter((c) => c.category === cat).map((c) => ({
      label: c.label, icon: COMPONENT_ICON[c.type], disabled: have.has(c.type),
      action: () => cmd('addComponent', { objectId: o.id, type: c.type }).then(() => log(`Added ${c.label} to ${o.name}`)),
    })),
  })));
}

function MaterialEditor({ m, project, compact }: { m: Material; project: Project; compact?: boolean }) {
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => materialPreview(project, m, 96).then((u) => live && setImg(u)).catch(() => undefined), 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [JSON.stringify(m.props)]);
  const p = m.props;
  const relevant = MATERIAL_FIELDS.filter((f) => {
    if (p.type === 'basic') return ['type', 'color', 'opacity', 'transparent', 'side', 'wireframe', 'map', 'uvScale', 'fog', 'depthWrite'].includes(f.key);
    if (p.type === 'shader') return ['type', 'color', 'emissive', 'opacity', 'transparent', 'side', 'shaderAssetId', 'depthWrite'].includes(f.key);
    if (p.type === 'standard') return !['clearcoat', 'transmission', 'ior', 'thickness', 'shaderAssetId'].includes(f.key);
    return f.key !== 'shaderAssetId';
  });
  return (
    <>
      {!compact && <div className="mat-preview">{img ? <img src={img} alt="" draggable={false} /> : <div className="mat-ph" />}</div>}
      {relevant.map((f) => <FieldEditor key={f.key} f={f} value={p[f.key]} project={project} onChange={(v, ph) => cmd('updateMaterial', { materialId: m.id, props: { [f.key]: v } }, `mat|${m.id}|${f.key}`).then(() => void ph)} />)}
    </>
  );
}

function ObjectInspector({ o, project }: { o: SceneObject; project: Project }) {
  useTick();
  const scene = useStore((s) => currentScene(s))!;
  const recording = useStore((s) => s.recording);
  const anim = animatedValues();
  const tint = (prop: string) => (hasTrack(o.id, prop) ? (recording ? 'rec' : 'anim') : recording && isAnimatable(o.id, prop) ? 'recable' as never : null);
  const val = (prop: string, base: unknown) => anim.get(`${o.id}|${prop}`) ?? base;
  const mats = o.components.flatMap((c) => (c.type === 'mesh' || c.type === 'path' ? [c.props.materialId as string] : c.type === 'model' && c.props.materialOverrideId ? [c.props.materialOverrideId as string] : [])).filter(Boolean);
  const uniqueMats = [...new Set(mats)].map((id) => project.materials.find((m) => m.id === id)).filter((m): m is Material => !!m);
  const isCam = o.components.some((c) => c.type === 'camera');

  const transformMenu = (e: React.MouseEvent) => openContextMenu(e, [
    { label: 'Reset', action: () => cmd('updateObject', { objectId: o.id, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }) },
    { separator: true },
    { label: 'Reset Position', action: () => cmd('updateObject', { objectId: o.id, transform: { position: [0, 0, 0] } }) },
    { label: 'Reset Rotation', action: () => cmd('updateObject', { objectId: o.id, transform: { rotation: [0, 0, 0] } }) },
    { label: 'Reset Scale', action: () => cmd('updateObject', { objectId: o.id, transform: { scale: [1, 1, 1] } }) },
  ]);

  return (
    <>
      <Header icon={objectIcon(o.components.map((c) => c.type))} name={o.name} onName={(v) => cmd('updateObject', { objectId: o.id, name: v })} enabled={o.enabled} onEnabled={(v) => cmd('updateObject', { objectId: o.id, enabled: v })} sub={o.id}
        extra={<button className={`ibtn${o.visible ? '' : ' on'}`} title={o.visible ? 'Visible (click to hide)' : 'Hidden'} onClick={() => setProp(o.id, 'visible', !o.visible)}><Icon name={o.visible ? 'eye' : 'eyeOff'} size={13} /></button>} />
      <div className="insp-tags">
        <span className="dim">Tags</span>
        <TextField value={o.tags.join(', ')} placeholder="Untagged" onChange={(v) => cmd('updateObject', { objectId: o.id, tags: v.split(',').map((x) => x.trim()).filter(Boolean) })} />
      </div>
      <Foldout id="transform" title="Transform" icon="move" onContext={transformMenu} actions={<button className="ibtn tiny" title="Transform options" onClick={(e) => transformMenu(e)}><Icon name="more" size={12} /></button>}>
        {TRANSFORM.map((f) => (
          <FieldEditor key={f.key} f={f} project={project} value={val(f.key, o.transform[f.key as 'position'])} animated={tint(f.key)}
            onChange={(v, ph) => setProp(o.id, f.key, v, ph)}
            onKey={() => addKey(o.id, f.key, val(f.key, o.transform[f.key as 'position']))} keyed={keyAtPlayhead(o.id, f.key)} />
        ))}
      </Foldout>
      {o.components.map((c) => {
        const def = COMPONENTS[c.type];
        if (!def) return null;
        const menu = (e: React.MouseEvent) => openContextMenu(e, [
          { label: 'Reset', action: () => cmd('updateComponent', { objectId: o.id, component: c.id, props: Object.fromEntries(def.fields.map((f) => [f.key, f.default])) }) },
          { separator: true },
          { label: 'Remove Component', icon: 'trash', action: () => cmd('removeComponent', { objectId: o.id, component: c.id }) },
        ]);
        const visibleFields = def.fields.filter((f) => {
          if (c.type === 'light') {
            const k = c.props.kind;
            if (f.key === 'groundColor') return k === 'hemisphere';
            if (['distance', 'decay'].includes(f.key)) return k === 'point' || k === 'spot';
            if (['angle', 'penumbra'].includes(f.key)) return k === 'spot';
            if (f.key === 'target') return k === 'directional' || k === 'spot';
            if (['castShadow', 'shadowBias'].includes(f.key)) return k !== 'ambient' && k !== 'hemisphere';
            if (f.key === 'shadowArea') return k === 'directional';
          }
          if (c.type === 'camera') {
            if (f.key === 'fov') return c.props.projection !== 'orthographic';
            if (f.key === 'orthoSize') return c.props.projection === 'orthographic';
            if (f.key === 'lookAtPoint') return c.props.lookAtMode === 'point';
            if (f.key === 'lookAtObjectId') return c.props.lookAtMode === 'object';
            if (f.key === 'pathTargets') return c.props.lookAtMode === 'path';
          }
          if (c.type === 'mesh') {
            const g = c.props.geometry as string;
            if (f.key === 'size') return g === 'box' || g === 'plane';
            if (f.key === 'radius') return !['box', 'plane'].includes(g);
            if (f.key === 'height') return ['cylinder', 'cone', 'capsule'].includes(g);
            if (f.key === 'tube') return ['torus', 'torusKnot', 'ring'].includes(g);
            if (f.key === 'detail') return ['icosahedron', 'octahedron'].includes(g);
          }
          if (c.type === 'hotspot' && f.key === 'actionTarget') return false;
          return true;
        });
        return (
          <Foldout key={c.id} id={`comp-${c.type}`} title={def.label} icon={COMPONENT_ICON[c.type]} enabled={c.enabled} onEnabled={(v) => cmd('updateComponent', { objectId: o.id, component: c.id, enabled: v })} onContext={menu}
            actions={<button className="ibtn tiny" title="Component options" onClick={(e) => menu(e)}><Icon name="more" size={12} /></button>}>
            {c.type === 'camera' && (
              <div className="btnrow">
                <button className="btn" disabled={scene.activeCameraId === o.id} onClick={() => cmd('setActiveCamera', { sceneId: scene.id, cameraId: o.id })}>{scene.activeCameraId === o.id ? 'Active Camera' : 'Set Active'}</button>
                <button className="btn" title="Ctrl+Shift+F" onClick={() => viewports.scene?.alignWithView().catch((e) => log(e.message, 'warn'))}>Align With View</button>
                <button className="btn" onClick={() => showPanel('game')}>Preview</button>
              </div>
            )}
            {/* Unity puts the terrain tools above the settings */}
            {c.type === 'terrain' && <TerrainTools o={o} props={c.props} project={project} />}
            {c.type === 'instancer' && <InstancerTools o={o} props={c.props} project={project} />}
            {visibleFields.map((f) => {
              if (c.type === 'postVolume' && f.key === 'overrides') {
                return <OverridesEditor key={f.key} value={(c.props.overrides ?? {}) as Record<string, unknown>} project={project} onChange={(v) => cmd('updateComponent', { objectId: o.id, component: c.id, props: { overrides: v } }, `pv|${o.id}`)} />;
              }
              const prop = `${c.type}.${f.key}`;
              const canKey = isAnimatable(o.id, prop);
              return (
                <FieldEditor key={f.key} f={f} project={project} ownerType={c.type} sceneId={scene.id} value={canKey ? val(prop, c.props[f.key]) : c.props[f.key]} animated={canKey ? tint(prop) : null}
                  onChange={(v, ph) => setProp(o.id, prop, v, ph)}
                  onKey={canKey ? () => addKey(o.id, prop, val(prop, c.props[f.key])) : undefined} keyed={canKey && keyAtPlayhead(o.id, prop)} />
              );
            })}
            {c.type === 'hotspot' && <ActionRows value={{ type: c.props.actionType as Action['type'], target: String(c.props.actionTarget ?? '') }} project={project} onChange={(a) => cmd('updateComponent', { objectId: o.id, component: c.id, props: { actionType: a.type, actionTarget: a.target } })} only="target" />}
          </Foldout>
        );
      })}
      {uniqueMats.map((m) => (
        <Foldout key={m.id} id={`objmat-${m.id}`} title={<>{m.name} <span className="dim">(Material)</span></>} icon="material" defaultOpen={false}>
          <MaterialEditor m={m} project={project} compact />
        </Foldout>
      ))}
      <div className="add-comp">
        <button className="btn wide" onClick={(e) => addComponentMenu(o, e.currentTarget)}>Add Component</button>
      </div>
      {isCam && <p className="insp-hint">Give the camera a path and key <b>Path Progress</b> in a clip bound to a scroll page to choreograph it with scrolling.</p>}
    </>
  );
}

/** Unity-style volume profile: pick environment settings to override; each row is a normal field. */
function OverridesEditor({ value, onChange, project }: { value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; project: Project }) {
  const keys = Object.keys(value).filter((k) => ENVIRONMENT_FIELDS.some((f) => f.key === k));
  const available = ENVIRONMENT_FIELDS.filter((f) => !keys.includes(f.key));
  const groups: [string, string[]][] = ENV_GROUPS.map(([t, ks]) => [t, ks]);
  return (
    <div className="overrides">
      <div className="overrides-h">Overrides</div>
      {keys.map((k) => {
        const f = ENVIRONMENT_FIELDS.find((x) => x.key === k)!;
        return (
          <div className="override-row" key={k}>
            <FieldEditor f={f} project={project} value={value[k]} onChange={(v) => onChange({ ...value, [k]: v })} />
            <button className="ibtn tiny" title="Remove override" onClick={() => {
              const n = { ...value };
              delete n[k];
              onChange(n);
            }}><Icon name="minus" size={10} /></button>
          </div>
        );
      })}
      {!keys.length && <div className="insp-hint">No overrides. Add the settings this volume should change.</div>}
      <div className="add-comp">
        <button className="btn wide" onClick={(e) => openMenu(anchorOf(e.currentTarget), groups.map(([title, ks]) => ({
          label: title,
          submenu: available.filter((f) => ks.includes(f.key)).map((f) => ({
            label: nice(f.key), action: () => onChange({ ...value, [f.key]: structuredClone(f.default) }),
          })),
        })))}>Add Override</button>
      </div>
    </div>
  );
}

function MultiInspector({ ids, project }: { ids: string[]; project: Project }) {
  const scene = useStore((s) => currentScene(s))!;
  const objs = ids.map((id) => scene.objects.find((o) => o.id === id)).filter((o): o is SceneObject => !!o);
  const first = objs[0];
  if (!first) return null;
  const same = (k: 'position' | 'rotation' | 'scale') => objs.every((o) => JSON.stringify(o.transform[k]) === JSON.stringify(first.transform[k]));
  return (
    <>
      <Header icon="layers" name={`${objs.length} objects`} />
      <Foldout id="transform" title="Transform" icon="move">
        {TRANSFORM.map((f) => (
          <FieldEditor key={f.key} f={f} project={project} value={first.transform[f.key as 'position']} label={`${nice(f.key)}${same(f.key as 'position') ? '' : ' —'}`}
            onChange={(v) => batch(objs.map((o) => ({ method: 'updateObject', args: { objectId: o.id, transform: { [f.key]: v } } })), `edit ${objs.length} objects`, `multi|${f.key}`)} />
        ))}
      </Foldout>
      <p className="insp-hint">Editing applies to all selected objects.</p>
    </>
  );
}

// ───────────────────────────── other targets ─────────────────────────────

const ENV_GROUPS: [string, string[]][] = [
  ['Environment', ['background', 'backgroundColor', 'gradientTop', 'gradientBottom', 'backgroundTexture', 'sunElevation', 'sunAzimuth', 'skyTurbidity', 'environmentLighting', 'environmentIntensity']],
  ['Fog', ['fog', 'fogColor', 'fogNear', 'fogFar', 'fogDensity', 'heightFog', 'heightFogBase', 'heightFogFalloff', 'heightFogNoise', 'fogSun', 'fogSunColor', 'fogSunDirection']],
  ['Rendering', ['toneMapping', 'exposure', 'shadows', 'wind']],
  ['Bloom', ['bloom', 'bloomStrength', 'bloomRadius', 'bloomThreshold']],
  ['Depth Of Field', ['dof', 'dofAperture', 'dofMaxBlur']],
  ['Color Grading', ['grading', 'saturation', 'contrast', 'brightness', 'tint', 'monochrome', 'shadowsTint', 'highlightsTint', 'chromaticAberration', 'vignette', 'grain', 'grainSize']],
];

function envVisible(env: Record<string, unknown>, key: string) {
  const b = env.background;
  if (key === 'backgroundColor') return b === 'color';
  if (key === 'gradientTop' || key === 'gradientBottom') return b === 'gradient';
  if (key === 'backgroundTexture') return b === 'texture';
  if (['sunElevation', 'sunAzimuth', 'skyTurbidity'].includes(key)) return b === 'sky';
  if (key === 'fogNear' || key === 'fogFar') return env.fog === 'linear' && !env.heightFog;
  if (key === 'fogDensity') return env.fog === 'exp2' || !!env.heightFog;
  if (key === 'fogColor') return env.fog !== 'none' || !!env.heightFog;
  if (['heightFogBase', 'heightFogFalloff', 'heightFogNoise', 'fogSun'].includes(key)) return !!env.heightFog;
  if (key === 'fogSunColor' || key === 'fogSunDirection') return !!env.heightFog && (env.fogSun as number) > 0;
  return true;
}

function SceneInspector({ id, project }: { id: string; project: Project }) {
  useTick();
  const scene = project.scenes.find((s) => s.id === id);
  const recording = useStore((s) => s.recording);
  if (!scene) return null;
  const anim = animatedValues();
  return (
    <>
      <Header icon="scene" name={scene.name} onName={(v) => cmd('updateScene', { sceneId: scene.id, name: v })} sub={scene.id} />
      <div className="btnrow pad">
        <button className="btn" disabled={project.settings.defaultSceneId === scene.id} onClick={() => cmd('setDefaultScene', { sceneId: scene.id })}>{project.settings.defaultSceneId === scene.id ? 'Default Scene' : 'Make Default'}</button>
      </div>
      {ENV_GROUPS.map(([title, keys]) => (
        <Foldout key={title} id={`env-${title}`} title={title} icon={title === 'Fog' ? 'layers' : title === 'Environment' ? 'globe' : 'sun'}>
          {ENVIRONMENT_FIELDS.filter((f) => keys.includes(f.key) && envVisible(scene.environment, f.key)).map((f) => {
            const canKey = isAnimatable('$env', f.key);
            const animated = hasTrack('$env', f.key) ? (recording ? 'rec' : 'anim') : null;
            return <FieldEditor key={f.key} f={f} project={project} value={anim.get(`$env|${f.key}`) ?? scene.environment[f.key]} animated={animated}
              onChange={(v, ph) => setProp('$env', f.key, v, ph)} onKey={canKey ? () => addKey('$env', f.key, anim.get(`$env|${f.key}`) ?? scene.environment[f.key]) : undefined} keyed={canKey && keyAtPlayhead('$env', f.key)} />;
          })}
        </Foldout>
      ))}
    </>
  );
}

function AssetInspector({ id, project }: { id: string; project: Project }) {
  const a = project.assets.find((x) => x.id === id);
  if (!a) return null;
  const url = `/project-assets/${a.file}`;
  return (
    <>
      <Header icon={ASSET_ICON[a.kind]} name={a.name} onName={(v) => cmd('updateAsset', { assetId: a.id, name: v })} sub={a.id} />
      <div className="asset-big">
        {a.kind === 'texture' && <img src={url} alt="" draggable={false} />}
        {a.kind === 'video' && <video src={url} controls muted />}
        {a.kind === 'audio' && <audio src={url} controls />}
        {!['texture', 'video', 'audio'].includes(a.kind) && <Icon name={ASSET_ICON[a.kind]} size={48} />}
      </div>
      <Foldout id="asset-info" title="Import Info" icon="info">
        <PropRow label="Type"><span className="ro">{nice(a.kind)}</span></PropRow>
        <PropRow label="File"><span className="ro mono" title={a.file}>assets/{a.file}</span></PropRow>
        <PropRow label="Size"><span className="ro">{(a.bytes / 1024).toFixed(1)} KB</span></PropRow>
        {Object.entries(a.meta).filter(([, v]) => typeof v !== 'object').map(([k, v]) => <PropRow key={k} label={nice(k)}><span className="ro">{String(v)}</span></PropRow>)}
        {Array.isArray(a.meta.animations) && (a.meta.animations as string[]).length > 0 && <PropRow label="Animations"><span className="ro">{(a.meta.animations as string[]).join(', ')}</span></PropRow>}
        <PropRow label="Folder"><TextField value={a.folder} placeholder="(root)" onChange={(v) => cmd('updateAsset', { assetId: a.id, folder: v })} /></PropRow>
      </Foldout>
      {a.kind === 'model' && (
        <Foldout id="asset-model" title="Model Import" icon="cube">
          <ModelImportInfo assetId={a.id} meta={a.meta} />
        </Foldout>
      )}
      <div className="btnrow pad">
        <button className="btn danger" onClick={async () => {
          const r = await confirmDialog('Delete asset', `Delete "${a.name}"? References to it will be cleared. This cannot be undone with Ctrl+Z (the file is removed).`, [{ label: 'Cancel', value: 'no' }, { label: 'Delete', value: 'yes', danger: true }]);
          if (r === 'yes') api('/api/assets/delete', { assetId: a.id, force: true }).then(() => setState({ inspect: null }));
        }}>Delete</button>
      </div>
    </>
  );
}

function ClipInspector({ id, project }: { id: string; project: Project }) {
  const c = project.animations.find((x) => x.id === id);
  if (!c) return null;
  const usedBy = project.site.pages.filter((p) => p.clipId === c.id || p.introClipId === c.id);
  return (
    <>
      <Header icon="clip" name={c.name} onName={(v) => cmd('updateClip', { clipId: c.id, name: v })} sub={c.id} />
      <Foldout id="clip" title="Animation Clip" icon="clip">
        <FieldEditor f={{ key: 'duration', kind: 'number', default: 10, min: 0.1, step: 0.1 }} label="Length (s)" project={project} value={c.duration} onChange={(v) => cmd('updateClip', { clipId: c.id, duration: v }, `clip|${c.id}|d`)} />
        <FieldEditor f={{ key: 'loop', kind: 'boolean', default: false }} label="Loop Time" project={project} value={c.loop} onChange={(v) => cmd('updateClip', { clipId: c.id, loop: v })} />
        <PropRow label="Scene"><span className="ro">{project.scenes.find((s) => s.id === c.sceneId)?.name}</span></PropRow>
        <PropRow label="Curves"><span className="ro">{c.tracks.length} properties, {c.tracks.reduce((n, t) => n + t.keyframes.length, 0)} keys</span></PropRow>
        <PropRow label="Used By"><span className="ro">{usedBy.map((p) => p.title).join(', ') || 'No page'}</span></PropRow>
      </Foldout>
      <div className="btnrow pad">
        <button className="btn" onClick={() => {
          setState({ clipId: c.id, sceneId: c.sceneId });
          showPanel('animation');
        }}>Open in Animation Window</button>
      </div>
    </>
  );
}

function ActionRows({ value, onChange, project, only }: { value: Action; onChange: (a: Action) => void; project: Project; only?: 'target' }) {
  const opts: Option[] = value.type === 'page' ? project.site.pages.map((p) => ({ value: p.id, label: p.title, icon: 'page' }))
    : value.type === 'section' ? project.site.pages.flatMap((p) => p.sections.map((s) => ({ value: s.id, label: s.title, group: p.title, icon: 'section' as const })))
    : value.type === 'playClip' ? project.animations.map((c) => ({ value: c.id, label: c.name, icon: 'clip' as const }))
    : value.type === 'focusObject' ? (currentScene()?.objects ?? []).map((o) => ({ value: o.id, label: o.name, icon: 'cube' as const }))
    : [];
  return (
    <>
      {!only && <PropRow label="On Click"><Select value={value.type} options={ACTION_TYPES.map((t) => ({ value: t, label: nice(t) }))} onChange={(t) => onChange({ type: t, target: '' })} /></PropRow>}
      {value.type !== 'none' && value.type !== 'toggleAudio' && (
        <PropRow label="Target">
          {opts.length ? <Select value={value.target || null} options={opts} placeholder="Choose…" onChange={(t) => onChange({ ...value, target: t })} />
            : <TextField value={value.target} placeholder={value.type === 'url' ? 'https://…' : value.type === 'scrollTo' ? '0.5' : ''} onChange={(t) => onChange({ ...value, target: t })} />}
        </PropRow>
      )}
    </>
  );
}

const PAGE_FIELDS: Field[] = [
  { key: 'title', kind: 'string', default: '' },
  { key: 'slug', kind: 'string', default: '' },
  { key: 'kind', kind: 'enum', default: 'main', options: ['main', 'project', 'document'] },
  { key: 'mode', kind: 'enum', default: 'scroll', options: ['scroll', 'explore', 'document'], help: 'Scroll: scrolling drives the clip · Explore: free orbit with hotspots · Document: long-form page with a 3D hero' },
  { key: 'sceneId', kind: 'ref', refType: 'scene', default: null, label: 'Scene' },
  { key: 'clipId', kind: 'ref', refType: 'clip', default: null, label: 'Main Clip' },
  { key: 'introClipId', kind: 'ref', refType: 'clip', default: null, label: 'Intro Clip' },
  { key: 'scrollLength', kind: 'number', default: 6, min: 1, max: 100, step: 0.5, label: 'Scroll Length (screens)' },
  { key: 'summary', kind: 'string', default: '', multiline: true },
  { key: 'description', kind: 'string', default: '', multiline: true, help: 'Meta description for search engines and link previews' },
];

const SECTION_FIELDS: Field[] = [
  { key: 'title', kind: 'string', default: '' },
  { key: 'navLabel', kind: 'string', default: '', label: 'Nav Label' },
  { key: 'slug', kind: 'string', default: '' },
  { key: 'range', kind: 'vec2', default: [0, 1], label: 'Scroll Range', help: 'Start and end of the section in 0..1 page scroll progress' },
  { key: 'layout', kind: 'enum', default: 'left', options: ['left', 'right', 'center', 'wide', 'full'] },
  { key: 'panel', kind: 'enum', default: 'glass', options: ['none', 'glass', 'solid'] },
  { key: 'cameraId', kind: 'ref', refType: 'object', default: null, label: 'Camera', help: 'Used in explore mode and on pages without a clip' },
  { key: 'reveal', kind: 'enum', default: 'rise', options: ['rise', 'fade', 'blur', 'none'], label: 'Reveal', help: 'How the content enters while scrolling' },
  { key: 'textAnimation', kind: 'enum', default: 'none', options: ['none', 'words', 'letters'], label: 'Heading Entrance', help: 'Stagger headings word by word or letter by letter' },
  { key: 'textTheme', kind: 'enum', default: 'auto', options: ['auto', 'light', 'dark'], label: 'Text Colour', help: 'Dark text for bright scenes; also recolours the header while active' },
  { key: 'backdrop', kind: 'enum', default: 'none', options: ['none', 'solid', 'diagonal', 'circle'], label: 'Backdrop', help: 'Animated shape over the 3D scene while the section is active (diagonal wipe, circular window…)' },
  { key: 'backdropColor', kind: 'color', default: '#d6d6d6', label: 'Backdrop Colour' },
];

const PAGE_EXTRA: Field[] = [
  { key: 'gate', kind: 'enum', default: 'none', options: ['none', 'sound'], label: 'Entry Gate', help: 'Ask visitors to start with or without sound before the experience begins' },
  { key: 'gateEnter', kind: 'string', default: 'Enter with sound', label: 'Gate Button' },
  { key: 'gateMuted', kind: 'string', default: 'Continue in silence', label: 'Gate Muted Link' },
  { key: 'scrollSnap', kind: 'boolean', default: false, label: 'Scroll Snap', help: 'Glide to the nearest section when the visitor stops scrolling' },
];

function PageInspector({ page, project }: { page: Page; project: Project }) {
  return (
    <>
      <Header icon="page" name={page.title} onName={(v) => cmd('updatePage', { pageId: page.id, title: v })} sub={`/${page.id === project.site.homePageId ? '' : page.slug}`} />
      <Foldout id="page" title="Page" icon="page">
        {PAGE_FIELDS.slice(1).map((f) => <FieldEditor key={f.key} f={f} project={project} value={(page as unknown as Record<string, unknown>)[f.key]} sceneId={page.sceneId} onChange={(v) => cmd('updatePage', { pageId: page.id, [f.key]: v }, `page|${page.id}|${f.key}`)} />)}
        <PropRow label="Tags"><TextField value={page.tags.join(', ')} onChange={(v) => cmd('updatePage', { pageId: page.id, tags: v.split(',').map((x) => x.trim()).filter(Boolean) })} /></PropRow>
      </Foldout>
      <Foldout id="page-exp" title="Experience" icon="sparkles">
        {PAGE_EXTRA.filter((f) => page.gate === 'sound' || !['gateEnter', 'gateMuted'].includes(f.key)).map((f) => <FieldEditor key={f.key} f={f} project={project} value={(page as unknown as Record<string, unknown>)[f.key]} onChange={(v) => cmd('updatePage', { pageId: page.id, [f.key]: v })} />)}
      </Foldout>
      <div className="btnrow pad">
        <button className="btn" disabled={project.site.homePageId === page.id} onClick={() => cmd('updateSite', { homePageId: page.id })}>{project.site.homePageId === page.id ? 'Home Page' : 'Make Home Page'}</button>
        <button className="btn" onClick={() => {
          setState({ uiTarget: { pageId: page.id } });
          showPanel('uicanvas');
        }}>Edit Overlay UI</button>
      </div>
    </>
  );
}

function SectionInspector({ id, project }: { id: string; project: Project }) {
  const page = project.site.pages.find((p) => p.sections.some((s) => s.id === id));
  const s = page?.sections.find((x) => x.id === id);
  if (!page || !s) return null;
  return (
    <>
      <Header icon="section" name={s.title} onName={(v) => cmd('updateSection', { sectionId: s.id, title: v })} sub={`#${s.slug}`} />
      <Foldout id="section" title="Section" icon="section">
        {SECTION_FIELDS.slice(1, 7).map((f) => <FieldEditor key={f.key} f={f} project={project} sceneId={page.sceneId} value={(s as unknown as Record<string, unknown>)[f.key]} onChange={(v) => cmd('updateSection', { sectionId: s.id, [f.key]: v }, `sec|${s.id}|${f.key}`)} />)}
      </Foldout>
      <Foldout id="section-motion" title="Motion & Style" icon="sparkles">
        {SECTION_FIELDS.slice(7).filter((f) => f.key !== 'backdropColor' || s.backdrop !== 'none').map((f) => <FieldEditor key={f.key} f={f} project={project} value={(s as unknown as Record<string, unknown>)[f.key]} onChange={(v) => cmd('updateSection', { sectionId: s.id, [f.key]: v }, `sec|${s.id}|${f.key}`)} />)}
      </Foldout>
      <p className="insp-hint">{s.blocks.length} content block{s.blocks.length === 1 ? '' : 's'}. Select a block in the Website window to edit it.</p>
    </>
  );
}

function BlockInspector({ id, project }: { id: string; project: Project }) {
  let found: { b: { id: string; type: string; props: Record<string, unknown> } } | null = null;
  for (const p of project.site.pages) for (const s of p.sections) {
    const b = s.blocks.find((x) => x.id === id);
    if (b) found = { b };
  }
  if (!found) return null;
  const b = found.b;
  const def = BLOCKS[b.type];
  return (
    <>
      <Header icon="block" name={def?.label ?? b.type} sub={b.id} />
      <Foldout id={`block-${b.type}`} title={def?.label ?? b.type} icon="block">
        {def?.fields.filter((f) => f.key !== 'actionTarget').map((f) => <FieldEditor key={f.key} f={f} project={project} ownerType={b.type} value={b.props[f.key]} onChange={(v) => cmd('updateBlock', { blockId: b.id, props: { [f.key]: v } }, `blk|${b.id}|${f.key}`)} />)}
        {def?.fields.some((f) => f.key === 'actionTarget') && <ActionRows only="target" project={project} value={{ type: b.props.actionType as Action['type'], target: String(b.props.actionTarget ?? '') }} onChange={(a) => cmd('updateBlock', { blockId: b.id, props: { actionType: a.type, actionTarget: a.target } })} />}
      </Foldout>
      {def && <p className="insp-hint">{def.description}</p>}
    </>
  );
}

const PRESETS: Record<string, Pick<RectTransform, 'anchorMin' | 'anchorMax' | 'pivot'>> = {
  'Top Left': { anchorMin: [0, 0], anchorMax: [0, 0], pivot: [0, 0] },
  'Top Center': { anchorMin: [0.5, 0], anchorMax: [0.5, 0], pivot: [0.5, 0] },
  'Top Right': { anchorMin: [1, 0], anchorMax: [1, 0], pivot: [1, 0] },
  'Middle Left': { anchorMin: [0, 0.5], anchorMax: [0, 0.5], pivot: [0, 0.5] },
  'Middle Center': { anchorMin: [0.5, 0.5], anchorMax: [0.5, 0.5], pivot: [0.5, 0.5] },
  'Middle Right': { anchorMin: [1, 0.5], anchorMax: [1, 0.5], pivot: [1, 0.5] },
  'Bottom Left': { anchorMin: [0, 1], anchorMax: [0, 1], pivot: [0, 1] },
  'Bottom Center': { anchorMin: [0.5, 1], anchorMax: [0.5, 1], pivot: [0.5, 1] },
  'Bottom Right': { anchorMin: [1, 1], anchorMax: [1, 1], pivot: [1, 1] },
  'Stretch Top': { anchorMin: [0, 0], anchorMax: [1, 0], pivot: [0.5, 0] },
  'Stretch Bottom': { anchorMin: [0, 1], anchorMax: [1, 1], pivot: [0.5, 1] },
  'Stretch Left': { anchorMin: [0, 0], anchorMax: [0, 1], pivot: [0, 0.5] },
  'Stretch Right': { anchorMin: [1, 0], anchorMax: [1, 1], pivot: [1, 0.5] },
  'Stretch All': { anchorMin: [0, 0], anchorMax: [1, 1], pivot: [0.5, 0.5] },
};

function AnchorPresets({ rect, onPick }: { rect: RectTransform; onPick: (p: Pick<RectTransform, 'anchorMin' | 'anchorMax' | 'pivot'>) => void }) {
  const cur = Object.entries(PRESETS).find(([, p]) => JSON.stringify(p.anchorMin) === JSON.stringify(rect.anchorMin) && JSON.stringify(p.anchorMax) === JSON.stringify(rect.anchorMax))?.[0];
  return (
    <div className="anchors">
      {Object.entries(PRESETS).map(([k, p]) => {
        const s = (v: number) => `${v * 100}%`;
        return (
          <button key={k} className={`anchor-b${cur === k ? ' on' : ''}`} title={k} aria-label={k} onClick={() => onPick(p)}>
            <span className="anchor-box" style={{ left: s(p.anchorMin[0]), top: s(p.anchorMin[1]), width: p.anchorMax[0] > p.anchorMin[0] ? '100%' : 4, height: p.anchorMax[1] > p.anchorMin[1] ? '100%' : 4, marginLeft: p.anchorMax[0] > p.anchorMin[0] ? 0 : -2, marginTop: p.anchorMax[1] > p.anchorMin[1] ? 0 : -2 }} />
          </button>
        );
      })}
    </div>
  );
}

function UIInspector({ id, project }: { id: string; project: Project }) {
  let e: UIElement | undefined;
  for (const p of project.site.pages) e ??= p.overlay.find((x) => x.id === id);
  for (const c of project.site.uiComponents) e ??= c.elements.find((x) => x.id === id);
  const [mobile, setMobile] = useState(false);
  if (!e) return null;
  const el = e;
  const def = UI_ELEMENTS[el.type];
  const useMobile = mobile && !!el.mobileRect;
  const rect = useMobile ? el.mobileRect! : el.rect;
  const rk = useMobile ? 'mobileRect' : 'rect';
  const setRect = (patch: Partial<RectTransform>) => cmd('updateUIElement', { elementId: el.id, [rk]: { ...rect, ...patch } }, `ui|${el.id}|rect`);
  const comp = el.type === 'instance' ? project.site.uiComponents.find((c) => c.id === el.props.componentId) : null;
  return (
    <>
      <Header icon="ui" name={el.name} onName={(v) => cmd('updateUIElement', { elementId: el.id, name: v })} sub={def?.label} />
      <Foldout id="recttransform" title="Rect Transform" icon="box" actions={el.mobileRect ? (
        <Select value={mobile ? 'm' : 'd'} options={[{ value: 'd', label: 'Desktop', icon: 'monitor' }, { value: 'm', label: 'Mobile', icon: 'phone' }]} onChange={(v) => setMobile(v === 'm')} className="mini" />
      ) : undefined}>
        <div className="rect-top">
          <AnchorPresets rect={rect} onPick={(p) => setRect(p)} />
          <div className="rect-fields">
            {(['offset', 'size'] as const).map((k) => (
              <FieldEditor key={k} f={{ key: k, kind: 'vec2', default: [0, 0] }} label={k === 'offset' ? 'Pos' : 'Size'} project={project} value={rect[k]} onChange={(v) => setRect({ [k]: v })} />
            ))}
          </div>
        </div>
        {(['anchorMin', 'anchorMax', 'pivot'] as const).map((k) => <FieldEditor key={k} f={{ key: k, kind: 'vec2', default: [0, 0] }} project={project} value={rect[k]} onChange={(v) => setRect({ [k]: v })} />)}
        <PropRow label="Mobile Layout">
          <div className="btnrow tight">
            {el.mobileRect ? <button className="btn" onClick={() => cmd('updateUIElement', { elementId: el.id, mobileRect: null })}>Remove Override</button> : <button className="btn" onClick={() => cmd('updateUIElement', { elementId: el.id, mobileRect: el.rect })}>Add Override</button>}
          </div>
        </PropRow>
        <FieldEditor f={{ key: 'hideOnMobile', kind: 'boolean', default: false }} project={project} value={el.hideOnMobile} onChange={(v) => cmd('updateUIElement', { elementId: el.id, hideOnMobile: v })} />
        <FieldEditor f={{ key: 'visibleRange', kind: 'vec2', default: [0, 1], label: 'Visible Scroll Range' }} project={project} value={el.visibleRange} onChange={(v) => cmd('updateUIElement', { elementId: el.id, visibleRange: v }, `ui|${el.id}|vr`)} />
      </Foldout>
      {def && (
        <Foldout id={`ui-${el.type}`} title={def.label} icon="ui">
          {def.fields.filter((f) => f.key !== 'params').map((f) => <FieldEditor key={f.key} f={f} project={project} value={el.props[f.key]} onChange={(v) => cmd('updateUIElement', { elementId: el.id, props: { [f.key]: v } }, `ui|${el.id}|${f.key}`)} />)}
          {comp && comp.params.map((prm) => (
            <PropRow key={prm.key} label={nice(prm.key)}>
              <TextField value={String((el.props.params as Record<string, string>)?.[prm.key] ?? '')} placeholder={prm.default} onChange={(v) => cmd('updateUIElement', { elementId: el.id, props: { params: { ...(el.props.params as Record<string, string>), [prm.key]: v } } })} />
            </PropRow>
          ))}
        </Foldout>
      )}
      {['button', 'text', 'image', 'panel'].includes(el.type) && (
        <Foldout id="ui-action" title="Interaction" icon="target">
          <ActionRows project={project} value={el.action} onChange={(a) => cmd('updateUIElement', { elementId: el.id, action: a })} />
        </Foldout>
      )}
    </>
  );
}

function UIComponentInspector({ id, project }: { id: string; project: Project }) {
  const c = project.site.uiComponents.find((x) => x.id === id);
  if (!c) return null;
  return (
    <>
      <Header icon="ui" name={c.name} onName={(v) => cmd('updateUIComponent', { componentId: c.id, name: v })} sub={c.id} />
      <Foldout id="uicomp" title="UI Component" icon="ui">
        <FieldEditor f={{ key: 'size', kind: 'vec2', default: [320, 120], help: 'Preview size in px' }} project={project} value={c.size} onChange={(v) => cmd('updateUIComponent', { componentId: c.id, size: v }, `uic|${c.id}|size`)} />
        <FieldEditor f={{ key: 'params', kind: 'json', default: [], label: 'Parameters' }} ownerType="uicomponent" project={project} value={c.params} onChange={(v) => cmd('updateUIComponent', { componentId: c.id, params: v })} />
      </Foldout>
      <p className="insp-hint">Use <b>{'{{parameter}}'}</b> in text and button labels. Each instance sets its own values.</p>
    </>
  );
}

function SiteInspector({ project }: { project: Project }) {
  const site = project.site;
  const navOpts: Option[] = [...site.pages.map((p) => ({ value: `page:${p.id}`, label: p.title, group: 'Pages', icon: 'page' as const })), ...site.pages.flatMap((p) => p.sections.map((s) => ({ value: `section:${s.id}`, label: s.title, group: p.title, icon: 'section' as const })))];
  const nav = site.nav;
  return (
    <>
      <Header icon="globe" name={site.title} onName={(v) => cmd('updateSite', { title: v })} sub="Website" />
      <Foldout id="site" title="Site" icon="globe">
        <PropRow label="Author"><TextField value={site.author} onChange={(v) => cmd('updateSite', { author: v })} /></PropRow>
        <PropRow label="Language"><TextField value={site.lang} onChange={(v) => cmd('updateSite', { lang: v })} /></PropRow>
        <PropRow label="Description" wide><TextField multiline value={site.description} onChange={(v) => cmd('updateSite', { description: v })} /></PropRow>
        <PropRow label="Home Page"><Select value={site.homePageId} options={site.pages.map((p) => ({ value: p.id, label: p.title, icon: 'page' }))} onChange={(v) => cmd('updateSite', { homePageId: v })} /></PropRow>
      </Foldout>
      <Foldout id="site-nav" title="Navigation" icon="link">
        {nav.map((n, i) => (
          <div className="navrow" key={i}>
            <TextField value={n.label} onChange={(v) => cmd('updateSite', { nav: nav.map((x, j) => (j === i ? { ...x, label: v } : x)) })} />
            <Select value={`${n.action.type}:${n.action.target}`} options={[...navOpts, ...(n.action.type === 'url' ? [{ value: `url:${n.action.target}`, label: n.action.target }] : [])]} placeholder="Link to…" onChange={(v) => {
              const [type, target] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
              cmd('updateSite', { nav: nav.map((x, j) => (j === i ? { ...x, action: { type: type as Action['type'], target } } : x)) });
            }} />
            <button className="ibtn tiny" title="Remove" onClick={() => cmd('updateSite', { nav: nav.filter((_, j) => j !== i) })}><Icon name="minus" size={10} /></button>
          </div>
        ))}
        <div className="listed-foot"><span className="dim">{nav.length} links</span><button className="ibtn" title="Add link" onClick={() => cmd('updateSite', { nav: [...nav, { label: 'Link', action: { type: 'page', target: site.homePageId ?? '' } }] })}><Icon name="plus" size={12} /></button></div>
      </Foldout>
      <Foldout id="site-theme" title="Theme" icon="material">
        {THEME_FIELDS.map((f) => <FieldEditor key={f.key} f={f} project={project} value={site.theme[f.key]} onChange={(v) => cmd('updateSite', { theme: { [f.key]: v } }, `theme|${f.key}`)} />)}
      </Foldout>
    </>
  );
}

export function Inspector() {
  const project = useStore((s) => s.project);
  const inspect = useStore((s) => s.inspect);
  const selection = useStore((s) => s.selection);
  const scene = useStore((s) => currentScene(s));
  if (!project) return null;
  let body: React.ReactNode = null;
  if (inspect) {
    switch (inspect.kind) {
      case 'material': {
        const m = project.materials.find((x) => x.id === inspect.id);
        body = m && (
          <>
            <Header icon="material" name={m.name} onName={(v) => cmd('updateMaterial', { materialId: m.id, name: v })} sub={m.id} />
            <MaterialEditor m={m} project={project} />
            <div className="btnrow pad">
              <button className="btn" onClick={() => cmd('duplicateMaterial', { materialId: m.id }).then((x) => setState({ inspect: { kind: 'material', id: x.id } }))}>Duplicate</button>
              <button className="btn danger" onClick={async () => {
                const refs = await confirmDialog('Delete material', `Delete "${m.name}"? Objects using it fall back to the default material.`, [{ label: 'Cancel', value: 'no' }, { label: 'Delete', value: 'yes', danger: true }]);
                if (refs === 'yes') cmd('deleteMaterial', { materialId: m.id, force: true }).then(() => setState({ inspect: null }));
              }}>Delete</button>
            </div>
          </>
        );
        break;
      }
      case 'asset': body = <AssetInspector id={inspect.id} project={project} />; break;
      case 'scene': body = <SceneInspector id={inspect.id} project={project} />; break;
      case 'clip': body = <ClipInspector id={inspect.id} project={project} />; break;
      case 'page': {
        const p = project.site.pages.find((x) => x.id === inspect.id);
        body = p && <PageInspector page={p} project={project} />;
        break;
      }
      case 'section': body = <SectionInspector id={inspect.id} project={project} />; break;
      case 'block': body = <BlockInspector id={inspect.id} project={project} />; break;
      case 'ui': body = <UIInspector id={inspect.id} project={project} />; break;
      case 'uicomponent': body = <UIComponentInspector id={inspect.id} project={project} />; break;
      case 'site': body = <SiteInspector project={project} />; break;
    }
  } else if (selection.length > 1) body = <MultiInspector ids={selection} project={project} />;
  else if (selection.length === 1 && scene) {
    const o = scene.objects.find((x) => x.id === selection[0]);
    body = o && <ObjectInspector key={o.id} o={o} project={project} />;
  }
  return <div className="inspector">{body ?? <div className="empty-state">Select an object, asset or page to inspect it.</div>}</div>;
}

export type { Phase };
