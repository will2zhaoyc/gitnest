import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { t, useLang } from "../i18n";
import { Icon } from "./Icon";

const openStack: symbol[] = [];

interface PopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  align?: "left" | "right";
  width?: number | "anchor";
  minWidth?: number;
  maxHeight?: number;
  className?: string;
  style?: CSSProperties;
  restoreFocusOnEscape?: boolean;
}

export function Popover({
  open,
  anchorRef,
  onClose,
  children,
  align = "left",
  width = "anchor",
  minWidth,
  maxHeight = 480,
  className = "",
  style,
  restoreFocusOnEscape = true,
}: PopoverProps) {
  useLang();
  const panelRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(Symbol("popover"));
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [rectState, setRectState] = useState<{ left: number; top: number; w: number; ready: boolean }>({
    left: 0,
    top: 0,
    w: 200,
    ready: false,
  });

  const updatePos = () => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const r = anchor.getBoundingClientRect();
    const w = width === "anchor" ? Math.max(minWidth ?? 0, r.width) : width;
    const h = panel.offsetHeight;
    const margin = 8;
    let top = r.bottom + 5;
    if (top + h > window.innerHeight - margin && r.top - 5 - h >= margin) {
      top = r.top - 5 - h;
    }
    top = Math.max(margin, Math.min(top, window.innerHeight - h - margin));
    let left = align === "right" ? r.right - w : r.left;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    setRectState({ left, top, w, ready: true });
  };

  useLayoutEffect(() => {
    if (!open) {
      setRectState((s) => (s.ready ? { ...s, ready: false } : s));
      return;
    }
    setRectState((s) => ({ ...s, ready: false }));
    updatePos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, width, align]);

  useEffect(() => {
    if (!open) return;
    const sym = idRef.current;
    openStack.push(sym);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.("[data-popover-panel], [data-context-menu]")) return;
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (openStack[openStack.length - 1] !== sym) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
      if (restoreFocusOnEscape) anchorRef.current?.focus();
    };
    const onBlur = () => onCloseRef.current();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    window.addEventListener("blur", onBlur);
    return () => {
      const idx = openStack.indexOf(sym);
      if (idx >= 0) openStack.splice(idx, 1);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      ref={panelRef}
      data-popover-panel="1"
      className={`popover-panel ${className}`}
      style={{
        position: "fixed",
        left: rectState.left,
        top: rectState.top,
        width: rectState.w,
        maxHeight,
        visibility: rectState.ready ? "visible" : "hidden",
        ...style,
      }}
    >
      {children}
    </div>,
    document.body
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectDropdownProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  className?: string;
  title?: string;
}

export function SelectDropdown({
  value,
  options,
  onChange,
  placeholder,
  disabled,
  searchable,
  className = "",
  title,
}: SelectDropdownProps) {
  useLang();
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelWrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const filtered = q.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase()))
    : options;
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (open) {
      setQ("");
      const idx = options.findIndex((o) => o.value === value);
      setActive(Math.max(0, idx));
    }
  }, [open, options, value]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const panel = panelWrapRef.current;
      if (!panel) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const n = filtered.length;
        if (!n) return;
        setActive((prev) => {
          const next = (prev + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
          panel.querySelector(`[data-opt="${next}"]`)?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const pick = filtered[active] ?? filtered[0];
        if (pick) {
          onChange(pick.value);
          setOpen(false);
          btnRef.current?.focus();
        }
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        setActive(e.key === "Home" ? 0 : Math.max(0, filtered.length - 1));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, filtered, active, onChange]);

  const showSearch = searchable ?? options.length > 8;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        title={title}
        className={`select-trigger ${className}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="select-trigger-label">{selected ? selected.label : placeholder || t("请选择")}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      <Popover open={open} anchorRef={btnRef} onClose={() => setOpen(false)} width="anchor" minWidth={170} maxHeight={340} className="select-pop">
        <div ref={panelWrapRef} className="select-panel" role="group">
          {showSearch && (
            <div className="popover-search">
              <input
                ref={inputRef}
                autoFocus
                placeholder={t("搜索选项...")}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setActive(0);
                }}
              />
            </div>
          )}
          <div className="select-options-list">
            {filtered.length === 0 && <div className="popover-empty">{t("没有匹配的选项")}</div>}
            {filtered.map((o, i) => (
              <button
                key={o.value}
                type="button"
                aria-pressed={o.value === value}
                data-opt={i}
                className={`select-option ${o.value === value ? "selected" : ""} ${i === active ? "active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                  btnRef.current?.focus();
                }}
              >
                <span className="select-check">{o.value === value ? <Icon name="check" size={12} /> : null}</span>
                <span className="select-option-label">{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      </Popover>
    </>
  );
}
