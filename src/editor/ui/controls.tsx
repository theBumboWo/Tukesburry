/** Unity-style editor controls: scrubbable numbers, vectors, colours, selects, object fields, foldouts. */
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../icons';
import { anchorOf, closeAllPopups, openPopup } from './overlay';

export type Phase = 'live' | 'final';

const fmt = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  const r = Math.round(v * 1e4) / 1e4;
  return String(Object.is(r, -0) ? 0 : r);
};

/** Drag horizontally on an element to change a number (pointer-locked, like Unity labels). */
export function useScrub(get: () => number, onChange: (v: number, phase: Phase) => void, step = 0.01, min?: number, max?: number) {
  return (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const start = get();
    let v = start;
    let moved = false;
    let lastSent = 0;
    const clampV = (x: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, x));
    const move = (m: PointerEvent) => {
      const dx = m.movementX;
      if (!dx) return;
      moved = true;
      const mul = m.shiftKey ? 10 : m.altKey ? 0.1 : 1;
      const s = step * Math.max(1, Math.abs(start) > 10 ? 1 : 1);
      v = clampV(v + dx * s * mul);
      const now = performance.now();
      if (now - lastSent > 40) {
        lastSent = now;
        onChange(Math.round(v * 1e4) / 1e4, 'live');
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      document.exitPointerLock?.();
      document.body.classList.remove('scrubbing');
      if (moved) onChange(Math.round(v * 1e4) / 1e4, 'final');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    document.body.classList.add('scrubbing');
    el.requestPointerLock?.()?.catch?.(() => undefined);
  };
}

export function NumberField({ value, onChange, step = 0.01, min, max, className, disabled, label }: { value: number; onChange: (v: number, phase: Phase) => void; step?: number; min?: number; max?: number; className?: string; disabled?: boolean; label?: string }) {
  const [txt, setTxt] = useState(fmt(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setTxt(fmt(value));
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    let n: number;
    try {
      // allow simple expressions like 2*3 or 1/2 (Unity supports math in fields)
      n = /^[\d+\-*/().\s eE]+$/.test(txt) ? Number(Function(`"use strict";return (${txt})`)()) : Number(txt);
    } catch {
      n = NaN;
    }
    if (Number.isFinite(n)) {
      n = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n));
      if (n !== value) onChange(n, 'final');
      setTxt(fmt(n));
    } else setTxt(fmt(value));
  };
  return (
    <input
      className={`tf num ${className ?? ''}`}
      aria-label={label}
      disabled={disabled}
      value={txt}
      spellCheck={false}
      onFocus={(e) => {
        setEditing(true);
        e.target.select();
      }}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        else if (e.key === 'Escape') {
          setTxt(fmt(value));
          setEditing(false);
          e.stopPropagation();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const d = (step >= 1 ? step : step * 10) * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
          const n = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, Math.round((value + d) * 1e4) / 1e4));
          onChange(n, 'final');
        }
      }}
    />
  );
}

export function VectorField({ value, onChange, n = 3, step = 0.01, labels = 'XYZW' }: { value: number[]; onChange: (v: number[], phase: Phase) => void; n?: number; step?: number; labels?: string }) {
  const cur = useRef(value);
  cur.current = value;
  return (
    <div className="vec">
      {Array.from({ length: n }, (_, i) => (
        <AxisField key={i} axis={labels[i]} cls={`ax${i}`} value={value?.[i] ?? 0} step={step} onChange={(v, ph) => onChange(cur.current.map((x, j) => (j === i ? v : x)), ph)} />
      ))}
    </div>
  );
}

function AxisField({ axis, cls, value, step, onChange }: { axis: string; cls: string; value: number; step: number; onChange: (v: number, ph: Phase) => void }) {
  const v = useRef(value);
  v.current = value;
  const scrub = useScrub(() => v.current, onChange, step);
  return (
    <div className={`axis ${cls}`}>
      <span className="axis-l" onPointerDown={scrub}>{axis}</span>
      <NumberField value={value} onChange={onChange} step={step} label={axis} />
    </div>
  );
}

