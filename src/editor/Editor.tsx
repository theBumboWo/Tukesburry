import { useEffect, useRef, useState } from 'react';
import { COMPONENTS } from '../core/registry';
import {
  buildAndRun, closeProject, copySelection, createClipFor, createMaterial, createMenu, deleteSelection, duplicateSelection, groupSelection, newScene, normalizeKey,
  openScene, paste, pickAndImport, renameSelected, save, selectAll, setActiveCamera, SHORTCUTS, shortcutFor, showPanel, stepFrame, togglePause, togglePlayMode, viewports,
} from './commands';
import { closeTab, Dock, PANELS, resetLayout } from './dock';
import { COMPONENT_ICON, Icon } from './icons';
import { api, cmd, currentClip, currentScene, desktop, getState, log, type PanelId, setState, useStore } from './store';
import { anchorOf, closeAllPopups, type MenuItem, openMenu } from './ui/overlay';
import { openAbout, openAgentConnect, openBuildSettings, openShortcuts } from './windows';

const SCENE_SCOPED = new Set(['Delete', 'Ctrl+D', 'Ctrl+C', 'Ctrl+V', 'Ctrl+A', 'F2', 'Escape', 'F']);

function menus(): { label: string; key: string; items: () => MenuItem[] }[] {
  const s = getState();
  const scene = currentScene(s);
  const sel = s.selection;
  const primary = scene?.objects.find((o) => o.id === sel[sel.length - 1]);
  return [
    {
      label: 'File', key: 'F', items: () => [
        { label: 'New Scene', shortcut: 'Ctrl+N', icon: 'scene', action: newScene },
        { label: 'Open Scene', icon: 'scene', submenu: (getState().project?.scenes ?? []).map((sc) => ({ label: sc.name, checked: sc.id === getState().sceneId, action: () => openScene(sc.id) })) },
        { label: 'Save', shortcut: 'Ctrl+S', icon: 'save', action: save },
        { separator: true },
        { label: 'New Project…', action: () => closeProject().then((ok) => ok && sessionStorage.setItem('tk-hub-new', '1')) },
        { label: 'Open Project…', action: () => closeProject() },
        { label: 'Close Project', action: () => closeProject() },
        { separator: true },
        { label: 'Build Settings…', shortcut: 'Ctrl+Shift+B', icon: 'build', action: openBuildSettings },
        { label: 'Build And Run', shortcut: 'Ctrl+B', action: buildAndRun },
        ...(desktop ? [{ separator: true } as MenuItem, { label: 'Exit', action: async () => (await closeProject()) && desktop!.quit() }] : []),
      ],
    },
    {
      label: 'Edit', key: 'E', items: () => {
        const h = getState().history;
        return [
          { label: h.undo.length ? `Undo ${h.undo[h.undo.length - 1]}` : 'Undo', shortcut: 'Ctrl+Z', icon: 'undo', disabled: !h.undo.length, action: () => api('/api/undo') },
          { label: h.redo.length ? `Redo ${h.redo[h.redo.length - 1]}` : 'Redo', shortcut: 'Ctrl+Y', icon: 'redo', disabled: !h.redo.length, action: () => api('/api/redo') },
          { separator: true },
          { label: 'Copy', shortcut: 'Ctrl+C', disabled: !sel.length, action: copySelection },
          { label: 'Paste', shortcut: 'Ctrl+V', action: paste },
          { label: 'Duplicate', shortcut: 'Ctrl+D', disabled: !sel.length, action: duplicateSelection },
          { label: 'Rename', shortcut: 'F2', disabled: !sel.length, action: renameSelected },
          { label: 'Delete', shortcut: 'Delete', disabled: !sel.length, action: deleteSelection },
          { separator: true },
          { label: 'Select All', shortcut: 'Ctrl+A', action: selectAll },
          { label: 'Deselect All', shortcut: 'Escape', action: () => setState({ selection: [] }) },
          { label: 'Frame Selected', shortcut: 'F', action: () => viewports.scene?.frameSelection() },
          { separator: true },
          { label: getState().playMode ? 'Stop' : 'Play', shortcut: 'Ctrl+P', icon: 'play', action: togglePlayMode },
          { label: 'Pause', shortcut: 'Ctrl+Shift+P', checked: getState().paused, action: togglePause },
          { label: 'Step', shortcut: 'Ctrl+Alt+P', action: () => stepFrame(1) },
          { separator: true },
          { label: 'Grid Snapping', checked: getState().snap, action: () => setState((x) => ({ snap: !x.snap })) },
          { label: 'Project Settings…', icon: 'gear', action: () => {
            setState({ inspect: { kind: 'site' } });
            showPanel('inspector');
          } },
        ];
      },
    },
    {
      label: 'Assets', key: 'A', items: () => [
        { label: 'Create', submenu: [
          { label: 'Scene', icon: 'scene', action: newScene },
          { label: 'Material', icon: 'material', action: () => createMaterial().then(() => showPanel('inspector', false)) },
          { label: 'Animation Clip', icon: 'clip', action: () => createClipFor(getState().sceneId) },
          { label: 'UI Component', icon: 'ui', action: () => cmd('createUIComponent', { name: 'New Component', params: [{ key: 'title', default: 'Title' }] }).then((c) => {
            setState({ uiTarget: { componentId: c.id }, inspect: { kind: 'uicomponent', id: c.id } });
            showPanel('uicanvas');
          }) },
          { label: 'Page', icon: 'page', action: () => cmd('createPage', { title: 'New Page', kind: 'project', mode: 'document', sceneId: getState().sceneId }).then((p) => {
            setState({ pageId: p.id, inspect: { kind: 'page', id: p.id } });
            showPanel('website');
          }) },
        ] },
        { label: 'Import New Asset…', icon: 'download', action: pickAndImport },
        ...(desktop && s.dir ? [{ label: 'Show in Explorer', icon: 'external' as const, action: () => desktop!.reveal(`${getState().dir}/assets`) }] : []),
      ],
    },
    {
      label: 'GameObject', key: 'G', items: () => [
        ...createMenu(null),
        { separator: true },
        { label: 'Group Selection', disabled: !sel.length, action: groupSelection },
        { label: 'Move To View', shortcut: 'Ctrl+Alt+F', disabled: !sel.length, action: () => viewports.scene?.moveToView() },
        { label: 'Align With View', shortcut: 'Ctrl+Shift+F', disabled: !sel.length, action: () => viewports.scene?.alignWithView().catch((e) => log(e.message, 'warn')) },
        { label: 'Set as Active Camera', icon: 'camera', disabled: !primary?.components.some((c) => c.type === 'camera'), action: setActiveCamera },
      ],
    },
    {
      label: 'Component', key: 'C', items: () => {
        const cats = [...new Set(Object.values(COMPONENTS).map((c) => c.category))];
        return cats.map((cat) => ({
          label: cat,
          submenu: Object.values(COMPONENTS).filter((c) => c.category === cat).map((c) => ({
            label: c.label, icon: COMPONENT_ICON[c.type], disabled: !primary || primary.components.some((x) => x.type === c.type),
            action: () => primary && cmd('addComponent', { objectId: primary.id, type: c.type }),
          })),
        }));
      },
    },
    {
      label: 'Window', key: 'W', items: () => {
        const open = new Set(Object.values(getState().layout.groups).flatMap((g) => g.tabs));
        return [
          ...(['scene', 'game', 'inspector', 'hierarchy', 'project', 'animation', 'website', 'uicanvas', 'console'] as PanelId[]).map((p) => ({
            label: PANELS[p].title, icon: PANELS[p].icon, checked: open.has(p), shortcut: shortcutFor(PANELS[p].title), action: () => showPanel(p),
          })),
          { separator: true },
          { label: 'Lighting / Environment', icon: 'sun', action: () => {
            const sc = currentScene();
            if (sc) setState({ inspect: { kind: 'scene', id: sc.id } });
            showPanel('inspector');
          } },
          { separator: true },
          { label: 'Reset Layout', action: resetLayout },
        ];
      },
    },
    {
      label: 'Help', key: 'H', items: () => [
        { label: 'Connect an AI Agent (MCP)…', icon: 'plug', action: openAgentConnect },
        { label: 'Keyboard Shortcuts…', icon: 'keyboard', action: openShortcuts },
        ...(desktop ? [{ separator: true } as MenuItem, { label: 'Toggle Developer Tools', action: () => desktop!.toggleDevTools() }] : []),
        { separator: true },
        { label: 'About Tukesburry', icon: 'info', action: openAbout },
      ],
    },
  ];
}

