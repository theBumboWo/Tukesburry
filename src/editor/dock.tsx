/** Unity-style docking: tabbed panel groups, drag tabs between groups, resizable splitters, maximize. */
import { useState } from 'react';
import { showPanel } from './commands';
import { Icon, type IconName } from './icons';
import { AnimationPanel } from './panels/Animation';
import { ConsolePanel } from './panels/Console';
import { Hierarchy } from './panels/Hierarchy';
import { Inspector } from './panels/Inspector';
import { ProjectPanel } from './panels/Project';
import { UICanvasPanel } from './panels/UICanvas';
import { GameView, SceneView } from './panels/Views';
import { WebsitePanel } from './panels/Website';
import { DEFAULT_LAYOUT, getState, type GroupId, type PanelId, setState, useStore } from './store';
import { openContextMenu, type MenuItem } from './ui/overlay';

export const PANELS: Record<PanelId, { title: string; icon: IconName; render: () => React.ReactNode; keep?: boolean }> = {
  hierarchy: { title: 'Hierarchy', icon: 'hierarchy', render: () => <Hierarchy /> },
  scene: { title: 'Scene', icon: 'cube', render: () => <SceneView />, keep: true },
  game: { title: 'Game', icon: 'camera', render: () => <GameView />, keep: true },
  website: { title: 'Website', icon: 'globe', render: () => <WebsitePanel /> },
  uicanvas: { title: 'UI Canvas', icon: 'ui', render: () => <UICanvasPanel /> },
  inspector: { title: 'Inspector', icon: 'inspector', render: () => <Inspector /> },
  project: { title: 'Project', icon: 'project', render: () => <ProjectPanel /> },
  animation: { title: 'Animation', icon: 'clip', render: () => <AnimationPanel /> },
  console: { title: 'Console', icon: 'console', render: () => <ConsolePanel /> },
};

const TAB_MIME = 'application/x-tk-tab';

function moveTab(id: PanelId, to: GroupId, index?: number) {
  setState((s) => {
    const groups = structuredClone(s.layout.groups);
    for (const g of Object.values(groups)) {
      const i = g.tabs.indexOf(id);
      if (i >= 0) {
        g.tabs.splice(i, 1);
        if (g.active === id) g.active = g.tabs[Math.max(0, i - 1)] ?? null;
      }
    }
    const tabs = groups[to].tabs;
    tabs.splice(index === undefined ? tabs.length : Math.min(index, tabs.length), 0, id);
    groups[to].active = id;
    return { layout: { ...s.layout, groups } };
  });
}

export function closeTab(id: PanelId) {
  setState((s) => {
    const groups = structuredClone(s.layout.groups);
    for (const g of Object.values(groups)) {
      const i = g.tabs.indexOf(id);
      if (i >= 0) {
        g.tabs.splice(i, 1);
        if (g.active === id) g.active = g.tabs[Math.max(0, i - 1)] ?? null;
      }
    }
    return { layout: { ...s.layout, groups } };
  });
}

export function resetLayout() {
  setState({ layout: structuredClone(DEFAULT_LAYOUT) });
}

