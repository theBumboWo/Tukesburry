import { useEffect, useRef, useState } from 'react';
import { viewports } from '../commands';
import { Icon } from '../icons';
import { currentScene, setState, useStore, getState, type Tool } from '../store';
import { NumberField, Select, IconButton } from '../ui/controls';
import { anchorOf, openPopup } from '../ui/overlay';
import { Viewport } from '../viewport';

function SnapPopover() {
  const s = useStore((x) => x);
  return (
    <div className="pop-form">
      <div className="pop-title">Grid & Snap</div>
      <label className="pop-row"><span>Grid size</span><NumberField value={s.gridSize} min={0.05} step={0.05} onChange={(v) => setState({ gridSize: Math.max(0.05, v) })} /></label>
      <label className="pop-row"><span>Move</span><NumberField value={s.snapTranslate} min={0.001} step={0.05} onChange={(v) => setState({ snapTranslate: v })} /></label>
      <label className="pop-row"><span>Rotate (°)</span><NumberField value={s.snapRotate} min={0.1} step={1} onChange={(v) => setState({ snapRotate: v })} /></label>
      <label className="pop-row"><span>Scale</span><NumberField value={s.snapScale} min={0.001} step={0.01} onChange={(v) => setState({ snapScale: v })} /></label>
      <div className="pop-note">Hold Ctrl while dragging a gizmo to snap temporarily.</div>
    </div>
  );
}

const TOOLS: { id: Tool; icon: string; label: string; key: string }[] = [
  { id: 'hand', icon: 'hand', label: 'View Tool', key: 'Q' },
  { id: 'translate', icon: 'move', label: 'Move Tool', key: 'W' },
  { id: 'rotate', icon: 'rotate', label: 'Rotate Tool', key: 'E' },
  { id: 'scale', icon: 'scale', label: 'Scale Tool', key: 'R' },
];

export function SceneView() {
  const host = useRef<HTMLDivElement>(null);
  const tool = useStore((s) => s.tool);
  const grid = useStore((s) => s.grid);
  const snap = useStore((s) => s.snap);
  const gizmos = useStore((s) => s.gizmos);
  const fx = useStore((s) => s.sceneFx);
  const scene = useStore((s) => currentScene(s));
  useEffect(() => {
    const v = new Viewport(host.current!, 'scene');
    viewports.scene = v;
    // Ctrl held while dragging = temporary snap (Unity)
    const down = (e: KeyboardEvent) => e.key === 'Control' && !getState().snap && v.gizmo && (v.gizmo.setTranslationSnap(getState().snapTranslate), v.gizmo.setRotationSnap((getState().snapRotate * Math.PI) / 180), v.gizmo.setScaleSnap(getState().snapScale));
    const up = (e: KeyboardEvent) => e.key === 'Control' && !getState().snap && v.gizmo && (v.gizmo.setTranslationSnap(null), v.gizmo.setRotationSnap(null), v.gizmo.setScaleSnap(null));
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      v.dispose();
      if (viewports.scene === v) viewports.scene = null;
    };
  }, []);
  return (
    <div className="viewwrap">
      <div className="vbar">
        <span className="vbar-l dim">{scene?.name}</span>
        <span className="grow" />
        <div className="seg">
          <IconButton icon="grid" title="Toggle grid" active={grid} onClick={() => setState({ grid: !grid })} />
          <IconButton icon="magnet" title="Toggle grid snapping" active={snap} onClick={() => setState({ snap: !snap })} />
          <button className="ibtn" title="Grid and snap settings" aria-label="Grid and snap settings" onClick={(e) => openPopup({ anchor: anchorOf(e.currentTarget), placement: 'below', render: () => <SnapPopover /> })}><Icon name="chevronDown" size={10} /></button>
        </div>
        <IconButton icon="sparkles" title="Scene effects: fog, volumes, post-processing" active={fx} onClick={() => setState({ sceneFx: !fx })} />
        <IconButton icon="eye" title="Toggle gizmos" active={gizmos} onClick={() => setState({ gizmos: !gizmos })} />
        <IconButton icon="maximize" title="Frame selected (F)" onClick={() => viewports.scene?.frameSelection()} />
      </div>
      <div className="view" ref={host} tabIndex={-1}>
        <div className="toolstrip" role="toolbar" aria-label="Transform tools">
          {TOOLS.map((t) => (
            <button key={t.id} className={`ibtn${tool === t.id ? ' on' : ''}`} title={`${t.label} (${t.key})`} aria-label={t.label} aria-pressed={tool === t.id} onClick={() => setState({ tool: t.id })}>
              <Icon name={t.icon} size={15} />
            </button>
          ))}
        </div>
        <div className="view-hint">Alt+LMB orbit · MMB pan · RMB + WASD fly · Wheel zoom · Drag to box-select</div>
      </div>
    </div>
  );
}

