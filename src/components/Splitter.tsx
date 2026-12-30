import { useEffect, useState } from "react";
import { clamp } from "../util";

import { t, useLang } from "../i18n";
interface SplitterProps {
  size: number;
  onChange: (size: number) => void;
  min: number;
  max: number | (() => number);
  defaultSize: number;
  orientation?: "vertical" | "horizontal"; // vertical = 左右面板之间的竖条
  invert?: boolean; // 拖动的面板在分隔条右侧/下侧时为 true
}

export function Splitter({
  size,
  onChange,
  min,
  max,
  defaultSize,
  orientation = "vertical",
  invert = false,
}: SplitterProps) {
  useLang();
  const [dragging, setDragging] = useState(false);

  return (
    <div
      className={`splitter ${orientation} ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation={orientation}
      title={orientation === "vertical" ? t("左右拖动调整宽度，双击恢复默认宽度") : t("上下拖动调整高度，双击恢复默认高度")}
      tabIndex={0}
      onDoubleClick={() => onChange(defaultSize)}
      onKeyDown={(e) => {
        if (orientation !== "vertical") return;
        const step = e.shiftKey ? 40 : 16;
        const m = typeof max === "function" ? max() : max;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          onChange(Math.round(clamp(size - step, min, m)));
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          onChange(Math.round(clamp(size + step, min, m)));
        } else if (e.key === "Home") {
          e.preventDefault();
          onChange(defaultSize);
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        const startPos = orientation === "vertical" ? e.clientX : e.clientY;
        const startSize = size;
        el.setPointerCapture(e.pointerId);
        setDragging(true);
        document.body.style.cursor = orientation === "vertical" ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";

        const onMove = (ev: PointerEvent) => {
          const pos = orientation === "vertical" ? ev.clientX : ev.clientY;
          const delta = pos - startPos;
          const raw = startSize + (invert ? -delta : delta);
          const m = typeof max === "function" ? max() : max;
          onChange(Math.round(clamp(raw, min, m)));
        };
        let finished=false;
        const onUp=() => {
          if (finished) return;
          finished = true;
          setDragging(false);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          el.removeEventListener("pointermove", onMove);
          el.removeEventListener("pointerup", onUp);
          el.removeEventListener("pointercancel", onUp);
          el.removeEventListener("lostpointercapture", onUp);
        };
        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerup", onUp);
        el.addEventListener("pointercancel", onUp);
        el.addEventListener("lostpointercapture", onUp);
      }}
    />
  );
}

export function useStoredSize(key: string, defaultSize: number, min: number, max: number) {
  const [size, setSize] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) return clamp(parseInt(raw, 10) || defaultSize, min, max);
    } catch {
      /* ignore */
    }
    return defaultSize;
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, String(size));
    } catch {
      /* ignore */
    }
  }, [key, size]);

  return [size, setSize] as const;
}
