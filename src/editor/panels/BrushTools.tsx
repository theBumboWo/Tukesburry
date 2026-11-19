/**
 * Inspector tool strips for the Scene-view brushes (Unity Terrain / GPU instancer style):
 * terrain Sculpt · Paint Texture · Trees · Details · Place Objects, and instancer Paint · Volume · Erase.
 * Brush settings live in editor state; strokes are committed by the viewport's BrushController.
 */
import type { Field } from '../../core/fields';
import type { Project, SceneObject } from '../../core/types';
import { viewports } from '../commands';
import { Icon } from '../icons';
import { api, type BrushKind, type BrushState, cmd, DEFAULT_BRUSH, log, setState, useStore } from '../store';
import { ColorField, type Option, PropRow, Select, Toggle } from '../ui/controls';
import { FieldEditor } from '../ui/fieldEditor';
import { confirmDialog, openMenu, anchorOf } from '../ui/overlay';

type Proto = { type?: string; plant?: string; assetId?: string; prefabId?: string; color?: string; [k: string]: unknown };
type Layer = { name?: string; color?: string; map?: string | null; tiling?: number; [k: string]: unknown };

const SCULPT_OPS: Option[] = [
  { value: 'raise', label: 'Raise / Lower', hint: 'Shift lowers' },
  { value: 'set', label: 'Set Height' },
  { value: 'smooth', label: 'Smooth' },
  { value: 'flatten', label: 'Flatten', hint: 'to the height under the first dab' },
  { value: 'noise', label: 'Noise' },
];

const PLANTS = ['pine', 'fir', 'broadleaf', 'dead', 'rock', 'grass'];
const LAYER_COLORS = ['#4d6b3a', '#7a6a4f', '#8a8a82', '#c9c3b5', '#3f5a2e', '#5e4b3a', '#a39060', '#6d7a80'];

/** Per-kind defaults applied when a tool is picked (shared settings such as radius are kept). */
const KIND_DEFAULTS: Record<BrushKind, Partial<BrushState>> = {
  sculpt: { op: 'raise', strength: 0.25, hardness: 0.3 },
  paint: { op: 'paint', strength: 0.35, hardness: 0.4 },
  trees: { op: 'paint', density: 2, spacing: 3, maxSlope: 40, scaleMin: 0.8, scaleMax: 1.2 },
  details: { op: 'paint', density: 40, spacing: 0.3, maxSlope: 50, scaleMin: 0.7, scaleMax: 1.3 },
  objects: { op: 'paint', density: 1, spacing: 2, maxSlope: 60, scaleMin: 0.9, scaleMax: 1.1 },
  instances: { op: 'paint', density: 4, spacing: 0.8, maxSlope: 90, scaleMin: 0.8, scaleMax: 1.2, alignToNormal: 0 },
};

function useBrush(objectId: string) {
  const b = useStore((s) => s.brush);
  return b && b.objectId === objectId ? b : null;
}

function setBrush(patch: Partial<BrushState>) {
  setState((s) => (s.brush ? { brush: { ...s.brush, ...patch } } : {}));
}

function pick(objectId: string, kind: BrushKind, current: BrushState | null) {
  if (current?.kind === kind) {
    setState({ brush: null });
    return;
  }
  setState({ brush: { ...DEFAULT_BRUSH, ...lastShared, ...KIND_DEFAULTS[kind], objectId, kind, op: KIND_DEFAULTS[kind].op ?? 'paint' } as BrushState, selection: [objectId] });
  viewports.scene?.invalidate();
}

/** Settings the user tuned last time (radius, strength, hardness) survive switching tools. */
let lastShared: Partial<BrushState> = {};

function num(key: keyof BrushState, label: string, min: number, max: number, step: number, help?: string): Field {
  return { key: key as string, kind: 'number', label, default: 0, min, max, step, help };
}

