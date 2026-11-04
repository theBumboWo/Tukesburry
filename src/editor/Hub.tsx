/** Project Hub: the only place projects are created, opened and managed (like Unity Hub). */
import { useEffect, useMemo, useState } from 'react';
import { slugify } from '../core/ids';
import { Icon, type IconName } from './icons';
import { api, desktop, getJson, log, useStore } from './store';
import { SearchField } from './ui/controls';
import { openContextMenu } from './ui/overlay';
import { openAgentConnect } from './windows';

interface HubProject {
  dir: string;
  name: string;
  updatedAt: string;
  openedAt: string | null;
  scenes: number;
  pages: number;
  missing: boolean;
}

function ago(iso: string | null) {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  const unit = (n: number, u: string) => `${n} ${u}${n === 1 ? '' : 's'} ago`;
  if (s < 3600) return unit(Math.floor(s / 60), 'minute');
  if (s < 86400) return unit(Math.floor(s / 3600), 'hour');
  if (s < 86400 * 30) return unit(Math.floor(s / 86400), 'day');
  return new Date(iso).toLocaleDateString();
}

const TEMPLATES: { id: 'basic' | 'empty' | 'forest'; name: string; icon: IconName; desc: string; tag: string }[] = [
  { id: 'forest', name: 'Atmospheric Forest', icon: 'spline', tag: 'Sample · full scroll site', desc: 'A complete scroll-driven site in a procedural, fog-filled forest: volumetric mist, chimney smoke, a day-to-night transition with stars, rain and lightning, a post-process volume, a sound gate and animated section backdrops. Explore it, then make it yours.' },
  { id: 'basic', name: '3D Website', icon: 'cube', tag: 'Core · lit starter scene', desc: 'A lit starter scene with a camera, sun, sky light, ground and a cube. The quickest way to start a cinematic site.' },
  { id: 'empty', name: 'Empty', icon: 'empty', tag: 'Core · blank', desc: 'A project with no scenes. Start completely from scratch, or let an AI agent build it over MCP.' },
];

const join = (a: string, b: string) => `${a.replace(/[\\/]+$/, '')}${a.includes('\\') ? '\\' : '/'}${b}`;

function NewProject({ root, onCancel }: { root: string; onCancel: () => void }) {
  const [tpl, setTpl] = useState<'basic' | 'empty' | 'forest'>('forest');
  const [name, setName] = useState('My Website');
  const [loc, setLoc] = useState(() => localStorage.getItem('tk-hub-location') || root);
  const [busy, setBusy] = useState(false);
  const dir = join(loc, slugify(name));
  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    localStorage.setItem('tk-hub-location', loc);
    try {
      await api('/api/create', { name: name.trim(), dir, template: tpl });
    } catch (e) {
      log((e as Error).message, 'error');
      setBusy(false);
    }
  };
  const t = TEMPLATES.find((x) => x.id === tpl)!;
  return (
    <div className="hub-new">
      <div className="hub-new-h">
        <h1>New project</h1>
        <button className="ibtn" aria-label="Close" onClick={onCancel}><Icon name="x" size={14} /></button>
      </div>
      <div className="hub-new-body">
        <div className="hub-tpls" role="listbox" aria-label="Templates">
          {TEMPLATES.map((x) => (
            <button key={x.id} role="option" aria-selected={tpl === x.id} className={`hub-tpl${tpl === x.id ? ' on' : ''}`} onClick={() => setTpl(x.id)}>
              <span className="hub-tpl-i"><Icon name={x.icon} size={22} /></span>
              <span><b>{x.name}</b><small>{x.tag}</small></span>
            </button>
          ))}
        </div>
        <div className="hub-detail">
          <div className="hub-detail-art"><Icon name={t.icon} size={64} /></div>
          <h2>{t.name}</h2>
          <p className="dim">{t.desc}</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            create();
          }}>
            <label className="field-label">Project name</label>
            <input className="tf wide" value={name} autoFocus onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
            <label className="field-label">Location</label>
            <div className="hub-loc">
              <input className="tf wide" value={loc} onChange={(e) => setLoc(e.target.value)} />
              {desktop && <button type="button" className="btn" onClick={async () => {
                const p = await desktop!.pickFolder(loc);
                if (p) setLoc(p);
              }}><Icon name="folder" size={13} /></button>}
            </div>
            <div className="hub-path dim mono">{dir}</div>
            <div className="hub-actions">
              <button type="button" className="btn" onClick={onCancel}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create project'}</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

