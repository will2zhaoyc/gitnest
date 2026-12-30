import { useEffect, useMemo, useRef, useState } from "react";
import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import appIcon from "../app-icon.png";
import {
  api,
  type BranchInfo,
  type BranchList,
  type CommitDetail,
  type CommitItem,
  type CommitFile,
  type ConsoleEntry,
  type DiffResult,
  type LogResult,
  type OpResult,
  type RepoInfo,
  type StashItem,
  type StatusEntry,
  type StatusResult,
} from "./api";
import { DiffView } from "./components/DiffView";
import { GraphCell, GRAPH_ROW_H, graphCellWidth } from "./components/GraphCell";
import { Icon, type IconName } from "./components/Icon";
import { PromptModal } from "./components/PromptModal";
import { ConflictModal } from "./components/ConflictModal";
import { firstLine, fullTime, operationLabel, splitPath, statusLetter, timeAgo } from "./util";

type View = "log" | "commit" | "branches" | "stashes";

interface MenuItem {
  label?: string;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
}

interface PromptConfig {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => void;
}

interface ToastState {
  id: number;
  text: string;
  kind: "info" | "ok" | "error";
}

const RECENT_KEY = "gitnest.recentRepos";

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function confirmAsk(text: string, title: string): Promise<boolean> {
  try {
    return await ask(text, { title, kind: "warning" });
  } catch {
    return false;
  }
}