function Num({ b, f, project }: { b: BrushState; f: Field; project: Project }) {
  return (
    <FieldEditor f={f} project={project} value={b[f.key as keyof BrushState]} onChange={(v) => {
      const patch = { [f.key]: v } as Partial<BrushState>;
      if (['radius', 'strength', 'hardness'].includes(f.key)) lastShared = { ...lastShared, ...patch };
      setBrush(patch);
    }} />
  );
}

function ToolBar({ tools, active, onPick }: { tools: { kind: string; icon: string; label: string }[]; active: string | null; onPick: (k: string) => void }) {
  return (
    <div className="brushbar" role="toolbar">
      {tools.map((t) => (
        <button key={t.kind} type="button" className={`brushbtn${active === t.kind ? ' on' : ''}`} title={t.label} aria-pressed={active === t.kind} onClick={() => onPick(t.kind)}>
          <Icon name={t.icon} size={16} />
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

function OpBar({ ops, b }: { ops: { op: string; label: string }[]; b: BrushState }) {
  return (
    <div className="btnrow">
      {ops.map((o) => <button key={o.op} type="button" className={`btn mini${b.op === o.op ? ' primary' : ''}`} onClick={() => setBrush({ op: o.op })}>{o.label}</button>)}
    </div>
  );
}

function protoLabel(p: Proto, project: Project) {
  if (p.type === 'plant') return `Plant: ${p.plant ?? 'pine'}`;
  if (p.type === 'model') return project.assets.find((a) => a.id === p.assetId)?.name ?? `Model (missing ${p.assetId})`;
  if (p.type === 'prefab') return project.prefabs.find((x) => x.id === p.prefabId)?.name ?? `Prefab (missing ${p.prefabId})`;
  return 'Unknown';
}

function addProtoMenu(anchor: Element, project: Project, onAdd: (p: Proto) => void) {
  const models = project.assets.filter((a) => a.kind === 'model');
  openMenu(anchorOf(anchor), [
    { label: 'Built-in Plant', submenu: PLANTS.map((plant) => ({ label: plant, action: () => onAdd({ type: 'plant', plant }) })) },
    { label: 'Model', disabled: !models.length, submenu: models.map((a) => ({ label: a.name, icon: 'cube', action: () => onAdd({ type: 'model', assetId: a.id }) })) },
    { label: 'Prefab', disabled: !project.prefabs.length, submenu: project.prefabs.map((p) => ({ label: p.name, icon: 'cube', action: () => onAdd({ type: 'prefab', prefabId: p.id }) })) },
  ]);
}

/** Selectable prototype list with add / remove. */
function ProtoList({ protos, selected, project, onSelect, onChange, title }: { protos: Proto[]; selected: number; project: Project; onSelect: (i: number) => void; onChange: (p: Proto[]) => void; title: string }) {
  return (
    <div className="protolist">
      <div className="protolist-h">
        <span className="dim">{title}</span>
        <button type="button" className="ibtn tiny" title="Add prototype" onClick={(e) => addProtoMenu(e.currentTarget, project, (p) => {
          onChange([...protos, p]);
          onSelect(protos.length);
        })}><Icon name="plus" size={12} /></button>
      </div>
      {!protos.length && <div className="protolist-empty dim">None yet: press + to add a plant, model or prefab.</div>}
      {protos.map((p, i) => (
        <div key={i} className={`protorow${i === selected ? ' sel' : ''}`} onClick={() => onSelect(i)}>
          <Icon name={p.type === 'plant' ? 'tree' : 'cube'} size={13} />
          <span className="protorow-l">{protoLabel(p, project)}</span>
          <button type="button" className="ibtn tiny" title="Remove (placed instances of it are no longer drawn)" onClick={(e) => {
            e.stopPropagation();
            onChange(protos.filter((_, k) => k !== i));
            if (selected >= protos.length - 1) onSelect(Math.max(0, protos.length - 2));
          }}><Icon name="x" size={11} /></button>
        </div>
      ))}
    </div>
  );
}

const HINT = <p className="insp-hint">Paint in the Scene view with <b>LMB</b> · <b>Shift</b> inverts (lower / erase) · <b>[</b> <b>]</b> resize · <b>Esc</b> leaves the tool · <b>Alt+LMB</b> orbits.</p>;

// ───────────────────────────── terrain ─────────────────────────────

const TERRAIN_TOOLS = [
  { kind: 'sculpt', icon: 'mountain', label: 'Sculpt' },
  { kind: 'paint', icon: 'brush', label: 'Paint' },
  { kind: 'trees', icon: 'tree', label: 'Trees' },
  { kind: 'details', icon: 'grass', label: 'Details' },
  { kind: 'objects', icon: 'stamp', label: 'Objects' },
];

export function TerrainTools({ o, props, project }: { o: SceneObject; props: Record<string, unknown>; project: Project }) {
  const b = useBrush(o.id);
  const layers = (props.layers as Layer[]) ?? [];
  const update = (p: Record<string, unknown>) => cmd('updateComponent', { objectId: o.id, component: 'terrain', props: p });
  const textures: Option[] = [{ value: '', label: 'None (colour only)' }, ...project.assets.filter((a) => a.kind === 'texture').map((a) => ({ value: a.id, label: a.name, icon: 'image' as const }))];
  const sources: Option[] = [
    ...project.assets.filter((a) => a.kind === 'model').map((a) => ({ value: `model:${a.id}`, label: a.name, icon: 'cube' as const, group: 'Models' })),
    ...project.prefabs.map((p) => ({ value: `prefab:${p.id}`, label: p.name, icon: 'cube' as const, group: 'Prefabs' })),
  ];
  const srcValue = b?.source ? (b.source.type === 'model' ? `model:${b.source.assetId}` : `prefab:${b.source.prefabId}`) : null;
  const layer = b ? layers[b.layer] : undefined;
  return (
    <div className="brushtools">
      <ToolBar tools={TERRAIN_TOOLS} active={b?.kind ?? null} onPick={(k) => pick(o.id, k as BrushKind, b)} />
      {!b && <p className="insp-hint">Pick a tool to sculpt the heightmap, paint texture layers, or paint trees, details and objects in the Scene view.</p>}
      {b?.kind === 'sculpt' && (
        <>
          <PropRow label="Mode"><Select value={b.op === 'lower' ? 'raise' : b.op} options={SCULPT_OPS} onChange={(v) => setBrush({ op: v })} /></PropRow>
          <Num b={b} project={project} f={num('radius', 'Brush Size', 0.1, 200, 0.1, 'Radius in metres ([ and ] in the Scene view)')} />
          <Num b={b} project={project} f={num('strength', 'Strength', 0.001, b.op === 'raise' || b.op === 'lower' || b.op === 'noise' ? 5 : 1, 0.01, b.op === 'raise' || b.op === 'noise' ? 'Metres per dab' : 'Blend per dab')} />
          <Num b={b} project={project} f={num('hardness', 'Hardness', 0, 1, 0.01, '0 = soft falloff, 1 = hard edge')} />
          {b.op === 'set' && <Num b={b} project={project} f={num('target', 'Height', -1000, 1000, 0.1, 'World Y the brush pulls the surface to')} />}
          {b.op === 'noise' && <Num b={b} project={project} f={num('noiseScale', 'Noise Size', 0.5, 200, 0.5, 'Feature size in metres')} />}
          <div className="btnrow">
            <button type="button" className="btn mini" title="Bake the procedural noise settings into the heightmap (replaces sculpting)" onClick={async () => {
              if (props.heightData && (await confirmDialog('Regenerate terrain', 'Replace the sculpted heightmap with the procedural noise? (Ctrl+Z restores it)', [{ label: 'Cancel', value: 'no' }, { label: 'Regenerate', value: 'yes', danger: true }])) !== 'yes') return;
              api('/api/data/terrainGenerate', { objectId: o.id }).then(() => log('Terrain regenerated from noise'));
            }}>Regenerate From Noise</button>
            <button type="button" className="btn mini" title="Resample the heightmap to another resolution" onClick={(e) => openMenu(anchorOf(e.currentTarget), [64, 128, 256, 512, 1024].map((r) => ({
              label: `${r} × ${r}${r === props.resolution ? '  (current)' : ''}`,
              action: () => api('/api/data/terrainResize', { objectId: o.id, resolution: r }).then(() => log(`Terrain heightmap resampled to ${r}`)),
            })))}>Resolution…</button>
          </div>
        </>
      )}
      {b?.kind === 'paint' && (
        <>
          <div className="protolist">
            <div className="protolist-h">
              <span className="dim">Layers ({layers.length}/8)</span>
              <button type="button" className="ibtn tiny" title="Add layer" disabled={layers.length >= 8} onClick={() => {
                update({ layers: [...layers, { name: `Layer ${layers.length + 1}`, color: LAYER_COLORS[layers.length % 8], tiling: 4 }] });
                setBrush({ layer: layers.length });
              }}><Icon name="plus" size={12} /></button>
            </div>
            {!layers.length && <div className="protolist-empty dim">No layers: the terrain uses height/slope colours. Add a layer to start painting (the first layer covers everything).</div>}
            {layers.map((l, i) => (
              <div key={i} className={`protorow${i === b.layer ? ' sel' : ''}`} onClick={() => setBrush({ layer: i })}>
                <span className="swatch" style={{ background: l.color ?? '#777' }} />
                <span className="protorow-l">{l.name ?? `Layer ${i + 1}`}{l.map ? ` · ${project.assets.find((a) => a.id === l.map)?.name ?? 'texture'}` : ''}</span>
              </div>
            ))}
          </div>
          {layer && (
            <>
              <PropRow label="Colour"><ColorField value={layer.color ?? '#777777'} onChange={(v, ph) => ph === 'final' && update({ layers: layers.map((x, k) => (k === b.layer ? { ...x, color: v } : x)) })} /></PropRow>
              <PropRow label="Texture"><Select value={(layer.map as string) ?? ''} options={textures} onChange={(v) => update({ layers: layers.map((x, k) => (k === b.layer ? { ...x, map: v || null } : x)) })} /></PropRow>
              <FieldEditor f={{ key: 'tiling', kind: 'number', label: 'Tiling', default: 4, min: 0.1, max: 500, step: 0.1, help: 'Metres per texture repeat' }} project={project} value={layer.tiling ?? 4}
                onChange={(v, ph) => ph === 'final' && update({ layers: layers.map((x, k) => (k === b.layer ? { ...x, tiling: v } : x)) })} />
            </>
          )}
          <Num b={b} project={project} f={num('radius', 'Brush Size', 0.1, 200, 0.1)} />
          <Num b={b} project={project} f={num('strength', 'Opacity', 0.01, 1, 0.01, 'Blend per dab')} />
          <Num b={b} project={project} f={num('hardness', 'Hardness', 0, 1, 0.01)} />
        </>
      )}
      {(b?.kind === 'trees' || b?.kind === 'details') && (
        <>
          <ProtoList title={b.kind === 'trees' ? 'Tree prototypes' : 'Detail prototypes (grass, flowers, pebbles)'} protos={(props[b.kind] as Proto[]) ?? []} selected={b.prototype} project={project}
            onSelect={(i) => setBrush({ prototype: i })} onChange={(p) => update({ [b.kind]: p })} />
          <OpBar b={b} ops={[{ op: 'paint', label: 'Paint' }, { op: 'erase', label: 'Erase All Types' }]} />
          <Num b={b} project={project} f={num('radius', 'Brush Size', 0.1, 200, 0.1)} />
          <Num b={b} project={project} f={num('density', 'Density', 0.01, 2000, 0.1, 'Instances per 100 m² per dab')} />
          <Num b={b} project={project} f={num('spacing', 'Min Spacing', 0, 50, 0.05, 'Minimum distance between instances (m)')} />
          <Num b={b} project={project} f={num('scaleMin', 'Scale Min', 0.01, 20, 0.01)} />
          <Num b={b} project={project} f={num('scaleMax', 'Scale Max', 0.01, 20, 0.01)} />
          <Num b={b} project={project} f={num('maxSlope', 'Max Slope', 0, 90, 1, 'Degrees; steeper ground gets nothing')} />
        </>
      )}
      {b?.kind === 'objects' && (
        <>
          <PropRow label="Place"><Select value={srcValue} options={sources} placeholder={sources.length ? 'Pick a model or prefab' : 'Import a model or create a prefab first'} onChange={(v) => {
            const [t, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
            setBrush({ source: t === 'model' ? { type: 'model', assetId: id } : { type: 'prefab', prefabId: id } });
          }} /></PropRow>
          <OpBar b={b} ops={[{ op: 'paint', label: 'Place' }, { op: 'erase', label: 'Erase' }]} />
          <Num b={b} project={project} f={num('radius', 'Brush Size', 0.1, 200, 0.1)} />
          <Num b={b} project={project} f={num('density', 'Density', 0.01, 100, 0.01, 'Objects per 100 m² per dab')} />
          <Num b={b} project={project} f={num('spacing', 'Min Spacing', 0, 100, 0.1)} />
          <Num b={b} project={project} f={num('scaleMin', 'Scale Min', 0.01, 20, 0.01)} />
          <Num b={b} project={project} f={num('scaleMax', 'Scale Max', 0.01, 20, 0.01)} />
          <Num b={b} project={project} f={num('maxSlope', 'Max Slope', 0, 90, 1)} />
          <p className="insp-hint">Places separate GameObjects (selectable, animatable). For thousands of copies use a GPU Instancer instead.</p>
        </>
      )}
      {b && HINT}
    </div>
  );
}

// ───────────────────────────── GPU instancer ─────────────────────────────

const INSTANCER_TOOLS = [
  { kind: 'paint', icon: 'brush', label: 'Paint' },
  { kind: 'volume', icon: 'layers', label: 'Volume' },
  { kind: 'erase', icon: 'eraser', label: 'Erase' },
];

export function InstancerTools({ o, props, project }: { o: SceneObject; props: Record<string, unknown>; project: Project }) {
  const b = useBrush(o.id);
  useStore((s) => s.revision);
  const protos = (props.prototypes as Proto[]) ?? [];
  const update = (p: Record<string, unknown>) => cmd('updateComponent', { objectId: o.id, component: 'instancer', props: p });
  const set = viewports.scene?.rt?.instanceSets.get(o.id);
  const painted = props.mode === 'painted';
  return (
    <div className="brushtools">
      <ProtoList title="Prototypes" protos={protos} selected={b?.prototype ?? 0} project={project} onSelect={(i) => b && setBrush({ prototype: i })} onChange={(p) => update({ prototypes: p })} />
      {set && <PropRow label="Instances"><span className="ro">{set.instanceCount.toLocaleString()} ({set.drawn.toLocaleString()} drawn last frame)</span></PropRow>}
      {!painted && (
        <>
          <p className="insp-hint">Volume mode scatters <b>Count</b> instances procedurally in the box. Switch to painted mode to place them with brushes.</p>
          <div className="btnrow"><button type="button" className="btn mini" onClick={() => update({ mode: 'painted' })}>Use Painted Mode</button></div>
        </>
      )}
      {painted && (
        <>
          <ToolBar tools={INSTANCER_TOOLS} active={b ? b.op : null} onPick={(k) => {
            if (b?.op === k) setState({ brush: null });
            else if (b) setBrush({ op: k });
            else {
              pick(o.id, 'instances', null);
              setBrush({ op: k });
            }
          }} />
          {b && (
            <>
              <Num b={b} project={project} f={num('radius', 'Brush Size', 0.05, 200, 0.05)} />
              {b.op !== 'erase' && (
                <>
                  <Num b={b} project={project} f={num('density', 'Density', 0.01, 2000, 0.1, b.op === 'volume' ? 'Instances per 100 m³ per dab' : 'Instances per 100 m² per dab')} />
                  <Num b={b} project={project} f={num('spacing', 'Min Spacing', 0, 50, 0.05)} />
                  <Num b={b} project={project} f={num('scaleMin', 'Scale Min', 0.01, 20, 0.01)} />
                  <Num b={b} project={project} f={num('scaleMax', 'Scale Max', 0.01, 20, 0.01)} />
                  {b.op === 'paint' && <Num b={b} project={project} f={num('alignToNormal', 'Align To Surface', 0, 1, 0.01, '0 = upright, 1 = follows the surface normal')} />}
                  {b.op === 'paint' && <Num b={b} project={project} f={num('maxSlope', 'Max Slope', 0, 90, 1)} />}
                </>
              )}
              {HINT}
            </>
          )}
          <div className="btnrow">
            <button type="button" className="btn mini danger" disabled={!set?.instanceCount} onClick={async () => {
              if ((await confirmDialog('Clear instances', `Remove all ${set?.instanceCount ?? 0} painted instances? (Ctrl+Z restores them)`, [{ label: 'Cancel', value: 'no' }, { label: 'Clear', value: 'yes', danger: true }])) === 'yes') api('/api/data/instancesClear', { objectId: o.id });
            }}>Clear All</button>
          </div>
        </>
      )}
    </div>
  );
}

// ───────────────────────────── model asset ─────────────────────────────

/** Import settings of a model asset: optimisation report, LOD triangles, re-import with other options. */
export function ModelImportInfo({ assetId, meta }: { assetId: string; meta: Record<string, unknown> }) {
  const opts = (meta.options ?? {}) as { lods?: number[]; maxTextureSize?: number; join?: boolean; compress?: boolean };
  const lodTris = (meta.lodTriangles as number[] | undefined) ?? [];
  const report = (meta.optimization as string[] | undefined) ?? [];
  const reopt = (o: Record<string, unknown>, what: string) => {
    log(`Re-optimizing model (${what})…`);
    api('/api/assets/optimize', { assetId, options: o }).then(() => log(`Model re-optimized (${what})`));
  };
  return (
    <>
      {lodTris.length > 0 && (
        <PropRow label="LODs"><span className="ro">{lodTris.map((t, i) => `LOD${i}: ${t.toLocaleString()}`).join(' · ')}</span></PropRow>
      )}
      {report.map((r, i) => <p key={i} className="insp-hint mono">{r}</p>)}
      {typeof meta.optimizationError === 'string' && <p className="insp-hint" style={{ color: '#ff8a84' }}>Optimisation failed: {meta.optimizationError}</p>}
      {Array.isArray(meta.missingFiles) && <p className="insp-hint" style={{ color: '#e8c06a' }}>Missing external files (embed textures in the FBX or import them separately): {(meta.missingFiles as string[]).join(', ')}</p>}
      <PropRow label="Generate LODs"><Toggle value={(opts.lods ?? [0.5, 0.2]).length > 0} onChange={(v) => reopt({ lods: v ? [0.5, 0.2] : [] }, v ? 'LODs on' : 'LODs off')} /></PropRow>
      <PropRow label="Join Meshes" help="Static models: merge meshes sharing a material (fewer draw calls)"><Toggle value={opts.join ?? true} onChange={(v) => reopt({ join: v }, `join ${v ? 'on' : 'off'}`)} /></PropRow>
      <PropRow label="Compression" help="meshopt + quantization"><Toggle value={opts.compress ?? true} onChange={(v) => reopt({ compress: v }, `compression ${v ? 'on' : 'off'}`)} /></PropRow>
      <PropRow label="Max Texture">
        <Select value={String(opts.maxTextureSize ?? 2048)} options={['512', '1024', '2048', '4096'].map((v) => ({ value: v, label: `${v} px` }))} onChange={(v) => reopt({ maxTextureSize: +v }, `textures ≤ ${v}px`)} />
      </PropRow>
      <div className="btnrow">
        <button type="button" className="btn mini" title="Run the import pipeline again from the original file" onClick={() => reopt({}, 'same settings')}>Re-import</button>
      </div>
    </>
  );
}
