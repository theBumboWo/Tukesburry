/** Popups, keyboard-navigable menus, context menus and modal dialogs. */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon, type IconName } from '../icons';

// ───────────────────────────── popup layer ─────────────────────────────

type Anchor = { x: number; y: number; w?: number; h?: number };
interface PopupSpec {
  id: number;
  anchor: Anchor;
  placement: 'below' | 'right' | 'point';
  render: (close: () => void) => React.ReactNode;
  group: number;
  onClose?: () => void;
  minWidth?: number;
}

let popups: PopupSpec[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());
let nextId = 1;

export function openPopup(spec: Omit<PopupSpec, 'id' | 'group'> & { group?: number; replaceFrom?: number }): () => void {
  const id = nextId++;
  if (spec.replaceFrom !== undefined) popups = popups.filter((p) => p.id < spec.replaceFrom!);
  popups = [...popups, { ...spec, id, group: spec.group ?? id }];
  emit();
  return () => closePopup(id);
}

export function closePopup(id: number) {
  const idx = popups.findIndex((p) => p.id === id);
  if (idx < 0) return;
  const removed = popups.slice(idx);
  popups = popups.slice(0, idx);
  removed.forEach((p) => p.onClose?.());
  emit();
}

export function closeAllPopups() {
  const removed = popups;
  popups = [];
  removed.forEach((p) => p.onClose?.());
  emit();
}

export function anchorOf(el: Element): Anchor {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function PopupBox({ p }: { p: PopupSpec }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    const a = p.anchor;
    let left = a.x;
    let top = a.y;
    if (p.placement === 'below') top = a.y + (a.h ?? 0) + 2;
    if (p.placement === 'right') left = a.x + (a.w ?? 0) - 2;
    if (left + r.width > innerWidth - 4) left = p.placement === 'right' ? a.x - r.width + 2 : innerWidth - r.width - 4;
    if (top + r.height > innerHeight - 4) top = p.placement === 'below' ? Math.max(4, a.y - r.height - 2) : innerHeight - r.height - 4;
    setPos({ left: Math.max(4, left), top: Math.max(4, top) });
  }, [p]);
  return (
    <div ref={ref} className="popup" data-popup={p.id} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, minWidth: p.minWidth }} onMouseDown={(e) => e.stopPropagation()}>
      {p.render(() => closePopup(p.id))}
    </div>
  );
}

export function PopupLayer() {
  const list = useSyncExternalStore((cb) => {
    subs.add(cb);
    return () => subs.delete(cb);
  }, () => popups);
  useEffect(() => {
    if (!list.length) return;
    const down = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.popup')) closeAllPopups();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const top = popups[popups.length - 1];
        if (top) closePopup(top.id);
      }
    };
    const blur = () => closeAllPopups();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
    };
  }, [list.length]);
  return <>{list.map((p) => <PopupBox key={p.id} p={p} />)}</>;
}

// ───────────────────────────── menus ─────────────────────────────

export type MenuItem =
  | { label: string; shortcut?: string; icon?: IconName; disabled?: boolean; checked?: boolean; action?: () => void; submenu?: MenuItem[] | (() => MenuItem[]) }
  | { separator: true }
  | { header: string };

const isAction = (m: MenuItem): m is Extract<MenuItem, { label: string }> => 'label' in m;

