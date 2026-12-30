import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  REPO_CMD_EVENT,
  type BranchInfo,
  type BranchList,
  type CommitDetail,
  type DiffResult,
  type FilePatch,
  type LogResult,
  type OpResult,
  type RepoCommandMsg,
  type RepoInfo,
  type RepoSummary,
  type StashItem,
  type StatusEntry,
  type StatusResult,
  type WorktreeInfo,
} from "../api";
import {
  buildHunkPatch,
  cleanErrorText,
  errorMessage,
  friendlyFailure,
  fullTime,
  groupByDirectory,
  isStagedEntry,
  isUnstagedEntry,
  operationLabel,
  parseDiff,
  splitPath,
  statusBadgeClass,
  statusCodeLabel,
  statusLetter,
  timeAgo,
} from "../util";
import { Icon } from "./Icon";
import { GraphCell, GRAPH_ROW_H } from "./GraphCell";
import { DiffView } from "./DiffView";
import { Splitter, useStoredSize } from "./Splitter";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { ConfirmModal, FormModal, type FieldSpec, type FormAction } from "./Modals";
import { PromptModal } from "./PromptModal";
import { ConflictModal } from "./ConflictModal";
import { useToast } from "../toast";

export type ViewKey = "commit" | "log" | "branches" | "worktrees" | "stashes";

interface RepoWorkspaceProps {
  root: string;
  active: boolean;
  sideBySide: boolean;
  onToggleSideBySide: () => void;
  onSummary: (s: RepoSummary) => void;
  onOpenInCurrentWindow: (path: string) => void;
  onOpenInNewWindow: (path: string) => void;
  onCloseSelf: () => void;
}

interface PromptState {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => void;
}

interface ConfirmState {
  title: string;
  message: string;
  files?: string[];
  confirmLabel?: string;
  danger?: boolean;
  checkboxLabel?: string;
  initialChecked?: boolean;
  onConfirm: (checked: boolean) => void;
}

interface FormState {
  title: string;
  subtitle?: string;
  fields: FieldSpec[];
  actions?: FormAction[];
  validate?: (values: Record<string, string | boolean>) => string | null;
  onSubmit: (values: Record<string, string | boolean>, action: string) => void;
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
}