const ASPECTS: { value: string; label: string; ratio: number | null }[] = [
  { value: 'free', label: 'Free Aspect', ratio: null },
  { value: '16:9', label: '16:9 Landscape', ratio: 16 / 9 },
  { value: '16:10', label: '16:10 Landscape', ratio: 16 / 10 },
  { value: '4:3', label: '4:3 Landscape', ratio: 4 / 3 },
  { value: '21:9', label: '21:9 Ultrawide', ratio: 21 / 9 },
  { value: '9:16', label: '9:16 Portrait', ratio: 9 / 16 },
  { value: '9:19.5', label: 'Phone (9:19.5)', ratio: 9 / 19.5 },
];

function FitFrame({ ratio, children }: { ratio: number | null; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  let w = box.w;
  let h = box.h;
  if (ratio) {
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
  }
  return <div className="fitframe" ref={ref}><div className="fitframe-in" style={{ width: Math.floor(w), height: Math.floor(h) }}>{children}</div></div>;
}

export function GameView() {
  const host = useRef<HTMLDivElement>(null);
  const scene = useStore((s) => currentScene(s));
  const project = useStore((s) => s.project);
  const playMode = useStore((s) => s.playMode);
  const [cam, setCam] = useState('');
  const [aspect, setAspect] = useState(() => localStorage.getItem('tk-game-aspect') ?? '16:9');
  const [stats, setStats] = useState<Record<string, number> | null>(null);
  const [showStats, setShowStats] = useState(false);
  const v = useRef<Viewport | null>(null);
  const ratio = ASPECTS.find((a) => a.value === aspect)?.ratio ?? null;
  useEffect(() => {
    if (playMode) return;
    const vp = new Viewport(host.current!, 'game');
    vp.onStats = (st) => setStats(st);
    v.current = vp;
    viewports.game = vp;
    return () => {
      vp.dispose();
      if (viewports.game === vp) viewports.game = null;
      v.current = null;
    };
  }, [playMode]);
  useEffect(() => {
    if (!v.current) return;
    v.current.cameraId = cam || null;
    v.current.aspect = ratio;
    v.current.resize();
  }, [cam, ratio, playMode]);
  const cams = scene?.objects.filter((o) => o.components.some((c) => c.type === 'camera')) ?? [];
  const page = project?.site.pages.find((p) => p.id === project.site.homePageId && p.sceneId === scene?.id) ?? project?.site.pages.find((p) => p.sceneId === scene?.id) ?? project?.site.pages.find((p) => p.id === project.site.homePageId);
  return (
    <div className="viewwrap">
      <div className="vbar">
        <Select className="mini" value={cam} label="Camera" options={[{ value: '', label: `Active Camera (${cams.find((c) => c.id === scene?.activeCameraId)?.name ?? 'none'})`, icon: 'camera' }, ...cams.map((c) => ({ value: c.id, label: c.name, icon: 'camera' as const }))]} onChange={setCam} disabled={playMode} />
        <Select className="mini" value={aspect} label="Aspect" options={ASPECTS.map((a) => ({ value: a.value, label: a.label }))} onChange={(a) => {
          setAspect(a);
          localStorage.setItem('tk-game-aspect', a);
        }} />
        <span className="grow" />
        {playMode && page && <span className="dim">Playing page “{page.title}”</span>}
        <IconButton icon="stats" title="Stats" active={showStats} onClick={() => setShowStats(!showStats)} disabled={playMode} />
      </div>
      {playMode ? (
        <div className="view">
          <FitFrame ratio={ratio}>{page ? <iframe className="playframe" title="Play mode" src={`/preview/${page.slug}/`} /> : <div className="empty-state">Create a page that uses this scene to play it.</div>}</FitFrame>
        </div>
      ) : (
        <div className="view game" ref={host} tabIndex={-1}>
          {showStats && stats && (
            <div className="stats-ov" role="status">
              <b>Statistics</b>
              <span>{stats.fps} FPS</span>
              <span>Tris {stats.triangles?.toLocaleString()}</span>
              <span>Draw calls {stats.drawCalls}</span>
              <span>Lights {stats.lights} · Shadow casters {stats.shadowCasters}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
