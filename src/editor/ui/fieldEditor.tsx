/** Maps registry field descriptors to Unity-style controls. No raw JSON editing anywhere. */
import { useRef } from 'react';
import type { Field } from '../../core/fields';
import type { Project } from '../../core/types';
import { ASSET_ICON, Icon, type IconName } from '../icons';
import { getState } from '../store';
import { ColorField, NumberField, ObjectField, type Option, type Phase, PropRow, Select, Slider, TextField, Toggle, VectorField, useScrub } from './controls';

export const nice = (k: string) => k.replace(/Id$/, '').replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

export function refOptions(project: Project | null, f: Extract<Field, { kind: 'ref' }>, sceneId?: string | null): { options: Option[]; icon: IconName; type: string } {
  if (!project) return { options: [], icon: 'box', type: f.refType };
  switch (f.refType) {
    case 'material': return { options: project.materials.map((m) => ({ value: m.id, label: m.name, icon: 'material' as IconName })), icon: 'material', type: 'Material' };
    case 'asset': {
      const list = project.assets.filter((a) => !f.assetKind || a.kind === f.assetKind || (f.assetKind === 'texture' && a.kind === 'video'));
      return { options: list.map((a) => ({ value: a.id, label: a.name, icon: ASSET_ICON[a.kind], hint: a.folder })), icon: ASSET_ICON[f.assetKind ?? 'other'], type: nice(f.assetKind ?? 'Asset') };
    }
    case 'object': {
      const scene = project.scenes.find((s) => s.id === (sceneId ?? getState().sceneId));
      return { options: (scene?.objects ?? []).map((o) => ({ value: o.id, label: o.name, icon: 'cube' as IconName })), icon: 'cube', type: 'GameObject' };
    }
    case 'clip': return { options: project.animations.map((c) => ({ value: c.id, label: c.name, icon: 'clip' as IconName, hint: project.scenes.find((s) => s.id === c.sceneId)?.name })), icon: 'clip', type: 'Animation Clip' };
    case 'page': return { options: project.site.pages.map((p) => ({ value: p.id, label: p.title, icon: 'page' as IconName })), icon: 'page', type: 'Page' };
    case 'scene': return { options: project.scenes.map((s) => ({ value: s.id, label: s.name, icon: 'scene' as IconName })), icon: 'scene', type: 'Scene' };
    case 'uicomponent': return { options: project.site.uiComponents.map((c) => ({ value: c.id, label: c.name, icon: 'ui' as IconName })), icon: 'ui', type: 'UI Component' };
    default: return { options: [], icon: 'box', type: f.refType };
  }
}

type ItemShape = { key: string; kind: 'string' | 'text' | 'asset' | 'page'; label?: string }[];

/** Known shapes of list-valued (json) fields. */
const LIST_SHAPES: Record<string, ItemShape | 'strings' | 'pages'> = {
  'list.items': 'strings',
  'links.items': [{ key: 'label', kind: 'string' }, { key: 'url', kind: 'string' }, { key: 'note', kind: 'string' }],
  'stats.items': [{ key: 'value', kind: 'string' }, { key: 'label', kind: 'string' }],
  'timeline.items': [{ key: 'date', kind: 'string' }, { key: 'title', kind: 'string' }, { key: 'text', kind: 'text' }],
  'gallery.items': [{ key: 'assetId', kind: 'asset', label: 'Image' }, { key: 'alt', kind: 'string' }, { key: 'caption', kind: 'string' }],
  'projectIndex.pageIds': 'pages',
  'uicomponent.params': [{ key: 'key', kind: 'string', label: 'Parameter' }, { key: 'default', kind: 'string' }],
};