function Group({ id, maximized, setMaximized }: { id: GroupId; maximized: PanelId | null; setMaximized: (p: PanelId | null) => void }) {
  const g = useStore((s) => s.layout.groups[id]);
  const focused = useStore((s) => s.focusedPanel);
  const [over, setOver] = useState<number | null>(null);
  const tabMenu = (e: React.MouseEvent, p: PanelId) => {
    const items: MenuItem[] = [
      { label: maximized === p ? 'Restore' : 'Maximize', shortcut: 'Shift+Space', action: () => setMaximized(maximized === p ? null : p) },
      { label: 'Close Tab', action: () => closeTab(p) },
      { separator: true },
      { label: 'Add Tab', submenu: (Object.keys(PANELS) as PanelId[]).map((k) => ({ label: PANELS[k].title, icon: PANELS[k].icon, action: () => moveTab(k, id) })) },
      { label: 'Reset Layout', action: resetLayout },
    ];
    openContextMenu(e, items);
  };
  return (
    <div className={`dgroup g-${id}`}>
      <div
        className="dtabs"
        role="tablist"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(TAB_MIME)) return;
          e.preventDefault();
          const tabs = [...(e.currentTarget as HTMLElement).querySelectorAll('.dtab')];
          let i = tabs.findIndex((t) => e.clientX < t.getBoundingClientRect().left + t.getBoundingClientRect().width / 2);
          if (i < 0) i = tabs.length;
          setOver(i);
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          const p = e.dataTransfer.getData(TAB_MIME) as PanelId;
          if (p) moveTab(p, id, over ?? undefined);
          setOver(null);
        }}
        onDoubleClick={(e) => e.target === e.currentTarget && g.active && setMaximized(maximized ? null : g.active)}
        onContextMenu={(e) => g.active && tabMenu(e, g.active)}
      >
        {g.tabs.map((p, i) => (
          <button
            key={p}
            role="tab"
            aria-selected={g.active === p}
            className={`dtab${g.active === p ? ' on' : ''}${focused === p ? ' focused' : ''}${over === i ? ' drop' : ''}`}
            draggable
            onDragStart={(e) => e.dataTransfer.setData(TAB_MIME, p)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                closeTab(p);
              }
            }}
            onClick={() => showPanel(p)}
            onContextMenu={(e) => tabMenu(e, p)}
          >
            <Icon name={PANELS[p].icon} size={12} />
            <span>{PANELS[p].title}</span>
          </button>
        ))}
        {over === g.tabs.length && <span className="dtab-drop" />}
        <span className="grow" />
        {g.active && (
          <button className="ibtn tiny dtabs-more" title="Tab options" aria-label="Tab options" onClick={(e) => tabMenu(e, g.active!)}><Icon name="more" size={12} /></button>
        )}
      </div>
      <div className="dbody">
        {g.tabs.map((p) => {
          const active = g.active === p;
          if (!active && !PANELS[p].keep) return null;
          return (
            <div key={p} className="dpanel" data-panel={p} tabIndex={-1} hidden={!active}
              onFocusCapture={() => getState().focusedPanel !== p && setState({ focusedPanel: p })}
              onMouseDownCapture={() => getState().focusedPanel !== p && setState({ focusedPanel: p })}>
              {PANELS[p].render()}
            </div>
          );
        })}
        {!g.tabs.length && <div className="empty-state">Drag a tab here</div>}
      </div>
    </div>
  );
}

function Splitter({ dir, onDrag }: { dir: 'x' | 'y'; onDrag: (d: number) => void }) {
  return (
    <div className={`split split-${dir}`} role="separator" aria-orientation={dir === 'x' ? 'vertical' : 'horizontal'} onPointerDown={(e) => {
      e.preventDefault();
      let last = dir === 'x' ? e.clientX : e.clientY;
      document.body.classList.add(dir === 'x' ? 'resizing-x' : 'resizing-y');
      const move = (m: PointerEvent) => {
        const cur = dir === 'x' ? m.clientX : m.clientY;
        onDrag(cur - last);
        last = cur;
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', () => {
        window.removeEventListener('pointermove', move);
        document.body.classList.remove('resizing-x', 'resizing-y');
      }, { once: true });
    }} />
  );
}

export function Dock({ maximized, setMaximized }: { maximized: PanelId | null; setMaximized: (p: PanelId | null) => void }) {
  const layout = useStore((s) => s.layout);
  const L = (patch: Partial<typeof layout>) => setState({ layout: { ...getState().layout, ...patch } });
  const has = (g: GroupId) => layout.groups[g].tabs.length > 0;
  if (maximized) {
    const g = (Object.keys(layout.groups) as GroupId[]).find((k) => layout.groups[k].tabs.includes(maximized));
    if (g) {
      return (
        <div className="dock max">
          <Group id={g} maximized={maximized} setMaximized={setMaximized} />
        </div>
      );
    }
  }
  return (
    <div className="dock" style={{ gridTemplateColumns: `${has('left') ? layout.left : 0}px ${has('left') ? 3 : 0}px 1fr ${has('right') ? 3 : 0}px ${has('right') ? layout.right : 0}px` }}>
      <div className="dcol">{has('left') && <Group id="left" maximized={maximized} setMaximized={setMaximized} />}</div>
      {has('left') ? <Splitter dir="x" onDrag={(d) => L({ left: Math.max(170, Math.min(640, getState().layout.left + d)) })} /> : <div />}
      <div className="dmid" style={{ gridTemplateRows: `1fr ${has('bottom') ? 3 : 0}px ${has('bottom') ? layout.bottom : 0}px` }}>
        <Group id="center" maximized={maximized} setMaximized={setMaximized} />
        {has('bottom') ? <Splitter dir="y" onDrag={(d) => L({ bottom: Math.max(120, Math.min(innerHeight - 220, getState().layout.bottom - d)) })} /> : <div />}
        {has('bottom') ? <Group id="bottom" maximized={maximized} setMaximized={setMaximized} /> : <div />}
      </div>
      {has('right') ? <Splitter dir="x" onDrag={(d) => L({ right: Math.max(240, Math.min(720, getState().layout.right - d)) })} /> : <div />}
      <div className="dcol">{has('right') && <Group id="right" maximized={maximized} setMaximized={setMaximized} />}</div>
    </div>
  );
}