export function TextField({ value, onChange, placeholder, multiline, className, mono, onEnter }: { value: string; onChange: (v: string) => void; placeholder?: string; multiline?: boolean; className?: string; mono?: boolean; onEnter?: () => void }) {
  const [txt, setTxt] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setTxt(value);
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    if (txt !== value) onChange(txt);
  };
  const common = {
    className: `tf ${mono ? 'mono ' : ''}${className ?? ''}`,
    value: txt,
    placeholder,
    spellCheck: false,
    onFocus: () => setEditing(true),
    onBlur: commit,
  };
  if (multiline) {
    return <textarea {...common} rows={Math.min(10, Math.max(3, txt.split('\n').length + 1))} onChange={(e) => setTxt(e.target.value)} onKeyDown={(e) => {
      if (e.key === 'Escape') {
        setTxt(value);
        (e.target as HTMLTextAreaElement).blur();
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.target as HTMLTextAreaElement).blur();
      e.stopPropagation();
    }} />;
  }
  return <input {...common} onChange={(e) => setTxt(e.target.value)} onKeyDown={(e) => {
    if (e.key === 'Enter') {
      (e.target as HTMLInputElement).blur();
      onEnter?.();
    }
    if (e.key === 'Escape') {
      setTxt(value);
      e.stopPropagation();
      (e.target as HTMLInputElement).blur();
    }
  }} />;
}

export function Toggle({ value, onChange, label, disabled }: { value: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={value} aria-label={label} disabled={disabled} className={`toggle${value ? ' on' : ''}`} onClick={(e) => {
      e.stopPropagation();
      onChange(!value);
    }}>
      {value && <Icon name="check" size={11} />}
    </button>
  );
}

export interface Option<T extends string = string> {
  value: T;
  label: string;
  icon?: IconName;
  hint?: string;
  group?: string;
}

function OptionList<T extends string>({ options, value, onPick, searchable }: { options: Option<T>[]; value: T | null; onPick: (v: T) => void; searchable?: boolean }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const list = q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!searchable) ref.current?.focus();
  }, []);
  useEffect(() => {
    ref.current?.querySelector('.opt.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(list.length - 1, a + 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
    else if (e.key === 'Enter') list[active] && onPick(list[active].value);
    else if (!searchable && e.key.length === 1) {
      const i = list.findIndex((o, j) => j > active && o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      const j = i >= 0 ? i : list.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (j >= 0) setActive(j);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  let lastGroup: string | undefined;
  return (
    <div className="optlist" ref={ref} tabIndex={-1} onKeyDown={onKey}>
      {searchable && (
        <div className="opt-search">
          <Icon name="search" size={12} />
          <input autoFocus value={q} placeholder="Search" onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }} onKeyDown={onKey} />
        </div>
      )}
      <div className="opt-scroll">
        {list.map((o, i) => {
          const header = o.group && o.group !== lastGroup ? <div className="mhead" key={`g${o.group}`}>{o.group}</div> : null;
          lastGroup = o.group;
          return [
            header,
            <div key={o.value} className={`opt${i === active ? ' active' : ''}${o.value === value ? ' current' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => onPick(o.value)}>
              <span className="mi-check">{o.value === value ? <Icon name="check" size={12} /> : o.icon ? <Icon name={o.icon} size={13} /> : null}</span>
              <span className="mi-label">{o.label}</span>
              {o.hint && <span className="mi-key">{o.hint}</span>}
            </div>,
          ];
        })}
        {!list.length && <div className="opt dim">No results</div>}
      </div>
    </div>
  );
}

export function pickOption<T extends string>(anchor: Element, options: Option<T>[], value: T | null, searchable = options.length > 12): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const close = openPopup({
      anchor: anchorOf(anchor),
      placement: 'below',
      minWidth: anchor.getBoundingClientRect().width,
      onClose: () => !done && resolve(null),
      render: () => <OptionList options={options} value={value} searchable={searchable} onPick={(v) => {
        done = true;
        close();
        resolve(v);
      }} />,
    });
  });
}

export function Select<T extends string>({ value, options, onChange, placeholder, className, disabled, label }: { value: T | null; options: Option<T>[]; onChange: (v: T) => void; placeholder?: string; className?: string; disabled?: boolean; label?: string }) {
  const cur = options.find((o) => o.value === value);
  const open = async (el: HTMLElement) => {
    const v = await pickOption(el, options, value);
    if (v !== null && v !== value) onChange(v);
    el.focus();
  };
  return (
    <button type="button" className={`select ${className ?? ''}`} disabled={disabled} aria-label={label} aria-haspopup="listbox" onClick={(e) => open(e.currentTarget)} onKeyDown={(e) => {
      const i = options.findIndex((o) => o.value === value);
      if (e.key === 'ArrowDown' && !e.altKey && i < options.length - 1) onChange(options[i + 1].value);
      else if (e.key === 'ArrowUp' && i > 0) onChange(options[i - 1].value);
      else if (e.key === 'ArrowDown' && e.altKey) open(e.currentTarget);
      else return;
      e.preventDefault();
    }}>
      {cur?.icon && <Icon name={cur.icon} size={13} />}
      <span className={`select-v${cur ? '' : ' dim'}`}>{cur?.label ?? placeholder ?? 'None'}</span>
      <Icon name="chevronDown" size={11} className="select-c" />
    </button>
  );
}

export const DRAG_MIME = 'application/x-tk-ref';

/** Unity-style object reference field: shows the target, accepts drag & drop, opens a searchable picker. */
export function ObjectField({ value, options, onChange, typeLabel, icon }: { value: string | null; options: Option[]; onChange: (v: string | null) => void; typeLabel: string; icon: IconName }) {
  const cur = options.find((o) => o.value === value);
  const [over, setOver] = useState(false);
  const pick = async (el: HTMLElement) => {
    const v = await pickOption(el, [{ value: '__none', label: 'None' }, ...options], value ?? '__none', true);
    if (v !== null) onChange(v === '__none' ? null : v);
  };
  return (
    <div
      className={`objfield${over ? ' over' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_MIME)) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        try {
          const d = JSON.parse(e.dataTransfer.getData(DRAG_MIME));
          if (options.some((o) => o.value === d.id)) {
            e.preventDefault();
            onChange(d.id);
          }
        } catch {
          /* not ours */
        }
      }}
    >
      <button type="button" className="objfield-v" onClick={(e) => pick(e.currentTarget.parentElement!)} onKeyDown={(e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          onChange(null);
        }
      }}>
        <Icon name={cur?.icon ?? icon} size={12} />
        <span className={cur ? '' : 'dim'}>{cur ? cur.label : `None (${typeLabel})`}</span>
      </button>
      <button type="button" className="objfield-pick" aria-label={`Pick ${typeLabel}`} onClick={(e) => pick(e.currentTarget.parentElement!)}><Icon name="target" size={12} /></button>
    </div>
  );
}

// ───────────────────────────── colour ─────────────────────────────

function hexToHsv(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60) + 360) % 360, mx ? d / mx : 0, mx];
}

