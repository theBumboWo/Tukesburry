/** Modal windows: Build Settings, Project Settings, Connect AI Agent, Shortcuts, About. */
import { useState } from 'react';
import type { Field } from '../core/fields';
import { buildAndRun, SHORTCUTS } from './commands';
import { Icon } from './icons';
import { api, cmd, desktop, getJson, getState, log, useStore } from './store';
import { FieldEditor } from './ui/fieldEditor';
import { Foldout } from './ui/controls';
import { openModal } from './ui/overlay';

const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const BUILD_FIELDS: Field[] = [
  { key: 'outDir', kind: 'string', default: 'build', label: 'Output Folder', help: 'Relative to the project folder' },
  { key: 'siteUrl', kind: 'string', default: '', label: 'Public URL', help: 'e.g. https://you.github.io/portfolio — used for canonical links and the sitemap' },
  { key: 'poster', kind: 'boolean', default: true, label: 'Render Posters', help: 'A real render per page for instant first paint, link previews and the no-WebGL fallback' },
];
const QUALITY_FIELDS: Field[] = [
  { key: 'maxDpr', kind: 'number', default: 2, min: 1, max: 3, step: 0.25, label: 'Max Pixel Ratio' },
  { key: 'mobileDpr', kind: 'number', default: 1.5, min: 1, max: 3, step: 0.25, label: 'Mobile Pixel Ratio' },
  { key: 'shadowsOnMobile', kind: 'boolean', default: false, label: 'Shadows On Mobile' },
  { key: 'postOnMobile', kind: 'boolean', default: true, label: 'Post FX On Mobile' },
];
const BUDGET_FIELDS: Field[] = [
  { key: 'budgetTriangles', kind: 'number', default: 500000, min: 1000, step: 1000, label: 'Triangles' },
  { key: 'budgetDownloadMB', kind: 'number', default: 12, min: 1, step: 1, label: 'Download (MB)' },
  { key: 'budgetTextureSize', kind: 'number', default: 2048, min: 256, step: 256, label: 'Max Texture Size' },
  { key: 'budgetLights', kind: 'number', default: 6, min: 1, step: 1, label: 'Dynamic Lights' },
];

