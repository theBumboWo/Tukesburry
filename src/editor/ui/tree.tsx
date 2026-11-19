/** Keyboard-navigable tree with multi-select, inline rename and drag & drop (before / inside / after). */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../icons';

export interface TreeNode {
  id: string;
  label: string;
  icon?: IconName;
  children?: TreeNode[];
  dim?: boolean;
  /** Highlighted label (prefab instances). */
  accent?: boolean;
  badge?: string;
  right?: React.ReactNode;
  draggable?: boolean;
  /** Can other nodes be dropped inside this one. */
  container?: boolean;
  bold?: boolean;
}

export type DropPos = 'before' | 'inside' | 'after';

interface Props {
  nodes: TreeNode[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  onActivate?: (id: string) => void;
  onRename?: (id: string, name: string) => void;
  onDelete?: (ids: string[]) => void;
  onDuplicate?: (ids: string[]) => void;
  onDrop?: (dragIds: string[], target: string | null, pos: DropPos, e: React.DragEvent) => void;
  acceptExternal?: (e: React.DragEvent) => boolean;
  onContextMenu?: (id: string | null, e: React.MouseEvent) => void;
  storageKey: string;
  dragMime: string;
  emptyText?: React.ReactNode;
  filter?: string;
  renameId?: string | null;
  onRenameDone?: () => void;
  ariaLabel: string;
}

export function Tree(p: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(`tk-tree-${p.storageKey}`) ?? '[]')));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string | null; pos: DropPos } | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.renameId) setRenaming(p.renameId);
  }, [p.renameId]);
  const saveCollapsed = (s: Set<string>) => {
    setCollapsed(s);
    localStorage.setItem(`tk-tree-${p.storageKey}`, JSON.stringify([...s]));
  };

  const q = (p.filter ?? '').toLowerCase();
  const { rows, parentOf } = useMemo(() => {
    const out: { node: TreeNode; depth: number }[] = [];
    const par = new Map<string, string | null>();
    const match = (n: TreeNode): boolean => !q || n.label.toLowerCase().includes(q) || (n.children ?? []).some(match);
    const walk = (list: TreeNode[], depth: number, parent: string | null) => {
      for (const n of list) {
        par.set(n.id, parent);
        if (!match(n)) continue;
        out.push({ node: n, depth });
        if (n.children?.length && (q || !collapsed.has(n.id))) walk(n.children, depth + 1, n.id);
      }
    };
    walk(p.nodes, 0, null);
    return { rows: out, parentOf: par };
  }, [p.nodes, collapsed, q]);

  const primary = p.selected[p.selected.length - 1];
  useEffect(() => {
    ref.current?.querySelector(`[data-id="${CSS.escape(primary ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [primary]);

  const click = (e: React.MouseEvent, id: string) => {
    if (e.ctrlKey || e.metaKey) {
      p.onSelect(p.selected.includes(id) ? p.selected.filter((x) => x !== id) : [...p.selected, id]);
      setAnchor(id);
    } else if (e.shiftKey && (anchor ?? primary)) {
      const a = rows.findIndex((r) => r.node.id === (anchor ?? primary));
      const b = rows.findIndex((r) => r.node.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const ids = rows.slice(lo, hi + 1).map((r) => r.node.id);
      p.onSelect(a < b ? ids : ids.reverse());
    } else {
      p.onSelect([id]);
      setAnchor(id);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (renaming) return;
    const i = rows.findIndex((r) => r.node.id === primary);
    const row = rows[i];
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (!r) return;
      if (e.shiftKey) p.onSelect([...p.selected.filter((x) => x !== r.node.id), r.node.id]);
      else {
        p.onSelect([r.node.id]);
        setAnchor(r.node.id);
      }
    };
    switch (e.key) {
      case 'ArrowDown': go(i + 1); break;
      case 'ArrowUp': go(i < 0 ? 0 : i - 1); break;
      case 'Home': go(0); break;
      case 'End': go(rows.length - 1); break;
      case 'PageDown': go(i + 10); break;
      case 'PageUp': go(i - 10); break;
      case 'ArrowRight':
        if (row?.node.children?.length) {
          if (collapsed.has(row.node.id)) {
            const s = new Set(collapsed);
            s.delete(row.node.id);
            saveCollapsed(s);
          } else go(i + 1);
        }
        break;
      case 'ArrowLeft':
        if (row?.node.children?.length && !collapsed.has(row.node.id)) {
          const s = new Set(collapsed);
          s.add(row.node.id);
          saveCollapsed(s);
        } else {
          const parent = row && parentOf.get(row.node.id);
          if (parent) p.onSelect([parent]);
        }
        break;
      case 'F2':
        if (row && p.onRename) setRenaming(row.node.id);
        break;
      case 'Enter':
        if (row) p.onActivate?.(row.node.id);
        break;
      case 'Delete':
        if (p.selected.length) p.onDelete?.(p.selected);
        break;
      case 'a':
        if (e.ctrlKey || e.metaKey) p.onSelect(rows.map((r) => r.node.id));
        else return;
        break;
      case 'd':
        if ((e.ctrlKey || e.metaKey) && p.onDuplicate) p.onDuplicate(p.selected);
        else return;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const dragOver = (e: React.DragEvent, n: TreeNode | null) => {
    const ours = e.dataTransfer.types.includes(p.dragMime);
    if (!ours && !p.acceptExternal?.(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!n) return setDrop({ id: null, pos: 'inside' });
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    const pos: DropPos = !ours ? 'inside' : y < 0.28 ? 'before' : y > 0.72 ? 'after' : n.container === false ? 'after' : 'inside';
    setDrop({ id: n.id, pos });
  };
  const doDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const d = drop;
    setDrop(null);
    if (!d) return;
    let ids: string[] = [];
    try {
      ids = JSON.parse(e.dataTransfer.getData(p.dragMime) || '[]');
    } catch {
      ids = [];
    }
    if (d.id && ids.includes(d.id)) return;
    p.onDrop?.(ids, d.id, d.pos, e);
  };

  return (
    <div
      className="tree"
      ref={ref}
      tabIndex={0}
      role="tree"
      aria-label={p.ariaLabel}
      aria-multiselectable
      onKeyDown={onKey}
      onDragOver={(e) => dragOver(e, null)}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDrop(null);
      }}
      onDrop={doDrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) p.onSelect([]);
      }}
      onContextMenu={(e) => {
        if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('tree-empty')) p.onContextMenu?.(null, e);
      }}
    >
      {rows.map(({ node: n, depth }) => {
        const sel = p.selected.includes(n.id);
        const hasKids = !!n.children?.length;
        const dropCls = drop?.id === n.id ? ` drop-${drop.pos}` : '';
        return (
          <div
            key={n.id}
            data-id={n.id}
            role="treeitem"
            aria-selected={sel}
            aria-expanded={hasKids ? !collapsed.has(n.id) : undefined}
            aria-level={depth + 1}
            className={`trow${sel ? ' sel' : ''}${n.id === primary ? ' primary' : ''}${n.dim ? ' dim' : ''}${n.bold ? ' bold' : ''}${n.accent ? ' accent' : ''}${dropCls}`}
            style={{ paddingLeft: 4 + depth * 14 }}
            draggable={n.draggable !== false && !renaming}
            onDragStart={(e) => {
              const ids = sel ? p.selected : [n.id];
              e.dataTransfer.setData(p.dragMime, JSON.stringify(ids));
              e.dataTransfer.effectAllowed = 'copyMove';
            }}
            onDragOver={(e) => dragOver(e, n)}
            onMouseDown={(e) => {
              if (e.button === 0) click(e, n.id);
              if (e.button === 2 && !sel) p.onSelect([n.id]);
            }}
            onDoubleClick={() => (p.onActivate ? p.onActivate(n.id) : p.onRename && setRenaming(n.id))}
            onContextMenu={(e) => p.onContextMenu?.(n.id, e)}
          >
            <span className="tw" onMouseDown={(e) => {
              e.stopPropagation();
              if (!hasKids) return;
              const s = new Set(collapsed);
              if (e.altKey) {
                // Alt+click expands/collapses recursively, as in Unity
                const all = (x: TreeNode): string[] => [x.id, ...(x.children ?? []).flatMap(all)];
                const ids = all(n);
                if (s.has(n.id)) ids.forEach((id) => s.delete(id));
                else ids.forEach((id) => s.add(id));
              } else if (s.has(n.id)) s.delete(n.id);
              else s.add(n.id);
              saveCollapsed(s);
            }}>
              {hasKids && <Icon name={collapsed.has(n.id) && !q ? 'chevronRight' : 'chevronDown'} size={10} />}
            </span>
            {n.icon && <Icon name={n.icon} size={13} className="trow-i" />}
            {renaming === n.id ? (
              <input
                className="tf trow-edit"
                autoFocus
                defaultValue={n.label}
                onFocus={(e) => e.target.select()}
                onMouseDown={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  setRenaming(null);
                  p.onRenameDone?.();
                  const v = e.target.value.trim();
                  if (v && v !== n.label) p.onRename?.(n.id, v);
                  ref.current?.focus();
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') {
                    (e.target as HTMLInputElement).value = n.label;
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
            ) : (
              <span className="trow-l">{n.label}</span>
            )}
            {n.badge && <span className="badge">{n.badge}</span>}
            {n.right}
          </div>
        );
      })}
      {!rows.length && <div className="tree-empty">{p.emptyText ?? 'Empty'}</div>}
      {drop?.id === null && <div className="tree-droproot" />}
    </div>
  );
}