function hsvToHex(h: number, s: number, v: number) {
  const f = (k: number) => {
    const kk = (k + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1));
  };
  const c = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${c(f(5))}${c(f(3))}${c(f(1))}`;
}

function ColorPicker({ value, onChange }: { value: string; onChange: (v: string, ph: Phase) => void }) {
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [hex, setHex] = useState(value);
  const sv = useRef<HTMLDivElement>(null);
  const set = (h: number, s: number, v: number, ph: Phase) => {
    setHsv([h, s, v]);
    const x = hsvToHex(h, s, v);
    setHex(x);
    onChange(x, ph);
  };
  const drag = (e: React.PointerEvent, kind: 'sv' | 'h') => {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    let last = 0;
    const at = (ev: { clientX: number; clientY: number }, ph: Phase) => {
      const r = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      const y = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
      const now = performance.now();
      if (ph === 'live' && now - last < 40) return;
      last = now;
      if (kind === 'sv') set(hsv[0], x, 1 - y, ph);
      else set(x * 360, hsv[1], hsv[2], ph);
    };
    at(e, 'live');
    const move = (ev: PointerEvent) => at(ev, 'live');
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', (ev) => {
      el.removeEventListener('pointermove', move);
      at(ev, 'final');
    }, { once: true });
  };
  return (
    <div className="cpick">
      <div className="cpick-sv" ref={sv} style={{ background: `hsl(${hsv[0]} 100% 50%)` }} onPointerDown={(e) => drag(e, 'sv')}>
        <div className="cpick-dot" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%` }} />
      </div>
      <div className="cpick-h" onPointerDown={(e) => drag(e, 'h')}><div className="cpick-hk" style={{ left: `${(hsv[0] / 360) * 100}%` }} /></div>
      <div className="cpick-row">
        <span className="cpick-sw" style={{ background: hex }} />
        <input className="tf mono" value={hex} spellCheck={false} onChange={(e) => setHex(e.target.value)} onKeyDown={(e) => {
          if (e.key === 'Enter' && /^#?[0-9a-f]{6}$/i.test(hex)) {
            const x = hex.startsWith('#') ? hex : `#${hex}`;
            setHsv(hexToHsv(x));
            onChange(x.toLowerCase(), 'final');
          }
        }} />
      </div>
    </div>
  );
}

