import { useEffect, useMemo, useRef, useState } from 'react';
import { BLOCKS } from '../../core/registry';
import type { Page } from '../../core/types';
import { Icon, type IconName } from '../icons';
import { cmd, desktop, getState, setState, useStore } from '../store';
import { IconButton, Select } from '../ui/controls';
import { anchorOf, confirmDialog, openContextMenu, openMenu, promptDialog, type MenuItem } from '../ui/overlay';
import { Tree, type TreeNode } from '../ui/tree';

const BLOCK_ICON: Record<string, IconName> = { heading: 'text', text: 'section', image: 'image', video: 'clip', gallery: 'image', list: 'section', links: 'link', button: 'target', stats: 'stats', quote: 'text', code: 'console', timeline: 'clip', projectIndex: 'layers', callout: 'info', embed: 'globe', divider: 'minus', spacer: 'box' };

export const DEVICES: Record<string, { w: number; h: number; label: string; icon: IconName }> = {
  desktop: { w: 1440, h: 900, label: 'Desktop 1440×900', icon: 'monitor' },
  laptop: { w: 1280, h: 800, label: 'Laptop 1280×800', icon: 'monitor' },
  tablet: { w: 834, h: 1112, label: 'Tablet 834×1112', icon: 'phone' },
  mobile: { w: 390, h: 844, label: 'Phone 390×844', icon: 'phone' },
};

/** Renders a fixed-size device viewport scaled to fit its container (no layout distortion). */
export function DeviceFrame({ w, h, children }: { w: number; h: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 800, h: 600 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  const scale = Math.max(0.05, Math.min(1, (box.w - 24) / w, (box.h - 24) / h));
  return (
    <div className="device-stage" ref={ref}>
      <div className="device-shell" style={{ width: w * scale, height: h * scale }}>
        <div className="device" style={{ width: w, height: h, transform: `scale(${scale})` }}>{children}</div>
      </div>
      <span className="device-scale">{Math.round(scale * 100)}%</span>
    </div>
  );
}

function Preview({ page }: { page: Page }) {
  const revision = useStore((s) => s.revision);
  const frame = useRef<HTMLIFrameElement>(null);
  const [device, setDevice] = useState(() => localStorage.getItem('tk-web-device') ?? 'desktop');
  const [src, setSrc] = useState(`/preview/${page.slug}/`);
  const [progress, setProgress] = useState(0);
  const d = DEVICES[device] ?? DEVICES.desktop;
  const keep = useRef(0);
  useEffect(() => {
    const t = setTimeout(() => {
      keep.current = progress;
      setSrc(`/preview/${page.slug}/?r=${revision}`);
    }, 400);
    return () => clearTimeout(t);
  }, [revision, page.slug]);
  const scrollTo = (p: number) => {
    const w = frame.current?.contentWindow;
    const main = w?.document.getElementById('content');
    if (!w || !main) return;
    w.scrollTo(0, p * Math.max(1, main.offsetHeight - w.innerHeight));
  };
  useEffect(() => {
    const i = setInterval(() => {
      const w = frame.current?.contentWindow;
      const main = w?.document?.getElementById('content');
      if (!w || !main) return;
      setProgress(Math.max(0, Math.min(1, w.scrollY / Math.max(1, main.offsetHeight - w.innerHeight))));
    }, 150);
    return () => clearInterval(i);
  }, []);
  useEffect(() => {
    const onSec = (e: Event) => scrollTo((e as CustomEvent<number>).detail);
    window.addEventListener('tk-preview-scroll', onSec);
    return () => window.removeEventListener('tk-preview-scroll', onSec);
  }, []);
  const sections = page.sections;
  return (
    <div className="webprev">
      <div className="vbar">
        <Select className="mini" value={device} label="Device" options={Object.entries(DEVICES).map(([k, v]) => ({ value: k, label: v.label, icon: v.icon }))} onChange={(v) => {
          setDevice(v);
          localStorage.setItem('tk-web-device', v);
        }} />
        <div className="scrollbar-ctl" title="Page scroll progress">
          <div className="sb-track" onPointerDown={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const at = (cx: number) => {
              const p = Math.max(0, Math.min(1, (cx - r.left) / r.width));
              setProgress(p);
              scrollTo(p);
            };
            at(e.clientX);
            const move = (m: PointerEvent) => at(m.clientX);
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
          }}>
            {sections.map((s) => <span key={s.id} className="sb-sec" title={s.title} style={{ left: `${s.range[0] * 100}%`, width: `${(s.range[1] - s.range[0]) * 100}%` }} />)}
            <span className="sb-head" style={{ left: `${progress * 100}%` }} />
          </div>
          <span className="mono dim">{Math.round(progress * 100)}%</span>
        </div>
        <IconButton icon="refresh" title="Reload preview" onClick={() => setSrc(`/preview/${page.slug}/?r=${Date.now()}`)} />
        <IconButton icon="external" title="Open in browser" onClick={() => {
          const url = `${getState().hostUrl}/preview/${page.slug}/`;
          if (desktop) desktop.openExternal(url);
          else window.open(url, '_blank', 'noopener');
        }} />
      </div>
      <DeviceFrame w={d.w} h={d.h}>
        <iframe ref={frame} src={src} title="Website preview" onLoad={() => keep.current && setTimeout(() => scrollTo(keep.current), 300)} />
      </DeviceFrame>
    </div>
  );
}