export function MenuList({ items, close, onLeft, onRight, autoFocus = true, popupId }: { items: MenuItem[]; close: () => void; onLeft?: () => void; onRight?: () => void; autoFocus?: boolean; popupId?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const sub = useRef<{ index: number; close: () => void } | null>(null);
  const hoverTimer = useRef<number>(0);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
    return () => sub.current?.close();
  }, []);
  const selectable = items.map((m, i) => (isAction(m) && !m.disabled ? i : -1)).filter((i) => i >= 0);
  const openSub = (i: number, focus: boolean) => {
    const m = items[i];
    if (!isAction(m) || !m.submenu || m.disabled) return;
    if (sub.current?.index === i) return;
    sub.current?.close();
    const row = ref.current?.querySelectorAll<HTMLElement>('.mi')[i];
    if (!row) return;
    const list = typeof m.submenu === 'function' ? m.submenu() : m.submenu;
    const c = openPopup({
      anchor: anchorOf(row),
      placement: 'right',
      group: popupId,
      render: (closeSelf) => (
        <MenuList items={list} close={close} autoFocus={focus} onLeft={() => {
          closeSelf();
          sub.current = null;
          ref.current?.focus();
        }} />
      ),
    });
    sub.current = { index: i, close: c };
  };
  const activate = (i: number) => {
    const m = items[i];
    if (!isAction(m) || m.disabled) return;
    if (m.submenu) return openSub(i, true);
    close();
    closeAllPopups();
    m.action?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const pos = selectable.indexOf(active);
    if (e.key === 'ArrowDown') setActive(selectable[(pos + 1) % selectable.length] ?? -1);
    else if (e.key === 'ArrowUp') setActive(selectable[(pos - 1 + selectable.length) % selectable.length] ?? -1);
    else if (e.key === 'Home') setActive(selectable[0]);
    else if (e.key === 'End') setActive(selectable[selectable.length - 1]);
    else if (e.key === 'Enter' || e.key === ' ') active >= 0 && activate(active);
    else if (e.key === 'ArrowRight') {
      const m = items[active];
      if (m && isAction(m) && m.submenu) openSub(active, true);
      else onRight?.();
    } else if (e.key === 'ArrowLeft') onLeft?.();
    else if (e.key.length === 1 && /\w/.test(e.key)) {
      const k = e.key.toLowerCase();
      const start = pos + 1;
      const order = [...selectable.slice(start), ...selectable.slice(0, start)];
      const hit = order.find((i) => (items[i] as { label: string }).label.toLowerCase().startsWith(k));
      if (hit !== undefined) setActive(hit);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="menu" ref={ref} tabIndex={-1} role="menu" onKeyDown={onKey}>
      {items.map((m, i) => {
        if ('separator' in m) return <div key={i} className="msep" role="separator" />;
        if ('header' in m) return <div key={i} className="mhead">{m.header}</div>;
        return (
          <div
            key={i}
            role="menuitem"
            aria-disabled={m.disabled}
            className={`mi${active === i ? ' active' : ''}${m.disabled ? ' disabled' : ''}`}
            onMouseEnter={() => {
              setActive(i);
              clearTimeout(hoverTimer.current);
              hoverTimer.current = window.setTimeout(() => {
                if (m.submenu) openSub(i, false);
                else {
                  sub.current?.close();
                  sub.current = null;
                }
              }, 120);
            }}
            onClick={() => activate(i)}
          >
            <span className="mi-check">{m.checked ? <Icon name="check" size={12} /> : m.icon ? <Icon name={m.icon} size={13} /> : null}</span>
            <span className="mi-label">{m.label}</span>
            {m.shortcut && <span className="mi-key">{m.shortcut}</span>}
            {m.submenu && <Icon name="chevronRight" size={12} className="mi-sub" />}
          </div>
        );
      })}
    </div>
  );
}

export function openMenu(anchor: Anchor, items: MenuItem[], placement: 'below' | 'point' | 'right' = 'below', extra?: { onLeft?: () => void; onRight?: () => void; onClose?: () => void }) {
  let id = 0;
  const close = openPopup({
    anchor,
    placement,
    onClose: extra?.onClose,
    render: (c) => <MenuList items={items} close={c} onLeft={extra?.onLeft} onRight={extra?.onRight} popupId={id} />,
  });
  id = nextId - 1;
  return close;
}

export function openContextMenu(e: React.MouseEvent | MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  closeAllPopups();
  return openMenu({ x: e.clientX, y: e.clientY }, items, 'point');
}

// ───────────────────────────── modal dialogs ─────────────────────────────