function BuildSettings() {
  const project = useStore((s) => s.project)!;
  const progress = useStore((s) => s.exportProgress);
  const [busy, setBusy] = useState('');
  const [issues, setIssues] = useState<{ severity: string; where: string; message: string }[] | null>(null);
  const [report, setReport] = useState<any>(null);
  const [test, setTest] = useState<any>(null);
  const ex = project.export as unknown as Record<string, unknown>;
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch {
      /* logged */
    } finally {
      setBusy('');
    }
  };
  const errors = issues?.filter((i) => i.severity === 'error').length ?? 0;
  const warns = issues?.filter((i) => i.severity === 'warning').length ?? 0;
  return (
    <div className="buildwin">
      <div className="build-left">
        <div className="build-h">Pages In Build</div>
        <div className="build-pages">
          {project.site.pages.map((p, i) => (
            <div key={p.id} className="build-page">
              <Icon name="page" size={12} />
              <span className="grow">{p.title}</span>
              <span className="dim mono">/{p.id === project.site.homePageId ? '' : p.slug}</span>
              <span className="dim">{i}</span>
            </div>
          ))}
          {!project.site.pages.length && <div className="empty-state">No pages. Create one in the Website window.</div>}
        </div>
        <div className="build-h">Platform</div>
        <div className="build-plat"><Icon name="globe" size={16} /> Static Website <span className="dim">(any web host)</span></div>
      </div>
      <div className="build-right">
        <Foldout id="build-out" title="Output" icon="build">
          {BUILD_FIELDS.map((f) => <FieldEditor key={f.key} f={f} project={project} value={ex[f.key]} onChange={(v) => cmd('updateExportSettings', { [f.key]: v })} />)}
        </Foldout>
        <Foldout id="build-q" title="Quality" icon="monitor" defaultOpen={false}>
          {QUALITY_FIELDS.map((f) => <FieldEditor key={f.key} f={f} project={project} value={ex[f.key]} onChange={(v) => cmd('updateExportSettings', { [f.key]: v })} />)}
        </Foldout>
        <Foldout id="build-b" title="Performance Budgets" icon="stats" defaultOpen={false}>
          {BUDGET_FIELDS.map((f) => <FieldEditor key={f.key} f={f} project={project} value={ex[f.key]} onChange={(v) => cmd('updateExportSettings', { [f.key]: v })} />)}
        </Foldout>
        <div className="build-results">
          {progress && busy === 'build' && <div className="progress"><i style={{ width: `${progress.progress * 100}%` }} /><span>{progress.stage} {progress.message ?? ''}</span></div>}
          {report?.ok && (
            <div className="build-report">
              <div className="ok-line"><Icon name="check" size={13} /> Built {report.totals.files} files in {(report.durationMs / 1000).toFixed(1)}s</div>
              <div className="statgrid">
                <div><b>{kb(report.totals.gzipBytes)}</b><span>gzipped total</span></div>
                <div><b>{kb(report.totals.initialLoadBytes)}</b><span>home page load</span></div>
                <div><b>{kb(report.totals.runtimeGzipBytes)}</b><span>runtime (gz)</span></div>
                <div><b>{report.pages.length}</b><span>pages</span></div>
              </div>
              {report.pages.filter((p: any) => p.stats).map((p: any) => <div key={p.slug} className="kv"><span>/{p.slug}</span><b>{p.stats.triangles.toLocaleString()} tris · {p.stats.drawCalls} draws · {p.stats.lights} lights</b></div>)}
              {report.assets.filter((a: any) => a.optimized).map((a: any) => <div key={a.id} className="kv"><span>{a.name}</span><b>{a.optimized}</b></div>)}
              {report.warnings.map((w: string, i: number) => <div key={i} className="issue warning"><Icon name="warn" size={12} /> {w}</div>)}
              <div className="kv"><span>Folder</span><b className="mono selectable">{report.outDir}</b></div>
            </div>
          )}
          {test && (
            <div className="build-report">
              <div className={test.pass ? 'ok-line' : 'bad-line'}><Icon name={test.pass ? 'check' : 'error'} size={13} /> Browser test: {test.results.filter((r: any) => r.pass).length}/{test.results.length} passed</div>
              <table className="ttable">
                <thead><tr><th>Page</th><th>Profile</th><th>Result</th><th>Ready</th></tr></thead>
                <tbody>{test.results.map((r: any, i: number) => (
                  <tr key={i} title={[...(r.consoleErrors ?? []), ...(r.failedRequests ?? []), r.error].filter(Boolean).join('\n')}><td>{r.page}</td><td>{r.profile}</td><td className={r.pass ? 'ok' : 'bad'}>{r.pass ? 'Pass' : 'Fail'}</td><td>{r.readyMs ? `${r.readyMs} ms` : '—'}</td></tr>
                ))}</tbody>
              </table>
              <div className="shots">{test.screenshots.slice(0, 4).map((s: any, i: number) => <figure key={i}><img src={`data:image/jpeg;base64,${s.base64}`} alt={s.label} /><figcaption>{s.label}</figcaption></figure>)}</div>
            </div>
          )}
          {issues && (
            <div className="build-issues">
              <div className="dim">{errors} error(s), {warns} warning(s)</div>
              {issues.filter((i) => i.severity !== 'info').map((i, n) => <div key={n} className={`issue ${i.severity}`}><Icon name={i.severity === 'error' ? 'error' : 'warn'} size={12} /> <b>{i.where}</b> {i.message}</div>)}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button className="btn" disabled={!!busy} onClick={() => run('validate', async () => setIssues(await getJson('/api/validate')))}>Validate</button>
          <button className="btn" disabled={!!busy || !report?.ok} onClick={() => run('test', async () => setTest(await api('/api/export/test', {})))}>{busy === 'test' ? 'Testing…' : 'Test In Browsers'}</button>
          {report?.ok && <button className="btn" onClick={() => (desktop ? desktop.reveal(report.outDir) : window.open(`${getState().hostUrl}/exported/`, '_blank'))}>{desktop ? 'Show Folder' : 'Open Build'}</button>}
          <span className="grow" />
          <button className="btn" disabled={!!busy} onClick={() => run('build', async () => {
            setTest(null);
            const r = await api('/api/export', {});
            setReport(r);
            setIssues(r.issues);
            if (r.ok) log(`Build complete → ${r.outDir}`);
            else log('Build stopped by validation errors', 'error');
          })}>{busy === 'build' ? 'Building…' : 'Build'}</button>
          <button className="btn primary" disabled={!!busy} onClick={() => run('run', buildAndRun)}>Build And Run</button>
        </div>
      </div>
    </div>
  );
}

export const openBuildSettings = () => openModal('Build Settings', () => <BuildSettings />, 920);

function Copyable({ text, label }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="copyable">
      {label && <div className="copy-l">{label}</div>}
      <pre className="selectable">{text}</pre>
      <button className="btn mini" onClick={() => {
        navigator.clipboard.writeText(text);
        setOk(true);
        setTimeout(() => setOk(false), 1200);
      }}><Icon name={ok ? 'check' : 'copy'} size={11} /> {ok ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

function AgentConnect() {
  const url = `${useStore((s) => s.hostUrl)}/mcp`;
  const sessions = useStore((s) => s.mcpSessions);
  const json = JSON.stringify({ mcpServers: { tukesburry: { url } } }, null, 2);
  return (
    <div className="agentwin">
      <p>Any MCP-compatible agent (Claude, Codex, Gemini, Kiro, …) can drive this editor. It edits the same live project you see here, and can render frames and read them back.</p>
      <div className="agent-status"><span className={`dot${sessions ? ' on' : ''}`} /> {sessions ? `${sessions} agent session${sessions === 1 ? '' : 's'} connected` : 'No agent connected'}</div>
      <Copyable label="MCP endpoint (Streamable HTTP)" text={url} />
      <Copyable label="Claude Code" text={`claude mcp add --transport http tukesburry ${url}`} />
      <Copyable label="Gemini CLI, Kiro, Cursor and other clients (mcp.json / settings.json)" text={json} />
      <Copyable label="Codex CLI (~/.codex/config.toml)" text={`[mcp_servers.tukesburry]\nurl = "${url}"`} />
      <p className="dim">Keep the editor open while the agent works. Ask it to call <b>engine_guide</b> first.</p>
    </div>
  );
}

export const openAgentConnect = () => openModal('Connect an AI Agent', () => <AgentConnect />, 620);

export const openShortcuts = () => openModal('Keyboard Shortcuts', () => (
  <div className="shortcuts">
    {SHORTCUTS.filter((s, i, a) => a.findIndex((x) => x.label === s.label) === i).map((s) => (
      <div key={s.keys} className="kv"><span>{s.label}</span><kbd>{s.keys}</kbd></div>
    ))}
    <div className="kv"><span>Orbit (Scene view)</span><kbd>Alt + Left drag</kbd></div>
    <div className="kv"><span>Pan</span><kbd>Middle drag</kbd></div>
    <div className="kv"><span>Fly</span><kbd>Right drag + WASD / QE</kbd></div>
    <div className="kv"><span>Maximize panel</span><kbd>Shift+Space</kbd></div>
    <div className="kv"><span>Add keyframe (Animation)</span><kbd>K</kbd></div>
    <div className="kv"><span>Previous / next keyframe</span><kbd>Alt+, / Alt+.</kbd></div>
    <div className="kv"><span>Rename (lists)</span><kbd>F2</kbd></div>
  </div>
), 460);

export const openAbout = () => openModal('About Tukesburry', () => (
  <div className="about">
    <div className="about-logo"><Icon name="cube" size={36} /></div>
    <h2>Tukesburry</h2>
    <p>An MCP-first engine for cinematic 3D websites.</p>
    <p className="dim">Version {desktop?.version ?? '0.1.0'} · three.js runtime · static web export</p>
  </div>
), 380);