export default function App() {
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [status, setStatus] = useState<StatusResult | null>(null);
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [stashes, setStashes] = useState<StashItem[]>([]);

  const [logData, setLogData] = useState<LogResult | null>(null);
  const [logLimit, setLogLimit] = useState(200);
  const [logLoading, setLogLoading] = useState(false);

  const [view, setView] = useState<View>("log");
  const [tick, setTick] = useState(0);
  const [filter, setFilter] = useState("");

  // commit log selection
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<CommitDetail | null>(null);
  const [selectedCommitFile, setSelectedCommitFile] = useState<string | null>(null);
  const [commitDiff, setCommitDiff] = useState<DiffResult | null>(null);

  // commit view
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [selectedChange, setSelectedChange] = useState<string | null>(null);
  const [workDiff, setWorkDiff] = useState<DiffResult | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [committing, setCommitting] = useState(false);

  // stash view
  const [selectedStash, setSelectedStash] = useState<string | null>(null);
  const [stashDiffData, setStashDiffData] = useState<DiffResult | null>(null);

  // diff loading is shared between views; switching view cancels stale updates via effect cleanup
  const [diffLoading, setDiffLoading] = useState(false);

  // ui
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [prompt, setPrompt] = useState<PromptConfig | null>(null);
  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecent);

  const toastTimer = useRef<number | null>(null);
  const root = repo?.root ?? null;

  function showToast(text: string, kind: "info" | "ok" | "error" = "info") {
    setToast({ id: Date.now(), text, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "error" ? 8000 : 3500);
  }

  function refresh() {
    setTick((t) => t + 1);
  }

  function saveRecent(list: string[]) {
    setRecent(list);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }

  function removeRecent(p: string) {
    saveRecent(recent.filter((x) => x !== p));
  }

  async function openRepoPath(p: string) {
    try {
      const info = await api.openRepo(p);
      setRepo(info);
      setStatus(null);
      setBranches(null);
      setStashes([]);
      setLogData(null);
      setLogLimit(200);
      setSelectedOid(null);
      setCommitDetail(null);
      setSelectedCommitFile(null);
      setCommitDiff(null);
      setUnchecked(new Set());
      setSelectedChange(null);
      setWorkDiff(null);
      setCommitMessage("");
      setAmend(false);
      setFilter("");
      setSelectedStash(null);
      setStashDiffData(null);
      setView("log");
      setRepoMenuOpen(false);
      const next = [info.root, ...recent.filter((x) => x !== info.root)].slice(0, 8);
      saveRecent(next);
      setTick((t) => t + 1);
    } catch (e) {
      showToast(typeof e === "string" ? e : String(e), "error");
    }
  }

  async function pickFolder() {
    setRepoMenuOpen(false);
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: "选择 Git 仓库" });
      if (typeof selected === "string" && selected) await openRepoPath(selected);
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function runOp(fn: () => Promise<OpResult>, okText: string): Promise<OpResult | null> {
    setBusy(true);
    try {
      const res = await fn();
      if (res.success) {
        const detail = firstLine(res.output);
        showToast(detail ? `${okText} · ${detail}` : okText, "ok");
      } else {
        showToast(res.output.trim() || `${okText}失败`, "error");
      }
      refresh();
      return res;
    } catch (e) {
      showToast(typeof e === "string" ? e : String(e), "error");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function doFetch() {
    if (!root) return;
    await runOp(() => api.fetchRepo(root), "Fetch 完成");
  }

  async function doPull() {
    if (!root) return;
    await runOp(() => api.pullRepo(root), "Pull 完成");
  }

  async function doPush() {
    if (!root) return;
    await runOp(() => api.pushRepo(root), "Push 完成");
  }

  async function loadMore() {
    if (!root || !logData?.hasMore || logLoading) return;
    setLogLoading(true);
    try {
      const res = await api.getLog(root, logLimit + 200);
      setLogData(res);
      setLogLimit((l) => l + 200);
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setLogLoading(false);
    }
  }

  function toggleChecked(path: string) {
    setUnchecked((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function toggleAll(selectable: StatusEntry[]) {
    setUnchecked((prev) => {
      const allChecked = selectable.every((e) => !prev.has(e.path));
      if (allChecked) {
        const next = new Set(prev);
        selectable.forEach((e) => next.add(e.path));
        return next;
      }
      const next = new Set(prev);
      selectable.forEach((e) => next.delete(e.path));
      return next;
    });
  }

  async function doCommit(andPush: boolean) {
    if (!root || !status || committing) return;
    const selectable = status.entries.filter((e) => e.kind !== "conflict");
    const files = selectable.filter((e) => !unchecked.has(e.path)).map((e) => e.path);
    const conflicts = status.entries.filter((e) => e.conflict).length;
    if (!commitMessage.trim() && !amend) {
      showToast("请输入提交信息", "error");
      return;
    }
    if (conflicts > 0) {
      showToast(`还有 ${conflicts} 个冲突文件未解决，请先在合并工具中处理`, "error");
      return;
    }
    if (files.length === 0 && !amend) {
      showToast("请至少勾选一个要提交的文件", "error");
      return;
    }
    setCommitting(true);
    try {
      const res = await api.commit(root, commitMessage, files, amend);
      if (!res.success) {
        showToast(res.output.trim() || "提交失败", "error");
        return;
      }
      const summary = firstLine(res.output);
      showToast(summary ? `提交成功 · ${summary}` : "提交成功", "ok");
      setCommitMessage("");
      setAmend(false);
      setUnchecked(new Set());
      if (andPush) {
        try {
          const pushRes = await api.pushRepo(root);
          if (pushRes.success) showToast("已提交并推送", "ok");
          else showToast(pushRes.output.trim() || "推送失败", "error");
        } catch (e) {
          showToast(String(e), "error");
        }
      }
      refresh();
    } catch (e) {
      showToast(typeof e === "string" ? e : String(e), "error");
    } finally {
      setCommitting(false);
    }
  }

  function toggleAmend(next: boolean) {
    setAmend(next);
    if (next && !commitMessage.trim() && repo?.head) {
      api
        .getCommitDetail(repo.root, repo.head)
        .then((d) => setCommitMessage(d.body ? `${d.subject}\n\n${d.body}` : d.subject))
        .catch(() => {});
    }
  }

  function openConflict(file: string) {
    setConflictFile(file);
  }

  function promptNewBranch(start: string | null = null) {
    if (!root) return;
    setPrompt({
      title: "新建分支",
      label: start ? `基于提交 ${start.slice(0, 7)} 创建并检出` : "分支名称",
      placeholder: "例如：feature/login",
      confirmLabel: "创建并检出",
      onSubmit: (name) => {
        setPrompt(null);
        void runOp(() => api.createBranch(root, name, start, true), `已创建分支 ${name}`);
      },
    });
  }

  function promptNewTag(oid: string | null = null) {
    if (!root) return;
    setPrompt({
      title: "新建标签",
      label: oid ? `标记提交 ${oid.slice(0, 7)}` : "标签名称",
      placeholder: "例如：v1.0.0",
      confirmLabel: "创建标签",
      onSubmit: (name) => {
        setPrompt(null);
        void runOp(() => api.createTag(root, name, oid), `已创建标签 ${name}`);
      },
    });
  }

  function promptStash() {
    if (!root) return;
    setPrompt({
      title: "贮藏当前更改",
      label: "说明（可选）",
      placeholder: "留空则使用默认说明",
      confirmLabel: "贮藏",
      allowEmpty: true,
      onSubmit: (msg) => {
        setPrompt(null);
        void runOp(() => api.stashSave(root, msg || null), "已贮藏当前更改");
      },
    });
  }

  async function doCheckout(name: string) {
    if (!root) return;
    await runOp(() => api.checkoutBranch(root, name), `已切换到 ${name}`);
  }

  async function doMerge(name: string) {
    if (!root) return;
    const ok = await confirmAsk(`把 ${name} 合并到当前分支？`, "合并分支");
    if (ok) await runOp(() => api.mergeBranch(root, name), `已合并 ${name}`);
  }

  async function doRebase(name: string) {
    if (!root) return;
    const ok = await confirmAsk(`将当前分支变基到 ${name}？`, "变基");
    if (ok) await runOp(() => api.rebaseBranch(root, name), `已变基到 ${name}`);
  }

  async function doDeleteBranch(name: string) {
    if (!root) return;
    const ok = await confirmAsk(`删除本地分支 ${name}？`, "删除分支");
    if (!ok) return;
    const res = await runOp(() => api.deleteBranch(root, name, false), `已删除分支 ${name}`);
    if (res && !res.success && /not fully merged|not merged|未合并/i.test(res.output)) {
      const force = await confirmAsk(`分支 ${name} 尚未完全合并，仍要强制删除？`, "强制删除分支");
      if (force) await runOp(() => api.deleteBranch(root, name, true), `已强制删除分支 ${name}`);
    }
  }

  async function doCheckoutRemote(b: BranchInfo) {
    if (!root) return;
    const localName = b.name.includes("/") ? b.name.slice(b.name.indexOf("/") + 1) : b.name;
    const ok = await confirmAsk(`基于 ${b.name} 创建并检出本地分支 ${localName}？`, "检出远程分支");
    if (ok) await runOp(() => api.createBranch(root, localName, b.name, true), `已检出 ${localName}`);
  }

  async function doCherryPick(c: CommitItem) {
    if (!root) return;
    const ok = await confirmAsk(`把提交 ${c.short}（${c.subject}）cherry-pick 到当前分支？`, "Cherry-Pick");
    if (ok) await runOp(() => api.cherryPick(root, c.oid), "Cherry-Pick 完成");
  }

  async function doRevert(c: CommitItem) {
    if (!root) return;
    const ok = await confirmAsk(`Revert 提交 ${c.short}（${c.subject}）？将生成一个反向提交。`, "Revert 提交");
    if (ok) await runOp(() => api.revertCommit(root, c.oid), "Revert 完成");
  }

  async function doReset(c: CommitItem) {
    if (!root) return;
    const ok = await confirmAsk(
      `将当前分支重置到 ${c.short}（${c.subject}）？\n使用 --mixed：工作区更改会保留，已暂存内容会被取消。`,
      "重置当前分支"
    );
    if (ok) await runOp(() => api.resetTo(root, c.oid, "mixed"), "已重置当前分支");
  }

  async function doContinueOp() {
    if (!root) return;
    await runOp(() => api.continueOperation(root), "操作已继续");
  }

  async function doAbortOp() {
    if (!root) return;
    const ok = await confirmAsk("中止当前进行中的 Git 操作？", "中止操作");
    if (ok) await runOp(() => api.abortOperation(root), "已中止操作");
  }

  async function doStashPop(s: StashItem) {
    if (!root) return;
    await runOp(() => api.stashPop(root, s.index), "已应用并弹出贮藏");
  }

  async function doStashDrop(s: StashItem) {
    if (!root) return;
    const ok = await confirmAsk(`删除贮藏 ${s.index}？此操作不可恢复。`, "删除贮藏");
    if (ok) await runOp(() => api.stashDrop(root, s.index), "已删除贮藏");
  }

  function openCommitMenu(e: React.MouseEvent, c: CommitItem) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedOid(c.oid);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "从此提交新建分支…", action: () => promptNewBranch(c.oid) },
        { label: "在此提交打标签…", action: () => promptNewTag(c.oid) },
        { separator: true },
        { label: "Cherry-Pick 到当前分支", action: () => void doCherryPick(c) },
        { label: "Revert 此提交", action: () => void doRevert(c) },
        { label: "重置当前分支到此提交 (mixed)", danger: true, action: () => void doReset(c) },
        { separator: true },
        {
          label: "复制完整哈希",
          action: () => {
            navigator.clipboard
              .writeText(c.oid)
              .then(() => showToast("已复制完整哈希", "ok"))
              .catch(() => showToast("复制失败", "error"));
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------------ effects

  // main data refresh
  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    (async () => {
      try {
        const [st, br, sts, lg] = await Promise.all([
          api.getStatus(root),
          api.getBranches(root),
          api.stashList(root),
          api.getLog(root, logLimit),
        ]);
        if (cancelled) return;
        setStatus(st);
        setBranches(br);
        setStashes(sts);
        setLogData(lg);
        setRepo((prev) =>
          prev && prev.root === root
            ? { ...prev, branch: st.branch, head: st.head, detached: st.detached, operation: st.operation }
            : prev
        );
        setUnchecked((prev) => {
          const valid = new Set(st.entries.map((e) => e.path));
          let changed = false;
          const next = new Set<string>();
          prev.forEach((p) => {
            if (valid.has(p)) next.add(p);
            else changed = true;
          });
          return changed ? next : prev;
        });
        setSelectedOid((prev) => (prev && lg.commits.some((c) => c.oid === prev) ? prev : lg.commits[0]?.oid ?? null));
        setSelectedChange((prev) => (prev && st.entries.some((e) => e.path === prev) ? prev : null));
        setSelectedStash((prev) => (prev && sts.some((s) => s.index === prev) ? prev : null));
        setLogLoading(false);
      } catch (e) {
        if (!cancelled) {
          setLogLoading(false);
          showToast(typeof e === "string" ? e : String(e), "error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, tick]);

  // commit detail
  useEffect(() => {
    if (!root || !selectedOid) {
      setCommitDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getCommitDetail(root, selectedOid)
      .then((d) => {
        if (cancelled) return;
        setCommitDetail(d);
        setSelectedCommitFile((prev) =>
          prev && d.files.some((f) => f.path === prev) ? prev : d.files[0]?.path ?? null
        );
      })
      .catch((e) => {
        if (!cancelled) showToast(typeof e === "string" ? e : String(e), "error");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, selectedOid, tick]);

  // commit diff
  useEffect(() => {
    if (!root || !selectedOid || !selectedCommitFile) {
      setCommitDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .getCommitDiff(root, selectedOid, selectedCommitFile)
      .then((df) => {
        if (!cancelled) setCommitDiff(df);
      })
      .catch((e) => {
        if (!cancelled) {
          setCommitDiff(null);
          showToast(typeof e === "string" ? e : String(e), "error");
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, selectedOid, selectedCommitFile, tick]);

  // worktree diff (commit view)
  useEffect(() => {
    if (!root || view !== "commit" || !selectedChange) {
      setWorkDiff(null);
      return;
    }
    const entry = status?.entries.find((e) => e.path === selectedChange);
    if (!entry) {
      setWorkDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .getWorktreeDiff(root, entry.path, entry.kind === "untracked", entry.conflict)
      .then((df) => {
        if (!cancelled) setWorkDiff(df);
      })
      .catch((e) => {
        if (!cancelled) {
          setWorkDiff(null);
          showToast(typeof e === "string" ? e : String(e), "error");
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, view, selectedChange, tick, status]);

  // stash diff
  useEffect(() => {
    if (!root || view !== "stashes" || !selectedStash) {
      setStashDiffData(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .stashDiff(root, selectedStash)
      .then((df) => {
        if (!cancelled) setStashDiffData(df);
      })
      .catch((e) => {
        if (!cancelled) {
          setStashDiffData(null);
          showToast(typeof e === "string" ? e : String(e), "error");
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, view, selectedStash, tick]);

  // console events
  useEffect(() => {
    let dispose: (() => void) | undefined;
    listen("console-updated", () => {
      api
        .getConsole()
        .then(setConsoleEntries)
        .catch(() => {});
    })
      .then((fn) => {
        dispose = fn;
      })
      .catch(() => {});
    return () => {
      dispose?.();
    };
  }, []);

  useEffect(() => {
    if (consoleOpen) {
      api
        .getConsole()
        .then(setConsoleEntries)
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consoleOpen, tick]);

  // initial repo from CLI args
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    api
      .initialRepo()
      .then((p) => {
        if (p) void openRepoPath(p);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keyboard shortcuts (registered every render so closures are fresh)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (meta && !e.shiftKey && key === "k") {
        if (root) {
          e.preventDefault();
          setView("commit");
        }
      } else if (meta && e.key === "9") {
        if (root) {
          e.preventDefault();
          setView("log");
        }
      } else if (meta && e.shiftKey && key === "k") {
        if (root) {
          e.preventDefault();
          void doPush();
        }
      } else if (meta && !e.shiftKey && key === "t") {
        if (root) {
          e.preventDefault();
          void doPull();
        }
      } else if (meta && !e.shiftKey && key === "r") {
        if (root) {
          e.preventDefault();
          refresh();
        }
      } else if (e.key === "Escape") {
        setMenu(null);
        setRepoMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ------------------------------------------------------------------ render

  const filteredCommits = useMemo(() => {
    const commits = logData?.commits ?? [];
    const graph = logData?.graph ?? [];
    const q = filter.trim().toLowerCase();
    const pairs = commits.map((c, i) => ({ c, row: graph[i] }));
    if (!q) return pairs;
    return pairs.filter(
      ({ c }) =>
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.oid.startsWith(q) ||
        c.short.includes(q) ||
        c.refs.some((r) => r.name.toLowerCase().includes(q))
    );
  }, [logData, filter]);

  function renderOpBanner() {
    if (!repo?.operation || !root) return null;
    const conflicts = status?.entries.filter((e) => e.conflict).length ?? 0;
    return (
      <div className="op-banner">
        <Icon name="warning" size={15} />
        <span>
          正在进行 <b>{operationLabel(repo.operation)}</b>
          {conflicts > 0 ? `，还有 ${conflicts} 个冲突待解决` : "，可以继续完成操作"}
        </span>
        <div className="spacer" />
        <button className="small-btn" disabled={busy} onClick={() => void doAbortOp()}>
          中止
        </button>
        <button className="small-btn primary" disabled={busy || conflicts > 0} onClick={() => void doContinueOp()}>
          继续
        </button>
      </div>
    );
  }

  function refChip(r: { name: string; kind: string; head: boolean }, i: number) {
    const label = r.kind === "remote" ? r.name : r.name;
    return (
      <span key={i} className={`ref-chip ${r.kind} ${r.head ? "head" : ""}`} title={r.name}>
        {r.head && <span className="ref-head-dot" />}
        {label}
      </span>
    );
  }

  function renderLogView() {
    if (!root) return null;
    const commits = logData?.commits ?? [];
    const maxLane = logData?.maxLane ?? 0;
    const graphW = graphCellWidth(maxLane);
    const selectedCommit = filteredCommits.find(({ c }) => c.oid === selectedOid)?.c ?? null;

    return (
      <div className="split log-split">
        <div className="side-panel log-panel">
          <div className="panel-head">
            <span className="panel-title">提交日志</span>
            <span className="count">{commits.length}{logData?.hasMore ? "+" : ""}</span>
            <div className="spacer" />
            <input
              className="filter-input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="筛选：信息 / 作者 / 哈希"
              spellCheck={false}
            />
          </div>
          <div className="panel-scroll">
            {!logData && <div className="panel-hint">正在加载提交日志…</div>}
            {logData && filteredCommits.length === 0 && (
              <div className="panel-hint">{commits.length === 0 ? "这个仓库还没有任何提交" : "没有匹配的提交"}</div>
            )}
            {filteredCommits.map(({ c, row }) => (
              <div
                key={c.oid}
                className={`commit-row ${selectedOid === c.oid ? "selected" : ""}`}
                style={{ height: GRAPH_ROW_H }}
                onClick={() => setSelectedOid(c.oid)}
                onContextMenu={(e) => openCommitMenu(e, c)}
                title={`${c.subject}\n${c.short} · ${c.author} · ${fullTime(c.time)}`}
              >
                <div className="graph-cell" style={{ width: graphW }}>
                  <GraphCell row={row} maxLane={maxLane} selected={selectedOid === c.oid} />
                </div>
                <div className="commit-main">
                  <div className="commit-line1">
                    {c.refs.filter((r) => r.kind !== "other").slice(0, 4).map(refChip)}
                    <span className="commit-subject">{c.subject}</span>
                  </div>
                  <div className="commit-line2">
                    <span className="commit-author">{c.author}</span>
                    <span className="dot-sep">·</span>
                    <span>{timeAgo(c.time)}</span>
                    <span className="commit-short">{c.short}</span>
                  </div>
                </div>
              </div>
            ))}
            {logData?.hasMore && (
              <div className="load-more-wrap">
                <button className="load-more" disabled={logLoading} onClick={() => void loadMore()}>
                  {logLoading ? "加载中…" : "加载更多提交"}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="main-panel">
          {!selectedCommit && !commitDetail ? (
            <div className="detail-empty">选择左侧的一条提交查看详情</div>
          ) : (
            <div className="commit-detail">
              <div className="commit-detail-head">
                <div className="commit-detail-title">
                  {commitDetail?.refs.filter((r) => r.kind !== "other").map(refChip)}
                  <h2>{commitDetail?.subject ?? selectedCommit?.subject}</h2>
                  {commitDetail?.body && commitDetail.body.trim().length > 0 && (
                    <pre className="commit-body">{commitDetail.body.trim()}</pre>
                  )}
                </div>
                <div className="commit-meta">
                  <span className="meta-item">
                    <b>{commitDetail?.author}</b> {commitDetail?.email && `<${commitDetail.email}>`}
                  </span>
                  <span className="meta-item">{commitDetail ? fullTime(commitDetail.time) : ""}</span>
                  <span className="meta-item">
                    提交 <code className="oid-short">{commitDetail?.short}</code>
                    {commitDetail?.parents?.[0] && (
                      <>
                        {" "}
                        · 父提交 <code className="oid-short">{commitDetail.parents[0].slice(0, 7)}</code>
                      </>
                    )}
                  </span>
                </div>
              </div>
              <div className="commit-detail-body">
                <div className="commit-files">
                  <div className="section-label">
                    变更的文件 <span className="count">{commitDetail?.files.length ?? 0}</span>
                  </div>
                  <div className="commit-file-list">
                    {(commitDetail?.files ?? []).map((f: CommitFile) => {
                      const { dir, name } = splitPath(f.path);
                      const st = (f.status || "M").toUpperCase().slice(0, 1);
                      return (
                        <div
                          key={f.path}
                          className={`commit-file-row ${selectedCommitFile === f.path ? "selected" : ""}`}
                          onClick={() => setSelectedCommitFile(f.path)}
                          title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                        >
                          <span className={`status-badge st-${statusClassFromCode(st)}`}>{st}</span>
                          <span className="change-path">
                            <span className="dir">{dir}</span>
                            <span className="name">{name}</span>
                          </span>
                        </div>
                      );
                    })}
                    {commitDetail && commitDetail.files.length === 0 && (
                      <div className="panel-hint small">此提交没有文件变更</div>
                    )}
                  </div>
                </div>
                <div className="diff-pane">
                  <div className="diff-pane-head">{selectedCommitFile ?? "差异"}</div>
                  <DiffView diff={commitDiff} loading={diffLoading} emptyText="选择左侧文件查看差异" />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  function renderCommitView() {
    if (!root) return null;
    const entries = status?.entries ?? [];
    const conflicts = entries.filter((e) => e.conflict);
    const selectable = entries.filter((e) => e.kind !== "conflict");
    const checkedCount = selectable.filter((e) => !unchecked.has(e.path)).length;
    const allChecked = selectable.length > 0 && checkedCount === selectable.length;
    const branchLabel = status?.detached ? "分离 HEAD" : status?.branch ?? "";

    return (
      <div className="commit-view">
        {renderOpBanner()}
        <div className="split">
          <div className="side-panel commit-panel">
            <div className="panel-head">
              <span className="panel-title">提交到 {branchLabel}</span>
              <div className="spacer" />
              <span className="count">
                已选 {checkedCount}/{selectable.length}
              </span>
            </div>
            <div className="change-list-head">
              <label className="check-label">
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={allChecked}
                  disabled={selectable.length === 0}
                  onChange={() => toggleAll(selectable)}
                />
                <span>默认变更列表</span>
              </label>
              {conflicts.length > 0 && <span className="conflict-count">{conflicts.length} 个冲突</span>}
            </div>
            <div className="panel-scroll change-list">
              {entries.length === 0 && status && (
                <div className="panel-hint">工作区干净，没有待提交的更改 🎉</div>
              )}
              {!status && <div className="panel-hint">正在读取工作区状态…</div>}
              {entries.map((e) => {
                const { dir, name } = splitPath(e.path);
                const letter = statusLetter(e);
                const cls = e.conflict ? "conflict" : e.kind === "untracked" ? "untracked" : statusClassFromCode(letter);
                return (
                  <div
                    key={e.path}
                    className={`change-row ${selectedChange === e.path ? "selected" : ""} ${e.conflict ? "is-conflict" : ""}`}
                    onClick={() => setSelectedChange(e.path)}
                    onDoubleClick={() => e.conflict && openConflict(e.path)}
                    title={e.origPath ? `${e.origPath} → ${e.path}` : e.path}
                  >
                    {e.conflict ? (
                      <span className="conflict-dot" title="存在冲突">
                        <Icon name="warning" size={13} />
                      </span>
                    ) : (
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={!unchecked.has(e.path)}
                        onClick={(ev) => ev.stopPropagation()}
                        onChange={() => toggleChecked(e.path)}
                      />
                    )}
                    <span className={`status-badge st-${cls}`}>{letter}</span>
                    <span className="change-path">
                      <span className="dir">{dir}</span>
                      <span className="name">{name}</span>
                      {e.origPath && <span className="orig"> ← {e.origPath}</span>}
                    </span>
                    {e.conflict && (
                      <button
                        className="small-btn warn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          openConflict(e.path);
                        }}
                      >
                        解决冲突…
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="commit-form">
              <div className="section-label">提交信息</div>
              <textarea
                className="commit-message"
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void doCommit(false);
                  }
                }}
                placeholder="描述这次更改…（⌘Enter 提交）"
                spellCheck={false}
                rows={4}
              />
              <div className="commit-options">
                <label className="check-label">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={amend}
                    onChange={(e) => toggleAmend(e.target.checked)}
                  />
                  <span>修订上次提交（Amend）</span>
                </label>
                <div className="spacer" />
                <span className="muted small">{repo?.head ? `HEAD ${repo.head.slice(0, 7)}` : "尚无提交"}</span>
              </div>
              <div className="commit-buttons">
                <button
                  className="primary wide"
                  disabled={committing || busy}
                  onClick={() => void doCommit(false)}
                >
                  {committing ? "提交中…" : amend ? "修订提交" : "提交"}
                </button>
                <button className="wide" disabled={committing || busy} onClick={() => void doCommit(true)} title="提交后立即 Push">
                  提交并推送
                </button>
              </div>
            </div>
          </div>

          <div className="main-panel">
            <div className="diff-pane-head">
              {selectedChange ? selectedChange : "选择左侧文件查看差异"}
            </div>
            <DiffView diff={workDiff} loading={diffLoading && !!selectedChange} emptyText="选择左侧文件查看差异" />
          </div>
        </div>
      </div>
    );
  }

  function renderBranchesView() {
    if (!root || !repo) return null;
    const list = branches;
    return (
      <div className="split">
        <div className="side-panel branches-panel">
          <div className="panel-head">
            <span className="panel-title">分支与标签</span>
            <div className="spacer" />
            <button className="small-btn primary" onClick={() => promptNewBranch(null)}>
              + 新建分支
            </button>
          </div>
          <div className="panel-scroll">
            {!list && <div className="panel-hint">正在读取分支…</div>}
            {list && (
              <>
                <div className="section-label">
                  本地分支 <span className="count">{list.locals.length}</span>
                </div>
                {list.locals.map((b) => (
                  <div key={b.fullRef} className={`branch-row ${b.current ? "current" : "has-actions"}`} title={b.name}>
                    <span className="branch-mark">{b.current ? <Icon name="dot" size={9} /> : null}</span>
                    <span className="branch-name">{b.name}</span>
                    {b.current && <span className="branch-upstream">{b.upstream ?? ""}</span>}
                    <span className="row-actions">
                      {!b.current && (
                        <>
                          <button className="tiny-btn" onClick={() => void doCheckout(b.name)}>
                            检出
                          </button>
                          <button className="tiny-btn" onClick={() => void doMerge(b.name)}>
                            合并
                          </button>
                          <button className="tiny-btn" onClick={() => void doRebase(b.name)}>
                            变基
                          </button>
                          <button className="tiny-btn danger" onClick={() => void doDeleteBranch(b.name)}>
                            删除
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                ))}

                <div className="section-label">
                  远程分支 <span className="count">{list.remotes.length}</span>
                </div>
                {list.remotes.length === 0 && <div className="panel-hint small">没有远程分支</div>}
                {list.remotes.map((b) => (
                  <div key={b.fullRef} className="branch-row remote" title={b.name}>
                    <span className="branch-mark" />
                    <span className="branch-name">{b.name}</span>
                    <span className="row-actions">
                      <button className="tiny-btn" onClick={() => void doCheckoutRemote(b)}>
                        检出
                      </button>
                    </span>
                  </div>
                ))}

                <div className="section-label">
                  标签 <span className="count">{list.tags.length}</span>
                </div>
                {list.tags.length === 0 && <div className="panel-hint small">还没有标签</div>}
                {list.tags.map((b) => (
                  <div key={b.fullRef} className="branch-row tag" title={b.fullRef}>
                    <span className="branch-mark tag-mark">#</span>
                    <span className="branch-name">{b.name}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="main-panel">
          {renderOpBanner()}
          <div className="detail-pad">
            <h2 className="detail-title">
              <Icon name="branch" size={18} />
              {repo.detached ? `分离 HEAD @ ${repo.head?.slice(0, 7) ?? "?"}` : repo.branch ?? "（尚无分支）"}
            </h2>
            <div className="kv-grid">
              <span className="kv-k">HEAD 提交</span>
              <span className="kv-v">{repo.head ? <code>{repo.head}</code> : "尚无提交"}</span>
              <span className="kv-k">上游分支</span>
              <span className="kv-v">{status?.upstream ?? "（未设置）"}</span>
              <span className="kv-k">领先 / 落后</span>
              <span className="kv-v">
                <span className="ahead">↑ {status?.ahead ?? 0}</span>{" "}
                <span className="behind">↓ {status?.behind ?? 0}</span>
              </span>
            </div>
            <div className="tips-card">
              <div className="tips-title">操作提示</div>
              <ul>
                <li>本地分支右侧可以直接「检出 / 合并 / 变基 / 删除」。</li>
                <li>远程分支点「检出」会在本地创建同名跟踪分支。</li>
                <li>在「日志」视图里右键任意提交，可以新建分支、打标签、Cherry-Pick、Revert 或 Reset。</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderStashesView() {
    if (!root) return null;
    return (
      <div className="split">
        <div className="side-panel">
          <div className="panel-head">
            <span className="panel-title">贮藏（Stash）</span>
            <span className="count">{stashes.length}</span>
            <div className="spacer" />
            <button className="small-btn primary" onClick={() => promptStash()}>
              + 贮藏当前更改
            </button>
          </div>
          <div className="panel-scroll">
            {stashes.length === 0 && <div className="panel-hint">还没有贮藏。点击右上角把当前工作区改动暂存起来。</div>}
            {stashes.map((s) => (
              <div
                key={s.index}
                className={`stash-row ${selectedStash === s.index ? "selected" : ""}`}
                onClick={() => setSelectedStash(s.index)}
              >
                <div className="stash-main">
                  <div className="stash-msg">{s.message}</div>
                  <div className="stash-meta">
                    {s.index} · {timeAgo(s.time)}
                  </div>
                </div>
                <span className="row-actions">
                  <button
                    className="tiny-btn"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void doStashPop(s);
                    }}
                  >
                    应用
                  </button>
                  <button
                    className="tiny-btn danger"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void doStashDrop(s);
                    }}
                  >
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="main-panel">
          <div className="diff-pane-head">{selectedStash ? `stash ${selectedStash} 的差异` : "选择一条贮藏查看差异"}</div>
          <DiffView diff={stashDiffData} loading={diffLoading && !!selectedStash} emptyText="选择左侧的贮藏查看内容" />
        </div>
      </div>
    );
  }

  function renderConsole() {
    if (!consoleOpen) return null;
    return (
      <div className="console-drawer">
        <div className="console-head">
          <span className="panel-title">
            <Icon name="terminal" size={14} /> Git 控制台
          </span>
          <span className="count">{consoleEntries.length} 条</span>
          <div className="spacer" />
          <button
            className="small-btn"
            onClick={() => {
              api
                .clearConsole()
                .then(() => setConsoleEntries([]))
                .catch(() => {});
            }}
          >
            清空
          </button>
          <button className="small-btn" onClick={() => setConsoleOpen(false)}>
            收起
          </button>
        </div>
        <div className="console-body">
          {consoleEntries.length === 0 && <div className="panel-hint small">还没有执行过 git 命令</div>}
          {[...consoleEntries].reverse().map((c, i) => (
            <div key={i} className="console-entry">
              <div className="console-cmd">
                <span className={`console-status ${c.ok ? "ok" : "err"}`}>{c.ok ? "✓" : "✗"}</span>
                <span className="console-time">
                  {new Date(c.time * 1000).toLocaleTimeString("zh-CN", { hour12: false })}
                </span>
                <code>$ {c.command}</code>
              </div>
              {c.output.trim() && <pre className="console-output">{c.output.trim()}</pre>}
            </div>
          ))}
        </div>
      </div>
    );
  }

  function renderWelcome() {
    return (
      <div className="welcome">
        <img src={appIcon} alt="" className="welcome-icon" />
        <h1>GitNest</h1>
        <p className="welcome-tagline">IDEA Git 的手感，终于不用开 IDE 了。</p>
        <button className="primary big" onClick={() => void pickFolder()}>
          <Icon name="folder" size={16} /> 打开 Git 仓库…
        </button>
        <div className="welcome-features">
          <div className="wf-card">
            <div className="wf-title">提交图</div>
            <div className="wf-desc">泳道式分支图，右键提交即可新建分支、cherry-pick、revert、reset。</div>
          </div>
          <div className="wf-card">
            <div className="wf-title">Changelist 勾选提交</div>
            <div className="wf-desc">像 IDEA 的提交工具窗一样直接勾选文件提交，不用先手动 add 到暂存区。</div>
          </div>
          <div className="wf-card">
            <div className="wf-title">三栏冲突解决</div>
            <div className="wf-desc">左右对比 + 中间结果，逐块选择「左 / 右 / 都保留」，也支持手动编辑。</div>
          </div>
        </div>
        {recent.length > 0 && (
          <div className="recent-box">
            <div className="recent-title">最近打开</div>
            {recent.map((r) => (
              <div key={r} className="recent-row">
                <button className="recent-open" onClick={() => void openRepoPath(r)} title={r}>
                  <Icon name="folder" size={14} />
                  <span className="recent-path">{r}</span>
                </button>
                <button className="icon-btn" title="从列表移除" onClick={() => removeRecent(r)}>
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="welcome-hint muted small">提示：也可以在终端用 `gitnest /path/to/repo` 直接打开仓库</div>
      </div>
    );
  }

  const railItems: { view: View; icon: IconName; label: string; hint: string; badge?: number }[] = [
    { view: "commit", icon: "commit", label: "提交", hint: "提交 (⌘K)", badge: status?.entries.length || undefined },
    { view: "log", icon: "log", label: "日志", hint: "日志 (⌘9)" },
    { view: "branches", icon: "branch", label: "分支", hint: "分支" },
    { view: "stashes", icon: "stash", label: "贮藏", hint: "贮藏", badge: stashes.length || undefined },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src={appIcon} alt="" className="brand-icon" />
          <span className="brand-name">GitNest</span>
        </div>

        {repo ? (
          <>
            <div className="repo-switch-wrap">
              <button className="repo-switch" title={repo.root} onClick={() => setRepoMenuOpen((o) => !o)}>
                <span className="repo-name">{repo.name}</span>
                <Icon name="chevron-down" size={14} />
              </button>
              {repoMenuOpen && (
                <>
                  <div className="click-catcher" onClick={() => setRepoMenuOpen(false)} />
                  <div className="repo-menu">
                    <button className="menu-item" onClick={() => void pickFolder()}>
                      <Icon name="folder" size={14} /> 打开其他仓库…
                    </button>
                    <div className="menu-sep" />
                    <div className="menu-label">最近仓库</div>
                    {recent.map((r) => (
                      <button
                        key={r}
                        className="menu-item path"
                        title={r}
                        onClick={() => void openRepoPath(r)}
                      >
                        {r}
                      </button>
                    ))}
                    {recent.length === 0 && <div className="menu-empty">暂无</div>}
                  </div>
                </>
              )}
            </div>

            {repo.detached ? (
              <span className="branch-pill">
                <Icon name="branch" size={13} />
                detached @ {repo.head?.slice(0, 7) ?? "?"}
              </span>
            ) : repo.branch ? (
              <button className="branch-pill" title="查看分支" onClick={() => setView("branches")}>
                <Icon name="branch" size={13} />
                <span>{repo.branch}</span>
                {!!status && status.ahead > 0 && <span className="ahead">↑{status.ahead}</span>}
                {!!status && status.behind > 0 && <span className="behind">↓{status.behind}</span>}
              </button>
            ) : null}

            {repo.operation && (
              <button className="op-chip" title="查看进行中的操作" onClick={() => setView("branches")}>
                <Icon name="warning" size={13} />
                <span>正在进行 {operationLabel(repo.operation)}</span>
              </button>
            )}

            <div className="spacer" />

            <div className="top-actions">
              <button className="tool-btn" title="Fetch (git fetch --all --prune)" disabled={busy} onClick={() => void doFetch()}>
                <Icon name="fetch" size={15} />
                <span>Fetch</span>
              </button>
              <button className="tool-btn" title="Pull (⌘T)" disabled={busy} onClick={() => void doPull()}>
                <Icon name="pull" size={15} />
                <span>Pull</span>
              </button>
              <button className="tool-btn" title="Push (⌘⇧K)" disabled={busy} onClick={() => void doPush()}>
                <Icon name="push" size={15} />
                <span>Push</span>
              </button>
              <button className="tool-btn icon-only" title="刷新 (⌘R)" disabled={busy} onClick={refresh}>
                <Icon name="refresh" size={15} />
              </button>
              <button
                className={`tool-btn ${consoleOpen ? "active" : ""}`}
                title="Git 控制台"
                onClick={() => setConsoleOpen((o) => !o)}
              >
                <Icon name="terminal" size={15} />
                <span>控制台</span>
              </button>
            </div>
          </>
        ) : (
          <div className="spacer" />
        )}
      </header>

      {!repo ? (
        renderWelcome()
      ) : (
        <div className="body">
          <div className="workspace">
            <nav className="rail">
              {railItems.map((it) => (
                <button
                  key={it.view}
                  className={`rail-btn ${view === it.view ? "active" : ""}`}
                  title={it.hint}
                  onClick={() => setView(it.view)}
                >
                  <span className="rail-icon-wrap">
                    <Icon name={it.icon} size={20} />
                    {it.badge ? <span className="rail-badge">{it.badge > 99 ? "99+" : it.badge}</span> : null}
                  </span>
                  <span className="rail-label">{it.label}</span>
                </button>
              ))}
              <div className="spacer" />
              <button
                className={`rail-btn ${consoleOpen ? "active" : ""}`}
                title="Git 控制台"
                onClick={() => setConsoleOpen((o) => !o)}
              >
                <Icon name="terminal" size={20} />
                <span className="rail-label">控制台</span>
              </button>
            </nav>

            <main className="content">
              {view === "log" && renderLogView()}
              {view === "commit" && renderCommitView()}
              {view === "branches" && renderBranchesView()}
              {view === "stashes" && renderStashesView()}
            </main>
          </div>
          {renderConsole()}
        </div>
      )}

      {menu && (
        <>
          <div
            className="click-catcher"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div
            className="context-menu"
            style={{
              left: Math.min(menu.x, window.innerWidth - 250),
              top: Math.min(menu.y, Math.max(8, window.innerHeight - menu.items.length * 32 - 20)),
            }}
          >
            {menu.items.map((it, i) =>
              it.separator ? (
                <div key={i} className="menu-sep" />
              ) : (
                <button
                  key={i}
                  className={`context-item ${it.danger ? "danger" : ""}`}
                  onClick={() => {
                    const fn = it.action;
                    setMenu(null);
                    fn?.();
                  }}
                >
                  {it.label}
                </button>
              )
            )}
          </div>
        </>
      )}

      {prompt && (
        <PromptModal
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          placeholder={prompt.placeholder}
          confirmLabel={prompt.confirmLabel}
          allowEmpty={prompt.allowEmpty}
          onSubmit={prompt.onSubmit}
          onCancel={() => setPrompt(null)}
        />
      )}

      {conflictFile && root && (
        <ConflictModal
          repoRoot={root}
          file={conflictFile}
          onClose={() => setConflictFile(null)}
          onResolved={() => {
            setConflictFile(null);
            refresh();
          }}
          showToast={showToast}
        />
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)} title="点击关闭">
          <span className="toast-text">{toast.text}</span>
        </div>
      )}
    </div>
  );
}

function statusClassFromCode(code: string): string {
  switch (code.toUpperCase()) {
    case "A":
    case "R":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "U":
      return "conflict";
    default:
      return "modified";
  }
}
