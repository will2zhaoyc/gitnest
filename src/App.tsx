import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  sendRepoCommand,
  type BranchList,
  type ConsoleEntry,
  type RepoInfo,
  type RepoSummary,
} from "./api";
import { Icon, type IconName } from "./components/Icon";
import { RepoWorkspace, type ViewKey } from "./components/RepoWorkspace";
import { ContextMenu, type MenuItem } from "./components/ContextMenu";
import { ShortcutsModal } from "./components/Modals";
import { OpenRepoModal } from "./components/OpenRepoModal";
import { Splitter, useStoredSize } from "./components/Splitter";
import { ToastContext, type ToastKind } from "./toast";
import { cleanErrorText, operationLabel } from "./util";
import { applyLangLocal, getLang, t, useLang } from "./i18n";
import { initThemeSync, setTheme, useTheme } from "./theme";
import { SettingsModal } from "./components/SettingsModal";
import { Popover } from "./components/Popover";

interface RecentItem {
  root: string;
  name: string;
  ts: number;
}

interface ToastMsg {
  id: number;
  text: string;
  kind: ToastKind;
}

const RECENT_KEY = "gitnest.recent";
const SESSION_TABS_KEY = "gitnest.tabs.session";
const MAIN_TABS_KEY = "gitnest.mainTabs";

function loadRecent(): RecentItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.filter((x) => x && typeof x.root === "string");
    }
  } catch {
    /* ignore */
  }
  return [];
}