export function RepoWorkspace({
  root,
  active,
  sideBySide,
  onToggleSideBySide,
  onSummary,
  onOpenInCurrentWindow,
  onOpenInNewWindow,
  onCloseSelf,
}: RepoWorkspaceProps) {
  const showToast = useToast();
  const containerRef = useRef<HTMLDivElement>(null);

  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusResult | null>(null);
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [stashes, setStashes] = useState<StashItem[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);

  const [view, setView] = useState<ViewKey>("log");

  // Log state
  const [logData, setLogData] = useState<LogResult | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logLimit, setLogLimit] = useState(200);
  const [filter, setFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState<string>(""); // "" = 全部引用, "__head__" = 当前分支
  const [fileFilter, setFileFilter] = useState<string | null>(null);
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<CommitDetail | null>(null);
  const [selectedCommitFile, setSelectedCommitFile] = useState<string | null>(null);
  const [commitDiff, setCommitDiff] = useState<DiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [detailParent, setDetailParent] = useState<string | null>(null);
  const [logLayout, setLogLayout] = useStoredSize("gitnest.sz.logLayoutMode", 0, 0, 1); // 0 左右, 1 上下
  const [detailFilesW, setDetailFilesW] = useStoredSize("gitnest.sz.detailFilesW", 310, 210, 900);
  const [detailFilesH, setDetailFilesH] = useStoredSize("gitnest.sz.detailFilesH", 220, 120, 560);

  // Commit state
  const [commitMode, setCommitMode] = useState<"changelist" | "staging">("changelist");
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [hunkSelection, setHunkSelection] = useState<Record<string, string[]>>({});
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [treeGrouped, setTreeGrouped] = useState(true);
  const [selectedChange, setSelectedChange] = useState<string | null>(null);
  const [selectedStageItem, setSelectedStageItem] = useState<{ path: string; kind: "staged" | "unstaged" } | null>(null);
  const [selectedChanges, setSelectedChanges] = useState<Set<string>>(new Set());
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [workDiff, setWorkDiff] = useState<DiffResult | null>(null);
  const [commitMessage, setCommitMessage] = useState(() => {
    try {
      return localStorage.getItem(`gitnest.draft.${root}`) ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    try {
      const k = `gitnest.draft.${root}`;
      if (commitMessage) localStorage.setItem(k, commitMessage);
      else localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }, [commitMessage, root]);
  const [amend, setAmend] = useState(false);
  const [committing, setCommitting] = useState(false);

  // Branches state
  const [branchSearch, setBranchSearch] = useState("");
  const [selectedBranchKey, setSelectedBranchKey] = useState<string | null>(null);

  // Worktrees state
  const [selectedWorktree, setSelectedWorktree] = useState<string | null>(null);

  // Stashes state
  const [selectedStash, setSelectedStash] = useState<string | null>(null);
  const [stashDiff, setStashDiff] = useState<DiffResult | null>(null);

  // Overlays
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [conflictFile, setConflictFile] = useState<string | null>(null);

  // Splitter sizes (persisted per layout slot)
  const [logLeftW, setLogLeftW] = useStoredSize("gitnest.sz.logLeft", 390, 250, 1400);
  const [commitLeftW, setCommitLeftW] = useStoredSize("gitnest.sz.commitLeft", 430, 320, 1200);
  const [commitFormH, setCommitFormH] = useStoredSize("gitnest.sz.commitFormH", 178, 104, 520);
  const [branchesLeftW, setBranchesLeftW] = useStoredSize("gitnest.sz.branchesLeft", 290, 210, 800);
  const [worktreesLeftW, setWorktreesLeftW] = useStoredSize("gitnest.sz.worktreesLeft", 330, 220, 900);
  const [stashesLeftW, setStashesLeftW] = useStoredSize("gitnest.sz.stashesLeft", 320, 220, 900);

  const statusRef = useRef<StatusResult | null>(null);
  statusRef.current = status;
  const lastLoadRef = useRef<number>(0);

  const openMenu = useCallback((e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  // -------------------------------------------------------------------------
  // Operations wrapper
  // -------------------------------------------------------------------------

  const runOp = useCallback(
    async (label: string, fn: () => Promise<OpResult>, okText?: string, refresh = true): Promise<OpResult | null> => {
      if (busy) {
        showToast("正在执行其他操作，请稍候", "info");
        return null;
      }
      setBusy(true);
      setBusyLabel(label);
      try {
        const res = await fn();
        if (res.success) {
          showToast(okText ?? `${label}完成`, "ok");
        } else {
          showToast(friendlyFailure(label, res.output, res.friendly), "error");
        }
        if (refresh) setTick((t) => t + 1);
        return res;
      } catch (e) {
        showToast(cleanErrorText(e, `${label}失败`), "error");
        return null;
      } finally {
        setBusy(false);
        setBusyLabel(null);
      }
    },
    [busy, showToast]
  );

  const refreshAll = useCallback(() => setTick((t) => t + 1), []);

  // Load repo meta, status, branches, stashes, worktrees
  useEffect(() => {
    let cancelled = false;
    (async () => {
      lastLoadRef.current = Date.now();
      try {
        const info = await api.openRepo(root);
        if (cancelled) return;
        setRepo(info);
        setRepoError(null);
      } catch (e) {
        if (!cancelled) setRepoError(errorMessage(e));
        return;
      }
      const [st, br, sh, wt] = await Promise.allSettled([
        api.getStatus(root),
        api.getBranches(root),
        api.stashList(root),
        api.listWorktrees(root),
      ]);
      if (cancelled) return;
      if (st.status === "fulfilled") {
        const s = st.value;
        setStatus(s);
        setUnchecked((prev) => {
          const alive = new Set(s.entries.map((x) => x.path));
          const next = new Set<string>();
          prev.forEach((p) => {
            if (alive.has(p)) next.add(p);
          });
          return next;
        });
        setSelectedChange((prev) => {
          if (prev && s.entries.some((x) => x.path === prev)) return prev;
          return s.entries[0]?.path ?? null;
        });
      }
      if (br.status === "fulfilled") {
        setBranches(br.value);
        setSelectedBranchKey((prev) => {
          const all = [...br.value.locals, ...br.value.remotes, ...br.value.tags];
          if (prev && all.some((b) => b.fullRef === prev)) return prev;
          const cur = br.value.locals.find((b) => b.current) ?? br.value.locals[0] ?? all[0];
          return cur ? cur.fullRef : null;
        });
      }
      if (sh.status === "fulfilled") {
        setStashes(sh.value);
        setSelectedStash((prev) => {
          if (prev && sh.value.some((x) => x.index === prev)) return prev;
          return sh.value[0]?.index ?? null;
        });
      }
      if (wt.status === "fulfilled") {
        setWorktrees(wt.value);
        setSelectedWorktree((prev) => {
          if (prev && wt.value.some((x) => x.path === prev)) return prev;
          return (wt.value.find((x) => x.path === root) ?? wt.value[0])?.path ?? null;
        });
      }
      setRepoError(null);
    })();
  }, [root, tick]);

  // Report tab summary to shell
  useEffect(() => {
    if (!status && !repo) return;
    onSummary({
      root,
      branch: status?.branch ?? repo?.branch ?? null,
      detached: status?.detached ?? repo?.detached ?? false,
      changes: status?.entries.length ?? 0,
      ahead: status?.ahead ?? 0,
      behind: status?.behind ?? 0,
      operation: status?.operation ?? repo?.operation ?? null,
      view,
      stashCount: stashes.length,
      worktreeCount: worktrees.length,
    });
  }, [status, repo, root, view, stashes.length, worktrees.length, onSummary]);

  // Log loading
  useEffect(() => {
    if (view !== "log" || !repo) return;
    let cancelled = false;
    setLogLoading(true);
    const refArg = branchFilter === "__head__" ? "HEAD" : branchFilter || null;
    api
      .getLog(root, logLimit, refArg, fileFilter)
      .then((data) => {
        if (cancelled) return;
        setLogData(data);
        setSelectedOid((prev) =>
          prev && data.commits.some((c) => c.oid === prev) ? prev : data.commits[0]?.oid ?? null
        );
      })
      .catch((e) => {
        if (!cancelled) showToast(`读取提交日志失败：${errorMessage(e)}`, "error");
      })
      .finally(() => {
        if (!cancelled) setLogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [root, repo, view, logLimit, branchFilter, fileFilter, tick, showToast]);

  // Commit detail
  useEffect(() => {
    if (!selectedOid || (view !== "log" && view !== "commit")) return;
    let cancelled = false;
    setDetailParent(null);
    api
      .getCommitDetail(root, selectedOid, null)
      .then((d) => {
        if (cancelled) return;
        setCommitDetail(d);
        setSelectedCommitFile((prev) => (prev && d.files.some((f) => f.path === prev) ? prev : d.files[0]?.path ?? null));
      })
      .catch(() => {
        if (!cancelled) setCommitDetail(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, selectedOid, view, tick]);

  // Commit diff (log view)
  useEffect(() => {
    if (view !== "log" || !selectedOid) {
      setCommitDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .getCommitDiff(root, selectedOid, selectedCommitFile, detailParent)
      .then((d) => {
        if (!cancelled) setCommitDiff(d);
      })
      .catch(() => {
        if (!cancelled) setCommitDiff(null);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [root, view, selectedOid, selectedCommitFile, detailParent, tick]);

  // Working tree diff (commit view)
  useEffect(() => {
    if (view !== "commit" || !active) return;
    let target: { path: string; mode: "head" | "staged" | "unstaged" } | null = null;
    if (commitMode === "changelist") {
      if (selectedChange) target = { path: selectedChange, mode: "head" };
    } else if (selectedStageItem) {
      target = { path: selectedStageItem.path, mode: selectedStageItem.kind === "staged" ? "staged" : "unstaged" };
    }
    if (!target) {
      setWorkDiff(null);
      return;
    }
    const entry = statusRef.current?.entries.find((e) => e.path === target!.path);
    const untracked = entry ? entry.kind === "untracked" : false;
    const conflict = entry ? entry.conflict : false;
    if (conflict) {
      setWorkDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    api
      .getWorktreeDiff(root, target.path, untracked, false, target.mode)
      .then((d) => {
        if (!cancelled) setWorkDiff(d);
      })
      .catch(() => {
        if (!cancelled) setWorkDiff(null);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [root, view, active, commitMode, selectedChange, selectedStageItem, tick]);

  // Stash diff
  useEffect(() => {
    if (view !== "stashes" || !selectedStash || !active) return;
    let cancelled = false;
    setDiffLoading(true);
    api
      .stashDiff(root, selectedStash)
      .then((d) => {
        if (!cancelled) setStashDiff(d);
      })
      .catch(() => {
        if (!cancelled) setStashDiff(null);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [root, view, selectedStash, tick, active]);

  // Ensure default selection when switching into commit modes
  useEffect(() => {
    if (view !== "commit" || !status) return;
    const entries = status.entries;
    if (commitMode === "changelist") {
      if (!selectedChange || !entries.some((e) => e.path === selectedChange)) {
        setSelectedChange(entries[0]?.path ?? null);
      }
    } else {
      const staged = entries.filter(isStagedEntry);
      const unstaged = entries.filter(isUnstagedEntry);
      const conflicts = entries.filter((e) => e.conflict);
      const valid = (it: { path: string; kind: "staged" | "unstaged" } | null) =>
        it &&
        (it.kind === "staged" ? staged.some((e) => e.path === it.path) : unstaged.some((e) => e.path === it.path));
      if (!valid(selectedStageItem)) {
        const first = staged[0] ?? unstaged[0];
        if (first) {
          setSelectedStageItem({ path: first.path, kind: isStagedEntry(first) ? "staged" : "unstaged" });
        } else if (conflicts[0]) {
          setSelectedStageItem(null);
          setSelectedChange(conflicts[0].path);
        } else {
          setSelectedStageItem(null);
        }
      }
    }
  }, [view, commitMode, status, selectedChange, selectedStageItem]);

  // Reset hunk selection when selected working file changes
  useEffect(() => {
    setHunkSelection({});
  }, [selectedChange]);

  // Auto-refresh on window focus when this workspace is active
  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      if (Date.now() - lastLoadRef.current < 4000) return;
      setTick((t) => t + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active]);

  // -------------------------------------------------------------------------
  // Git actions (pure Chinese flows)
  // -------------------------------------------------------------------------

  const doFetch = useCallback(
    () => void runOp("获取远程更新", () => api.fetchRepo(root), "已获取远程更新"),
    [runOp, root]
  );

  const doPull = useCallback(
    (mode: "merge" | "rebase" | "ff-only" = "merge") => {
      const label = mode === "rebase" ? "拉取并变基" : mode === "ff-only" ? "拉取（仅快进）" : "拉取";
      void runOp(label, () => api.pullRepo(root, mode), `${label}完成`);
    },
    [runOp, root]
  );

  const doPush = useCallback(
    (force = false) => {
      if (force) {
        setConfirm({
          title: "强制推送（安全模式）",
          message:
            "将使用 --force-with-lease 安全强推当前分支。若远程在你获取更新后又有了新提交，推送会被拒绝以保护他人工作。仅在没有上游分支或推送被拒绝时使用。确定继续吗？",
          confirmLabel: "强制推送",
          danger: true,
          onConfirm: () => {
            void runOp("强制推送", () => api.pushRepo(root, "force"), "已强制推送");
          },
        });
        return;
      }
      const hasUpstream = Boolean(status?.upstream);
      const label = hasUpstream ? "推送当前分支" : "首次推送并设置上游分支";
      void runOp(
        label,
        () => api.pushRepo(root, hasUpstream ? "default" : "set-upstream"),
        hasUpstream ? "推送成功" : "推送成功，已自动关联上游分支"
      );
    },
    [runOp, root, status?.upstream]
  );

  const doCheckout = useCallback(
    (name: string) => {
      void runOp(`切换到分支 ${name}`, () => api.checkoutBranch(root, name), `已切换到分支 ${name}`);
    },
    [runOp, root]
  );

  const checkoutRemoteBranch = useCallback(
    (b: BranchInfo) => {
      const shortName = b.name.includes("/") ? b.name.slice(b.name.indexOf("/") + 1) : b.name;
      const localExists = branches?.locals.some((l) => l.name === shortName);
      if (localExists) {
        setConfirm({
          title: "切换到已有本地分支？",
          message: `本地已存在同名分支 ${shortName}。你可以直接切换到该本地分支，或基于 ${b.name} 强制创建一个新名称的跟踪分支。`,
          confirmLabel: `切换到 ${shortName}`,
          onConfirm: () => doCheckout(shortName),
        });
        return;
      }
      void runOp(
        `检出远程分支 ${b.name}`,
        () => api.createBranch(root, shortName, b.name, true),
        `已基于 ${b.name} 创建并切换到本地分支 ${shortName}`
      );
    },
    [branches?.locals, doCheckout, runOp, root]
  );

  const doMerge = useCallback(
    (name: string) => {
      const cur = status?.branch ?? "当前分支";
      setConfirm({
        title: "合并分支",
        message: `确定将 ${name} 合并到当前分支 ${cur} 吗？`,
        confirmLabel: "合并",
        onConfirm: () => void runOp(`合并 ${name}`, () => api.mergeBranch(root, name), `已合并 ${name}`),
      });
    },
    [runOp, root, status?.branch]
  );

  const doRebase = useCallback(
    (name: string) => {
      const cur = status?.branch ?? "当前分支";
      setConfirm({
        title: "变基",
        message: `确定将当前分支 ${cur} 变基到 ${name} 吗？变基会重写当前分支上尚未推送的提交历史。`,
        confirmLabel: "开始变基",
        onConfirm: () => void runOp(`变基到 ${name}`, () => api.rebaseBranch(root, name), `已变基到 ${name}`),
      });
    },
    [runOp, root, status?.branch]
  );

  const doReset = useCallback(
    (oid: string, mode: "soft" | "mixed" | "hard") => {
      if (mode !== "hard") {
        void runOp("重置分支", () => api.resetTo(root, oid, mode), mode === "soft" ? "已软重置（更改保留在暂存区与工作区）" : "已混合重置（更改保留在工作区）");
        return;
      }
      setConfirm({
        title: `硬重置到 ${oid.slice(0, 8)}`,
        message: `当前分支将硬重置（--hard）到提交 ${oid.slice(0, 8)}。\n暂存区和工作区所有未提交的更改都将被丢弃，此操作不可撤销！`,
        confirmLabel: "确认硬重置",
        danger: true,
        onConfirm: () => void runOp("硬重置分支", () => api.resetTo(root, oid, mode), "已硬重置当前分支"),
      });
    },
    [runOp, root]
  );

  const openResetModeForm = useCallback(
    (oid: string) => {
      setForm({
        title: "重置当前分支",
        subtitle: `目标提交：${oid.slice(0, 8)}`,
        fields: [
          {
            key: "mode",
            label: "选择重置方式",
            type: "radio",
            initial: "mixed",
            options: [
              { value: "soft", label: "软重置（--soft）：只移动分支指针，暂存区和工作区完全不动" },
              { value: "mixed", label: "混合重置（--mixed）：移动分支指针并清空暂存区，工作区修改保留" },
              { value: "hard", label: "硬重置（--hard）：彻底丢弃暂存区和工作区的未提交更改" },
            ],
          },
        ],
        validate: () => null,
        onSubmit: (values) => {
          const m = String(values.mode) as "soft" | "mixed" | "hard";
          doReset(oid, m);
        },
      });
    },
    [doReset]
  );

  const doDeleteBranch = useCallback(
    (name: string) => {
      setConfirm({
        title: "删除本地分支",
        message: `确定删除本地分支 ${name} 吗？已合并的分支会直接删除；未合并的分支默认拒绝删除。`,
        confirmLabel: "删除",
        danger: true,
        checkboxLabel: "强制删除（即使存在尚未合并的提交）",
        onConfirm: (force) => {
          void runOp("删除分支", () => api.deleteBranch(root, name, force), `已删除分支 ${name}`);
        },
      });
    },
    [runOp, root]
  );

  const doRenameBranch = useCallback(
    (b: BranchInfo) => {
      setPrompt({
        title: "重命名分支",
        label: `将分支 ${b.name} 重命名为`,
        initial: b.name,
        onSubmit: (next) => {
          void runOp("重命名分支", () => api.renameBranch(root, b.name, next), `已重命名为 ${next}`);
        },
      });
    },
    [runOp, root]
  );

  const doCreateBranch = useCallback(
    (start: string | null, label: string) => {
      setPrompt({
        title: "新建分支",
        label: start ? `基于 ${label} 创建新分支` : "输入新分支名称（基于当前 HEAD）",
        placeholder: "feature/my-feature",
        onSubmit: (name) => {
          void runOp("创建分支", () => api.createBranch(root, name, start, true), `已创建并切换到分支 ${name}`);
        },
      });
    },
    [runOp, root]
  );

  const doCreateTag = useCallback(
    (oid: string) => {
      setPrompt({
        title: "创建标签",
        label: `在提交 ${oid.slice(0, 8)} 上创建标签`,
        placeholder: "v1.0.0",
        onSubmit: (name) => {
          void runOp("创建标签", () => api.createTag(root, name, oid), `已创建标签 ${name}`);
        },
      });
    },
    [runOp, root]
  );

  // -------------------------------------------------------------------------
  // Commit, staging, discard, ignore, partial commit
  // -------------------------------------------------------------------------

  const entries = useMemo(() => status?.entries ?? [], [status]);
  const checkableEntries = useMemo(() => entries.filter((e) => !e.conflict), [entries]);
  const checkedFiles = useMemo(
    () => checkableEntries.filter((e) => !unchecked.has(e.path)).map((e) => e.path),
    [checkableEntries, unchecked]
  );

  const currentWorkFile = commitMode === "changelist" ? selectedChange : selectedStageItem?.path ?? null;

  const activeHunkKeys = useMemo(() => {
    return new Set(currentWorkFile ? hunkSelection[currentWorkFile] ?? [] : []);
  }, [hunkSelection, currentWorkFile]);

  const toggleHunk = (key: string) => {
    if (!currentWorkFile) return;
    setHunkSelection((prev) => {
      const cur = new Set(prev[currentWorkFile] ?? []);
      if (cur.has(key)) cur.delete(key);
      else cur.add(key);
      const next = { ...prev };
      if (cur.size === 0) delete next[currentWorkFile];
      else next[currentWorkFile] = Array.from(cur);
      return next;
    });
  };

  const buildAllSelectedPatches = async (allowPaths: string[]): Promise<FilePatch[]> => {
    const result: FilePatch[] = [];
    for (const [file, keys] of Object.entries(hunkSelection)) {
      if (!allowPaths.includes(file) || keys.length === 0) continue;
      const entry = entries.find((e) => e.path === file);
      const d = await api.getWorktreeDiff(root, file, entry?.kind === "untracked", false, "head");
      const sec = parseDiff(d.text).sections[0];
      if (!sec) continue;
      const indices = keys
        .map((k) => Number(k.split(":")[1]))
        .filter((n) => !Number.isNaN(n));
      if (indices.length > 0) {
        result.push({ file, patch: buildHunkPatch(sec, indices) });
      }
    }
    return result;
  };

  const doCommitChangelist = async (andPush: boolean) => {
    if (!commitMessage.trim()) {
      showToast("请填写提交信息", "info");
      return;
    }
    setCommitting(true);
    try {
      const patches = await buildAllSelectedPatches(checkedFiles);
      const res =
        patches.length > 0
          ? await api.commitHunks(root, commitMessage, amend, patches)
          : await api.commit(root, commitMessage, checkedFiles, amend);
      if (res.success) {
        showToast(patches.length > 0 ? "已提交所选差异块" : "提交成功", "ok");
        setCommitMessage("");
        setAmend(false);
        setHunkSelection({});
        if (andPush) {
          setBusy(false);
          setBusyLabel(null);
          doPush(false);
        } else {
          setTick((t) => t + 1);
        }
      } else {
        showToast(res.friendly || "提交未完成，请查看控制台", "error");
      }
    } catch (e) {
      showToast(`提交失败：${errorMessage(e)}`, "error");
    } finally {
      setCommitting(false);
      setBusy(false);
      setBusyLabel(null);
    }
  };

  const doCommitStaged = async (andPush: boolean) => {
    if (!commitMessage.trim()) {
      showToast("请填写提交信息", "info");
      return;
    }
    setCommitting(true);
    try {
      const res = await api.commitIndex(root, commitMessage, amend);
      if (res.success) {
        showToast(amend ? "已修订上次提交" : "提交成功", "ok");
        setCommitMessage("");
        setAmend(false);
        if (andPush) doPush(false);
        else setTick((t) => t + 1);
      } else {
        showToast(res.friendly || "提交未完成，请查看控制台", "error");
      }
    } catch (e) {
      showToast(`提交失败：${errorMessage(e)}`, "error");
    } finally {
      setCommitting(false);
    }
  };

  const stagePaths = async (paths: string[], okMsg?: string) => {
    if (paths.length === 0) return;
    await runOp("暂存文件", () => api.stageFiles(root, paths), okMsg ?? `已暂存 ${paths.length} 个文件`);
  };

  const unstagePaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    await runOp("取消暂存", () => api.unstageFiles(root, paths), `已取消暂存 ${paths.length} 个文件`);
  };

  const discardPaths = (paths: string[]) => {
    if (paths.length === 0) return;
    const untrackedPaths = paths.filter((p) => {
      const e = entries.find((x) => x.path === p);
      return e?.kind === "untracked";
    });
    const trackedPaths = paths.filter((p) => !untrackedPaths.includes(p));
    setConfirm({
      title: "放弃更改",
      message:
        untrackedPaths.length > 0
          ? `确定放弃选中的 ${paths.length} 个文件的更改吗？其中 ${untrackedPaths.length} 个是未跟踪文件，放弃将从磁盘删除且无法恢复！`
          : `确定放弃选中的 ${paths.length} 个文件在工作区中的更改吗？\n文件将恢复为暂存区（若有暂存）或 HEAD 的内容，已暂存的更改不会被清除。`,
      files: paths,
      confirmLabel: untrackedPaths.length > 0 ? "放弃并删除未跟踪文件" : "放弃更改",
      danger: true,
      onConfirm: async (removeUntracked) => {
        if (trackedPaths.length > 0) {
          await runOp("放弃工作区更改", () => api.discardFiles(root, trackedPaths, false), "已恢复所选文件");
        }
        if (untrackedPaths.length > 0) {
          if (removeUntracked) {
            await runOp("删除未跟踪文件", () => api.discardFiles(root, untrackedPaths, true), "已删除所选未跟踪文件");
          } else {
            showToast("已保留未跟踪文件", "info");
          }
        }
      },
      checkboxLabel: untrackedPaths.length > 0 ? "同时删除未跟踪文件（默认不勾选则保留它们）" : undefined,
      initialChecked: untrackedPaths.length > 0 ? true : false,
    });
  };

  const applyHunk = async (patch: FilePatch, target: "index" | "worktree", reverse: boolean, okText: string) => {
    await runOp(okText, () => api.applyPatch(root, target, reverse, [patch]), okText);
  };

  // -------------------------------------------------------------------------
  // Worktree actions & modal
  // -------------------------------------------------------------------------

  const openWorktreeForm = useCallback(
    (preset?: { mode?: "new" | "existing" | "detach"; branch?: string; start?: string }) => {
      const parentDir = root.replace(/\/[^/]+\/?$/, "") || "/";
      const base = root.replace(/\/$/, "").split("/").pop() || "repo";
      const defaultBranch =
        preset?.branch && preset.mode !== "existing" ? preset.branch : preset?.branch ?? "";
      const slug = (defaultBranch || "feature")
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "worktree";
      const defaultDest = `${parentDir}/${base}-${slug}`;
      const localOpts = (branches?.locals ?? []).map((b) => ({
        value: b.name,
        label: `${b.name}${b.worktreePath ? `（已在工作树检出）` : b.current ? "（当前工作树）" : ""}`,
      }));

      setForm({
        title: "新建工作树",
        subtitle: "工作树让你在同一仓库的不同目录同时检出多个分支，互不干扰。",
        fields: [
          {
            key: "mode",
            label: "创建方式",
            type: "radio",
            initial: preset?.mode ?? "new",
            options: [
              { value: "new", label: "创建新分支并检出（推荐）" },
              { value: "existing", label: "检出已有本地分支（未在其他工作树检出）" },
              { value: "detach", label: "按提交 / 标签 / 分支游离检出（不创建分支）" },
            ],
          },
          {
            key: "branch",
            label: "新分支名称",
            type: "text",
            placeholder: "例如 feature/login",
            initial: defaultBranch,
            showIf: (v) => v.mode === "new",
          },
          {
            key: "existingBranch",
            label: "选择已有本地分支",
            type: "select",
            options: localOpts.length
              ? [{ value: "", label: "请选择要检出的本地分支…" }, ...localOpts]
              : [{ value: "", label: "（暂无本地分支）" }],
            showIf: (v) => v.mode === "existing",
          },
          {
            key: "start",
            label: preset?.start ? "起点引用" : "起点（提交哈希、分支或标签，留空则基于当前 HEAD）",
            type: "text",
            placeholder: "留空使用当前分支最新提交",
            initial: preset?.start ?? "",
            showIf: (v) => v.mode !== "existing",
          },
          {
            key: "dest",
            label: "工作树目录路径",
            type: "text",
            initial: defaultDest,
            placeholder: "输入目录路径，支持 ~/ 开头",
            browseDirectory: true,
            hint: "目标目录应为空目录或尚不存在；可以使用 ~/ 开头的家目录路径。",
          },
          {
            key: "openAfter",
            label: "创建完成后在当前窗口中打开此工作树（作为新标签页）",
            type: "checkbox",
            initial: true,
            showIf: () => true,
          },
        ],
        actions: [
          { id: "create", label: "创建工作树", primary: true },
          { id: "new-window", label: "创建并在新窗口打开" },
        ],
        validate: (v) => {
          const dest = String(v.dest ?? "").trim();
          if (!dest) return "请填写工作树目录路径";
          if (v.mode === "new" && !String(v.branch ?? "").trim()) return "请填写新分支名称";
          if (v.mode === "existing" && !String(v.existingBranch ?? "")) return "请选择已有本地分支";
          return null;
        },
        onSubmit: (values, action) => {
          const mode = String(values.mode) as "new" | "existing" | "detach";
          const dest = String(values.dest).trim();
          const branch =
            mode === "new"
              ? String(values.branch).trim()
              : mode === "existing"
                ? String(values.existingBranch)
                : null;
          const start = mode === "existing" ? null : String(values.start ?? "").trim() || null;
          void (async () => {
            const res = await runOp("创建工作树", () => api.addWorktree(root, dest, mode, branch, start), "工作树创建成功");
            if (!res?.success) return;
            if (action === "new-window") {
              onOpenInNewWindow(dest);
            } else if (values.openAfter) {
              onOpenInCurrentWindow(dest);
            }
          })();
        },
      });
    },
    [root, branches?.locals, runOp, onOpenInCurrentWindow, onOpenInNewWindow]
  );

  const removeWorktreeFlow = useCallback(
    (wt: WorktreeInfo) => {
      void (async () => {
        if (busy) return;
        setBusy(true);
        setBusyLabel("移除工作树");
        try {
          const res = await api.removeWorktree(root, wt.path, false);
          if (res.success) {
            showToast("已移除工作树", "ok");
            setTick((t) => t + 1);
            return;
          }
          setConfirm({
            title: "普通移除失败，是否强制移除？",
            message: `${friendlyFailure("移除工作树", res.output, res.friendly)}。\n\n如果工作树中有未提交或未跟踪的文件，或目录已被手动删除，普通移除会被拒绝。强制移除会删除整个工作树目录，未提交更改将永久丢失。确定继续吗？`,
            files: [wt.path],
            confirmLabel: "强制移除",
            danger: true,
            onConfirm: () => {
              void runOp("强制移除工作树", () => api.removeWorktree(root, wt.path, true), "已强制移除工作树");
            },
          });
        } finally {
          setBusy(false);
          setBusyLabel(null);
        }
      })();
    },
    [busy, root, runOp, showToast]
  );

  // -------------------------------------------------------------------------
  // Derived lists
  // -------------------------------------------------------------------------

  const filteredCommits = useMemo(() => {
    if (!logData) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return logData.commits;
    return logData.commits.filter(
      (c) =>
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.short.toLowerCase().includes(q) ||
        c.refs.some((r) => r.name.toLowerCase().includes(q))
    );
  }, [logData, filter]);

  const dirGroups = useMemo(() => groupByDirectory(entries), [entries]);
  const flatVisibleEntries = useMemo(() => {
    if (!treeGrouped) return entries;
    const out: StatusEntry[] = [];
    for (const g of dirGroups) {
      if (!collapsedDirs.has(g.dir)) out.push(...g.files);
    }
    return out;
  }, [dirGroups, collapsedDirs, treeGrouped, entries]);

  const allFilteredBranches = useMemo(() => {
    const q = branchSearch.trim().toLowerCase();
    const match = (b: BranchInfo) => !q || b.name.toLowerCase().includes(q) || b.subject.toLowerCase().includes(q);
    return {
      locals: (branches?.locals ?? []).filter(match),
      remotes: (branches?.remotes ?? []).filter(match),
      tags: (branches?.tags ?? []).filter(match),
    };
  }, [branches, branchSearch]);

  const selectedBranch = useMemo(() => {
    if (!selectedBranchKey || !branches) return null;
    return (
      [...branches.locals, ...branches.remotes, ...branches.tags].find((b) => b.fullRef === selectedBranchKey) ?? null
    );
  }, [branches, selectedBranchKey]);

  // -------------------------------------------------------------------------
  // Command bus (from window shell / menus / shortcuts) & keyboard navigation
  // -------------------------------------------------------------------------

  const cmdHandlerRef = useRef<(msg: RepoCommandMsg) => void>(() => {});
  cmdHandlerRef.current = (msg: RepoCommandMsg) => {
    if (msg.root !== root) return;
    switch (msg.action) {
      case "view":
        if (msg.value) setView(msg.value as ViewKey);
        break;
      case "refresh":
        refreshAll();
        break;
      case "fetch":
        doFetch();
        break;
      case "pull":
        doPull("merge");
        break;
      case "pullRebase":
        doPull("rebase");
        break;
      case "pullFfOnly":
        doPull("ff-only");
        break;
      case "push":
        doPush(false);
        break;
      case "pushForce":
        doPush(true);
        break;
      case "pushUpstream":
        void runOp("首次推送并设置上游分支", () => api.pushRepo(root, "set-upstream"), "推送成功，已关联上游分支");
        break;
      case "checkout":
        if (msg.value) doCheckout(msg.value);
        break;
      case "openFileHistory":
        if (msg.value) {
          setFileFilter(msg.value);
          setView("log");
        }
        break;
      case "newBranch":
        doCreateBranch(null, "");
        break;
      case "newWorktree":
        openWorktreeForm();
        break;
      case "focusFilter":
        if (view === "log") containerRef.current?.querySelector<HTMLInputElement>(".log-search-input")?.focus();
        else if (view === "branches") containerRef.current?.querySelector<HTMLInputElement>(".branch-search-input")?.focus();
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const onEvent = (e: Event) => {
      const detail = (e as CustomEvent<RepoCommandMsg>).detail;
      if (detail) cmdHandlerRef.current(detail);
    };
    window.addEventListener(REPO_CMD_EVENT, onEvent);
    return () => window.removeEventListener(REPO_CMD_EVENT, onEvent);
  }, []);

  // Keyboard navigation for active workspace (Up / Down / Escape)
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (menu || prompt || confirm || form || conflictFile) return;
      if (e.key === "Escape" && !isTypingTarget(e.target)) {
        return;
      }
      if (isTypingTarget(e.target)) {
        if (e.key === "Escape") (e.target as HTMLElement).blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const dir = e.key === "ArrowDown" ? 1 : -1;

      if (view === "log") {
        if (filteredCommits.length === 0) return;
        e.preventDefault();
        let idx = selectedOid ? filteredCommits.findIndex((c) => c.oid === selectedOid) : -1;
        idx = idx < 0 ? 0 : Math.max(0, Math.min(filteredCommits.length - 1, idx + dir));
        const oid = filteredCommits[idx].oid;
        setSelectedOid(oid);
        setTimeout(() => {
          containerRef.current?.querySelector(`[data-oid="${oid}"]`)?.scrollIntoView({ block: "nearest" });
        }, 0);
      } else if (view === "commit" && commitMode === "changelist") {
        if (flatVisibleEntries.length === 0) return;
        e.preventDefault();
        let idx = selectedChange ? flatVisibleEntries.findIndex((x) => x.path === selectedChange) : -1;
        idx = idx < 0 ? 0 : Math.max(0, Math.min(flatVisibleEntries.length - 1, idx + dir));
        const p = flatVisibleEntries[idx].path;
        setSelectedChange(p);
        setSelectedChanges(new Set([p]));
        setTimeout(() => {
          containerRef.current?.querySelectorAll("[data-cpath]").forEach((el) => {
            if (el.getAttribute("data-cpath") === p) el.scrollIntoView({ block: "nearest" });
          });
        }, 0);
      } else if (view === "branches") {
        const all = [...allFilteredBranches.locals, ...allFilteredBranches.remotes, ...allFilteredBranches.tags];
        if (all.length === 0) return;
        e.preventDefault();
        let idx = selectedBranchKey ? all.findIndex((b) => b.fullRef === selectedBranchKey) : -1;
        idx = idx < 0 ? 0 : Math.max(0, Math.min(all.length - 1, idx + dir));
        const key = all[idx].fullRef;
        setSelectedBranchKey(key);
        setTimeout(() => {
          containerRef.current?.querySelector(`[data-bref="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
        }, 0);
      } else if (view === "stashes") {
        if (stashes.length === 0) return;
        e.preventDefault();
        let idx = selectedStash ? stashes.findIndex((s) => s.index === selectedStash) : -1;
        idx = idx < 0 ? 0 : Math.max(0, Math.min(stashes.length - 1, idx + dir));
        setSelectedStash(stashes[idx].index);
      } else if (view === "worktrees") {
        if (worktrees.length === 0) return;
        e.preventDefault();
        let idx = selectedWorktree ? worktrees.findIndex((w) => w.path === selectedWorktree) : -1;
        idx = idx < 0 ? 0 : Math.max(0, Math.min(worktrees.length - 1, idx + dir));
        setSelectedWorktree(worktrees[idx].path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    active,
    menu,
    prompt,
    confirm,
    form,
    conflictFile,
    view,
    filteredCommits,
    selectedOid,
    flatVisibleEntries,
    selectedChange,
    commitMode,
    allFilteredBranches,
    selectedBranchKey,
    stashes,
    selectedStash,
    worktrees,
    selectedWorktree,
  ]);

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------

  if (repoError) {
    return (
      <div ref={containerRef} className="repo-workspace">
        <div className="welcome-hero" style={{ paddingTop: 80 }}>
          <div className="hero-icon warn">
            <Icon name="warning" size={30} />
          </div>
          <h2>无法打开该仓库</h2>
          <p className="muted">路径：{root}</p>
          <div className="error-box" style={{ maxWidth: 560, margin: "8px auto" }}>
            {repoError}
          </div>
          <div className="action-row center" style={{ marginTop: 16 }}>
            <button onClick={refreshAll}>重新尝试</button>
            <button className="primary" onClick={onCloseSelf}>
              关闭此标签页
            </button>
          </div>
        </div>
      </div>
    );
  }

  const currentBranchName = status?.branch ?? repo?.branch ?? null;
  const operation = status?.operation ?? repo?.operation ?? null;
  const conflicts = entries.filter((e) => e.conflict);
  const mergeBlocked = Boolean(operation && operation !== null);
  const syncDisabled = busy || repo === null;
  const totalHunkSelectionCount = Object.values(hunkSelection).reduce((sum, arr) => sum + arr.length, 0);

  // ---------------- Commit view render ----------------

  const renderChangeRow = (e: StatusEntry, badgeKind: "auto" | "staged" | "unstaged" = "auto") => {
    const code = badgeKind === "staged" ? e.index : badgeKind === "unstaged" ? (e.kind === "untracked" ? "?" : e.worktree) : statusLetter(e);
    const letter = e.conflict ? "!" : code;
    const cls = statusBadgeClass(letter);
    const { dir, name } = splitPath(e.path);
    const checked = !unchecked.has(e.path);
    const isSelected =
      commitMode === "staging" && badgeKind !== "auto"
        ? selectedStageItem?.path === e.path && selectedStageItem?.kind === badgeKind
        : selectedChange === e.path;
    const isMulti = selectedChanges.has(e.path);
    const fileHunkCount = hunkSelection[e.path]?.length ?? 0;

    const contextItems: MenuItem[] = [
      ...(e.conflict
        ? [
            { label: "解决冲突…", action: () => setConflictFile(e.path) },
            { separator: true },
          ]
        : []),
      {
        label: "暂存所选文件",
        disabled: e.conflict,
        action: () =>
          void stagePaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: "取消暂存所选文件",
        disabled: e.conflict || badgeKind === "unstaged",
        action: () =>
          void unstagePaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: "放弃更改…",
        danger: true,
        disabled: e.conflict,
        action: () =>
          discardPaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: "忽略此未跟踪文件…",
        disabled: e.kind !== "untracked",
        action: () => {
          const targets =
            selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path];
          setConfirm({
            title: "忽略未跟踪文件",
            message: `确定忽略所选 ${targets.length} 个未跟踪文件吗？\n规则会追加到仓库的 .git/info/exclude，仅对当前这台机器生效，不会修改或提交项目里的 .gitignore 文件。`,
            confirmLabel: "忽略",
            onConfirm: () => void runOp("忽略文件", () => api.ignoreFiles(root, targets), "已写入忽略规则"),
          });
        },
      },
      { separator: true },
      {
        label: "查看此文件的完整历史",
        action: () => {
          setFileFilter(e.path);
          setView("log");
        },
      },
      {
        label: "复制文件路径",
        action: () => {
          void navigator.clipboard.writeText(e.path);
          showToast("已复制文件路径", "info");
        },
      },
      {
        label: "在访达中显示",
        action: () => void api.revealInFinder(root, e.path),
      },
    ];

    return (
      <div
        key={`${badgeKind}-${e.path}`}
        data-cpath={e.path}
        className={`change-row ${isSelected ? "selected" : ""} ${isMulti ? "multi" : ""} ${
          e.conflict ? "conflict-row" : ""
        }`}
        title={e.path}
        onClick={(ev) => {
          if (ev.shiftKey && anchorPath) {
            const list = flatVisibleEntries.map((x) => x.path);
            const i1 = list.indexOf(anchorPath);
            const i2 = list.indexOf(e.path);
            if (i1 >= 0 && i2 >= 0) {
              const [a, b] = i1 < i2 ? [i1, i2] : [i2, i1];
              setSelectedChanges(new Set(list.slice(a, b + 1)));
            }
          } else if (ev.metaKey || ev.ctrlKey) {
            setSelectedChanges((prev) => {
              const next = new Set(prev);
              if (next.has(e.path)) next.delete(e.path);
              else next.add(e.path);
              return next;
            });
            setAnchorPath(e.path);
          } else {
            setSelectedChanges(new Set([e.path]));
            setAnchorPath(e.path);
          }

          if (e.conflict) {
            setCommitMode("changelist");
            setSelectedChange(e.path);
            return;
          }
          if (commitMode === "changelist") {
            setSelectedChange(e.path);
          } else {
            const kind = badgeKind === "staged" ? "staged" : "unstaged";
            setSelectedStageItem({ path: e.path, kind });
          }
        }}
        onContextMenu={(ev) => openMenu(ev, contextItems)}
      >
        {commitMode === "changelist" && !e.conflict && (
          <input
            type="checkbox"
            className="checkbox"
            checked={checked}
            onClick={(ev) => ev.stopPropagation()}
            onChange={() => {
              setUnchecked((prev) => {
                const next = new Set(prev);
                if (next.has(e.path)) {
                  next.delete(e.path);
                  setHunkSelection((hs) => {
                    if (!hs[e.path]) return hs;
                    const copy = { ...hs };
                    delete copy[e.path];
                    return copy;
                  });
                } else {
                  next.add(e.path);
                }
                return next;
              });
            }}
          />
        )}
        <span className={`status-badge ${cls}`}>{letter}</span>
        <span className="change-file-name" title={statusCodeLabel(letter)}>
          {name}
        </span>
        {dir && <span className="change-file-dir">{dir}</span>}
        {isStagedEntry(e) && badgeKind === "auto" && <span className="staged-tag">已暂存</span>}
        {fileHunkCount > 0 && <span className="hunk-count-pill">已选 {fileHunkCount} 块</span>}
      </div>
    );
  };

  const renderCommitForm = () => {
    const isStagedMode = commitMode === "staging";
    const selectedCount = isStagedMode
      ? entries.filter(isStagedEntry).length
      : checkedFiles.length;
    const totalHunks = totalHunkSelectionCount;
    const nothingToCommit = isStagedMode ? selectedCount === 0 : selectedCount === 0 && totalHunks === 0;
    const submitDisabled = committing || !commitMessage.trim() || nothingToCommit || conflicts.length > 0;
    const primaryLabel = amend ? (isStagedMode ? "修订提交（暂存区）" : "修订提交") : `提交（${selectedCount} 个文件）`;

    return (
      <div className="commit-form" style={{ height: commitFormH }}>
        <div className="commit-form-head">
          <span className="commit-form-title">{amend ? "修订上次提交" : "提交更改"}</span>
          {totalHunks > 0 && (
            <button
              className="link-btn"
              title="清除已勾选的差异块，恢复为按整个文件提交"
              onClick={() => setHunkSelection({})}
            >
              清除 {totalHunks} 个所选差异块
            </button>
          )}
        </div>
        <textarea
          className="commit-textarea"
          placeholder={totalHunks > 0 ? `将仅提交勾选的 ${totalHunks} 个差异块…` : "输入提交信息（⌘Enter 提交）"}
          value={commitMessage}
          spellCheck={false}
          onChange={(e) => setCommitMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              if (!submitDisabled) void (isStagedMode ? doCommitStaged(false) : doCommitChangelist(false));
            }
          }}
        />
        <div className="commit-form-foot">
          <label className="check-label" title="将当前更改并入上一次提交（会改写提交哈希）">
            <input
              type="checkbox"
              className="checkbox"
              checked={amend}
              onChange={(e) => {
                setAmend(e.target.checked);
              }}
            />
            <span>修订上次提交</span>
          </label>
          <div className="spacer" />
          <button
            disabled={submitDisabled}
            title="提交到本地仓库（快捷键 ⌘Enter）"
            onClick={() => void (isStagedMode ? doCommitStaged(false) : doCommitChangelist(false))}
          >
            {committing ? "提交中…" : primaryLabel}
          </button>
          <button
            className="primary"
            disabled={submitDisabled}
            title="提交到本地仓库，然后推送到远程"
            onClick={() => void (isStagedMode ? doCommitStaged(true) : doCommitChangelist(true))}
          >
            提交并推送
          </button>
        </div>
      </div>
    );
  };

  const renderCommitView = () => {
    const stagedList = entries.filter(isStagedEntry);
    const unstagedList = entries.filter(isUnstagedEntry);
    const allChecked = checkableEntries.length > 0 && checkedFiles.length === checkableEntries.length;

    const stageSelPaths = (kind: "staged" | "unstaged") => {
      const list = kind === "staged" ? stagedList : unstagedList;
      return list.map((e) => e.path);
    };

    return (
      <div className="view-body row">
        <div className="commit-left-col" style={{ width: commitLeftW }}>
          <div className="commit-files-top" style={{ flex: "1 1 auto", minHeight: 0 }}>
            <div className="panel-header">
              <div className="seg-tabs">
                <button
                  className={`seg-btn ${commitMode === "changelist" ? "active" : ""}`}
                  onClick={() => setCommitMode("changelist")}
                  title="变更列表：勾选要提交的文件"
                >
                  变更列表
                </button>
                <button
                  className={`seg-btn ${commitMode === "staging" ? "active" : ""}`}
                  onClick={() => setCommitMode("staging")}
                  title="暂存区：上半已暂存，下半未暂存"
                >
                  暂存区
                </button>
              </div>
              <div className="panel-header-actions">
                {commitMode === "changelist" && (
                  <>
                    <button
                      className={`icon-btn ${treeGrouped ? "active" : ""}`}
                      title={treeGrouped ? "切换为平铺显示" : "按目录分组显示"}
                      onClick={() => setTreeGrouped((v) => !v)}
                    >
                      <Icon name={treeGrouped ? "tree" : "flat"} size={15} />
                    </button>
                    <button
                      className="link-btn"
                      onClick={() => setUnchecked(allChecked ? new Set(checkableEntries.map((e) => e.path)) : new Set())}
                    >
                      {allChecked ? "取消全选" : "全选"}
                    </button>
                  </>
                )}
              </div>
            </div>

            {conflicts.length > 0 && (
              <div className="conflict-banner">
                <Icon name="warning" size={14} />
                <span>{conflicts.length} 个文件存在冲突，解决后才能提交</span>
              </div>
            )}

            <div className="change-scroll">
              {entries.length === 0 ? (
                <div className="empty-state small">工作区干净，没有未提交的更改</div>
              ) : commitMode === "changelist" ? (
                treeGrouped ? (
                  dirGroups.map((g) => {
                    const collapsed = collapsedDirs.has(g.dir);
                    const nonConflict = g.files.filter((e) => !e.conflict);
                    const checkedCount = nonConflict.filter((e) => !unchecked.has(e.path)).length;
                    const groupChecked = nonConflict.length > 0 && checkedCount === nonConflict.length;
                    const groupIndet = checkedCount > 0 && !groupChecked;
                    return (
                      <div key={g.dir || "__root__"} className="dir-group">
                        <div
                          className="dir-header"
                          onClick={() =>
                            setCollapsedDirs((prev) => {
                              const next = new Set(prev);
                              if (next.has(g.dir)) next.delete(g.dir);
                              else next.add(g.dir);
                              return next;
                            })
                          }
                        >
                          <Icon name={collapsed ? "chevron-right" : "chevron-down"} size={13} />
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={groupChecked}
                            ref={(el) => {
                              if (el) el.indeterminate = groupIndet;
                            }}
                            onClick={(ev) => ev.stopPropagation()}
                            onChange={() => {
                              setUnchecked((prev) => {
                                const next = new Set(prev);
                                for (const e of nonConflict) {
                                  if (groupChecked) next.add(e.path);
                                  else next.delete(e.path);
                                }
                                return next;
                              });
                            }}
                          />
                          <Icon name="folder" size={14} className="dir-icon" />
                          <span className="dir-title">{g.dir || "根目录"}</span>
                          <span className="count-muted">{g.files.length}</span>
                        </div>
                        {!collapsed && g.files.map((e) => renderChangeRow(e, "auto"))}
                      </div>
                    );
                  })
                ) : (
                  entries.map((e) => renderChangeRow(e, "auto"))
                )
              ) : (
                <>
                  <div className="stage-section">
                    <div className="stage-section-head">
                      <span>已暂存（{stagedList.length}）</span>
                      <div className="spacer" />
                      <button
                        className="link-btn"
                        disabled={stagedList.length === 0}
                        onClick={() => void unstagePaths(stageSelPaths("staged"))}
                      >
                        全部取消暂存
                      </button>
                    </div>
                    {stagedList.length === 0 ? (
                      <div className="stage-empty">暂存区为空</div>
                    ) : (
                      stagedList.map((e) => renderChangeRow(e, "staged"))
                    )}
                  </div>
                  <div className="stage-section">
                    <div className="stage-section-head">
                      <span>未暂存（{unstagedList.length}）</span>
                      <div className="spacer" />
                      <button
                        className="link-btn"
                        disabled={unstagedList.length === 0}
                        onClick={() => void stagePaths(stageSelPaths("unstaged"))}
                      >
                        全部暂存
                      </button>
                    </div>
                    {unstagedList.length === 0 ? (
                      <div className="stage-empty">没有未暂存的修改</div>
                    ) : (
                      unstagedList.map((e) => renderChangeRow(e, "unstaged"))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          <Splitter
            orientation="horizontal"
            size={commitFormH}
            onChange={setCommitFormH}
            min={104}
            max={() => Math.max(160, window.innerHeight - 320)}
            defaultSize={178}
            invert
          />
          {renderCommitForm()}
        </div>

        <Splitter
          orientation="vertical"
          size={commitLeftW}
          onChange={setCommitLeftW}
          min={320}
          max={() => Math.max(420, window.innerWidth - 420)}
          defaultSize={430}
        />

        <div className="commit-right-col">
          {(() => {
            const curPath =
              commitMode === "changelist" ? selectedChange : selectedStageItem?.path ?? null;
            const curEntry = curPath ? entries.find((e) => e.path === curPath) : null;
            if (!curEntry) {
              return <div className="diff-empty">选择左侧文件以查看差异</div>;
            }
            if (curEntry.conflict) {
              return (
                <div className="diff-empty col">
                  <div className="hero-icon warn small-icon">
                    <Icon name="warning" size={22} />
                  </div>
                  <p className="conflict-file-title">{curEntry.path}</p>
                  <p className="muted small">该文件存在未解决的冲突，需选择保留哪一侧的内容</p>
                  <button className="primary" onClick={() => setConflictFile(curEntry.path)}>
                    打开冲突解决工具
                  </button>
                </div>
              );
            }
            const isStagedView = commitMode === "staging" && selectedStageItem?.kind === "staged";
            return (
              <>
                <div className="diff-toolbar">
                  <span className={`status-badge ${statusBadgeClass(statusLetter(curEntry))}`}>
                    {statusLetter(curEntry)}
                  </span>
                  <span className="diff-file-path" title={curEntry.path}>
                    {curEntry.path}
                  </span>
                  <span className="muted tiny">
                    {commitMode === "changelist"
                      ? "工作区与 HEAD 对比"
                      : isStagedView
                        ? "已暂存（对比 HEAD）"
                        : curEntry.kind === "untracked"
                          ? "未跟踪文件内容"
                          : "未暂存（对比暂存区）"}
                  </span>
                  <div className="spacer" />
                  {commitMode === "staging" ? (
                    isStagedView ? (
                      <button
                        disabled={busy}
                        onClick={() => void unstagePaths([curEntry.path])}
                      >
                        取消暂存此文件
                      </button>
                    ) : (
                      <button disabled={busy} onClick={() => void stagePaths([curEntry.path])}>
                        暂存此文件
                      </button>
                    )
                  ) : (
                    <>
                      <button
                        disabled={busy || (curEntry.index === "." && curEntry.kind !== "untracked")}
                        onClick={() => void unstagePaths([curEntry.path])}
                        title="将已暂存的改动移出暂存区（保留工作区修改）"
                      >
                        取消暂存
                      </button>
                      <button disabled={busy} onClick={() => void stagePaths([curEntry.path])}>
                        暂存
                      </button>
                    </>
                  )}
                  <button className="ghost" disabled={busy} onClick={() => discardPaths([curEntry.path])}>
                    放弃更改
                  </button>
                  <button
                    className={`icon-btn ${sideBySide ? "active" : ""}`}
                    title={sideBySide ? "切换为单栏差异" : "切换为左右双栏差异"}
                    onClick={onToggleSideBySide}
                  >
                    <Icon name={sideBySide ? "unified" : "split"} size={15} />
                  </button>
                </div>
                {commitMode === "changelist" && (
                  <div className="hunk-tip-bar">
                    <span>勾选差异块前的复选框可只提交部分修改（未跟踪文件按整文件提交）</span>
                    {activeHunkKeys.size > 0 && <span className="chip blue">已勾选当前文件 {activeHunkKeys.size} 块</span>}
                  </div>
                )}
                <DiffView
                  diff={workDiff}
                  loading={diffLoading && !workDiff}
                  sideBySide={sideBySide}
                  filePath={curEntry.path}
                  selectableHunks={commitMode === "changelist" && curEntry.kind !== "untracked"}
                  checkedHunks={activeHunkKeys}
                  onToggleHunk={toggleHunk}
                  hunkAction={
                    commitMode === "staging"
                      ? isStagedView
                        ? { label: "取消暂存此差异块" }
                        : { label: "暂存此差异块" }
                      : null
                  }
                  onHunkAction={(patch) => {
                    if (commitMode !== "staging") return;
                    if (isStagedView) void applyHunk(patch, "index", true, "已取消暂存该差异块");
                    else void applyHunk(patch, "index", false, "已暂存该差异块");
                  }}
                />
              </>
            );
          })()}
        </div>
      </div>
    );
  };

  // ---------------- Log view render ----------------

  const renderLogView = () => {
    const refOptions = [
      { value: "", label: "全部引用" },
      { value: "__head__", label: `当前分支（${currentBranchName ?? "HEAD"}）` },
      ...(branches?.locals.map((b) => ({ value: b.name, label: `本地分支：${b.name}` })) ?? []),
      ...(branches?.remotes.map((b) => ({ value: b.name, label: `远程分支：${b.name}` })) ?? []),
    ];

    return (
      <div className="view-body row">
        <div className="log-left-col" style={{ width: logLeftW }}>
          <div className="log-filter-bar">
            <div className="search-box">
              <Icon name="search" size={14} className="search-icon" />
              <input
                className="log-search-input"
                placeholder="筛选提交说明、作者、哈希或分支（⌘F）"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {filter && (
                <button className="icon-btn tiny-btn" title="清除筛选" onClick={() => setFilter("")}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
            <div className="log-filter-row2">
              <select
                className="select-input compact"
                value={branchFilter}
                title="按分支或引用筛选日志"
                onChange={(e) => setBranchFilter(e.target.value)}
              >
                {refOptions.map((o, i) =>
                  o.value && refOptions.slice(0, i).some((prev) => prev.value === o.value) ? null : (
                    <option key={o.value || "__all__"} value={o.value}>
                      {o.label}
                    </option>
                  )
                )}
              </select>
              {branchFilter && (
                <button className="icon-btn tiny-btn" title="清除分支筛选" onClick={() => setBranchFilter("")}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
            {fileFilter && (
              <div className="file-filter-chip">
                <span className="file-filter-text" title={fileFilter}>
                  文件历史：{fileFilter}
                </span>
                <button className="icon-btn tiny-btn" title="取消文件历史筛选" onClick={() => setFileFilter(null)}>
                  <Icon name="close" size={12} />
                </button>
              </div>
            )}
          </div>

          <div className="log-list">
            {logLoading && !logData ? (
              <div className="empty-state small">正在加载提交日志…</div>
            ) : filteredCommits.length === 0 ? (
              <div className="empty-state small">{filter || branchFilter || fileFilter ? "没有匹配筛选条件的提交" : "暂无提交"}</div>
            ) : (
              filteredCommits.map((c, i) => {
                const row = logData?.graph[i];
                const selected = c.oid === selectedOid;
                return (
                  <div
                    key={c.oid}
                    data-oid={c.oid}
                    className={`log-row ${selected ? "selected" : ""}`}
                    style={{ height: GRAPH_ROW_H }}
                    onClick={() => {
                      setSelectedOid(c.oid);
                      setSelectedCommitFile(null);
                    }}
                    onContextMenu={(e) =>
                      openMenu(e, [
                        { label: "复制提交哈希", shortcut: c.short, action: () => void navigator.clipboard.writeText(c.oid) },
                        { separator: true },
                        { label: "基于此提交新建分支…", action: () => doCreateBranch(c.oid, c.short) },
                        { label: "在此提交创建标签…", action: () => doCreateTag(c.oid) },
                        { separator: true },
                        {
                          label: "拣选此提交到当前分支",
                          action: () =>
                            void runOp("拣选提交", () => api.cherryPick(root, c.oid), `已拣选提交 ${c.short}`),
                        },
                        {
                          label: "还原此提交（生成反向提交）",
                          action: () =>
                            void runOp("还原提交", () => api.revertCommit(root, c.oid), `已还原提交 ${c.short}`),
                        },
                        { separator: true },
                        { label: "软重置到此提交（保留暂存区与工作区）", action: () => doReset(c.oid, "soft") },
                        { label: "混合重置到此提交（清空暂存区）", action: () => doReset(c.oid, "mixed") },
                        { label: "硬重置到此提交（丢弃未提交更改）", danger: true, action: () => doReset(c.oid, "hard") },
                      ])
                    }
                  >
                    {row ? (
                      <div className="graph-cell-wrap" style={{ flexShrink: 0 }}>
                        <GraphCell row={row} maxLane={logData?.maxLane ?? 0} selected={selected} />
                      </div>
                    ) : (
                      <div className="graph-placeholder" />
                    )}
                    <div className="log-row-main">
                      <div className="log-row-top">
                        {c.refs.map((r) => (
                          <span
                            key={`${r.kind}-${r.name}`}
                            className={`ref-chip ${r.kind} ${r.head ? "head" : ""}`}
                            title={r.name}
                          >
                            {r.kind === "tag" ? <Icon name="tag" size={10} /> : null}
                            {r.name}
                          </span>
                        ))}
                        <span className="log-subject">{c.subject}</span>
                      </div>
                      <div className="log-row-meta">
                        <span className="commit-hash">{c.short}</span>
                        <span className="meta-sep">·</span>
                        <span>{c.author}</span>
                        <span className="meta-sep">·</span>
                        <span title={fullTime(c.time)}>{timeAgo(c.time)}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {logData?.hasMore && !filter && (
              <div className="load-more-row">
                <button onClick={() => setLogLimit((l) => l + 300)}>加载更多提交</button>
              </div>
            )}
          </div>
        </div>

        <Splitter
          size={logLeftW}
          onChange={setLogLeftW}
          min={250}
          max={() => Math.max(340, window.innerWidth - 520)}
          defaultSize={390}
        />

        <div className="log-right-col">
          {!commitDetail || commitDetail.oid !== selectedOid ? (
            <div className="diff-empty">选择左侧提交以查看详情</div>
          ) : (
            <div className={`commit-detail-layout ${logLayout ? "vertical" : "horizontal"}`}>
              <div
                className="commit-detail-files"
                style={logLayout ? { height: detailFilesH } : { width: detailFilesW }}
              >
                <div className="detail-summary">
                  <div className="detail-subject">{commitDetail.subject}</div>
                  {commitDetail.body && <pre className="detail-body">{commitDetail.body}</pre>}
                  <div className="kv-row">
                    <span className="kv-label">提交者</span>
                    <span>
                      {commitDetail.author}（{commitDetail.email}）
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">提交时间</span>
                    <span>{fullTime(commitDetail.time)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">提交哈希</span>
                    <span className="mono hash-inline" title={commitDetail.oid}>
                      {commitDetail.short}
                      <button
                        className="icon-btn inline-icon"
                        title={`复制完整哈希（${commitDetail.oid}）`}
                        onClick={() => {
                          void navigator.clipboard.writeText(commitDetail.oid);
                          showToast("已复制提交哈希", "info");
                        }}
                      >
                        <Icon name="copy" size={13} />
                      </button>
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">父提交</span>
                    <span>
                      {commitDetail.parents.length === 0
                        ? "（初始提交）"
                        : commitDetail.parents.map((p, idx) => (
                            <button
                              key={p}
                              className="link-btn mono"
                              title={`查看与父提交 #${idx + 1} 的差异`}
                              onClick={() => {
                                setDetailParent(p);
                                setSelectedCommitFile(null);
                              }}
                            >
                              {p.slice(0, 8)}
                              {commitDetail.parents.length > 1 ? ` (#${idx + 1})` : ""}
                            </button>
                          ))}
                    </span>
                  </div>
                  {commitDetail.parents.length > 1 && (
                    <div className="merge-parent-bar">
                      <span className="muted tiny">合并提交对比基准：</span>
                      {commitDetail.parents.map((p, i) => (
                        <button
                          key={p}
                          className={`chip-btn ${(detailParent ?? commitDetail.parents[0]) === p ? "active" : ""}`}
                          onClick={() => setDetailParent(p)}
                        >
                          父提交 #{i + 1}（{p.slice(0, 7)}）
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="detail-actions">
                    <button onClick={() => doCreateBranch(commitDetail.oid, commitDetail.short)}>新建分支</button>
                    <button onClick={() => doCreateTag(commitDetail.oid)}>创建标签</button>
                    <button
                      disabled={mergeBlocked || busy}
                      onClick={() =>
                        void runOp("拣选提交", () => api.cherryPick(root, commitDetail.oid), `已拣选 ${commitDetail.short}`)
                      }
                    >
                      拣选
                    </button>
                    <button
                      disabled={mergeBlocked || busy}
                      onClick={() =>
                        void runOp("还原提交", () => api.revertCommit(root, commitDetail.oid), `已还原 ${commitDetail.short}`)
                      }
                    >
                      还原
                    </button>
                    <button onClick={() => openResetModeForm(commitDetail.oid)}>重置…</button>
                  </div>
                </div>
                <div className="commit-files-head">
                  <span>变更文件（{commitDetail.files.length}）</span>
                </div>
                <div className="commit-files-list">
                  {commitDetail.files.length === 0 ? (
                    <div className="empty-state tiny">无文件变更</div>
                  ) : (
                    commitDetail.files.map((f) => {
                      const { dir, name } = splitPath(f.path);
                      return (
                        <div
                          key={f.path}
                          className={`commit-file-row ${selectedCommitFile === f.path ? "selected" : ""}`}
                          title={f.path}
                          onClick={() => setSelectedCommitFile(f.path)}
                          onContextMenu={(e) =>
                            openMenu(e, [
                              { label: "查看整个提交差异", action: () => setSelectedCommitFile(null) },
                              {
                                label: "查看此文件完整历史",
                                action: () => setFileFilter(f.path),
                              },
                              { separator: true },
                              { label: "复制文件路径", action: () => void navigator.clipboard.writeText(f.path) },
                              { label: "在访达中显示", action: () => void api.revealInFinder(root, f.path) },
                            ])
                          }
                        >
                          <span className={`status-badge ${statusBadgeClass(f.status)}`}>{f.status}</span>
                          <span className="change-file-name">{name}</span>
                          {dir && <span className="change-file-dir">{dir}</span>}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
              <Splitter
                orientation={logLayout ? "horizontal" : "vertical"}
                size={logLayout ? detailFilesH : detailFilesW}
                onChange={logLayout ? setDetailFilesH : setDetailFilesW}
                min={logLayout ? 120 : 210}
                max={() =>
                  logLayout
                    ? Math.max(160, window.innerHeight - 340)
                    : Math.max(230, Math.min(window.innerWidth - logLeftW - 320, 900))
                }
                defaultSize={logLayout ? 220 : 310}
              />
              <div className="commit-detail-diff">
                <div className="diff-toolbar">
                  <span className="diff-file-path">{selectedCommitFile ?? "全部文件差异"}</span>
                  {selectedCommitFile && (
                    <button className="link-btn" onClick={() => setSelectedCommitFile(null)}>
                      查看全部文件
                    </button>
                  )}
                  <div className="spacer" />
                  <button
                    className="icon-btn"
                    title={logLayout ? "文件列表与差异改为左右排列" : "文件列表与差异改为上下排列"}
                    onClick={() => setLogLayout(logLayout ? 0 : 1)}
                  >
                    <Icon name={logLayout ? "layout-v" : "layout-h"} size={15} />
                  </button>
                  <button
                    className={`icon-btn ${sideBySide ? "active" : ""}`}
                    title={sideBySide ? "切换为单栏差异" : "切换为左右双栏差异"}
                    onClick={onToggleSideBySide}
                  >
                    <Icon name={sideBySide ? "unified" : "split"} size={15} />
                  </button>
                </div>
                <DiffView diff={commitDiff} loading={diffLoading && !commitDiff} sideBySide={sideBySide} />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ---------------- Branches view render ----------------

  const renderBranchRow = (b: BranchInfo) => {
    const selected = selectedBranchKey === b.fullRef;
    const ctx: MenuItem[] =
      b.kind === "local"
        ? [
            {
              label: "检出此分支",
              disabled: b.current || Boolean(b.worktreePath),
              action: () => doCheckout(b.name),
            },
            ...(b.worktreePath
              ? [
                  {
                    label: "打开此分支所在的工作树",
                    action: () => onOpenInCurrentWindow(b.worktreePath!),
                  },
                ]
              : []),
            { label: "在日志中查看此分支", action: () => { setBranchFilter(b.name); setView("log"); } },
            { separator: true },
            { label: "合并到当前分支", disabled: b.current || mergeBlocked, action: () => doMerge(b.name) },
            { label: "当前分支变基到此分支", disabled: b.current || mergeBlocked, action: () => doRebase(b.name) },
            { label: "在此分支上新建分支…", action: () => doCreateBranch(b.name, b.name) },
            {
              label: "在此分支上新建工作树…",
              action: () => openWorktreeForm({ mode: "new", branch: `${b.name}-wt`, start: b.name }),
            },
            { separator: true },
            { label: "重命名分支…", action: () => doRenameBranch(b) },
            { label: "删除分支…", danger: true, disabled: b.current, action: () => doDeleteBranch(b.name) },
            { separator: true },
            { label: "复制分支名", action: () => void navigator.clipboard.writeText(b.name) },
          ]
        : b.kind === "remote"
          ? [
              { label: "检出为本地分支", action: () => checkoutRemoteBranch(b) },
              { label: "合并到当前分支", disabled: mergeBlocked, action: () => doMerge(b.name) },
              { label: "在此远程分支上新建工作树…", action: () => openWorktreeForm({ mode: "new", start: b.name, branch: b.name.split("/").slice(1).join("/") || b.name }) },
              { label: "在日志中查看此分支", action: () => { setBranchFilter(b.name); setView("log"); } },
              { label: "复制远程分支名", action: () => void navigator.clipboard.writeText(b.name) },
            ]
          : [
              { label: "在此标签上新建分支…", action: () => doCreateBranch(b.name, b.name) },
              { label: "在此标签上新建工作树…", action: () => openWorktreeForm({ mode: "detach", start: b.name }) },
              { label: "在日志中查看此标签", action: () => { setBranchFilter(b.name); setView("log"); } },
              { separator: true },
              { label: "删除本地标签…", danger: true, action: () => {
                setConfirm({
                  title: "删除标签",
                  message: `确定删除本地标签 ${b.name} 吗？远程同名标签不会被删除。`,
                  confirmLabel: "删除标签",
                  danger: true,
                  onConfirm: () => void runOp("删除标签", () => api.deleteTag(root, b.name), `已删除标签 ${b.name}`),
                });
              } },
            ];

    return (
      <div
        key={b.fullRef}
        data-bref={b.fullRef}
        className={`branch-list-item ${selected ? "selected" : ""} ${b.current ? "is-current" : ""}`}
        title={b.worktreePath ? `已在工作树检出：${b.worktreePath}` : b.name}
        onClick={() => setSelectedBranchKey(b.fullRef)}
        onDoubleClick={() => {
          if (b.kind === "local" && !b.current && !b.worktreePath) doCheckout(b.name);
          else if (b.kind === "remote") checkoutRemoteBranch(b);
        }}
        onContextMenu={(e) => openMenu(e, ctx)}
      >
        <Icon
          name={b.kind === "tag" ? "tag" : b.worktreePath ? "worktree" : "branch"}
          size={14}
          className={b.current ? "current-icon" : b.worktreePath ? "wt-icon" : "branch-icon"}
        />
        <span className="branch-item-name">{b.name}</span>
        {b.current && (
          <span className="current-tag">
            当前
            {(status?.ahead ?? 0) > 0 || (status?.behind ?? 0) > 0 ? (
              <span className="ahead-behind">
                {status?.ahead ? `↑${status.ahead}` : ""}
                {status?.behind ? ` ↓${status.behind}` : ""}
              </span>
            ) : null}
          </span>
        )}
        {b.worktreePath && <span className="wt-tag" title={`工作树：${b.worktreePath}`}>工作树</span>}
      </div>
    );
  };

  const renderBranchesView = () => {
    const cur = status?.branch ?? "HEAD";
    return (
      <div className="view-body row">
        <div className="list-col" style={{ width: branchesLeftW }}>
          <div className="panel-header">
            <span className="panel-title">分支与标签</span>
            <button
              className="small-btn"
              onClick={() => doCreateBranch(null, "")}
              title="基于当前 HEAD 新建分支"
            >
              <Icon name="plus" size={13} /> 新建
            </button>
          </div>
          <div className="list-search-wrap">
            <div className="search-box">
              <Icon name="search" size={13} className="search-icon" />
              <input
                className="branch-search-input"
                placeholder="筛选分支或标签…"
                value={branchSearch}
                onChange={(e) => setBranchSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="branch-list-scroll">
            <div className="list-group-title">本地分支（{allFilteredBranches.locals.length}）</div>
            {allFilteredBranches.locals.map(renderBranchRow)}
            <div className="list-group-title">远程分支（{allFilteredBranches.remotes.length}）</div>
            {allFilteredBranches.remotes.length === 0 ? (
              <div className="list-empty">暂无远程分支</div>
            ) : (
              allFilteredBranches.remotes.map(renderBranchRow)
            )}
            {allFilteredBranches.tags.length > 0 && (
              <>
                <div className="list-group-title">标签（{allFilteredBranches.tags.length}）</div>
                {allFilteredBranches.tags.map(renderBranchRow)}
              </>
            )}
          </div>
          <div className="list-foot-hint">双击检出分支 · 右键查看更多操作</div>
        </div>

        <Splitter
          size={branchesLeftW}
          onChange={setBranchesLeftW}
          min={210}
          max={() => Math.max(260, window.innerWidth - 420)}
          defaultSize={290}
        />

        <div className="detail-pane">
          {!selectedBranch ? (
            <div className="diff-empty">选择左侧分支查看详情与操作</div>
          ) : (
            <div className="branch-detail-card">
              <div className="branch-detail-head">
                <Icon name={selectedBranch.kind === "tag" ? "tag" : "branch"} size={20} className="accent-icon" />
                <h3 className="branch-detail-name">{selectedBranch.name}</h3>
                <span className="chip">
                  {selectedBranch.kind === "local" ? "本地分支" : selectedBranch.kind === "remote" ? "远程分支" : "标签"}
                </span>
                {selectedBranch.current && <span className="chip blue">当前分支</span>}
              </div>

              {selectedBranch.worktreePath && (
                <div className="info-banner blue">
                  <Icon name="worktree" size={15} />
                  <span>此分支已在另一个工作树中检出：{selectedBranch.worktreePath}（不能直接在当前工作树切换，可打开对应工作树）</span>
                </div>
              )}

              <div className="detail-section">
                <div className="section-label">
                  {selectedBranch.kind === "local"
                    ? `分支操作（合并 / 变基均作用于当前分支 ${cur}）`
                    : "可用操作"}
                </div>
                <div className="action-btn-grid">
                  {selectedBranch.kind === "local" && (
                    <>
                      {selectedBranch.worktreePath ? (
                        <button
                          className="primary"
                          onClick={() => onOpenInCurrentWindow(selectedBranch.worktreePath!)}
                        >
                          <Icon name="worktree" size={14} /> 打开所在工作树
                        </button>
                      ) : (
                        <button
                          className="primary"
                          disabled={selectedBranch.current || busy}
                          onClick={() => doCheckout(selectedBranch.name)}
                        >
                          检出此分支
                        </button>
                      )}
                      <button disabled={selectedBranch.current || mergeBlocked || busy} onClick={() => doMerge(selectedBranch.name)}>
                        合并到当前分支
                      </button>
                      <button disabled={selectedBranch.current || mergeBlocked || busy} onClick={() => doRebase(selectedBranch.name)}>
                        当前分支变基到此分支
                      </button>
                      <button onClick={() => doCreateBranch(selectedBranch.name, selectedBranch.name)}>在此分支上新建分支…</button>
                      <button
                        onClick={() =>
                          openWorktreeForm({
                            mode: selectedBranch.current ? "new" : "existing",
                            branch: selectedBranch.current ? `${selectedBranch.name}-wt` : selectedBranch.name,
                            start: selectedBranch.name,
                          })
                        }
                      >
                        <Icon name="worktree" size={14} /> 在此分支上新建工作树…
                      </button>
                      <button onClick={() => doRenameBranch(selectedBranch)}>重命名分支…</button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>在日志中查看此分支</button>
                      <button className="danger-outline" disabled={selectedBranch.current || busy} onClick={() => doDeleteBranch(selectedBranch.name)}>
                        删除分支…
                      </button>
                    </>
                  )}
                  {selectedBranch.kind === "remote" && (
                    <>
                      <button className="primary" disabled={busy} onClick={() => checkoutRemoteBranch(selectedBranch)}>
                        检出为本地分支
                      </button>
                      <button disabled={mergeBlocked || busy} onClick={() => doMerge(selectedBranch.name)}>合并到当前分支</button>
                      <button
                        onClick={() =>
                          openWorktreeForm({
                            mode: "new",
                            start: selectedBranch.name,
                            branch: selectedBranch.name.split("/").slice(1).join("/") || selectedBranch.name,
                          })
                        }
                      >
                        在此远程分支上新建工作树…
                      </button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>在日志中查看此分支</button>
                    </>
                  )}
                  {selectedBranch.kind === "tag" && (
                    <>
                      <button onClick={() => doCreateBranch(selectedBranch.name, selectedBranch.name)}>在此标签上新建分支…</button>
                      <button onClick={() => openWorktreeForm({ mode: "detach", start: selectedBranch.name })}>在此标签上新建工作树…</button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>在日志中查看此标签</button>
                      <button
                        className="danger-outline"
                        onClick={() =>
                          setConfirm({
                            title: "删除本地标签",
                            message: `确定删除本地标签 ${selectedBranch.name} 吗？远程同名标签不会被删除。`,
                            confirmLabel: "删除标签",
                            danger: true,
                            onConfirm: () =>
                              void runOp("删除标签", () => api.deleteTag(root, selectedBranch.name), `已删除标签 ${selectedBranch.name}`),
                          })
                        }
                      >
                        删除本地标签…
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="detail-section">
                <div className="section-label">详细信息</div>
                <div className="kv-table">
                  {selectedBranch.upstream && (
                    <div className="kv-row">
                      <span className="kv-label">上游分支</span>
                      <span className="mono">{selectedBranch.upstream}</span>
                    </div>
                  )}
                  <div className="kv-row">
                    <span className="kv-label">最新提交</span>
                    <span className="mono">
                      {selectedBranch.oid.slice(0, 10)}
                      <button
                        className="link-btn inline-link"
                        onClick={() => {
                          setBranchFilter(selectedBranch.name);
                          setView("log");
                          setTimeout(() => setSelectedOid(selectedBranch.oid), 250);
                        }}
                      >
                        在日志中查看
                      </button>
                    </span>
                  </div>
                  <div className="kv-row align-top">
                    <span className="kv-label">提交说明</span>
                    <span className="branch-subject">{selectedBranch.subject || "—"}</span>
                  </div>
                  {selectedBranch.worktreePath && (
                    <div className="kv-row">
                      <span className="kv-label">工作树位置</span>
                      <span className="mono wrap">{selectedBranch.worktreePath}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ---------------- Worktrees view render ----------------

  const renderWorktreesView = () => {
    const selectedWt = worktrees.find((w) => w.path === selectedWorktree) ?? null;
    return (
      <div className="view-body row">
        <div className="list-col" style={{ width: worktreesLeftW }}>
          <div className="panel-header">
            <span className="panel-title">工作树（{worktrees.length}）</span>
            <div className="panel-header-actions">
              <button
                className="icon-btn"
                title="清理已失效的工作树记录"
                disabled={busy}
                onClick={() =>
                  void runOp(
                    "清理失效工作树记录",
                    () => api.pruneWorktrees(root),
                    "已清理失效记录"
                  )
                }
              >
                <Icon name="refresh" size={14} />
              </button>
              <button className="small-btn primary-soft" onClick={() => openWorktreeForm()}>
                <Icon name="plus" size={13} /> 新建工作树
              </button>
            </div>
          </div>

          <div className="worktree-info-bar">
            工作树让多个目录共享同一仓库，各自检出不同分支，适合并行开发。
          </div>

          <div className="branch-list-scroll">
            {worktrees.map((w) => {
              const dirName = w.path.replace(/\/$/, "").split("/").pop() || w.path;
              return (
                <div
                  key={w.path}
                  className={`worktree-card ${selectedWorktree === w.path ? "selected" : ""}`}
                  onClick={() => setSelectedWorktree(w.path)}
                  onContextMenu={(ev) => {
                    const isCurrentRepoRoot = w.path === root;
                    openMenu(ev, [
                      { label: "在当前窗口打开", disabled: isCurrentRepoRoot, action: () => onOpenInCurrentWindow(w.path) },
                      { label: "在新窗口打开", disabled: isCurrentRepoRoot, action: () => onOpenInNewWindow(w.path) },
                      { label: "在访达中显示", action: () => void api.revealInFinder(w.path, null) },
                      { label: "复制路径", action: () => void navigator.clipboard.writeText(w.path) },
                      { separator: true },
                      w.locked
                        ? { label: "解锁工作树", action: () => void runOp("解锁工作树", () => api.lockWorktree(root, w.path, true), "已解锁") }
                        : { label: "锁定工作树（防止被清理）", action: () => void runOp("锁定工作树", () => api.lockWorktree(root, w.path, false, "由 GitNest 锁定"), "已锁定") },
                      { separator: true },
                      {
                        label: "移除工作树…",
                        danger: true,
                        disabled: w.isMain || isCurrentRepoRoot,
                        action: () => removeWorktreeFlow(w),
                      },
                    ]);
                  }}
                >
                  <div className="wt-card-top">
                    <Icon name="worktree" size={15} className="accent-icon" />
                    <span className="wt-card-name">{dirName}</span>
                    {w.isMain && <span className="chip blue">主工作区</span>}
                    {w.path === root && <span className="chip ok">当前所在</span>}
                    {w.locked && <Icon name="lock" size={12} className="warn-icon" />}
                  </div>
                  <div className="wt-card-branch">
                    {w.branch ? w.branch.replace(/^refs\/heads\//, "") : w.detached ? `游离 @ ${w.head?.slice(0, 8) ?? ""}` : "（无分支）"}
                  </div>
                  <div className="wt-card-path" title={w.path}>
                    {w.path}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <Splitter
          size={worktreesLeftW}
          onChange={setWorktreesLeftW}
          min={220}
          max={() => Math.max(280, window.innerWidth - 420)}
          defaultSize={330}
        />

        <div className="detail-pane">
          {!selectedWt ? (
            <div className="diff-empty">选择左侧工作树查看详情</div>
          ) : (
            <div className="branch-detail-card">
              <div className="branch-detail-head">
                <Icon name="worktree" size={20} className="accent-icon" />
                <h3 className="branch-detail-name">{selectedWt.path}</h3>
              </div>
              <div className="tag-row">
                {selectedWt.isMain && <span className="chip blue">主工作区</span>}
                {selectedWt.path === root && <span className="chip ok">当前标签页所在工作树</span>}
                {selectedWt.detached && <span className="chip warn">游离状态</span>}
                {selectedWt.locked && (
                  <span className="chip warn">已锁定{selectedWt.lockReason ? `：${selectedWt.lockReason}` : ""}</span>
                )}
                {selectedWt.prunable && <span className="chip danger">目录已不存在（可清理）</span>}
              </div>

              <div className="detail-section">
                <div className="section-label">操作</div>
                <div className="action-btn-grid">
                  <button
                    className="primary"
                    disabled={selectedWt.path === root}
                    onClick={() => onOpenInCurrentWindow(selectedWt.path)}
                  >
                    在当前窗口打开
                  </button>
                  <button disabled={selectedWt.path === root} onClick={() => onOpenInNewWindow(selectedWt.path)}>
                    <Icon name="window" size={14} /> 在新窗口打开
                  </button>
                  <button onClick={() => void api.revealInFinder(selectedWt.path, null)}>在访达中显示</button>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(selectedWt.path);
                      showToast("已复制工作树路径", "info");
                    }}
                  >
                    复制路径
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      selectedWt.locked
                        ? void runOp("解锁工作树", () => api.lockWorktree(root, selectedWt.path, true), "已解锁工作树")
                        : void runOp(
                            "锁定工作树",
                            () => api.lockWorktree(root, selectedWt.path, false, "由 GitNest 锁定"),
                            "已锁定工作树"
                          )
                    }
                  >
                    {selectedWt.locked ? "解锁工作树" : "锁定工作树"}
                  </button>
                  {selectedWt.prunable && (
                    <button
                      disabled={busy}
                      onClick={() => void runOp("清理失效工作树记录", () => api.pruneWorktrees(root), "已清理失效记录")}
                    >
                      清理此失效记录
                    </button>
                  )}
                  <button
                    className="danger-outline"
                    disabled={selectedWt.isMain || selectedWt.path === root || busy}
                    onClick={() => removeWorktreeFlow(selectedWt)}
                  >
                    移除工作树…
                  </button>
                </div>
                {selectedWt.prunable && (
                  <div className="field-hint" style={{ marginTop: 8 }}>
                    该工作树目录已不存在。若只是想清理记录，点击「清理失效工作树记录」即可；若仍想强制移除，请先解锁。
                  </div>
                )}
              </div>

              <div className="detail-section">
                <div className="section-label">详细信息</div>
                <div className="kv-table">
                  <div className="kv-row">
                    <span className="kv-label">检出分支</span>
                    <span>
                      {selectedWt.branch
                        ? selectedWt.branch.replace(/^refs\/heads\//, "")
                        : selectedWt.detached
                          ? "游离状态（未关联分支）"
                          : "—"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">当前提交</span>
                    <span className="mono">{selectedWt.head ?? "—"}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">多工作树规则</span>
                    <span className="muted small">同一分支不能同时在两个工作树检出</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ---------------- Stashes view render ----------------

  const renderStashesView = () => {
    const cur = stashes.find((s) => s.index === selectedStash) ?? null;
    return (
      <div className="view-body row">
        <div className="list-col" style={{ width: stashesLeftW }}>
          <div className="panel-header">
            <span className="panel-title">储藏（{stashes.length}）</span>
            <button
              className="small-btn primary-soft"
              disabled={busy}
              onClick={() =>
                setPrompt({
                  title: "储藏当前更改",
                  label: "将临时收起工作区与暂存区的改动（可填写备注，留空则自动命名）",
                  placeholder: "例如：半成品登录页调整",
                  allowEmpty: true,
                  onSubmit: (msg) =>
                    void runOp("储藏更改", () => api.stashSave(root, msg.trim() || null), "已储藏当前更改"),
                })
              }
            >
              <Icon name="plus" size={13} /> 储藏更改
            </button>
          </div>
          <div className="worktree-info-bar">
            储藏会临时收起工作区的改动。应用时可选「保留在储藏列表」或「应用后移除」。
          </div>
          <div className="branch-list-scroll">
            {stashes.length === 0 ? (
              <div className="empty-state small">暂无储藏记录</div>
            ) : (
              stashes.map((s) => (
                <div
                  key={s.index}
                  className={`stash-list-item ${selectedStash === s.index ? "selected" : ""}`}
                  onClick={() => setSelectedStash(s.index)}
                  onContextMenu={(ev) =>
                    openMenu(ev, [
                      { label: "应用并保留在储藏列表", action: () => doStashApply(s, false) },
                      { label: "应用并移除储藏", action: () => doStashApply(s, true) },
                      { separator: true },
                      { label: "删除此储藏…", danger: true, action: () => doStashDrop(s) },
                    ])
                  }
                >
                  <div className="stash-item-msg">{s.message}</div>
                  <div className="stash-item-meta">
                    <span className="mono">{s.index}</span>
                    <span>·</span>
                    <span>{timeAgo(s.time)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <Splitter
          size={stashesLeftW}
          onChange={setStashesLeftW}
          min={220}
          max={() => Math.max(280, window.innerWidth - 420)}
          defaultSize={320}
        />

        <div className="detail-pane">
          {!cur ? (
            <div className="diff-empty">选择一条储藏查看改动内容</div>
          ) : (
            <div className="detail-pane col">
              <div className="stash-detail-bar">
                <div className="stash-detail-title-wrap">
                  <div className="stash-detail-title">{cur.message}</div>
                  <div className="muted tiny">{cur.index} · {fullTime(cur.time)}</div>
                </div>
                <div className="spacer" />
                <button disabled={busy || mergeBlocked} onClick={() => doStashApply(cur, false)} title="恢复改动，同时保留这条储藏记录">
                  应用（保留储藏）
                </button>
                <button className="primary" disabled={busy || mergeBlocked} onClick={() => doStashApply(cur, true)} title="恢复改动并从储藏列表中删除此条记录">
                  应用并移除
                </button>
                <button className="danger-outline" disabled={busy} onClick={() => doStashDrop(cur)}>
                  删除
                </button>
              </div>
              <div className="flex-fill-col">
                <DiffView diff={stashDiff} loading={diffLoading && !stashDiff} sideBySide={sideBySide} />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const doStashApply = (s: StashItem, pop: boolean) => {
    void runOp(
      pop ? "应用并移除储藏" : "应用储藏",
      () => (pop ? api.stashPop(root, s.index) : api.stashApply(root, s.index)),
      pop ? "已应用并移除该储藏" : "已应用储藏（原储藏仍保留）"
    );
  };

  const doStashDrop = (s: StashItem) => {
    setConfirm({
      title: "删除储藏",
      message: `确定删除 ${s.index} 吗？\n「${s.message}」\n删除后无法恢复。`,
      confirmLabel: "删除储藏",
      danger: true,
      onConfirm: () => void runOp("删除储藏", () => api.stashDrop(root, s.index), "已删除储藏"),
    });
  };

  // -------------------------------------------------------------------------
  // Root render
  // -------------------------------------------------------------------------

  return (
    <div
      ref={containerRef}
      className={`repo-workspace ${active ? "is-active" : "is-hidden"}`}
      aria-hidden={!active}
    >
      {operation && (
        <div className={`operation-banner op-${operation}`}>
          <Icon name="warning" size={15} />
          <span>
            正在进行<strong>「{operationLabel(operation)}」</strong>操作
            {conflicts.length > 0 ? `，还有 ${conflicts.length} 个文件冲突未解决` : "，所有冲突已解决，可以继续操作"}。
          </span>
          <div className="spacer" />
          {conflicts.length > 0 && (
            <button className="small-btn" onClick={() => setView("commit")}>
              去处理冲突
            </button>
          )}
          <button
            className="small-btn primary"
            disabled={busy || conflicts.length > 0}
            onClick={() =>
              void runOp(`继续${operationLabel(operation)}`, () => api.continueOperation(root), `已继续并完成${operationLabel(operation)}`)
            }
          >
            继续{operationLabel(operation)}
          </button>
          <button
            className="small-btn"
            disabled={busy}
            onClick={() =>
              setConfirm({
                title: `放弃${operationLabel(operation)}`,
                message: `确定放弃当前正在进行的${operationLabel(operation)}操作并回到操作前状态吗？`,
                confirmLabel: `放弃${operationLabel(operation)}`,
                danger: true,
                onConfirm: () =>
                  void runOp(`放弃${operationLabel(operation)}`, () => api.abortOperation(root), `已放弃${operationLabel(operation)}`),
              })
            }
          >
            放弃{operationLabel(operation)}
          </button>
        </div>
      )}

      <div className="workspace-main">
        {view === "commit" && renderCommitView()}
        {view === "log" && renderLogView()}
        {view === "branches" && renderBranchesView()}
        {view === "worktrees" && renderWorktreesView()}
        {view === "stashes" && renderStashesView()}
      </div>

      {busy && (
        <div className="busy-pill">
          <span className="spinner" />
          <span>{busyLabel ?? "正在执行操作"}…</span>
        </div>
      )}

      <ContextMenu menu={menu} onClose={() => setMenu(null)} />

      {prompt && (
        <PromptModal
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          placeholder={prompt.placeholder}
          allowEmpty={prompt.allowEmpty}
          onCancel={() => setPrompt(null)}
          onSubmit={(val) => {
            setPrompt(null);
            prompt.onSubmit(val);
          }}
        />
      )}

      {confirm && (
        <ConfirmModal
          title={confirm.title}
          message={confirm.message}
          files={confirm.files}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          checkboxLabel={confirm.checkboxLabel}
          initialChecked={confirm.initialChecked}
          onCancel={() => setConfirm(null)}
          onConfirm={(checked) => {
            setConfirm(null);
            confirm.onConfirm(checked);
          }}
        />
      )}

      {form && (
        <FormModal
          title={form.title}
          subtitle={form.subtitle}
          fields={form.fields}
          actions={form.actions}
          validate={form.validate}
          onCancel={() => setForm(null)}
          onSubmit={(values, action) => {
            setForm(null);
            form.onSubmit(values, action);
          }}
        />
      )}

      {conflictFile && (
        <ConflictModal
          repoRoot={root}
          file={conflictFile}
          onClose={() => setConflictFile(null)}
          onResolved={() => {
            setConflictFile(null);
            refreshAll();
            showToast("冲突文件已保存并标记为已解决", "ok");
          }}
          showToast={showToast}
        />
      )}
    </div>
  );
}
