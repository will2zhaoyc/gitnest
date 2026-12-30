import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLang } from "../i18n";

export interface MenuItem {
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  checked?: boolean;
  action?: () => void;
}

interface ContextMenuProps {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  onClose: () => void;
}

function firstEnabled(items: MenuItem[]): number {
  return items.findIndex((it) => !it.separator && !it.disabled);
}

function nextEnabled(items: MenuItem[], from: number, dir: 1 | -1, key: string): number {
  const n = items.length;
  if (!n) return -1;
  if (key === "Home") return firstEnabled(items);
  if (key === "End") {
    for (let i = n - 1; i >= 0; i--) {
      if (!items[i].separator && !items[i].disabled) return i;
    }
    return from;
  }
  let idx = from;
  for (let step = 0; step < n; step++) {
    idx = (idx + dir + n) % n;
    const it = items[idx];
    if (it && !it.separator && !it.disabled) return idx;
  }
  return from;
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  useLang();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const activeIdxRef = useRef(activeIdx);
  activeIdxRef.current = activeIdx;
  const keyboardNavRef = useRef(false);

  useLayoutEffect(() => {
    if (!menu) {
      setActiveIdx(-1);
      return;
    }
    const el = ref.current;
    if (el) {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 8));
      const top = Math.max(8, Math.min(menu.y, window.innerHeight - h - 8));
      setPos({ left, top });
    }
    keyboardNavRef.current = false;
    const first = firstEnabled(menu.items);
    setActiveIdx(first);
    // Focus menu container so arrow keys / Enter always reach menu handlers
    el?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onOutside = (e: Event) => {
      const target = e.target as Node | null;
      if (!target || !ref.current) return;
      if (ref.current.contains(target)) return;
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!menuRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        keyboardNavRef.current = true;
        const items = menuRef.current.items;
        setActiveIdx((prev) => nextEnabled(items, prev, e.key === "ArrowUp" ? -1 : 1, e.key));
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        // Only handle when focus is on container or item (avoid double-trigger on native button)
        const items = menuRef.current.items;
        const it = items[activeIdxRef.current];
        if (it && !it.disabled && !it.separator && it.action) {
          e.preventDefault();
          e.stopPropagation();
          const action = it.action;
          onCloseRef.current();
          action();
        }
      }
    };
    const onBlur = () => onCloseRef.current();
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("mousedown", onOutside, true);
    window.addEventListener("click", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("mousedown", onOutside, true);
      window.removeEventListener("click", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu]);

  useEffect(() => {
    if (activeIdx < 0 || !ref.current) return;
    const itemEl = ref.current.querySelector(`[data-idx="${activeIdx}"]`) as HTMLElement | null;
    itemEl?.scrollIntoView({ block: "nearest" });
    if (keyboardNavRef.current) {
      itemEl?.focus({ preventScroll: true });
    }
  }, [activeIdx]);

  if (!menu) return null;

  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      data-context-menu="1"
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      aria-label="Context menu"
    >
      {menu.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" role="separator" />
        ) : (
          <button
            key={i}
            type="button"
            data-idx={i}
            tabIndex={i === activeIdx ? 0 : -1}
            className={`context-item ${it.danger ? "danger" : ""} ${i === activeIdx ? "active" : ""}`}
            disabled={it.disabled}
            onMouseEnter={() => !it.disabled && setActiveIdx(i)}
            onFocus={() => setActiveIdx(i)}
            onClick={() => {
              if (it.disabled || it.separator) return;
              onCloseRef.current();
              it.action?.();
            }}
          >
            <span className="context-label">{it.checked ? "✓  " : ""}{it.label}</span>
            {it.shortcut && <span className="context-shortcut">{it.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  );
}