function pushRecent(list: RecentItem[], root: string, name: string): RecentItem[] {
  const next = [{ root, name, ts: Date.now() }, ...list.filter((x) => x.root !== root)].slice(0, 10);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

function removeRecent(list: RecentItem[], root: string): RecentItem[] {
  const next = list.filter((x) => x.root !== root);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

function readInitialSessionTabs(): { tabs: string[]; active: string | null } | null {
  try {
    const raw = sessionStorage.getItem(SESSION_TABS_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.tabs) && data.tabs.every((t: unknown) => typeof t === "string")) {
      return { tabs: data.tabs, active: typeof data.active === "string" ? data.active : data.tabs[0] ?? null };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function shortRepoLabel(root: string, name?: string): string {
  if (name && name !== root) return name;
  return root.replace(/\/+$/, "").split("/").pop() || root;
}

function shortenPath(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, "~");
}

function consoleTime(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default function App() {
  useLang();
  useTheme();
  const windowLabel = useMemo(() => getCurrentWindow().label, []);
  const initialSession = useMemo(() => readInitialSessionTabs(), []);

  const [tabs, setTabs] = useState<string[]>(initialSession?.tabs ?? []);
  const [activeRoot, setActiveRoot] = useState<string | null>(
    initialSession?.active && initialSession.tabs.includes(initialSession.active)
      ? initialSession.active
      : initialSession?.tabs[0] ?? null
  );
  const [summaries, setSummaries] = useState<Record<string, RepoSummary>>({});
  const [repoNames, setRepoNames] = useState<Record<string, string>>({});
  const [recent, setRecent] = useState<RecentItem[]>(() => loadRecent());

  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);
  const [consoleOnlyRepo, setConsoleOnlyRepo] = useState(true);
  const [consoleSearch, setConsoleSearch] = useState("");
  const [expandedCmds, setExpandedCmds] = useState<Set<number>>(new Set());
  const [consoleH, setConsoleH] = useStoredSize("gitnest.sz.consoleH", 200, 100, 600);

  const [sideBySide, setSideBySide] = useState(() => {
    try {
      return localStorage.getItem("gitnest.sideBySide") === "1";
    } catch {
      return false;
    }
  });

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [openRepoTarget, setOpenRepoTarget] = useState<"current" | "new" | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const branchBtnRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const dragTabRoot = useRef<string | null>(null);
  const initRan = useRef(false);
  const consoleScrollRef = useRef<HTMLDivElement>(null);
  const stickBottomRef = useRef(true);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRootRef = useRef(activeRoot);
  activeRootRef.current = activeRoot;

  const showToast = useCallback((text: string, kind: ToastKind = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-2), { id, text, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, kind === "error" ? 6000 : 3600);
  }, []);

  const onSummary = useCallback((s: RepoSummary) => {
    setSummaries((prev) => {
      const old = prev[s.root];
      if (
        old &&
        old.branch === s.branch &&
        old.detached === s.detached &&
        old.changes === s.changes &&
        old.ahead === s.ahead &&
        old.behind === s.behind &&
        old.operation === s.operation &&
        old.view === s.view &&
        old.stashCount === s.stashCount &&
        old.worktreeCount === s.worktreeCount
      ) {
        return prev;
      }
      return { ...prev, [s.root]: s };
    });
  }, []);

  // Persist tabs per window
  useEffect(() => {
    try {
      const payload = JSON.stringify({ tabs, active: activeRoot });
      sessionStorage.setItem(SESSION_TABS_KEY, payload);
      if (windowLabel === "main") localStorage.setItem(MAIN_TABS_KEY, payload);
    } catch {
      /* ignore */
    }
  }, [tabs, activeRoot, windowLabel]);

  const openInCurrentWindow = useCallback(
    async (path: string) => {
      try {
        const info: RepoInfo = await api.openRepo(path);
        setRepoNames((prev) => ({ ...prev, [info.root]: info.name }));
        setRecent((prev) => pushRecent(prev, info.root, info.name));
        setTabs((prev) => (prev.includes(info.root) ? prev : [...prev, info.root]));
        setActiveRoot(info.root);
        if (path !== info.root) {
          sendRepoCommand({ root: info.root, action: "refresh" });
        }
      } catch (e) {
        showToast(cleanErrorText(e, t("无法打开仓库")), "error");
      }
    },
    [showToast]
  );

  const openInNewWindow = useCallback(
    async (path: string) => {
      try {
        await api.openWindow(path ? [path] : []);
      } catch (e) {
        showToast(t("新建窗口失败：{v0}", { v0: (e instanceof Error ? e.message : String(e)) }), "error");
      }
    },
    [showToast]
  );

  const pickRepoFolder = useCallback((targetWindow: "current" | "new") => {
    setOpenRepoTarget(targetWindow);
  }, []);

  // Initial repos: session tabs already restored synchronously; else consume pending repos; else main window localStorage
  useEffect(() => {
    if (initRan.current) return;
    initRan.current = true;
    void (async () => {
      if (initialSession && initialSession.tabs.length > 0) {
        // Restore repo display names for restored tabs in background
        for (const r of initialSession.tabs) {
          api
            .openRepo(r)
            .then((info) => {
              setRepoNames((prev) => ({ ...prev, [info.root]: info.name }));
            })
            .catch(() => {});
        }
        return;
      }
      try {
        const pending = await api.initialRepos();
        if (pending.length > 0) {
          for (const p of pending) {
            await openInCurrentWindow(p);
          }
          return;
        }
      } catch {
        /* ignore */
      }
      if (windowLabel === "main") {
        try {
          const raw = localStorage.getItem(MAIN_TABS_KEY);
          if (raw) {
            const saved = JSON.parse(raw);
            const savedTabs: string[] = Array.isArray(saved?.tabs) ? saved.tabs : [];
            const validRoots: string[] = [];
            for (const p of savedTabs) {
              try {
                const info = await api.openRepo(p);
                validRoots.push(info.root);
                setRepoNames((prev) => ({ ...prev, [info.root]: info.name }));
              } catch {
                /* skip missing repo */
              }
            }
            if (validRoots.length > 0) {
              setTabs(validRoots);
              const preferred = typeof saved.active === "string" && validRoots.includes(saved.active) ? saved.active : validRoots[0];
              setActiveRoot(preferred);
            }
          }
        } catch {
          /* ignore */
        }
      }
    })();
  }, [initialSession, openInCurrentWindow, windowLabel]);

  // Sync recent list across windows
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === RECENT_KEY) setRecent(loadRecent());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Prune deleted directories from the Recent Repositories list on startup
  useEffect(() => {
    let cancelled = false;
    const cur = loadRecent();
    if (cur.length === 0) return;
    api
      .filterExistingDirs(cur.map((r) => r.root))
      .then((valid) => {
        if (cancelled) return;
        const set = new Set(valid);
        if (cur.some((r) => !set.has(r.root))) {
          const next = cur.filter((r) => set.has(r.root));
          try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
          setRecent(next);
        }
      })
      .catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, []);

  // Update native window title (visible in macOS Window menu / Mission Control)
  useEffect(() => {
    const name = activeRoot ? shortRepoLabel(activeRoot, repoNames[activeRoot]) : null;
    const title = name ? `${name} — GitNest` : "GitNest";
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [activeRoot, repoNames]);

  const closeTab = useCallback((root: string) => {
    setTabs((prev) => {
      const idx = prev.indexOf(root);
      const next = prev.filter((r) => r !== root);
      setActiveRoot((cur) => {
        if (cur !== root) return cur;
        if (next.length === 0) return null;
        const fallback = next[Math.min(idx, next.length - 1)] ?? next[next.length - 1];
        return fallback;
      });
      return next;
    });
  }, []);

  const toggleSideBySide = useCallback(() => {
    setSideBySide((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("gitnest.sideBySide", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const switchTabRelative = useCallback((delta: number) => {
    const cur = activeRootRef.current;
    const list = tabsRef.current;
    if (list.length === 0) return;
    if (!cur) {
      setActiveRoot(list[0]);
      return;
    }
    const idx = list.indexOf(cur);
    if (idx < 0) return;
    const nextIdx = (idx + delta + list.length) % list.length;
    setActiveRoot(list[nextIdx]);
  }, []);

  // Menu actions (routed only to focused window by Rust)
  const handleMenuAction = useCallback(
    (id: string) => {
      const active = activeRootRef.current;
      switch (id) {
        case "gn.openRepo":
          void pickRepoFolder("current");
          break;
        case "gn.openRepoNewWindow":
          void pickRepoFolder("new");
          break;
        case "gn.newWindow":
          void openInNewWindow("");
          break;
        case "gn.closeTab":
          if (active) closeTab(active);
          else getCurrentWindow().close().catch(() => {});
          break;
        case "gn.closeWindow":
          getCurrentWindow().close().catch(() => {});
          break;
        case "gn.refresh":
          if (active) sendRepoCommand({ root: active, action: "refresh" });
          break;
        case "gn.viewCommit":
          if (active) sendRepoCommand({ root: active, action: "view", value: "commit" });
          break;
        case "gn.viewLog":
          if (active) sendRepoCommand({ root: active, action: "view", value: "log" });
          break;
        case "gn.viewBranches":
          if (active) sendRepoCommand({ root: active, action: "view", value: "branches" });
          break;
        case "gn.viewWorktrees":
          if (active) sendRepoCommand({ root: active, action: "view", value: "worktrees" });
          break;
        case "gn.viewStashes":
          if (active) sendRepoCommand({ root: active, action: "view", value: "stashes" });
          break;
        case "gn.toggleConsole":
          setConsoleOpen((v) => !v);
          break;
        case "gn.toggleSplit":
          toggleSideBySide();
          break;
        case "gn.shortcuts":
          setShortcutsOpen(true);
          break;
        case "gn.fetch":
          if (active) sendRepoCommand({ root: active, action: "fetch" });
          break;
        case "gn.pull":
          if (active) sendRepoCommand({ root: active, action: "pull" });
          break;
        case "gn.pullRebase":
          if (active) sendRepoCommand({ root: active, action: "pullRebase" });
          break;
        case "gn.pullFfOnly":
          if (active) sendRepoCommand({ root: active, action: "pullFfOnly" });
          break;
        case "gn.push":
          if (active) sendRepoCommand({ root: active, action: "push" });
          break;
        case "gn.pushForce":
          if (active) sendRepoCommand({ root: active, action: "pushForce" });
          break;
        case "gn.settings":
          setSettingsOpen(true);
          break;
        case "gn.theme.auto":
          setTheme("auto");
          break;
        case "gn.theme.dark":
          setTheme("dark");
          break;
        case "gn.theme.light":
          setTheme("light");
          break;
        case "gn.theme.midnight":
          setTheme("midnight");
          break;
        default:
          break;
      }
    },
    [closeTab, openInNewWindow, pickRepoFolder, toggleSideBySide]
  );

  const menuHandlerRef = useRef(handleMenuAction);
  menuHandlerRef.current = handleMenuAction;

  useEffect(() => {
    const un = listen<string>("menu-action", (event) => {
      menuHandlerRef.current(event.payload);
    });
    return () => {
      un.then((f) => f()).catch(() => {});
    };
  }, []);

  // Apply saved language to native menu on startup and subscribe to cross-window sync
  useEffect(() => {
    const cleanupTheme = initThemeSync();
    void api.setAppLanguage(getLang()).catch(() => {});
    const un = listen<string>("app-language-changed", (e) => {
      applyLangLocal(e.payload === "zh" ? "zh" : "en");
    });
    return () => {
      cleanupTheme();
      void un.then((f) => f()).catch(() => {});
    };
  }, []);

  // Non-native-menu keyboard shortcuts (tab cycling, focus filter)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (menu) {
          setMenu(null);
          return;
        }
        if (branchDropdownOpen) {
          setBranchDropdownOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
      }
      // Ctrl+Tab / Ctrl+Shift+Tab and Cmd+Alt+Left/Right switch repo tabs
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        switchTabRelative(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.metaKey && e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        switchTabRelative(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (e.metaKey && e.key.toLowerCase() === "f") {
        if (activeRootRef.current) {
          e.preventDefault();
          sendRepoCommand({ root: activeRootRef.current, action: "focusFilter" });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, branchDropdownOpen, shortcutsOpen, switchTabRelative]);

  // Console data: live event + debounce refresh
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      api.getConsole().then((list) => {
        if (!cancelled) setConsoleEntries(list);
      }).catch(() => {});
    };
    refresh();
    let timer: number | undefined;
    const un = listen("console-updated", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 120);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      un.then((f) => f()).catch(() => {});
    };
  }, []);

  // Auto-scroll console to bottom on new entries (if user is at bottom)
  const filteredConsole = useMemo(() => {
    const q = consoleSearch.trim().toLowerCase();
    return consoleEntries.filter((e) => {
      if (consoleOnlyRepo && activeRoot && e.cwd !== activeRoot) return false;
      if (!q) return true;
      return e.command.toLowerCase().includes(q) || e.output.toLowerCase().includes(q);
    });
  }, [consoleEntries, consoleOnlyRepo, activeRoot, consoleSearch]);

  useEffect(() => {
    if (consoleOpen && stickBottomRef.current && consoleScrollRef.current) {
      const el = consoleScrollRef.current;
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, [filteredConsole.length, consoleOpen, consoleH]);

  const openPullMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      x: rect.left,
      y: rect.bottom + 4,
      items: [
        { label: t("拉取（默认合并）"), shortcut: "⌘T", action: () => handleMenuAction("gn.pull") },
        { label: t("拉取并变基（--rebase）"), action: () => handleMenuAction("gn.pullRebase") },
        { label: t("拉取（仅快进，不产生合并提交）"), action: () => handleMenuAction("gn.pullFfOnly") },
      ],
    });
  };

  const openPushMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      x: rect.left,
      y: rect.bottom + 4,
      items: [
        { label: t("推送当前分支"), shortcut: "⇧⌘K", action: () => handleMenuAction("gn.push") },
        {
          label: t("首次推送并设置上游分支"),
          action: () => activeRoot && sendRepoCommand({ root: activeRoot, action: "pushUpstream" }),
        },
        { separator: true },
        { label: t("安全强制推送（--force-with-lease）…"), danger: true, action: () => handleMenuAction("gn.pushForce") },
      ],
    });
  };

  const openWindowMoreMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items: MenuItem[] = [
      { label: t("打开仓库到当前窗口…"), shortcut: "⌘O", action: () => void pickRepoFolder("current") },
      { label: t("在新窗口打开仓库…"), shortcut: "⇧⌘O", action: () => void pickRepoFolder("new") },
      { label: t("新建空窗口"), shortcut: "⌘N", action: () => void openInNewWindow("") },
    ];
    if (activeRoot) {
      items.push(
        { separator: true },
        {
          label: t("新建工作树…"),
          action: () => sendRepoCommand({ root: activeRoot, action: "newWorktree" }),
        },
        {
          label: t("新建分支…"),
          action: () => sendRepoCommand({ root: activeRoot, action: "newBranch" }),
        },
        {
          label: t("储藏当前更改…"),
          action: () => {
            sendRepoCommand({ root: activeRoot, action: "view", value: "stashes" });
          },
        },
        { separator: true },
        { label: t("在访达中显示当前仓库"), action: () => void api.revealInFinder(activeRoot, null) },
        {
          label: t("复制当前仓库路径"),
          action: () => {
            void navigator.clipboard.writeText(activeRoot);
            showToast(t("已复制仓库路径"), "info");
          },
        },
        {
          label: t("关闭当前标签页"),
          shortcut: "⌘W",
          action: () => closeTab(activeRoot),
        }
      );
    }
    items.push(
      { separator: true },
      { label: t("键盘快捷键"), shortcut: "⌘/", action: () => setShortcutsOpen(true) },
      { label: t("设置（语言与主题）…"), shortcut: "⌘,", action: () => setSettingsOpen(true) }
    );
    setMenu({ x: Math.max(8, rect.right - 250), y: rect.bottom + 4, items });
  };

  const openTabContextMenu = (ev: React.MouseEvent, root: string) => {
    ev.preventDefault();
    ev.stopPropagation();
    const name = shortRepoLabel(root, repoNames[root]);
    setMenu({
      x: ev.clientX,
      y: ev.clientY,
      items: [
        { label: t("关闭标签页"), shortcut: "⌘W", action: () => closeTab(root) },
        {
          label: t("关闭其他标签页"),
          disabled: tabs.length <= 1,
          action: () => {
            setTabs([root]);
            setActiveRoot(root);
          },
        },
        {
          label: t("全部关闭标签页"),
          action: () => {
            setTabs([]);
            setActiveRoot(null);
          },
        },
        { separator: true },
        { label: t("在新窗口打开此仓库（保留当前标签）"), action: () => void openInNewWindow(root) },
        {
          label: t("移动到新窗口"),
          action: () => {
            void openInNewWindow(root);
            closeTab(root);
          },
        },
        { separator: true },
        { label: t("在日志中查看{v0}", { v0: (name) }), action: () => { setActiveRoot(root); sendRepoCommand({ root, action: "view", value: "log" }); } },
        { separator: true },
        { label: t("在访达中显示"), action: () => void api.revealInFinder(root, null) },
        {
          label: t("复制仓库路径"),
          action: () => {
            void navigator.clipboard.writeText(root);
            showToast(t("已复制仓库路径"), "info");
          },
        },
      ],
    });
  };

  const activeSummary = activeRoot ? summaries[activeRoot] : undefined;
  const activeView = (activeSummary?.view as ViewKey | undefined) ?? "log";
  const syncDisabled = !activeRoot;
  const currentBranchText = activeSummary?.detached
    ? t("游离状态")
    : activeSummary?.branch ?? (activeRoot ? t("加载中…") : "");

  const navItems: { key: ViewKey; label: string; icon: IconName; badge?: number; badgeKind?: string }[] = [
    { key: "commit", label: t("提交"), icon: "commit", badge: activeSummary?.changes || undefined, badgeKind: "blue" },
    { key: "log", label: t("日志"), icon: "log" },
    { key: "branches", label: t("分支"), icon: "branch" },
    {
      key: "worktrees",
      label: t("工作树"),
      icon: "worktree",
      badge: activeSummary?.worktreeCount && activeSummary.worktreeCount > 1 ? activeSummary.worktreeCount : undefined,
      badgeKind: "green",
    },
    {
      key: "stashes",
      label: t("储藏"),
      icon: "stash",
      badge: activeSummary?.stashCount || undefined,
      badgeKind: "gray",
    },
  ];

  return (
    <ToastContext.Provider value={showToast}>
      <div className="app-shell">
        {/* Overlay title bar merged with repo tab strip; no duplicate brand icon or title */}
        <header className="tab-strip" data-tauri-drag-region>
          <div className="traffic-light-pad" data-tauri-drag-region />
          <div className="repo-tabs" role="tablist">
            {tabs.map((root, i) => {
              const s = summaries[root];
              const isActive = root === activeRoot;
              const label = shortRepoLabel(root, repoNames[root]);
              return (
                <div
                  key={root}
                  role="tab"
                  aria-selected={isActive}
                  draggable
                  className={`repo-tab ${isActive ? "active" : ""} ${dragOverIdx === i ? "drag-over" : ""}`}
                  title={`${label}\n${root}${s?.branch ? t("分支：{v0}", { v0: (s.branch) }) : ""}`}
                  onClick={() => setActiveRoot(root)}
                  onAuxClick={(ev) => {
                    if (ev.button === 1) closeTab(root);
                  }}
                  onContextMenu={(ev) => openTabContextMenu(ev, root)}
                  onDragStart={(ev) => {
                    dragTabRoot.current = root;
                    ev.dataTransfer.effectAllowed = "move";
                    try {
                      ev.dataTransfer.setData("text/plain", root);
                    } catch {
                      /* ignore */
                    }
                  }}
                  onDragOver={(ev) => {
                    ev.preventDefault();
                    ev.dataTransfer.dropEffect = "move";
                    const dragged = dragTabRoot.current;
                    if (!dragged || dragged === root) return;
                    setDragOverIdx(i);
                    setTabs((prev) => {
                      const from = prev.indexOf(dragged);
                      const to = prev.indexOf(root);
                      if (from < 0 || to < 0 || from === to) return prev;
                      const next = [...prev];
                      next.splice(from, 1);
                      next.splice(to, 0, dragged);
                      return next;
                    });
                  }}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    setDragOverIdx(null);
                    dragTabRoot.current = null;
                  }}
                  onDragEnd={() => {
                    setDragOverIdx(null);
                    dragTabRoot.current = null;
                  }}
                >
                  <span
                    className={`tab-status-dot ${s?.operation ? "op" : (s?.changes ?? 0) > 0 ? "dirty" : "clean"}`}
                    title={s?.operation ? t("正在{v0}", { v0: (operationLabel(s.operation)) }) : (s?.changes ?? 0) > 0 ? t("{v0}个未提交更改", { v0: (s?.changes) }) : t("工作区干净")}
                  />
                  <span className="repo-tab-title">{label}</span>
                  {s && s.changes > 0 && <span className="repo-tab-count">{s.changes}</span>}
                  <button
                    className="repo-tab-close"
                    title={t("关闭标签页 (⌘W)")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      closeTab(root);
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            className="icon-btn tab-add-btn"
            title={t("打开仓库到当前窗口 (⌘O)")}
            onClick={() => void pickRepoFolder("current")}
          >
            <Icon name="plus" size={15} />
          </button>
          <div className="tab-strip-right" data-tauri-drag-region>
            <button
              className="icon-btn tab-strip-settings"
              title={t("设置（语言与主题，⌘,）")}
              onClick={() => setSettingsOpen(true)}
            >
              <Icon name="settings" size={14} />
            </button>
            <button
              className="icon-btn"
              title={t("在新窗口打开仓库 (⇧⌘O)")}
              onClick={() => void pickRepoFolder("new")}
            >
              <Icon name="window" size={15} />
            </button>
            <button className="icon-btn" title={t("更多操作")} onClick={openWindowMoreMenu}>
              <Icon name="more" size={15} />
            </button>
          </div>
        </header>

        {activeRoot ? (
          <>
            {/* Single unified toolbar: view navigation on the left, branch & sync on the right */}
            <div className="main-toolbar">
              <nav className="view-nav" aria-label={t("仓库视图")}>
                {navItems.map((n) => (
                  <button
                    key={n.key}
                    className={`view-nav-btn ${activeView === n.key ? "active" : ""}`}
                    onClick={() => sendRepoCommand({ root: activeRoot, action: "view", value: n.key })}
                  >
                    <Icon name={n.icon} size={15} />
                    <span>{n.label}</span>
                    {n.badge !== undefined && n.badge > 0 && (
                      <span className={`nav-badge ${n.badgeKind ?? "gray"}`}>{n.badge}</span>
                    )}
                  </button>
                ))}
              </nav>

              <div className="spacer" />

              <div className="toolbar-actions">
                <div className="branch-pill-wrap">
                  <button
                    ref={branchBtnRef}
                    className={`branch-pill ${branchDropdownOpen ? "active" : ""}`}
                    onClick={() => setBranchDropdownOpen((v) => !v)}
                    title={t("当前分支（点击切换分支）")}
                  >
                    <Icon name={activeSummary?.detached ? "commit" : "branch"} size={14} />
                    <span className="branch-pill-text">{currentBranchText}</span>
                    {(activeSummary?.ahead || activeSummary?.behind) ? (
                      <span className="ahead-behind-pill" title={t("领先上游{v0}个提交，落后{v1}个提交", { v0: (activeSummary.ahead), v1: (activeSummary.behind) })}>
                        {activeSummary.ahead ? `↑${activeSummary.ahead}` : ""}
                        {activeSummary.behind ? `↓${activeSummary.behind}` : ""}
                      </span>
                    ) : null}
                    <Icon name="chevron-down" size={12} />
                  </button>
                  <BranchSwitcherPopover
                    open={branchDropdownOpen}
                    anchorRef={branchBtnRef}
                    onClose={() => setBranchDropdownOpen(false)}
                    root={activeRoot}
                    onOpenWorktree={(p) => void openInCurrentWindow(p)}
                    onCommand={(action, value) => {
                      if (activeRoot) sendRepoCommand({ root: activeRoot, action, value });
                    }}
                  />
                </div>

                <div className="sync-btn-group">
                  <button className="toolbar-btn" disabled={syncDisabled} onClick={() => handleMenuAction("gn.fetch")} title={t("获取全部远程更新（⌥⌘F）")}>
                    <Icon name="fetch" size={14} />
                    <span>{t("获取")}</span>
                  </button>
                  <div className="split-btn-group">
                    <button className="toolbar-btn" disabled={syncDisabled} onClick={() => handleMenuAction("gn.pull")} title={t("拉取当前分支 (⌘T)")}>
                      <Icon name="pull" size={14} />
                      <span>{t("拉取")}</span>
                    </button>
                    <button className="toolbar-btn split-arrow" disabled={syncDisabled} onClick={openPullMenu} title={t("更多拉取方式")}>
                      <Icon name="chevron-down" size={12} />
                    </button>
                  </div>
                  <div className="split-btn-group">
                    <button className="toolbar-btn" disabled={syncDisabled} onClick={() => handleMenuAction("gn.push")} title={t("推送当前分支 (⇧⌘K)")}>
                      <Icon name="push" size={14} />
                      <span>{t("推送")}</span>
                    </button>
                    <button className="toolbar-btn split-arrow" disabled={syncDisabled} onClick={openPushMenu} title={t("更多推送方式")}>
                      <Icon name="chevron-down" size={12} />
                    </button>
                  </div>
                </div>

                <button className="icon-btn toolbar-refresh" title={t("刷新当前仓库 (⌘R)")} onClick={() => handleMenuAction("gn.refresh")}>
                  <Icon name="refresh" size={14} />
                </button>
              </div>
            </div>

            {/* Mounted repo workspaces: inactive ones stay alive with preserved scroll & drafts */}
            <div className="content-stack">
              {tabs.map((root) => (
                <RepoWorkspace
                  key={root}
                  root={root}
                  active={root === activeRoot}
                  sideBySide={sideBySide}
                  onToggleSideBySide={toggleSideBySide}
                  onSummary={onSummary}
                  onOpenInCurrentWindow={(p) => void openInCurrentWindow(p)}
                  onOpenInNewWindow={(p) => void openInNewWindow(p)}
                  onCloseSelf={() => closeTab(root)}
                />
              ))}
            </div>
          </>
        ) : (
          /* Welcome screen — pure Chinese feature cards, no duplicate logo on top-left */
          <div className="welcome-screen">
            <div className="welcome-hero">
              <div className="hero-icon">
                <Icon name="worktree" size={32} />
              </div>
              <h1 className="welcome-title">GitNest</h1>
              <p className="welcome-subtitle">{t("熟悉的提交列表与变更勾选体验，融合直观的暂存区与多分支并行能力")}</p>

              <div className="welcome-actions">
                <button className="primary large-btn" onClick={() => void pickRepoFolder("current")}>{t("打开本地仓库…（⌘O）")}</button>
                <button className="large-btn" onClick={() => void pickRepoFolder("new")}>{t("在新窗口打开…（⇧⌘O）")}</button>
              </div>

              <div className="feature-cards">
                <div className="feature-card">
                  <Icon name="commit" size={20} className="accent-icon" />
                  <h4>{t("精细提交与差异")}</h4>
                  <p>{t("支持按文件勾选或按差异块部分提交；变更列表与暂存区两种模式随心切换。")}</p>
                </div>
                <div className="feature-card">
                  <Icon name="worktree" size={20} className="accent-icon" />
                  <h4>{t("多工作树并行")}</h4>
                  <p>{t("同一仓库的不同分支同时检出到多个目录，互不干扰，一键切换或开新窗口。")}</p>
                </div>
                <div className="feature-card">
                  <Icon name="window" size={20} className="accent-icon" />
                  <h4>{t("多仓库多窗口")}</h4>
                  <p>{t("单窗口内用标签页管理多个仓库，标签支持拖拽排序，右键可移动到新窗口。")}</p>
                </div>
              </div>

              {recent.length > 0 && (
                <div className="recent-panel">
                  <div className="recent-head">
                    <span>{t("最近打开的仓库")}</span>
                    <button
                      className="link-btn"
                      onClick={() => {
                        localStorage.removeItem(RECENT_KEY);
                        setRecent([]);
                      }}
                    >{t("清空列表")}</button>
                  </div>
                  <div className="recent-list">
                    {recent.map((r) => (
                      <div
                        key={r.root}
                        className="recent-item"
                        onClick={() => void openInCurrentWindow(r.root)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setMenu({
                            x: e.clientX,
                            y: e.clientY,
                            items: [
                              { label: t("在当前窗口打开"), action: () => void openInCurrentWindow(r.root) },
                              { label: t("在新窗口打开"), action: () => void openInNewWindow(r.root) },
                              { separator: true },
                              { label: t("从最近列表中移除"), action: () => setRecent(removeRecent(recent, r.root)) },
                            ],
                          });
                        }}
                      >
                        <Icon name="folder" size={16} className="recent-folder-icon" />
                        <div className="recent-item-info">
                          <div className="recent-item-name">{r.name}</div>
                          <div className="recent-item-path" title={r.root}>
                            {shortenPath(r.root)}
                          </div>
                        </div>
                        <button
                          className="small-btn recent-new-win"
                          title={t("在新窗口打开")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void openInNewWindow(r.root);
                          }}
                        >
                          <Icon name="window" size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Console drawer: resizable, chronological, collapsed-by-default long output */}
        {consoleOpen && (
          <div className="console-drawer" style={{ height: consoleH }}>
            <Splitter
              orientation="horizontal"
              size={consoleH}
              onChange={setConsoleH}
              min={100}
              max={() => Math.max(180, window.innerHeight - 280)}
              defaultSize={200}
              invert
            />
            <div className="console-head">
              <Icon name="terminal" size={14} className="accent-icon" />
              <span className="console-title">{t("Git 命令控制台")}</span>
              <span className="count-muted">{t("{v0}条", { v0: (filteredConsole.length) })}</span>
              <div className="toolbar-sep" />
              <label className="check-label">
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={consoleOnlyRepo}
                  onChange={(e) => setConsoleOnlyRepo(e.target.checked)}
                />
                <span>{t("仅当前仓库")}</span>
              </label>
              <input
                className="text-input console-filter-input"
                placeholder={t("搜索命令或输出…")}
                value={consoleSearch}
                onChange={(e) => setConsoleSearch(e.target.value)}
              />
              <div className="spacer" />
              <button
                className="small-btn"
                onClick={() => {
                  setExpandedCmds(new Set());
                  api.clearConsole().then(() => setConsoleEntries([])).catch(() => {});
                }}
              >{t("清空")}</button>
              <button className="icon-btn" title={t("关闭控制台 (⌘J)")} onClick={() => setConsoleOpen(false)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div
              ref={consoleScrollRef}
              className="console-body"
              onScroll={() => {
                const el = consoleScrollRef.current;
                if (el) stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
            >
              {filteredConsole.length === 0 ? (
                <div className="empty-state small">
                  {consoleEntries.length === 0 ? t("尚未执行任何 Git 命令") : t("没有符合当前过滤条件的命令记录")}
                </div>
              ) : (
                filteredConsole.map((entry, idx) => {
                  const key = entry.time * 10000 + idx;
                  const expanded = expandedCmds.has(key);
                  const firstOut = entry.output
                    .split("\n")
                    .map((l) => l.replace(/[\u0000-\u001f]+/g, " ").trim())
                    .find((l) => l && l !== "[stderr]" && l !== "[stdout]");
                  const cmdText = entry.command.replace(/[\u0000-\u001f]/g, (ch) =>
                    ch === "\u0000" ? "\\0" : "\\x" + ch.charCodeAt(0).toString(16).padStart(2, "0")
                  );
                  return (
                    <div key={key} className={`console-entry ${entry.ok ? "" : "failed"}`}>
                      <div
                        className="console-entry-head"
                        onClick={() =>
                          setExpandedCmds((prev) => {
                            const next = new Set(prev);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          })
                        }
                      >
                        <Icon name={expanded ? "chevron-down" : "chevron-right"} size={12} className="console-chevron" />
                        <span className={`console-ok-dot ${entry.ok ? "ok" : "err"}`}>
                          {entry.ok ? "✓" : "✕"}
                        </span>
                        <span className="console-time">{consoleTime(entry.time)}</span>
                        <span className="console-cwd" title={entry.cwd}>
                          {shortenPath(entry.cwd)}
                        </span>
                        <span className="console-cmd">{cmdText}</span>
                        {!expanded && firstOut && <span className="console-preview">{firstOut}</span>}
                      </div>
                      {expanded && <pre className="console-output">{entry.output.trim() || t("（无输出）")}</pre>}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Bottom status bar: the ONE and ONLY console toggle lives here */}
        <footer className="status-bar">
          {activeRoot ? (
            <>
              <button
                className="status-item btn-reset"
                title={t("切换到提交视图查看更改")}
                onClick={() => sendRepoCommand({ root: activeRoot, action: "view", value: "commit" })}
              >
                <span>{t("分支：{v0}", { v0: (activeSummary?.detached ? t("游离状态") : activeSummary?.branch ?? "…") })}</span>
                {(activeSummary?.ahead ?? 0) > 0 && <span className="status-meta">{t("领先{v0}", { v0: (activeSummary!.ahead) })}</span>}
                {(activeSummary?.behind ?? 0) > 0 && <span className="status-meta">{t("落后{v0}", { v0: (activeSummary!.behind) })}</span>}
              </button>
              <span className="status-sep">|</span>
              <button
                className="status-item btn-reset"
                title={t("打开提交视图")}
                onClick={() => sendRepoCommand({ root: activeRoot, action: "view", value: "commit" })}
              >
                {(activeSummary?.changes ?? 0) > 0 ? t("{v0}个未提交更改", { v0: (activeSummary!.changes) }) : t("工作区干净")}
              </button>
              {activeSummary?.operation && (
                <>
                  <span className="status-sep">|</span>
                  <span className="status-warn">{t("正在{v0}", { v0: (operationLabel(activeSummary.operation)) })}</span>
                </>
              )}
              <span className="status-path" title={activeRoot}>
                {shortenPath(activeRoot)}
              </span>
            </>
          ) : (
            <span className="status-item">{t("就绪")}</span>
          )}
          <div className="spacer" />
          <button className="status-item btn-reset" title={t("键盘快捷键 (⌘/)")} onClick={() => setShortcutsOpen(true)}>
            <Icon name="keyboard" size={13} />
            <span>{t("快捷键")}</span>
          </button>
          <button
            className={`status-item status-console-btn btn-reset ${consoleOpen ? "active" : ""}`}
            title={t("显示 / 隐藏 Git 命令控制台 (⌘J)")}
            onClick={() => setConsoleOpen((v) => !v)}
          >
            <Icon name="terminal" size={13} />
            <span>{t("控制台")}</span>
          </button>
        </footer>

        <ContextMenu menu={menu} onClose={() => setMenu(null)} />
        {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
        {openRepoTarget !== null && (
          <OpenRepoModal
            initialTarget={openRepoTarget}
            recent={recent}
            onClose={() => setOpenRepoTarget(null)}
            onOpen={async (root, target) => {
              if (target === "new") await openInNewWindow(root);
              else await openInCurrentWindow(root);
            }}
          />
        )}

        {toasts.length > 0 && (
          <div className="toast-stack">
            {toasts.map((t) => (
              <div
                key={t.id}
                className={`toast ${t.kind}`}
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              >
                <span className="toast-icon">
                  {t.kind === "ok" ? "✓" : t.kind === "error" ? "✕" : "ℹ"}
                </span>
                <span className="toast-text">{t.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenShortcuts={() => {
          setSettingsOpen(false);
          setShortcutsOpen(true);
        }}
      />
    </ToastContext.Provider>
  );
}


interface BranchSwitcherPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  root: string | null;
  onOpenWorktree: (path: string) => void;
  onCommand: (action: string, value?: string) => void;
}

function BranchSwitcherPopover({ open, anchorRef, onClose, root, onOpenWorktree, onCommand }: BranchSwitcherPopoverProps) {
  useLang();
  const [data, setData] = useState<BranchList | null>(null);
  const [q, setQ] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (!open || !root) return;
    setQ("");
    setActiveIdx(0);
    let alive = true;
    api.getBranches(root).then((d) => alive && setData(d)).catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [open, root]);

  const kw = q.trim().toLowerCase();
  const locals = (data?.locals ?? []).filter((b) => !kw || b.name.toLowerCase().includes(kw));
  const remotes = (data?.remotes ?? []).filter((b) => !kw || b.name.toLowerCase().includes(kw)).slice(0, 40);
  const rows: { kind: "local" | "remote"; branch: (typeof locals)[number] }[] = [
    ...locals.map((b) => ({ kind: "local" as const, branch: b })),
    ...remotes.map((b) => ({ kind: "remote" as const, branch: b })),
  ];

  useEffect(() => {
    if (activeIdx >= rows.length) setActiveIdx(Math.max(0, rows.length - 1));
  }, [rows.length, activeIdx]);

  const runRow = (idx: number) => {
    const r = rows[idx];
    if (!r || !root) return;
    const b = r.branch;
    onClose();
    if (r.kind === "local") {
      if (b.worktreePath) {
        onOpenWorktree(b.worktreePath);
      } else if (!b.current) {
        onCommand("checkout", b.name);
      }
    } else {
      onCommand("checkoutRemote", b.name);
    }
  };

  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} width={336} maxHeight={460} className="branch-pop">
      <div className="popover-search">
        <Icon name="search" size={13} className="search-icon" />
        <input
          autoFocus
          placeholder={t("搜索本地或远程分支…")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => Math.min(rows.length - 1, i + 1));
            } else if (e.key=== "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, i - 1));
            } else if (e.key=== "Enter") {
              e.preventDefault();
              runRow(activeIdx);
            }
          }}
        />
      </div>
      <div className="branch-pop-list">
        {!data ? (
          <div className="popover-empty">{t("正在读取分支…")}</div>
        ) : rows.length === 0 ? (
          <div className="popover-empty">{t("无匹配分支")}</div>
        ) : (
          <>
            {locals.length > 0 && <div className="branch-section-head">{t("本地分支")}</div>}
            {locals.map((b, i) => (
              <button
                key={b.fullRef}
                type="button"
                className={`branch-option ${b.current ? "current" : ""} ${i === activeIdx ? "active" : ""}`}
                onMouseEnter={() => setActiveIdx(i)}
                onClick={() => runRow(i)}
              >
                <span className="branch-opt-check">{b.current && <Icon name="check" size={12} />}</span>
                <Icon name={b.worktreePath ? "worktree" : "branch"} size={13} className="branch-opt-icon" />
                <span className="branch-opt-name" title={b.subject}>{b.name}</span>
                {b.worktreePath && <span className="branch-wt-pill" title={t("工作树：{v0}", { v0: (b.worktreePath) })}>{t("工作树")}</span>}
              </button>
            ))}
            {remotes.length > 0 && (
              <>
                <div className="branch-section-head">{t("远程分支（点击创建本地跟踪分支）")}</div>
                {remotes.map((b, k) => {
                  const idx = locals.length + k;
                  return (
                    <button
                      key={b.fullRef}
                      type="button"
                      className={`branch-option remote ${idx === activeIdx ? "active" : ""}`}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => runRow(idx)}
                    >
                      <span className="branch-opt-check" />
                      <Icon name="remote" size={13} className="branch-opt-icon" />
                      <span className="branch-opt-name">{b.name}</span>
                    </button>
                  );
                })}
              </>
            )}
          </>
        )}
      </div>
      <div className="branch-pop-foot">
        <button
          type="button"
          className="branch-foot-btn"
          onClick={() => {
            onClose();
            onCommand("newBranch");
          }}
        >
          <Icon name="plus" size={13} />{t("新建分支…")}</button>
        <button
          type="button"
          className="branch-foot-btn"
          onClick={() => {
            onClose();
            onCommand("view", "branches");
          }}
        >{t("管理分支与标签")}</button>
      </div>
    </Popover>
  );
}