interface ModalSpec {
  id: number;
  title: string;
  width?: number;
  render: (close: (v?: unknown) => void) => React.ReactNode;
  resolve: (v: unknown) => void;
}

let modals: ModalSpec[] = [];
const msubs = new Set<() => void>();
const memit = () => msubs.forEach((s) => s());

export function openModal<T = unknown>(title: string, render: (close: (v?: T) => void) => React.ReactNode, width?: number): Promise<T | undefined> {
  closeAllPopups();
  return new Promise((resolve) => {
    const id = nextId++;
    const spec: ModalSpec = { id, title, width, render: render as ModalSpec['render'], resolve: resolve as (v: unknown) => void };
    modals = [...modals, spec];
    memit();
  });
}

function closeModal(id: number, v?: unknown) {
  const m = modals.find((x) => x.id === id);
  modals = modals.filter((x) => x.id !== id);
  memit();
  m?.resolve(v);
}

function ModalBox({ m }: { m: ModalSpec }) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    // querySelector with a selector list returns the first match in DOM order, so try in priority order
    const body = ref.current?.querySelector('.modal-body');
    const first = ['[data-autofocus]', 'input, textarea', 'button.primary', 'button'].map((s) => body?.querySelector<HTMLElement>(s)).find(Boolean);
    first?.focus();
    const p = prev.current;
    return () => (p as HTMLElement | null)?.focus?.();
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeModal(m.id, undefined);
    }
    if (e.key === 'Tab') {
      const f = [...ref.current!.querySelectorAll<HTMLElement>('button, input, textarea, [tabindex="0"]')].filter((x) => !x.hasAttribute('disabled'));
      if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && i === f.length - 1) {
        e.preventDefault();
        f[0].focus();
      }
    }
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && closeModal(m.id, undefined)}>
      <div className="modal" ref={ref} role="dialog" aria-modal="true" aria-label={m.title} style={{ width: m.width }} onKeyDown={onKey}>
        <div className="modal-title">
          <span>{m.title}</span>
          <button className="ibtn" aria-label="Close" onClick={() => closeModal(m.id, undefined)}><Icon name="x" size={13} /></button>
        </div>
        <div className="modal-body">{m.render((v) => closeModal(m.id, v))}</div>
      </div>
    </div>
  );
}

export function ModalLayer() {
  const list = useSyncExternalStore((cb) => {
    msubs.add(cb);
    return () => msubs.delete(cb);
  }, () => modals);
  return <>{list.map((m) => <ModalBox key={m.id} m={m} />)}</>;
}

function PromptBody({ label, value, ok, close, validate }: { label?: string; value: string; ok: string; close: (v?: string) => void; validate?: (v: string) => string | null }) {
  const [v, setV] = useState(value);
  const err = validate?.(v) ?? (v.trim() ? null : 'Required');
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!err) close(v.trim());
    }}>
      {label && <label className="field-label">{label}</label>}
      <input className="tf wide" value={v} data-autofocus onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()} />
      {err && v && <div className="field-error">{err}</div>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => close(undefined)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!!err}>{ok}</button>
      </div>
    </form>
  );
}

export function promptDialog(title: string, value = '', opts: { label?: string; ok?: string; validate?: (v: string) => string | null } = {}) {
  return openModal<string>(title, (close) => <PromptBody label={opts.label} value={value} ok={opts.ok ?? 'OK'} close={close} validate={opts.validate} />, 380);
}

export function confirmDialog<T extends string>(title: string, message: React.ReactNode, buttons: { label: string; value: T; primary?: boolean; danger?: boolean }[]) {
  return openModal<T>(title, (close) => (
    <>
      <div className="modal-msg">{message}</div>
      <div className="modal-actions">
        {buttons.map((b) => (
          <button key={b.value} className={`btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`} data-autofocus={b.primary ? '' : undefined} onClick={() => close(b.value)}>{b.label}</button>
        ))}
      </div>
    </>
  ), 420);
}
