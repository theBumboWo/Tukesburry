/** UI Canvas editor: RectTransform layout of page overlays and reusable UI components. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { UI_ELEMENTS } from '../../core/registry';
import type { RectTransform, UIElement, Vec2 } from '../../core/types';
import { Icon, type IconName } from '../icons';
import { cmd, setState, useStore } from '../store';
import { Select } from '../ui/controls';
import { anchorOf, openContextMenu, openMenu, promptDialog } from '../ui/overlay';
import { Tree, type TreeNode } from '../ui/tree';
import { DEVICES, DeviceFrame } from './Website';

const UI_ICON: Record<string, IconName> = { panel: 'box', text: 'text', button: 'target', image: 'image', progress: 'minus', sectionTitle: 'section', soundToggle: 'audio', instance: 'ui' };

function layout(r: RectTransform, W: number, H: number) {
  return {
    x: r.anchorMin[0] * W + r.offset[0] - r.pivot[0] * r.size[0],
    y: r.anchorMin[1] * H + r.offset[1] - r.pivot[1] * r.size[1],
    w: (r.anchorMax[0] - r.anchorMin[0]) * W + r.size[0],
    h: (r.anchorMax[1] - r.anchorMin[1]) * H + r.size[1],
  };
}

const hexA = (hex: string, a: number) => {
  const n = parseInt(String(hex).slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

function Box({ e, list, W, H, mobile, sel, onDown, params, nested }: { e: UIElement; list: UIElement[]; W: number; H: number; mobile: boolean; sel: string | null; onDown: (id: string, ev: React.PointerEvent, handle: boolean) => void; params: Record<string, string>; nested?: boolean }) {
  const project = useStore((s) => s.project)!;
  if (mobile && e.hideOnMobile) return null;
  const rect = mobile && e.mobileRect ? e.mobileRect : e.rect;
  const b = layout(rect, W, H);
  const p = e.props as Record<string, any>;
  const fill = (s: string) => s.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_m, k) => params[k] ?? `{{${k}}}`);
  const style: React.CSSProperties = { left: b.x, top: b.y, width: b.w, height: b.h };
  let inner: React.ReactNode = null;
  if (e.type === 'panel') Object.assign(style, { background: hexA(p.color, p.opacity), borderRadius: p.radius, border: `1px solid ${hexA(p.borderColor, p.borderOpacity)}` });
  if (e.type === 'text') {
    Object.assign(style, { fontSize: p.fontSize, fontWeight: Number(p.weight), color: p.color, opacity: p.opacity, textAlign: p.align, lineHeight: p.lineHeight, letterSpacing: `${p.letterSpacing}em`, textTransform: p.uppercase ? 'uppercase' : undefined, fontFamily: p.font === 'mono' ? 'ui-monospace, monospace' : 'inherit' });
    inner = fill(String(p.text));
  }
  if (e.type === 'button') inner = <span className={`ui-btn ${p.variant}`} style={{ fontSize: p.fontSize }}>{fill(String(p.label))}</span>;
  if (e.type === 'image') {
    const a = project.assets.find((x) => x.id === p.assetId);
    inner = a ? <img src={`/project-assets/${a.file}`} alt="" draggable={false} style={{ objectFit: p.fit, opacity: p.opacity }} /> : <span className="ui-ph"><Icon name="image" size={16} /></span>;
  }
  if (e.type === 'progress') inner = <div className="ui-prog" style={{ background: hexA(p.trackColor, p.trackOpacity) }}><i style={{ background: p.color }} /></div>;
  if (e.type === 'sectionTitle') {
    Object.assign(style, { fontSize: p.fontSize, color: p.color, fontFamily: 'ui-monospace, monospace', letterSpacing: '.14em', textTransform: 'uppercase' });
    inner = '01 / 05 — Section';
  }
  if (e.type === 'soundToggle') inner = <span className="ui-btn ghost">{p.labelOff}</span>;
  if (e.type === 'instance') {
    const comp = project.site.uiComponents.find((c) => c.id === p.componentId);
    if (comp) {
      const merged: Record<string, string> = Object.fromEntries(comp.params.map((x) => [x.key, x.default]));
      Object.assign(merged, p.params ?? {});
      inner = comp.elements.filter((x) => x.parentId === null).map((c) => <Box key={c.id} e={c} list={comp.elements} W={b.w} H={b.h} mobile={mobile} sel={null} onDown={() => undefined} params={merged} nested />);
    } else inner = <span className="ui-ph">No component</span>;
  }
  return (
    <div className={`ui-el ${e.type}${sel === e.id ? ' sel' : ''}`} style={style} onPointerDown={(ev) => {
      if (nested) return;
      ev.stopPropagation();
      onDown(e.id, ev, (ev.target as HTMLElement).dataset.handle === '1');
    }}>
      {inner}
      {list.filter((c) => c.parentId === e.id).map((c) => <Box key={c.id} e={c} list={list} W={b.w} H={b.h} mobile={mobile} sel={sel} onDown={onDown} params={params} nested={nested} />)}
      {sel === e.id && !nested && <>
        <span className="ui-handle" data-handle="1" />
        <span className="ui-pivot" style={{ left: `${rect.pivot[0] * 100}%`, top: `${rect.pivot[1] * 100}%` }} />
      </>}
    </div>
  );
}

export function UICanvasPanel() {
  const project = useStore((s) => s.project);
  const target = useStore((s) => s.uiTarget);
  const pageIdDefault = useStore((s) => s.pageId);
  const inspect = useStore((s) => s.inspect);
  const [device, setDevice] = useState(() => localStorage.getItem('tk-ui-device') ?? 'desktop');
  const [live, setLive] = useState<{ id: string; rect: RectTransform } | null>(null);
  const [scale, setScale] = useState(1);
  const frameRef = useRef<HTMLDivElement>(null);
  const t = target ?? (pageIdDefault ? { pageId: pageIdDefault } : project?.site.uiComponents[0] ? { componentId: project.site.uiComponents[0].id } : null);
  const page = t?.pageId ? project?.site.pages.find((p) => p.id === t.pageId) : undefined;
  const comp = t?.componentId ? project?.site.uiComponents.find((c) => c.id === t.componentId) : undefined;
  const sel = inspect?.kind === 'ui' ? inspect.id : null;
  const base = page?.overlay ?? comp?.elements ?? [];
  const [W, H] = (comp ? comp.size : [DEVICES[device].w, DEVICES[device].h]) as Vec2;
  const mobile = !comp && W < 721;
  const list = base.map((e) => (live && e.id === live.id ? { ...e, [mobile && e.mobileRect ? 'mobileRect' : 'rect']: live.rect } : e));

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const dev = el.querySelector('.device') as HTMLElement | null;
      const m = dev?.style.transform.match(/scale\(([\d.]+)\)/);
      if (m) setScale(Number(m[1]));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [W, H]);

  const nodes = useMemo<TreeNode[]>(() => {
    const build = (pid: string | null): TreeNode[] => base.filter((e) => e.parentId === pid).map((e) => ({ id: e.id, label: e.name, icon: UI_ICON[e.type] ?? 'ui', children: build(e.id), container: e.type === 'panel' }));
    return build(null);
  }, [base]);

  if (!project) return null;
  const container = t?.pageId ? { pageId: t.pageId } : { componentId: t?.componentId };

  const startDrag = (id: string, ev: React.PointerEvent, handle: boolean) => {
    setState({ inspect: { kind: 'ui', id } });
    const e = base.find((x) => x.id === id)!;
    const useMobile = mobile && !!e.mobileRect;
    const r0 = useMobile ? e.mobileRect! : e.rect;
    const sx = ev.clientX;
    const sy = ev.clientY;
    let rect = r0;
    const move = (m: PointerEvent) => {
      const dx = Math.round((m.clientX - sx) / scale);
      const dy = Math.round((m.clientY - sy) / scale);
      const snap = (v: number) => (m.shiftKey ? v : Math.round(v / 2) * 2);
      rect = handle
        ? { ...r0, size: [Math.max(2, snap(r0.size[0] + dx)), Math.max(2, snap(r0.size[1] + dy))], offset: [r0.offset[0] + r0.pivot[0] * dx, r0.offset[1] + r0.pivot[1] * dy] }
        : { ...r0, offset: [snap(r0.offset[0] + dx), snap(r0.offset[1] + dy)] };
      setLive({ id, rect });
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      if (rect !== r0) await cmd('updateUIElement', { elementId: id, [useMobile ? 'mobileRect' : 'rect']: rect }).catch(() => undefined);
      setLive(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };

  const add = async (type: string) => {
    const defaults: Record<string, Partial<UIElement>> = {
      text: { rect: { anchorMin: [0, 0], anchorMax: [0, 0], pivot: [0, 0], offset: [40, 120], size: [320, 40] } },
      button: { rect: { anchorMin: [1, 1], anchorMax: [1, 1], pivot: [1, 1], offset: [-40, -40], size: [160, 40] } },
      progress: { rect: { anchorMin: [0, 1], anchorMax: [1, 1], pivot: [0.5, 1], offset: [0, 0], size: [0, 3] } },
      panel: { rect: { anchorMin: [0, 0], anchorMax: [0, 0], pivot: [0, 0], offset: [40, 160], size: [320, 200] } },
    };
    const parent = sel ? base.find((x) => x.id === sel) : null;
    const e = await cmd('addUIElement', { ...container, type, parentId: parent?.type === 'panel' ? parent.id : null, ...(defaults[type] ?? {}) });
    setState({ inspect: { kind: 'ui', id: e.id } });
  };

  const nudge = (e: React.KeyboardEvent) => {
    if (!sel || (e.target as HTMLElement).closest('input, textarea')) return;
    const d = e.shiftKey ? 10 : 1;
    const dir = ({ ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] } as Record<string, [number, number]>)[e.key];
    if (e.key === 'Delete') {
      cmd('deleteUIElement', { elementId: sel }).then(() => setState({ inspect: null }));
      e.preventDefault();
      return;
    }
    if (!dir) return;
    e.preventDefault();
    const el = base.find((x) => x.id === sel)!;
    const useMobile = mobile && !!el.mobileRect;
    const r = useMobile ? el.mobileRect! : el.rect;
    cmd('updateUIElement', { elementId: sel, [useMobile ? 'mobileRect' : 'rect']: { ...r, offset: [r.offset[0] + dir[0], r.offset[1] + dir[1]] } }, `nudge|${sel}`);
  };

  const targets = [
    ...project.site.pages.map((p) => ({ value: `p:${p.id}`, label: p.title, group: 'Page Overlays', icon: 'page' as IconName })),
    ...project.site.uiComponents.map((c) => ({ value: `c:${c.id}`, label: c.name, group: 'UI Components', icon: 'ui' as IconName })),
    { value: '__new', label: 'New UI Component…', icon: 'plus' as IconName },
  ];

  return (
    <div className="uicanvas">
      <div className="web-side">
        <div className="ptool">
          <Select className="grow" label="Canvas" value={t?.pageId ? `p:${t.pageId}` : t?.componentId ? `c:${t.componentId}` : null} options={targets} placeholder="Choose a canvas" onChange={async (v) => {
            if (v === '__new') {
              const name = await promptDialog('New UI Component', 'Card', { label: 'Name', ok: 'Create' });
              if (!name) return;
              const c = await cmd('createUIComponent', { name, params: [{ key: 'title', default: 'Title' }], size: [320, 120] });
              setState({ uiTarget: { componentId: c.id }, inspect: { kind: 'uicomponent', id: c.id } });
              return;
            }
            const [k, id] = v.split(':');
            setState({ uiTarget: k === 'p' ? { pageId: id } : { componentId: id }, inspect: k === 'c' ? { kind: 'uicomponent', id } : null });
          }} />
          <button className="ibtn" title="Add element" aria-label="Add element" disabled={!t} onClick={(e) => openMenu(anchorOf(e.currentTarget), Object.values(UI_ELEMENTS).map((d) => ({ label: d.label, icon: UI_ICON[d.type], disabled: d.type === 'instance' && !!comp, action: () => add(d.type) })))}>
            <Icon name="plus" size={13} /><Icon name="chevronDown" size={9} />
          </button>
        </div>
        <Tree ariaLabel="UI hierarchy" nodes={nodes} selected={sel ? [sel] : []} storageKey={`ui-${t?.pageId ?? t?.componentId}`} dragMime="application/x-tk-ui"
          onSelect={(ids) => ids[0] && setState({ inspect: { kind: 'ui', id: ids[ids.length - 1] } })}
          onRename={(id, name) => cmd('updateUIElement', { elementId: id, name })}
          onDelete={(ids) => ids.forEach((id) => cmd('deleteUIElement', { elementId: id }))}
          onDrop={(ids, target2, pos) => {
            const tg = target2 ? base.find((x) => x.id === target2) : null;
            const parentId = tg && pos === 'inside' && tg.type === 'panel' ? tg.id : tg ? tg.parentId : null;
            ids.forEach((id) => cmd('updateUIElement', { elementId: id, parentId }));
          }}
          onContextMenu={(id, e) => openContextMenu(e, id ? [{ label: 'Delete', icon: 'trash', action: () => cmd('deleteUIElement', { elementId: id }) }] : Object.values(UI_ELEMENTS).map((d) => ({ label: `Add ${d.label}`, icon: UI_ICON[d.type], action: () => add(d.type) })))}
          emptyText={t ? 'No UI elements. Use + to add one.' : 'Choose a canvas'} />
      </div>
      <div className="webprev" tabIndex={0} onKeyDown={nudge} data-uicanvas>
        <div className="vbar">
          {!comp && <Select className="mini" value={device} label="Device" options={Object.entries(DEVICES).map(([k, v]) => ({ value: k, label: v.label, icon: v.icon }))} onChange={(v) => {
            setDevice(v);
            localStorage.setItem('tk-ui-device', v);
          }} />}
          {comp && <span className="dim">Component preview {W}×{H}</span>}
          <span className="grow" />
          <span className="dim">{mobile ? 'Mobile layout — elements with a mobile override use it' : 'Arrows nudge · Shift = 10px · drag corner to resize'}</span>
        </div>
        <div className="ui-stage" ref={frameRef} onPointerDown={() => setState({ inspect: null })}>
          <DeviceFrame w={W} h={H}>
            <div className="ui-frame">
              {list.filter((e) => e.parentId === null).map((e) => (
                <Box key={e.id} e={e} list={list} W={W} H={H} mobile={mobile} sel={sel} params={comp ? Object.fromEntries(comp.params.map((p) => [p.key, p.default])) : {}} onDown={startDrag} />
              ))}
            </div>
          </DeviceFrame>
        </div>
      </div>
    </div>
  );
}