export function ColorField({ value, onChange }: { value: string; onChange: (v: string, ph: Phase) => void }) {
  return (
    <button type="button" className="colorfield" aria-label={`Colour ${value}`} onClick={(e) => openPopup({ anchor: anchorOf(e.currentTarget), placement: 'below', render: () => <ColorPicker value={value} onChange={onChange} /> })}>
      <span className="colorfield-sw" style={{ background: value }} />
      <span className="mono">{value.toUpperCase()}</span>
    </button>
  );
}

// ───────────────────────────── layout pieces ─────────────────────────────

export function PropRow({ label, children, scrub, animated, wide, help, onKey, keyed }: { label: string; children: React.ReactNode; scrub?: (e: React.PointerEvent) => void; animated?: 'anim' | 'rec' | null; wide?: boolean; help?: string; onKey?: () => void; keyed?: boolean }) {
  return (
    <div className={`prop${wide ? ' wide' : ''}${animated ? ` is-${animated}` : ''}`} title={help}>
      <div className={`prop-l${scrub ? ' scrub' : ''}`} onPointerDown={scrub}>
        <span>{label}</span>
        {onKey && <button className={`keybtn${keyed ? ' on' : ''}`} tabIndex={-1} title="Add keyframe" onPointerDown={(e) => e.stopPropagation()} onClick={onKey}><Icon name="diamond" size={9} filled={keyed} /></button>}
      </div>
      <div className="prop-v">{children}</div>
    </div>
  );
}

const openState: Record<string, boolean> = JSON.parse(localStorage.getItem('tk-foldouts') ?? '{}');

export function Foldout({ id, title, icon, enabled, onEnabled, actions, children, defaultOpen = true, onContext }: { id: string; title: React.ReactNode; icon?: IconName; enabled?: boolean; onEnabled?: (v: boolean) => void; actions?: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean; onContext?: (e: React.MouseEvent) => void }) {
  const [open, setOpen] = useState(openState[id] ?? defaultOpen);
  const toggle = () => {
    openState[id] = !open;
    localStorage.setItem('tk-foldouts', JSON.stringify(openState));
    setOpen(!open);
  };
  return (
    <section className={`fold${open ? ' open' : ''}`}>
      <div className="fold-h" tabIndex={0} role="button" aria-expanded={open} onClick={toggle} onContextMenu={onContext} onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
        if (e.key === 'ArrowRight' && !open) toggle();
        if (e.key === 'ArrowLeft' && open) toggle();
      }}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} className="fold-c" />
        {icon && <Icon name={icon} size={13} className="fold-i" />}
        {onEnabled && <Toggle value={!!enabled} onChange={onEnabled} label="Enabled" />}
        <span className="fold-t">{title}</span>
        <span className="fold-a" onClick={(e) => e.stopPropagation()}>{actions}</span>
      </div>
      {open && <div className="fold-b">{children}</div>}
    </section>
  );
}

export function IconButton({ icon, title, onClick, active, disabled, className, size = 14 }: { icon: IconName; title: string; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void; active?: boolean; disabled?: boolean; className?: string; size?: number }) {
  return (
    <button type="button" className={`ibtn${active ? ' on' : ''} ${className ?? ''}`} title={title} aria-label={title} aria-pressed={active} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function SearchField({ value, onChange, placeholder = 'Search' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="search">
      <Icon name="search" size={12} />
      <input value={value} placeholder={placeholder} spellCheck={false} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Escape') {
          onChange('');
          (e.target as HTMLInputElement).blur();
        }
      }} />
      {value && <button className="ibtn tiny" aria-label="Clear" onClick={() => onChange('')}><Icon name="x" size={10} /></button>}
    </div>
  );
}

export function Slider({ value, min, max, step, onChange }: { value: number; min: number; max: number; step?: number; onChange: (v: number, ph: Phase) => void }) {
  const last = useRef(0);
  return (
    <div className="slider">
      <input type="range" min={min} max={max} step={step ?? (max - min) / 1000} value={value} style={{ ['--p' as string]: `${((value - min) / (max - min)) * 100}%` }}
        onChange={(e) => {
          const now = performance.now();
          if (now - last.current > 40) {
            last.current = now;
            onChange(Number(e.target.value), 'live');
          }
        }}
        onPointerUp={(e) => onChange(Number((e.target as HTMLInputElement).value), 'final')}
        onKeyUp={(e) => onChange(Number((e.target as HTMLInputElement).value), 'final')} />
      <NumberField value={value} min={min} max={max} step={step ?? 0.01} onChange={onChange} />
    </div>
  );
}

export { closeAllPopups };