export function WebsitePanel() {
  const project = useStore((s) => s.project);
  const inspect = useStore((s) => s.inspect);
  const pageId = useStore((s) => s.pageId);
  const [rename, setRename] = useState<string | null>(null);

  const nodes = useMemo<TreeNode[]>(() => {
    if (!project) return [];
    return [{
      id: 'site', label: project.site.title || 'Website', icon: 'globe', bold: true, draggable: false,
      children: project.site.pages.map((p) => ({
        id: `page:${p.id}`, label: p.title, icon: 'page', badge: p.id === project.site.homePageId ? 'home' : p.kind === 'project' ? undefined : p.kind, draggable: false,
        children: p.sections.map((s) => ({
          id: `section:${s.id}`, label: s.title || '(untitled section)', icon: 'section',
          children: s.blocks.map((b) => ({ id: `block:${b.id}`, label: `${BLOCKS[b.type]?.label ?? b.type}${b.props.text || b.props.label ? ` — ${String(b.props.text ?? b.props.label).slice(0, 40)}` : ''}`, icon: BLOCK_ICON[b.type] ?? 'block', container: false })),
        })),
      })),
    }];
  }, [project]);

  if (!project) return null;
  const page = project.site.pages.find((p) => p.id === pageId) ?? project.site.pages[0];
  const selected = inspect && 'id' in inspect && ['page', 'section', 'block'].includes(inspect.kind) ? [`${inspect.kind}:${inspect.id}`] : inspect?.kind === 'site' ? ['site'] : [];

  const pageOf = (id: string) => project.site.pages.find((p) => p.id === id || p.sections.some((s) => s.id === id || s.blocks.some((b) => b.id === id)));
  const select = (key: string) => {
    if (key === 'site') return setState({ inspect: { kind: 'site' } });
    const [kind, id] = key.split(':') as ['page' | 'section' | 'block', string];
    const pg = pageOf(id);
    setState({ inspect: { kind, id }, ...(pg ? { pageId: pg.id } : {}) });
    if (kind === 'section') {
      const s = pg?.sections.find((x) => x.id === id);
      if (s) window.dispatchEvent(new CustomEvent('tk-preview-scroll', { detail: s.range[0] + Math.min(0.05, (s.range[1] - s.range[0]) * 0.3) }));
    }
  };

  const addPage = async () => {
    const title = await promptDialog('New Page', project.site.pages.length ? 'New Project' : 'Home', { label: 'Page title', ok: 'Create' });
    if (!title) return;
    const p = await cmd('createPage', { title, kind: project.site.pages.length ? 'project' : 'main', sceneId: project.settings.defaultSceneId, mode: project.site.pages.length ? 'document' : 'scroll' });
    setState({ pageId: p.id, inspect: { kind: 'page', id: p.id } });
  };
  const addSection = async (pg: Page | undefined = page) => {
    if (!pg) return;
    const last = pg.sections[pg.sections.length - 1];
    const start = last ? Math.min(0.95, +(last.range[1] + 0.02).toFixed(3)) : 0;
    const s = await cmd('createSection', { pageId: pg.id, title: `Section ${pg.sections.length + 1}`, range: [start, Math.min(1, +(start + 0.15).toFixed(3))], blocks: [{ type: 'heading', props: { text: 'New section' } }, { type: 'text', props: { text: 'Write something.' } }] });
    setState({ inspect: { kind: 'section', id: s.id } });
  };
  const blockMenu = (sectionId: string): MenuItem[] => Object.values(BLOCKS).map((b) => ({
    label: b.label, icon: BLOCK_ICON[b.type], action: async () => {
      const blk = await cmd('addBlock', { sectionId, type: b.type });
      setState({ inspect: { kind: 'block', id: blk.id } });
    },
  }));
  const currentSectionId = () => {
    if (inspect?.kind === 'section') return inspect.id;
    if (inspect?.kind === 'block') return project.site.pages.flatMap((p) => p.sections).find((s) => s.blocks.some((b) => b.id === inspect.id))?.id;
    return page?.sections[page.sections.length - 1]?.id;
  };
  const del = async (key: string) => {
    const [kind, id] = key.split(':');
    if (kind === 'block') return cmd('deleteBlock', { blockId: id });
    if (kind === 'section') return cmd('deleteSection', { sectionId: id });
    if (kind === 'page') {
      const pg = project.site.pages.find((p) => p.id === id);
      const r = await confirmDialog('Delete page', `Delete the page "${pg?.title}" and all its sections?`, [{ label: 'Cancel', value: 'no' }, { label: 'Delete', value: 'yes', danger: true }]);
      if (r === 'yes') cmd('deletePage', { pageId: id }).then(() => setState({ inspect: null }));
    }
  };
  const ctx = (key: string | null, e: React.MouseEvent) => {
    const [kind, id] = (key ?? 'site').split(':');
    const items: MenuItem[] = [];
    if (kind === 'page') items.push({ label: 'Add Section', icon: 'section', action: () => addSection(project.site.pages.find((p) => p.id === id)) }, { label: 'Make Home Page', disabled: project.site.homePageId === id, action: () => cmd('updateSite', { homePageId: id }) }, { label: 'Rename', shortcut: 'F2', action: () => setRename(key) }, { separator: true }, { label: 'Delete Page', icon: 'trash', action: () => del(key!) });
    else if (kind === 'section') items.push({ label: 'Add Block', submenu: blockMenu(id) }, { label: 'Rename', shortcut: 'F2', action: () => setRename(key) }, { separator: true }, { label: 'Delete Section', icon: 'trash', action: () => del(key!) });
    else if (kind === 'block') items.push({ label: 'Delete Block', icon: 'trash', action: () => del(key!) });
    else items.push({ label: 'Add Page', icon: 'page', action: addPage }, { label: 'Site Settings', icon: 'gear', action: () => setState({ inspect: { kind: 'site' } }) });
    openContextMenu(e, items);
  };
  const onDrop = async (ids: string[], target: string | null, pos: 'before' | 'inside' | 'after') => {
    const src = ids[0];
    if (!src || !target) return;
    const [sk, sid] = src.split(':');
    const [tk, tid] = target.split(':');
    if (sk === 'block') {
      if (tk === 'section') return cmd('moveBlock', { blockId: sid, sectionId: tid, index: 9999 });
      if (tk === 'block') {
        const sec = project.site.pages.flatMap((p) => p.sections).find((s) => s.blocks.some((b) => b.id === tid))!;
        const others = sec.blocks.filter((b) => b.id !== sid);
        const i = others.findIndex((b) => b.id === tid);
        return cmd('moveBlock', { blockId: sid, sectionId: sec.id, index: pos === 'before' ? i : i + 1 });
      }
    }
    if (sk === 'section' && tk === 'section') {
      const pg = pageOf(tid)!;
      if (pg !== pageOf(sid)) return;
      const others = pg.sections.filter((s) => s.id !== sid);
      const i = others.findIndex((s) => s.id === tid);
      return cmd('moveSection', { sectionId: sid, index: pos === 'before' ? i : i + 1 });
    }
  };

  return (
    <div className="website">
      <div className="web-side">
        <div className="ptool">
          <button className="ibtn" title="Add" aria-label="Add" onClick={(e) => {
            const sid = currentSectionId();
            openMenu(anchorOf(e.currentTarget), [
              { label: 'Page', icon: 'page', action: addPage },
              { label: 'Section', icon: 'section', disabled: !page, action: () => addSection(pageOf(currentSectionId() ?? '') ?? page) },
              { label: 'Block', icon: 'block', disabled: !sid, submenu: sid ? blockMenu(sid) : [] },
            ]);
          }}><Icon name="plus" size={13} /><Icon name="chevronDown" size={9} /></button>
          <span className="grow" />
          <IconButton icon="gear" title="Site settings, theme and navigation" onClick={() => setState({ inspect: { kind: 'site' } })} />
        </div>
        <Tree ariaLabel="Website structure" nodes={nodes} selected={selected} storageKey="website" dragMime="application/x-tk-web" renameId={rename} onRenameDone={() => setRename(null)}
          onSelect={(ids) => ids[0] && select(ids[ids.length - 1])}
          onRename={(key, name) => {
            const [kind, id] = key.split(':');
            if (kind === 'page') cmd('updatePage', { pageId: id, title: name });
            if (kind === 'section') cmd('updateSection', { sectionId: id, title: name });
            if (key === 'site') cmd('updateSite', { title: name });
          }}
          onDelete={(ids) => ids.forEach((k) => k !== 'site' && del(k))}
          onDrop={onDrop}
          onContextMenu={ctx}
          emptyText="No pages" />
      </div>
      {page ? <Preview key={page.id} page={page} /> : (
        <div className="empty-state big">
          <p>No pages yet.</p>
          <button className="btn primary" onClick={addPage}>Create the first page</button>
        </div>
      )}
    </div>
  );
}