export function Hub() {
  const connected = useStore((s) => s.connected);
  const [data, setData] = useState<{ root: string; projects: HubProject[] } | null>(null);
  const [q, setQ] = useState('');
  const [view, setView] = useState<'list' | 'new'>(() => (sessionStorage.getItem('tk-hub-new') ? 'new' : 'list'));
  const [sel, setSel] = useState(0);
  const [openPath, setOpenPath] = useState('');
  const [openErr, setOpenErr] = useState('');
  const load = () => getJson('/api/hub').then(setData).catch(() => undefined);
  useEffect(() => {
    sessionStorage.removeItem('tk-hub-new');
    load();
  }, [connected]);
  const list = useMemo(() => (data?.projects ?? []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.dir.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const open = async (dir: string) => {
    setOpenErr('');
    try {
      await api('/api/open', { dir });
    } catch (e) {
      setOpenErr((e as Error).message);
    }
  };
  const addFromDisk = async () => {
    if (desktop) {
      const p = await desktop.pickFolder(data?.root);
      if (p) open(p);
    } else document.getElementById('hub-open-path')?.focus();
  };
  return (
    <div className="hub">
      <aside className="hub-side">
        <div className="hub-brand"><Icon name="cube" size={20} /> <span>Tukesburry <b>Hub</b></span></div>
        <nav>
          <button className={`hub-nav${view === 'list' ? ' on' : ''}`} onClick={() => setView('list')}><Icon name="project" size={14} /> Projects</button>
          <button className="hub-nav" onClick={openAgentConnect}><Icon name="plug" size={14} /> AI Agents</button>
        </nav>
        <span className="grow" />
        <div className="hub-side-foot dim">{connected ? 'Engine running' : 'Connecting…'}</div>
      </aside>
      <main className="hub-main">
        {view === 'new' && data ? <NewProject root={data.root} onCancel={() => setView('list')} /> : (
          <>
            <div className="hub-head">
              <h1>Projects</h1>
              <span className="grow" />
              <button className="btn" onClick={addFromDisk}><Icon name="folder" size={13} /> Add project from disk</button>
              <button className="btn primary" onClick={() => setView('new')}>New project</button>
            </div>
            <div className="hub-tools">
              <SearchField value={q} onChange={setQ} placeholder="Search projects" />
              {!desktop && (
                <form className="hub-openpath" onSubmit={(e) => {
                  e.preventDefault();
                  if (openPath.trim()) open(openPath.trim());
                }}>
                  <input id="hub-open-path" className="tf" placeholder="Or paste a project folder path and press Enter" value={openPath} onChange={(e) => setOpenPath(e.target.value)} />
                </form>
              )}
            </div>
            {openErr && <div className="hub-err"><Icon name="error" size={13} /> {openErr}</div>}
            <div className="hub-table" role="grid" aria-label="Projects" tabIndex={0} onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setSel((i) => Math.min(list.length - 1, i + 1));
              else if (e.key === 'ArrowUp') setSel((i) => Math.max(0, i - 1));
              else if (e.key === 'Enter' && list[sel] && !list[sel].missing) open(list[sel].dir);
              else return;
              e.preventDefault();
            }}>
              <div className="hub-tr head" role="row"><span>Name</span><span>Contents</span><span>Modified</span><span /></div>
              {list.map((p, i) => (
                <div key={p.dir} role="row" aria-selected={sel === i} className={`hub-tr${sel === i ? ' sel' : ''}${p.missing ? ' missing' : ''}`}
                  onMouseDown={() => setSel(i)} onDoubleClick={() => !p.missing && open(p.dir)} onClick={() => !p.missing && open(p.dir)}
                  onContextMenu={(e) => openContextMenu(e, [
                    { label: 'Open', disabled: p.missing, action: () => open(p.dir) },
                    ...(desktop ? [{ label: 'Show in Explorer', icon: 'external' as IconName, disabled: p.missing, action: () => desktop!.reveal(p.dir) }] : []),
                    { separator: true },
                    { label: 'Remove from list', action: () => api('/api/recent/remove', { dir: p.dir }).then(load) },
                  ])}>
                  <span className="hub-name">
                    <Icon name={p.missing ? 'warn' : 'cube'} size={18} className="hub-pi" />
                    <span><b>{p.name}</b><small className="mono">{p.missing ? `Missing: ${p.dir}` : p.dir}</small></span>
                  </span>
                  <span className="dim">{p.missing ? '—' : `${p.scenes} scene${p.scenes === 1 ? '' : 's'} · ${p.pages} page${p.pages === 1 ? '' : 's'}`}</span>
                  <span className="dim">{ago(p.openedAt ?? p.updatedAt)}</span>
                  <span>
                    <button className="ibtn" aria-label="More" onClick={(e) => {
                      e.stopPropagation();
                      openContextMenu(e, [
                        ...(desktop ? [{ label: 'Show in Explorer', icon: 'external' as IconName, action: () => desktop!.reveal(p.dir) }] : []),
                        { label: 'Remove from list', action: () => api('/api/recent/remove', { dir: p.dir }).then(load) },
                      ]);
                    }}><Icon name="more" size={14} /></button>
                  </span>
                </div>
              ))}
              {data && !list.length && (
                <div className="hub-empty">
                  <Icon name="cube" size={40} />
                  <p>{q ? 'No projects match your search.' : 'No projects yet.'}</p>
                  {!q && <button className="btn primary" onClick={() => setView('new')}>Create your first project</button>}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
