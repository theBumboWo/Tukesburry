import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { setState, useStore, type LogEntry } from '../store';
import { SearchField } from '../ui/controls';

export function ConsolePanel() {
  const logs = useStore((s) => s.logs);
  const [show, setShow] = useState({ info: true, warn: true, error: true });
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const count = (l: LogEntry['level']) => logs.filter((x) => x.level === l).reduce((n, x) => n + x.count, 0);
  const shown = logs.filter((l) => show[l.level] && (!q || l.text.toLowerCase().includes(q.toLowerCase())));
  useEffect(() => {
    const el = list.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) el.scrollTop = el.scrollHeight;
  }, [logs.length]);
  const cur = shown.find((l) => l.id === sel);
  return (
    <div className="console">
      <div className="ptool">
        <button className="btn mini" onClick={() => setState({ logs: [] })}>Clear</button>
        <span className="grow" />
        <SearchField value={q} onChange={setQ} />
        {(['info', 'warn', 'error'] as const).map((l) => (
          <button key={l} className={`ibtn lv ${l}${show[l] ? ' on' : ''}`} title={`Show ${l}`} aria-pressed={show[l]} onClick={() => setShow({ ...show, [l]: !show[l] })}>
            <Icon name={l} size={13} /> <span>{count(l)}</span>
          </button>
        ))}
      </div>
      <div className="console-list" ref={list} tabIndex={0} role="listbox" aria-label="Console messages" onKeyDown={(e) => {
        const i = shown.findIndex((l) => l.id === sel);
        if (e.key === 'ArrowDown') setSel(shown[Math.min(shown.length - 1, i + 1)]?.id ?? null);
        else if (e.key === 'ArrowUp') setSel(shown[Math.max(0, i - 1)]?.id ?? null);
        else return;
        e.preventDefault();
      }}>
        {shown.map((l) => (
          <div key={l.id} role="option" aria-selected={sel === l.id} className={`crow ${l.level}${sel === l.id ? ' sel' : ''}`} onMouseDown={() => setSel(l.id)}>
            <Icon name={l.level} size={13} className="crow-i" />
            <span className="crow-t">{new Date(l.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
            <span className="crow-m">{l.text}</span>
            {l.count > 1 && <span className="badge">{l.count}</span>}
          </div>
        ))}
        {!shown.length && <div className="empty-state">No messages.</div>}
      </div>
      {cur && <div className="console-detail selectable">{cur.text}</div>}
    </div>
  );
}