function MenuBar() {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const all = menus();
  const show = (i: number) => {
    const n = (i + all.length) % all.length;
    closeAllPopups();
    const btn = bar.current!.querySelectorAll<HTMLButtonElement>('.mb-item')[n];
    setOpen(n);
    openMenu(anchorOf(btn), menus()[n].items(), 'below', { onLeft: () => show(n - 1), onRight: () => show(n + 1), onClose: () => setOpen((o) => (o === n ? null : o)) });
  };
  useEffect(() => {
    let altAlone = false;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altAlone = true;
      else altAlone = false;
      if (e.altKey && !e.ctrlKey && !e.shiftKey && e.key.length === 1) {
        const i = all.findIndex((m) => m.key.toLowerCase() === e.key.toLowerCase());
        if (i >= 0 && !(e.target as HTMLElement).closest('input, textarea')) {
          e.preventDefault();
          show(i);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && altAlone && !document.querySelector('.modal-back')) {
        e.preventDefault();
        bar.current?.querySelector<HTMLButtonElement>('.mb-item')?.focus();
      }
      altAlone = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);
  return (
    <div className="menubar" ref={bar} role="menubar" onKeyDown={(e) => {
      const items = [...bar.current!.querySelectorAll<HTMLButtonElement>('.mb-item')];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0) return;
      if (e.key === 'ArrowRight') items[(i + 1) % items.length].focus();
      else if (e.key === 'ArrowLeft') items[(i - 1 + items.length) % items.length].focus();
      else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') show(i);
      else if (e.key === 'Escape') (document.activeElement as HTMLElement).blur();
      else return;
      e.preventDefault();
    }}>
      <span className="mb-logo"><Icon name="cube" size={14} /></span>
      {all.map((m, i) => (
        <button key={m.label} role="menuitem" className={`mb-item${open === i ? ' open' : ''}`} onMouseDown={(e) => {
          e.preventDefault();
          if (open === i) closeAllPopups();
          else show(i);
        }} onMouseEnter={() => open !== null && open !== i && show(i)}>
          <span><u>{m.label[0]}</u>{m.label.slice(1)}</span>
        </button>
      ))}
    </div>
  );
}

function Toolbar() {
  const space = useStore((s) => s.space);
  const pivot = useStore((s) => s.pivot);
  const snap = useStore((s) => s.snap);
  const playMode = useStore((s) => s.playMode);
  const paused = useStore((s) => s.paused);
  const h = useStore((s) => s.history);
  const sessions = useStore((s) => s.mcpSessions);
  const name = useStore((s) => s.project?.name);
  const dirty = useStore((s) => s.dirty);
  return (
    <div className={`maintb${playMode ? ' playing' : ''}`} role="toolbar" aria-label="Main toolbar">
      <div className="mt-l">
        <button className="tbtn" title="Toggle tool handle position (pivot / center)" onClick={() => setState({ pivot: pivot === 'pivot' ? 'center' : 'pivot' })}><Icon name="target" size={12} /> {pivot === 'pivot' ? 'Pivot' : 'Center'}</button>
        <button className="tbtn" title="Toggle tool handle rotation (X)" onClick={() => setState({ space: space === 'world' ? 'local' : 'world' })}><Icon name="globe" size={12} /> {space === 'world' ? 'Global' : 'Local'}</button>
        <button className={`tbtn${snap ? ' on' : ''}`} title="Grid snapping" onClick={() => setState({ snap: !snap })}><Icon name="magnet" size={12} /></button>
        <span className="vsep" />
        <button className="tbtn" title={h.undo.length ? `Undo ${h.undo[h.undo.length - 1]} (Ctrl+Z)` : 'Nothing to undo'} disabled={!h.undo.length} onClick={() => api('/api/undo')}><Icon name="undo" size={13} /></button>
        <button className="tbtn" title={h.redo.length ? `Redo ${h.redo[h.redo.length - 1]} (Ctrl+Y)` : 'Nothing to redo'} disabled={!h.redo.length} onClick={() => api('/api/redo')}><Icon name="redo" size={13} /></button>
      </div>
      <div className="mt-c">
        <button className={`pbtn${playMode ? ' on' : ''}`} title="Play the website (Ctrl+P)" aria-pressed={playMode} onClick={togglePlayMode}><Icon name="play" size={13} /></button>
        <button className={`pbtn${paused ? ' on' : ''}`} title="Pause (Ctrl+Shift+P)" aria-pressed={paused} onClick={togglePause}><Icon name="pause" size={13} /></button>
        <button className="pbtn" title="Step (Ctrl+Alt+P)" onClick={() => stepFrame(1)}><Icon name="step" size={13} /></button>
      </div>
      <div className="mt-r">
        <span className="proj-name" title={getState().dir ?? ''}>{name}{dirty ? ' *' : ''}</span>
        <button className={`tbtn agent${sessions ? ' on' : ''}`} title="Connect an AI agent over MCP" onClick={openAgentConnect}><Icon name="plug" size={12} /> {sessions ? `${sessions} agent${sessions > 1 ? 's' : ''}` : 'Agent'}</button>
        <button className="tbtn" title="Build Settings (Ctrl+Shift+B)" onClick={openBuildSettings}><Icon name="build" size={12} /> Build</button>
        <button className="tbtn" title="Layout" onClick={(e) => openMenu(anchorOf(e.currentTarget), [{ label: 'Reset Layout', action: resetLayout }, { separator: true }, ...(['animation', 'console', 'website', 'uicanvas'] as PanelId[]).map((p) => ({ label: `Close ${PANELS[p].title}`, action: () => closeTab(p) }))])}><Icon name="layers" size={12} /> Layout <Icon name="chevronDown" size={9} /></button>
      </div>
    </div>
  );
}

function StatusBar() {
  const logs = useStore((s) => s.logs);
  const dirty = useStore((s) => s.dirty);
  const connected = useStore((s) => s.connected);
  const progress = useStore((s) => s.exportProgress);
  const host = useStore((s) => s.hostUrl);
  const last = logs[logs.length - 1];
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!last) return;
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 4000);
    return () => clearTimeout(t);
  }, [last?.id, last?.count]);
  return (
    <div className="statusbar" role="status">
      <button className={`sb-msg ${last?.level ?? ''}${fresh ? ' fresh' : ''}`} onClick={() => showPanel('console')} title="Open Console">
        {last && <Icon name={last.level} size={12} />}
        <span>{last?.text ?? 'Ready'}</span>
      </button>
      <span className="grow" />
      {progress && <span className="sb-prog"><i style={{ width: `${progress.progress * 100}%` }} /> {progress.stage}</span>}
      <span className="sb-item" title="MCP endpoint">MCP {host.replace(/^https?:\/\//, '')}/mcp</span>
      <span className={`sb-item${dirty ? ' warn' : ''}`}>{dirty ? 'Unsaved changes' : 'Saved'}</span>
      <span className={`sb-dot${connected ? ' ok' : ''}`} title={connected ? 'Connected to engine' : 'Reconnecting to engine…'} />
    </div>
  );
}

function usePlayback() {
  const playing = useStore((s) => s.playing);
  const paused = useStore((s) => s.paused);
  useEffect(() => {
    if (!playing || paused) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const s = getState();
      const dur = currentClip(s)?.duration ?? 10;
      let t = s.time + (now - last) / 1000;
      last = now;
      if (t > dur) t %= dur;
      setState({ time: t });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, paused]);
}

export function Editor() {
  usePlayback();
  const [maximized, setMaximized] = useState<PanelId | null>(null);
  const playMode = useStore((s) => s.playMode);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.modal-back') || document.querySelector('.popup')) return;
      const k = normalizeKey(e);
      const typing = !!(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]');
      if (k === 'Shift+Space' && !typing) {
        e.preventDefault();
        const f = getState().focusedPanel;
        setMaximized((m) => (m ? null : f));
        return;
      }
      if (k === 'Ctrl+Shift+B') {
        e.preventDefault();
        openBuildSettings();
        return;
      }
      const sc = SHORTCUTS.find((x) => x.keys === k);
      if (!sc || (typing && !sc.always)) return;
      const f = getState().focusedPanel;
      if (SCENE_SCOPED.has(sc.keys) && f && !['scene', 'hierarchy', 'game', 'inspector'].includes(f)) return;
      e.preventDefault();
      sc.run();
    };
    window.addEventListener('keydown', onKey);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (getState().dirty && !desktop) e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
  return (
    <div className={`editor${playMode ? ' in-play' : ''}`}>
      <MenuBar />
      <Toolbar />
      <Dock maximized={maximized} setMaximized={setMaximized} />
      <StatusBar />
    </div>
  );
}
