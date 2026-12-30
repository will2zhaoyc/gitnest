import { useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";

export type ThemeId = "auto" | "dark" | "light" | "midnight";
export type ResolvedTheme = "dark" | "light" | "midnight";

const KEY = "gitnest.theme";
const listeners = new Set<() => void>();
let currentTheme: ThemeId = loadInitialTheme();

function loadInitialTheme(): ThemeId {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === "auto" || raw === "dark" || raw === "light" || raw === "midnight") return raw;
  } catch {
    /* ignore */
  }
  return "dark";
}

export function resolveTheme(id: ThemeId): ResolvedTheme {
  if (id === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return id;
}

function applyDom() {
  const r = resolveTheme(currentTheme);
  document.documentElement.dataset.theme = r;
  document.documentElement.style.colorScheme = r === "light" ? "light" : "dark";
}

applyDom();

try {
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (currentTheme === "auto") {
        applyDom();
        listeners.forEach((fn) => fn());
      }
    });
} catch {
  /* ignore */
}

export function getTheme(): ThemeId {
  return currentTheme;
}

export function getResolvedTheme(): ResolvedTheme {
  return resolveTheme(currentTheme);
}

export function setTheme(id: ThemeId, broadcast = true) {
  const valid: ThemeId = id === "auto" || id === "dark" || id === "light" || id === "midnight" ? id : "dark";
  currentTheme = valid;
  try {
    localStorage.setItem(KEY, valid);
  } catch {
    /* ignore */
  }
  applyDom();
  listeners.forEach((fn) => fn());
  if (broadcast) void emit("gn:theme-changed", valid).catch(() => {});
}

export function initThemeSync(): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<string>("gn:theme-changed", (e) => {
    const v = e.payload;
    if (v === "auto" || v === "dark" || v === "light" || v === "midnight") setTheme(v, false);
  }).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  }).catch(() => {});
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY && e.newValue) {
      const v = e.newValue as ThemeId;
      if (v === "auto" || v === "dark" || v === "light" || v === "midnight") setTheme(v, false);
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    disposed = true;
    unlisten?.();
    window.removeEventListener("storage", onStorage);
  };
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useTheme(): ThemeId {
  return useSyncExternalStore(subscribe, getTheme);
}
