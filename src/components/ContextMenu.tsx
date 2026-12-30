import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface MenuItem {
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  action?: () => void;
}

interface ContextMenuProps {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [activeIdx, setActiveIdx] = useState<number>(-1);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const w = ref.current.offsetWidth;
    const h = ref.current.offsetHeight;
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 8));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - h - 8));
    setPos({ left, top });
    setActiveIdx(-1);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const dir = e.key === "ArrowDown" ? 1 : -1;
        setActiveIdx((prev) => {
          const n = menu.items.length;
          if (n === 0) return -1;
          let idx = prev;
          for (let step = 0; step < n; step++) {
            idx = (idx + dir + n) % n;
            const it = menu.items[idx];
            if (!it.separator && !it.disabled) return idx;
          }
          return prev;
        });
      } else if (e.key === "Enter" && activeIdx >= 0) {
        const it = menu.items[activeIdx];
        if (it && !it.disabled && it.action) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          it.action();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu, activeIdx, onClose]);

  if (!menu) return null;

  return createPortal(
    <>
      <div
        className="click-catcher"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div ref={ref} className="context-menu" style={{ left: pos.left, top: pos.top }} role="menu">
        {menu.items.map((it, i) =>
          it.separator ? (
            <div key={i} className="menu-sep" />
          ) : (
            <button
              key={i}
              className={`context-item ${it.danger ? "danger" : ""} ${i === activeIdx ? "active" : ""}`}
              disabled={it.disabled}
              role="menuitem"
              onMouseEnter={() => !it.disabled && setActiveIdx(i)}
              onClick={() => {
                if (it.disabled) return;
                onClose();
                it.action?.();
              }}
            >
              <span className="context-label">{it.label}</span>
              {it.shortcut && <span className="context-shortcut">{it.shortcut}</span>}
            </button>
          )
        )}
      </div>
    </>,
    document.body
  );
}