function ListEditor({ shape, value, onChange, project }: { shape: ItemShape | 'strings' | 'pages'; value: unknown[]; onChange: (v: unknown[]) => void; project: Project | null }) {
  const list = Array.isArray(value) ? value : [];
  const set = (i: number, v: unknown) => onChange(list.map((x, j) => (j === i ? v : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const n = [...list];
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  const blank = shape === 'strings' ? '' : shape === 'pages' ? (project?.site.pages.find((p) => p.kind === 'project')?.id ?? '') : Object.fromEntries(shape.map((s) => [s.key, '']));
  const pageOpts = (project?.site.pages ?? []).map((p) => ({ value: p.id, label: p.title, icon: 'page' as IconName }));
  const imgOpts = (project?.assets ?? []).filter((a) => a.kind === 'texture').map((a) => ({ value: a.id, label: a.name, icon: 'image' as IconName }));
  return (
    <div className="listed">
      {list.map((item, i) => (
        <div key={i} className="listed-row">
          <span className="listed-n">{i + 1}</span>
          <div className="listed-body">
            {shape === 'strings' && <TextField value={String(item ?? '')} onChange={(v) => set(i, v)} />}
            {shape === 'pages' && <Select value={String(item)} options={pageOpts} onChange={(v) => set(i, v)} />}
            {Array.isArray(shape) && shape.map((s) => {
              const obj = (item ?? {}) as Record<string, unknown>;
              const v = obj[s.key];
              const put = (nv: unknown) => set(i, { ...obj, [s.key]: nv });
              return (
                <div className="listed-f" key={s.key}>
                  <span>{s.label ?? nice(s.key)}</span>
                  {s.kind === 'string' && <TextField value={String(v ?? '')} onChange={put} />}
                  {s.kind === 'text' && <TextField value={String(v ?? '')} onChange={put} multiline />}
                  {s.kind === 'asset' && <ObjectField value={(v as string) || null} options={imgOpts} onChange={put} typeLabel="Texture" icon="image" />}
                </div>
              );
            })}
          </div>
          <div className="listed-tools">
            <button className="ibtn tiny" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><Icon name="chevronDown" size={10} className="flip" /></button>
            <button className="ibtn tiny" title="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}><Icon name="chevronDown" size={10} /></button>
            <button className="ibtn tiny" title="Remove" onClick={() => onChange(list.filter((_, j) => j !== i))}><Icon name="minus" size={10} /></button>
          </div>
        </div>
      ))}
      <div className="listed-foot">
        <span className="dim">{list.length} item{list.length === 1 ? '' : 's'}</span>
        <button className="ibtn" title="Add item" onClick={() => onChange([...list, blank])}><Icon name="plus" size={12} /></button>
      </div>
    </div>
  );
}

function PointsEditor({ value, onChange }: { value: number[][]; onChange: (v: number[][], ph: Phase) => void }) {
  const list = Array.isArray(value) ? value : [];
  return (
    <div className="listed">
      {list.map((p, i) => (
        <div key={i} className="listed-row pts">
          <span className="listed-n">{i}</span>
          <div className="listed-body"><VectorField value={p} onChange={(v, ph) => onChange(list.map((x, j) => (j === i ? v : x)), ph)} /></div>
          <div className="listed-tools">
            <button className="ibtn tiny" title="Insert after" onClick={() => {
              const n = [...list];
              const next = list[i + 1] ?? p.map((x) => x + 1);
              n.splice(i + 1, 0, p.map((x, k) => +((x + next[k]) / 2).toFixed(3)));
              onChange(n, 'final');
            }}><Icon name="plus" size={10} /></button>
            <button className="ibtn tiny" title="Remove point" onClick={() => onChange(list.filter((_, j) => j !== i), 'final')}><Icon name="minus" size={10} /></button>
          </div>
        </div>
      ))}
      <div className="listed-foot">
        <span className="dim">{list.length} point{list.length === 1 ? '' : 's'}</span>
        <button className="ibtn" title="Add point" onClick={() => onChange([...list, list.length ? list[list.length - 1].map((x) => x + 1) : [0, 0, 0]], 'final')}><Icon name="plus" size={12} /></button>
      </div>
    </div>
  );
}

export interface FieldEditorProps {
  f: Field;
  value: unknown;
  onChange: (v: unknown, phase: Phase) => void;
  project: Project | null;
  ownerType?: string;
  animated?: 'anim' | 'rec' | null;
  onKey?: () => void;
  keyed?: boolean;
  sceneId?: string | null;
  label?: string;
}

export function FieldEditor({ f, value, onChange, project, ownerType, animated, onKey, keyed, sceneId, label }: FieldEditorProps) {
  const v = useRef(value);
  v.current = value;
  const step = f.kind === 'number' ? f.step ?? (f.max !== undefined && f.min !== undefined && f.max - f.min <= 2 ? 0.005 : 0.02) : 0.01;
  const scrub = useScrub(() => Number(v.current) || 0, (x, ph) => onChange(x, ph), step, f.kind === 'number' ? f.min : undefined, f.kind === 'number' ? f.max : undefined);
  const name = label ?? f.label ?? nice(f.key);
  let control: React.ReactNode;
  let wide = false;
  switch (f.kind) {
    case 'number':
      control = f.min !== undefined && f.max !== undefined && f.max - f.min <= 10 && f.step !== 1
        ? <Slider value={Number(value)} min={f.min} max={f.max} step={f.step} onChange={onChange} />
        : <NumberField value={Number(value)} onChange={onChange} step={step} min={f.min} max={f.max} label={name} />;
      break;
    case 'boolean':
      control = <Toggle value={!!value} onChange={(x) => onChange(x, 'final')} label={name} />;
      break;
    case 'color':
      control = <ColorField value={String(value)} onChange={onChange} />;
      break;
    case 'string':
      control = <TextField value={String(value ?? '')} onChange={(x) => onChange(x, 'final')} multiline={f.multiline} />;
      wide = !!f.multiline;
      break;
    case 'enum':
      control = <Select value={String(value)} options={f.options.map((o) => ({ value: o, label: nice(o) }))} onChange={(x) => onChange(x, 'final')} label={name} />;
      break;
    case 'vec2':
      control = <VectorField n={2} value={value as number[]} onChange={onChange} labels={f.key === 'range' || f.key === 'visibleRange' ? 'SE' : 'XY'} />;
      break;
    case 'vec3':
      control = <VectorField n={3} value={value as number[]} onChange={onChange} />;
      break;
    case 'vec3list':
      control = <PointsEditor value={value as number[][]} onChange={(x, ph) => onChange(x, ph)} />;
      wide = true;
      break;
    case 'ref': {
      const r = refOptions(project, f, sceneId);
      control = <ObjectField value={(value as string) ?? null} options={r.options} onChange={(x) => onChange(x, 'final')} typeLabel={r.type} icon={r.icon} />;
      break;
    }
    case 'json': {
      const shape = LIST_SHAPES[`${ownerType}.${f.key}`];
      if (shape) {
        control = <ListEditor shape={shape} value={value as unknown[]} project={project} onChange={(x) => onChange(x, 'final')} />;
        wide = true;
      } else control = <span className="dim">Edited elsewhere</span>;
      break;
    }
  }
  return (
    <PropRow label={name} scrub={f.kind === 'number' ? scrub : undefined} animated={animated} wide={wide} help={f.help} onKey={onKey} keyed={keyed}>
      {control}
    </PropRow>
  );
}
