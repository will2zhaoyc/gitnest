import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  REPO_CMD_EVENT,
  type BranchInfo,
  type BranchList,
  type CommitDetail,
  type CommitFile,
  type CommitItem,
  type GraphRow,
  type RefChip,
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
import { Popover } from "./Popover";
import { t, useLang } from "../i18n";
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
  useLang();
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
  const [detailFilesW, setDetailFilesW] = useStoredSize("gitnest.sz.logInspW", 288, 220, 900);
  const [authorFilter, setAuthorFilter] = useState("");
  const [logDensity, setLogDensity] = useState<"compact" | "comfortable">(() => {
    try {
      return localStorage.getItem("gitnest.log.density") === "compact" ? "compact" : "comfortable";
    } catch {
      return "comfortable";
    }
  });
  const [showAuthorCol, setShowAuthorCol] = useState(() => {
    try {
      return localStorage.getItem("gitnest.log.showAuthor") !== "0";
    } catch {
      return true;
    }
  });
  const [showDateCol, setShowDateCol] = useState(() => {
    try {
      return localStorage.getItem("gitnest.log.showDate") !== "0";
    } catch {
      return true;
    }
  });
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const [commitTreeGrouped, setCommitTreeGrouped] = useState(false);
  const [refFilterOpen, setRefFilterOpen] = useState(false);
  const [authorFilterOpen, setAuthorFilterOpen] = useState(false);
  const refFilterBtnRef = useRef<HTMLButtonElement>(null);
  const authorFilterBtnRef = useRef<HTMLButtonElement>(null);
  const navHistRef = useRef<{ items: string[]; pos: number }>({ items: [], pos: -1 });
  const [, setNavTick] = useState(0);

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
  const defaultLogTableW = Math.round(Math.min(680, Math.max(470, window.innerWidth * 0.44)));
  const [logLeftW, setLogLeftW] = useStoredSize("gitnest.sz.logTableW", defaultLogTableW, 360, 1400);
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
        showToast(t("正在执行其他操作，请稍候"), "info");
        return null;
      }
      setBusy(true);
      setBusyLabel(label);
      try {
        const res = await fn();
        if (res.success) {
          showToast(okText ?? t("{v0}完成", { v0: (label) }), "ok");
        } else {
          showToast(friendlyFailure(label, res.output, res.friendly), "error");
        }
        if (refresh) setTick((t) => t + 1);
        return res;
      } catch (e) {
        showToast(cleanErrorText(e, t("{v0}失败", { v0: (label) })), "error");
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

  useEffect(() => {
    try {
      localStorage.setItem("gitnest.log.density", logDensity);
      localStorage.setItem("gitnest.log.showAuthor", showAuthorCol ? "1" : "0");
      localStorage.setItem("gitnest.log.showDate", showDateCol ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [logDensity, showAuthorCol, showDateCol]);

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
        if (!cancelled) showToast(t("读取提交日志失败：{v0}", { v0: (errorMessage(e)) }), "error");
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
    setBodyExpanded(false);
    api
      .getCommitDetail(root, selectedOid, null)
      .then((d) => {
        if (cancelled) return;
        setCommitDetail(d);
        setSelectedCommitFile(d.files[0]?.path ?? null);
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
    () => void runOp(t("获取远程更新"), () => api.fetchRepo(root), t("已获取远程更新")),
    [runOp, root]
  );

  const doPull = useCallback(
    (mode: "merge" | "rebase" | "ff-only" = "merge") => {
      const label = mode === "rebase" ? t("拉取并变基") : mode === "ff-only" ? t("拉取（仅快进）") : t("拉取");
      void runOp(label, () => api.pullRepo(root, mode), t("{v0}完成", { v0: (label) }));
    },
    [runOp, root]
  );

  const doPush = useCallback(
    (force = false) => {
      if (force) {
        setConfirm({
          title: t("强制推送（安全模式）"),
          message:
            t("将使用 --force-with-lease 安全强推当前分支。若远程在你获取更新后又有了新提交，推送会被拒绝以保护他人工作。仅在没有上游分支或推送被拒绝时使用。确定继续吗？"),
          confirmLabel: t("强制推送"),
          danger: true,
          onConfirm: () => {
            void runOp(t("强制推送"), () => api.pushRepo(root, "force"), t("已强制推送"));
          },
        });
        return;
      }
      const hasUpstream = Boolean(status?.upstream);
      const label = hasUpstream ? t("推送当前分支") : t("首次推送并设置上游分支");
      void runOp(
        label,
        () => api.pushRepo(root, hasUpstream ? "default" : "set-upstream"),
        hasUpstream ? t("推送成功") : t("推送成功，已自动关联上游分支")
      );
    },
    [runOp, root, status?.upstream]
  );

  const doCheckout = useCallback(
    (name: string) => {
      void runOp(t("切换到分支{v0}", { v0: (name) }), () => api.checkoutBranch(root, name), t("已切换到分支{v0}", { v0: (name) }));
    },
    [runOp, root]
  );

  const checkoutRemoteBranch = useCallback(
    (b: BranchInfo) => {
      const shortName = b.name.includes("/") ? b.name.slice(b.name.indexOf("/") + 1) : b.name;
      const localExists = branches?.locals.some((l) => l.name === shortName);
      if (localExists) {
        setConfirm({
          title: t("切换到已有本地分支？"),
          message: t("本地已存在同名分支{v0}。你可以直接切换到该本地分支，或基于{v1}强制创建一个新名称的跟踪分支。", { v0: (shortName), v1: (b.name) }),
          confirmLabel: t("切换到{v0}", { v0: (shortName) }),
          onConfirm: () => doCheckout(shortName),
        });
        return;
      }
      void runOp(
        t("检出远程分支{v0}", { v0: (b.name) }),
        () => api.createBranch(root, shortName, b.name, true),
        t("已基于{v0}创建并切换到本地分支{v1}", { v0: (b.name), v1: (shortName) })
      );
    },
    [branches?.locals, doCheckout, runOp, root]
  );

  const doMerge = useCallback(
    (name: string) => {
      const cur = status?.branch ?? t("当前分支");
      setConfirm({
        title: t("合并分支"),
        message: t("确定将{v0}合并到当前分支{v1}吗？", { v0: (name), v1: (cur) }),
        confirmLabel: t("合并"),
        onConfirm: () => void runOp(t("合并{v0}", { v0: (name) }), () => api.mergeBranch(root, name), t("已合并{v0}", { v0: (name) })),
      });
    },
    [runOp, root, status?.branch]
  );

  const doRebase = useCallback(
    (name: string) => {
      const cur = status?.branch ?? t("当前分支");
      setConfirm({
        title: t("变基"),
        message: t("确定将当前分支{v0}变基到{v1}吗？变基会重写当前分支上尚未推送的提交历史。", { v0: (cur), v1: (name) }),
        confirmLabel: t("开始变基"),
        onConfirm: () => void runOp(t("变基到{v0}", { v0: (name) }), () => api.rebaseBranch(root, name), t("已变基到{v0}", { v0: (name) })),
      });
    },
    [runOp, root, status?.branch]
  );

  const doReset = useCallback(
    (oid: string, mode: "soft" | "mixed" | "hard") => {
      if (mode !== "hard") {
        void runOp(t("重置分支"), () => api.resetTo(root, oid, mode), mode === "soft" ? t("已软重置（更改保留在暂存区与工作区）") : t("已混合重置（更改保留在工作区）"));
        return;
      }
      setConfirm({
        title: t("硬重置到{v0}", { v0: (oid.slice(0, 8)) }),
        message: t("当前分支将硬重置（--hard）到提交{v0}。\n暂存区和工作区所有未提交的更改都将被丢弃，此操作不可撤销！", { v0: (oid.slice(0, 8)) }),
        confirmLabel: t("确认硬重置"),
        danger: true,
        onConfirm: () => void runOp(t("硬重置分支"), () => api.resetTo(root, oid, mode), t("已硬重置当前分支")),
      });
    },
    [runOp, root]
  );

  const openResetModeForm = useCallback(
    (oid: string) => {
      setForm({
        title: t("重置当前分支"),
        subtitle: t("目标提交：{v0}", { v0: (oid.slice(0, 8)) }),
        fields: [
          {
            key: "mode",
            label: t("选择重置方式"),
            type: "radio",
            initial: "mixed",
            options: [
              { value: "soft", label: t("软重置（--soft）：只移动分支指针，暂存区和工作区完全不动") },
              { value: "mixed", label: t("混合重置（--mixed）：移动分支指针并清空暂存区，工作区修改保留") },
              { value: "hard", label: t("硬重置（--hard）：彻底丢弃暂存区和工作区的未提交更改") },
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
        title: t("删除本地分支"),
        message: t("确定删除本地分支{v0}吗？已合并的分支会直接删除；未合并的分支默认拒绝删除。", { v0: (name) }),
        confirmLabel: t("删除"),
        danger: true,
        checkboxLabel: t("强制删除（即使存在尚未合并的提交）"),
        onConfirm: (force) => {
          void runOp(t("删除分支"), () => api.deleteBranch(root, name, force), t("已删除分支{v0}", { v0: (name) }));
        },
      });
    },
    [runOp, root]
  );

  const doRenameBranch = useCallback(
    (b: BranchInfo) => {
      setPrompt({
        title: t("重命名分支"),
        label: t("将分支{v0}重命名为", { v0: (b.name) }),
        initial: b.name,
        onSubmit: (next) => {
          void runOp(t("重命名分支"), () => api.renameBranch(root, b.name, next), t("已重命名为{v0}", { v0: (next) }));
        },
      });
    },
    [runOp, root]
  );

  const doCreateBranch = useCallback(
    (start: string | null, label: string) => {
      setPrompt({
        title: t("新建分支"),
        label: start ? t("基于{v0}创建新分支", { v0: (label) }) : t("输入新分支名称（基于当前 HEAD）"),
        placeholder: "feature/my-feature",
        onSubmit: (name) => {
          void runOp(t("创建分支"), () => api.createBranch(root, name, start, true), t("已创建并切换到分支{v0}", { v0: (name) }));
        },
      });
    },
    [runOp, root]
  );

  const doCreateTag = useCallback(
    (oid: string) => {
      setPrompt({
        title: t("创建标签"),
        label: t("在提交{v0}上创建标签", { v0: (oid.slice(0, 8)) }),
        placeholder: "v1.0.0",
        onSubmit: (name) => {
          void runOp(t("创建标签"), () => api.createTag(root, name, oid), t("已创建标签{v0}", { v0: (name) }));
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
      showToast(t("请填写提交信息"), "info");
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
        showToast(patches.length > 0 ? t("已提交所选差异块") : t("提交成功"), "ok");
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
        showToast(res.friendly || t("提交未完成，请查看控制台"), "error");
      }
    } catch (e) {
      showToast(t("提交失败：{v0}", { v0: (errorMessage(e)) }), "error");
    } finally {
      setCommitting(false);
      setBusy(false);
      setBusyLabel(null);
    }
  };

  const doCommitStaged = async (andPush: boolean) => {
    if (!commitMessage.trim()) {
      showToast(t("请填写提交信息"), "info");
      return;
    }
    setCommitting(true);
    try {
      const res = await api.commitIndex(root, commitMessage, amend);
      if (res.success) {
        showToast(amend ? t("已修订上次提交") : t("提交成功"), "ok");
        setCommitMessage("");
        setAmend(false);
        if (andPush) doPush(false);
        else setTick((t) => t + 1);
      } else {
        showToast(res.friendly || t("提交未完成，请查看控制台"), "error");
      }
    } catch (e) {
      showToast(t("提交失败：{v0}", { v0: (errorMessage(e)) }), "error");
    } finally {
      setCommitting(false);
    }
  };

  const stagePaths = async (paths: string[], okMsg?: string) => {
    if (paths.length === 0) return;
    await runOp(t("暂存文件"), () => api.stageFiles(root, paths), okMsg ?? t("已暂存{v0}个文件", { v0: (paths.length) }));
  };

  const unstagePaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    await runOp(t("取消暂存"), () => api.unstageFiles(root, paths), t("已取消暂存{v0}个文件", { v0: (paths.length) }));
  };

  const discardPaths = (paths: string[]) => {
    if (paths.length === 0) return;
    const untrackedPaths = paths.filter((p) => {
      const e = entries.find((x) => x.path === p);
      return e?.kind === "untracked";
    });
    const trackedPaths = paths.filter((p) => !untrackedPaths.includes(p));
    setConfirm({
      title: t("放弃更改"),
      message:
        untrackedPaths.length > 0
          ? t("确定放弃选中的{v0}个文件的更改吗？其中{v1}个是未跟踪文件，放弃将从磁盘删除且无法恢复！", { v0: (paths.length), v1: (untrackedPaths.length) })
          : t("确定放弃选中的{v0}个文件在工作区中的更改吗？\n文件将恢复为暂存区（若有暂存）或 HEAD 的内容，已暂存的更改不会被清除。", { v0: (paths.length) }),
      files: paths,
      confirmLabel: untrackedPaths.length > 0 ? t("放弃并删除未跟踪文件") : t("放弃更改"),
      danger: true,
      onConfirm: async (removeUntracked) => {
        if (trackedPaths.length > 0) {
          await runOp(t("放弃工作区更改"), () => api.discardFiles(root, trackedPaths, false), t("已恢复所选文件"));
        }
        if (untrackedPaths.length > 0) {
          if (removeUntracked) {
            await runOp(t("删除未跟踪文件"), () => api.discardFiles(root, untrackedPaths, true), t("已删除所选未跟踪文件"));
          } else {
            showToast(t("已保留未跟踪文件"), "info");
          }
        }
      },
      checkboxLabel: untrackedPaths.length > 0 ? t("同时删除未跟踪文件（默认不勾选则保留它们）") : undefined,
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
        label: `${b.name}${b.worktreePath ? t("（已在工作树检出）") : b.current ? t("（当前工作树）") : ""}`,
      }));

      setForm({
        title: t("新建工作树"),
        subtitle: t("工作树让你在同一仓库的不同目录同时检出多个分支，互不干扰。"),
        fields: [
          {
            key: "mode",
            label: t("创建方式"),
            type: "radio",
            initial: preset?.mode ?? "new",
            options: [
              { value: "new", label: t("创建新分支并检出（推荐）") },
              { value: "existing", label: t("检出已有本地分支（未在其他工作树检出）") },
              { value: "detach", label: t("按提交 / 标签 / 分支游离检出（不创建分支）") },
            ],
          },
          {
            key: "branch",
            label: t("新分支名称"),
            type: "text",
            placeholder: t("例如 feature/login"),
            initial: defaultBranch,
            showIf: (v) => v.mode === "new",
          },
          {
            key: "existingBranch",
            label: t("选择已有本地分支"),
            type: "select",
            options: localOpts.length
              ? [{ value: "", label: t("请选择要检出的本地分支…") }, ...localOpts]
              : [{ value: "", label: t("（暂无本地分支）") }],
            showIf: (v) => v.mode === "existing",
          },
          {
            key: "start",
            label: preset?.start ? t("起点引用") : t("起点（提交哈希、分支或标签，留空则基于当前 HEAD）"),
            type: "text",
            placeholder: t("留空使用当前分支最新提交"),
            initial: preset?.start ?? "",
            showIf: (v) => v.mode !== "existing",
          },
          {
            key: "dest",
            label: t("工作树目录路径"),
            type: "text",
            initial: defaultDest,
            placeholder: t("输入目录路径，支持 ~/ 开头"),
            browseDirectory: true,
            hint: t("目标目录应为空目录或尚不存在；可以使用 ~/ 开头的家目录路径。"),
          },
          {
            key: "openAfter",
            label: t("创建完成后在当前窗口中打开此工作树（作为新标签页）"),
            type: "checkbox",
            initial: true,
            showIf: () => true,
          },
        ],
        actions: [
          { id: "create", label: t("创建工作树"), primary: true },
          { id: "new-window", label: t("创建并在新窗口打开") },
        ],
        validate: (v) => {
          const dest = String(v.dest ?? "").trim();
          if (!dest) return t("请填写工作树目录路径");
          if (v.mode === "new" && !String(v.branch ?? "").trim()) return t("请填写新分支名称");
          if (v.mode === "existing" && !String(v.existingBranch ?? "")) return t("请选择已有本地分支");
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
            const res = await runOp(t("创建工作树"), () => api.addWorktree(root, dest, mode, branch, start), t("工作树创建成功"));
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
        setBusyLabel(t("移除工作树"));
        try {
          const res = await api.removeWorktree(root, wt.path, false);
          if (res.success) {
            showToast(t("已移除工作树"), "ok");
            setTick((t) => t + 1);
            return;
          }
          setConfirm({
            title: t("普通移除失败，是否强制移除？"),
            message: t("{v0}。\n\n如果工作树中有未提交或未跟踪的文件，或目录已被手动删除，普通移除会被拒绝。强制移除会删除整个工作树目录，未提交更改将永久丢失。确定继续吗？", { v0: (friendlyFailure(t("移除工作树"), res.output, res.friendly)) }),
            files: [wt.path],
            confirmLabel: t("强制移除"),
            danger: true,
            onConfirm: () => {
              void runOp(t("强制移除工作树"), () => api.removeWorktree(root, wt.path, true), t("已强制移除工作树"));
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
    return logData.commits.filter((c) => {
      if (authorFilter && c.author !== authorFilter) return false;
      if (!q) return true;
      return (
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.short.toLowerCase().includes(q) ||
        c.refs.some((r) => r.name.toLowerCase().includes(q))
      );
    });
  }, [logData, filter, authorFilter]);

  const graphByOid = useMemo(() => {
    const m = new Map<string, GraphRow>();
    logData?.commits.forEach((c, i) => {
      const g = logData.graph[i];
      if (g) m.set(c.oid, g);
    });
    return m;
  }, [logData]);

  const uniqueAuthors = useMemo(() => {
    const m = new Map<string, { name: string; email: string; count: number }>();
    (logData?.commits ?? []).forEach((c) => {
      const cur = m.get(c.author);
      if (cur) cur.count += 1;
      else m.set(c.author, { name: c.author, email: c.email, count: 1 });
    });
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [logData]);

  const commitDiffStats = useMemo(() => {
    if (!commitDiff || commitDiff.binary) return null;
    const p = parseDiff(commitDiff.text);
    return { add: p.add, del: p.del };
  }, [commitDiff]);

  const selectCommit = (oid: string) => {
    const h = navHistRef.current;
    if (h.items[h.pos] !== oid) {
      if (h.items.length === 0 && selectedOid && selectedOid !== oid) {
        h.items = [selectedOid];
        h.pos = 0;
      }
      const next = [...h.items.slice(0, h.pos + 1), oid];
      h.items = next.length > 100 ? next.slice(next.length - 100) : next;
      h.pos = h.items.length - 1;
      setNavTick((n) => n + 1);
    }
    setSelectedOid(oid);
  };

  const navBackCommit = () => {
    const h = navHistRef.current;
    if (h.pos > 0) {
      h.pos -= 1;
      setNavTick((n) => n + 1);
      setSelectedOid(h.items[h.pos]);
    }
  };

  const navForwardCommit = () => {
    const h = navHistRef.current;
    if (h.pos >= 0 && h.pos < h.items.length - 1) {
      h.pos += 1;
      setNavTick((n) => n + 1);
      setSelectedOid(h.items[h.pos]);
    }
  };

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
        void runOp(t("首次推送并设置上游分支"), () => api.pushRepo(root, "set-upstream"), t("推送成功，已关联上游分支"));
        break;
      case "checkout":
        if (msg.value) doCheckout(msg.value);
        break;
      case "checkoutRemote":
        if (msg.value) {
          const rb = branches?.remotes.find((b) => b.name === msg.value);
          if (rb) checkoutRemoteBranch(rb);
        }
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
      if (menu || prompt || confirm || form || conflictFile || document.querySelector('[data-popover-panel]')) return;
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
        selectCommit(oid);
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

  useEffect(() => {
    setMenu(null);
  }, [view, root]);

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
          <h2>{t("无法打开该仓库")}</h2>
          <p className="muted">{t("路径：{v0}", { v0: (root) })}</p>
          <div className="error-box" style={{ maxWidth: 560, margin: "8px auto" }}>
            {repoError}
          </div>
          <div className="action-row center" style={{ marginTop: 16 }}>
            <button onClick={refreshAll}>{t("重新尝试")}</button>
            <button className="primary" onClick={onCloseSelf}>{t("关闭此标签页")}</button>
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
            { label: t("解决冲突…"), action: () => setConflictFile(e.path) },
            { separator: true },
          ]
        : []),
      {
        label: t("暂存所选文件"),
        disabled: e.conflict,
        action: () =>
          void stagePaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: t("取消暂存所选文件"),
        disabled: e.conflict || badgeKind === "unstaged",
        action: () =>
          void unstagePaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: t("放弃更改…"),
        danger: true,
        disabled: e.conflict,
        action: () =>
          discardPaths(selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path]),
      },
      {
        label: t("忽略此未跟踪文件…"),
        disabled: e.kind !== "untracked",
        action: () => {
          const targets =
            selectedChanges.has(e.path) && selectedChanges.size > 1 ? Array.from(selectedChanges) : [e.path];
          setConfirm({
            title: t("忽略未跟踪文件"),
            message: t("确定忽略所选{v0}个未跟踪文件吗？\n规则会追加到仓库的 .git/info/exclude，仅对当前这台机器生效，不会修改或提交项目里的 .gitignore 文件。", { v0: (targets.length) }),
            confirmLabel: t("忽略"),
            onConfirm: () => void runOp(t("忽略文件"), () => api.ignoreFiles(root, targets), t("已写入忽略规则")),
          });
        },
      },
      { separator: true },
      {
        label: t("查看此文件的完整历史"),
        action: () => {
          setFileFilter(e.path);
          setView("log");
        },
      },
      {
        label: t("复制文件路径"),
        action: () => {
          void navigator.clipboard.writeText(e.path);
          showToast(t("已复制文件路径"), "info");
        },
      },
      {
        label: t("在访达中显示"),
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
          if (commitMode=== "changelist") {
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
        {isStagedEntry(e) && badgeKind === "auto" && <span className="staged-tag">{t("已暂存")}</span>}
        {fileHunkCount > 0 && <span className="hunk-count-pill">{t("已选{v0}块", { v0: (fileHunkCount) })}</span>}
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
    const primaryLabel = amend ? (isStagedMode ? t("修订提交（暂存区）") : t("修订提交")) : t("提交（{v0}个文件）", { v0: (selectedCount) });

    return (
      <div className="commit-form" style={{ height: commitFormH }}>
        <div className="commit-form-head">
          <span className="commit-form-title">{amend ? t("修订上次提交") : t("提交更改")}</span>
          {totalHunks > 0 && (
            <button
              className="link-btn"
              title={t("清除已勾选的差异块，恢复为按整个文件提交")}
              onClick={() => setHunkSelection({})}
            >{t("清除{v0}个所选差异块", { v0: (totalHunks) })}</button>
          )}
        </div>
        <textarea
          className="commit-textarea"
          placeholder={totalHunks > 0 ? t("将仅提交勾选的{v0}个差异块…", { v0: (totalHunks) }) : t("输入提交信息（⌘Enter 提交）")}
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
          <label className="check-label" title={t("将当前更改并入上一次提交（会改写提交哈希）")}>
            <input
              type="checkbox"
              className="checkbox"
              checked={amend}
              onChange={(e) => {
                setAmend(e.target.checked);
              }}
            />
            <span>{t("修订上次提交")}</span>
          </label>
          <div className="spacer" />
          <button
            disabled={submitDisabled}
            title={t("提交到本地仓库（快捷键 ⌘Enter）")}
            onClick={() => void (isStagedMode ? doCommitStaged(false) : doCommitChangelist(false))}
          >
            {committing ? t("提交中…") : primaryLabel}
          </button>
          <button
            className="primary"
            disabled={submitDisabled}
            title={t("提交到本地仓库，然后推送到远程")}
            onClick={() => void (isStagedMode ? doCommitStaged(true) : doCommitChangelist(true))}
          >{t("提交并推送")}</button>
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
                  title={t("变更列表：勾选要提交的文件")}
                >{t("变更列表")}</button>
                <button
                  className={`seg-btn ${commitMode === "staging" ? "active" : ""}`}
                  onClick={() => setCommitMode("staging")}
                  title={t("暂存区：上半已暂存，下半未暂存")}
                >{t("暂存区")}</button>
              </div>
              <div className="panel-header-actions">
                {commitMode === "changelist" && (
                  <>
                    <button
                      className={`icon-btn ${treeGrouped ? "active" : ""}`}
                      title={treeGrouped ? t("切换为平铺显示") : t("按目录分组显示")}
                      onClick={() => setTreeGrouped((v) => !v)}
                    >
                      <Icon name={treeGrouped ? "tree" : "flat"} size={15} />
                    </button>
                    <button
                      className="link-btn"
                      onClick={() => setUnchecked(allChecked ? new Set(checkableEntries.map((e) => e.path)) : new Set())}
                    >
                      {allChecked ? t("取消全选") : t("全选")}
                    </button>
                  </>
                )}
              </div>
            </div>

            {conflicts.length > 0 && (
              <div className="conflict-banner">
                <Icon name="warning" size={14} />
                <span>{t("{v0}个文件存在冲突，解决后才能提交", { v0: (conflicts.length) })}</span>
              </div>
            )}

            <div className="change-scroll">
              {entries.length === 0 ? (
                <div className="empty-state small">{t("工作区干净，没有未提交的更改")}</div>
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
                          <span className="dir-title">{g.dir || t("根目录")}</span>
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
                      <span>{t("已暂存（{v0}）", { v0: (stagedList.length) })}</span>
                      <div className="spacer" />
                      <button
                        className="link-btn"
                        disabled={stagedList.length === 0}
                        onClick={() => void unstagePaths(stageSelPaths("staged"))}
                      >{t("全部取消暂存")}</button>
                    </div>
                    {stagedList.length === 0 ? (
                      <div className="stage-empty">{t("暂存区为空")}</div>
                    ) : (
                      stagedList.map((e) => renderChangeRow(e, "staged"))
                    )}
                  </div>
                  <div className="stage-section">
                    <div className="stage-section-head">
                      <span>{t("未暂存（{v0}）", { v0: (unstagedList.length) })}</span>
                      <div className="spacer" />
                      <button
                        className="link-btn"
                        disabled={unstagedList.length === 0}
                        onClick={() => void stagePaths(stageSelPaths("unstaged"))}
                      >{t("全部暂存")}</button>
                    </div>
                    {unstagedList.length === 0 ? (
                      <div className="stage-empty">{t("没有未暂存的修改")}</div>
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
              return <div className="diff-empty">{t("选择左侧文件以查看差异")}</div>;
            }
            if (curEntry.conflict) {
              return (
                <div className="diff-empty col">
                  <div className="hero-icon warn small-icon">
                    <Icon name="warning" size={22} />
                  </div>
                  <p className="conflict-file-title">{curEntry.path}</p>
                  <p className="muted small">{t("该文件存在未解决的冲突，需选择保留哪一侧的内容")}</p>
                  <button className="primary" onClick={() => setConflictFile(curEntry.path)}>{t("打开冲突解决工具")}</button>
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
                      ? t("工作区与 HEAD 对比")
                      : isStagedView
                        ? t("已暂存（对比 HEAD）")
                        : curEntry.kind === "untracked"
                          ? t("未跟踪文件内容")
                          : t("未暂存（对比暂存区）")}
                  </span>
                  <div className="spacer" />
                  {commitMode === "staging" ? (
                    isStagedView ? (
                      <button
                        disabled={busy}
                        onClick={() => void unstagePaths([curEntry.path])}
                      >{t("取消暂存此文件")}</button>
                    ) : (
                      <button disabled={busy} onClick={() => void stagePaths([curEntry.path])}>{t("暂存此文件")}</button>
                    )
                  ) : (
                    <>
                      <button
                        disabled={busy || (curEntry.index === "." && curEntry.kind !== "untracked")}
                        onClick={() => void unstagePaths([curEntry.path])}
                        title={t("将已暂存的改动移出暂存区（保留工作区修改）")}
                      >{t("取消暂存")}</button>
                      <button disabled={busy} onClick={() => void stagePaths([curEntry.path])}>{t("暂存")}</button>
                    </>
                  )}
                  <button className="ghost" disabled={busy} onClick={() => discardPaths([curEntry.path])}>{t("放弃更改")}</button>
                  <button
                    className={`icon-btn ${sideBySide ? "active" : ""}`}
                    title={sideBySide ? t("切换为单栏差异") : t("切换为左右双栏差异")}
                    onClick={onToggleSideBySide}
                  >
                    <Icon name={sideBySide ? "unified" : "split"} size={15} />
                  </button>
                </div>
                {commitMode === "changelist" && (
                  <div className="hunk-tip-bar">
                    <span>{t("勾选差异块前的复选框可只提交部分修改（未跟踪文件按整文件提交）")}</span>
                    {activeHunkKeys.size > 0 && <span className="chip blue">{t("已勾选当前文件{v0}块", { v0: (activeHunkKeys.size) })}</span>}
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
                        ? { label: t("取消暂存此差异块") }
                        : { label: t("暂存此差异块") }
                      : null
                  }
                  onHunkAction={(patch) => {
                    if (commitMode !== "staging") return;
                    if (isStagedView) void applyHunk(patch, "index", true, t("已取消暂存该差异块"));
                    else void applyHunk(patch, "index", false, t("已暂存该差异块"));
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
    const wipHasConflict = (status?.entries ?? []).some((e) => e.conflict);
    const rowH = logDensity === "compact" ? 24 : 30;
    const effShowAuthor = showAuthorCol && logLeftW >= 468;
    const effShowDate = showDateCol && logLeftW >= 378;
    const gridCols = ["minmax(0, 1fr)", effShowAuthor ? "104px" : "", effShowDate ? "92px" : "", "66px"]
      .filter(Boolean)
      .join(" ");

    const refFilterLabel = branchFilter
      ? branchFilter === "__head__"
        ? t("分支：{v0}", { v0: (currentBranchName ?? "HEAD") })
        : branchFilter
      : t("全部分支与引用");

    const openLogDisplayMenu = (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setMenu({
        x: rect.right - 230,
        y: rect.bottom + 4,
        items: [
          { label: t("显示作者列"), checked: showAuthorCol, action: () => setShowAuthorCol((v) => !v) },
          { label: t("显示日期列"), checked: showDateCol, action: () => setShowDateCol((v) => !v) },
          { separator: true },
          { label: t("紧凑行高（24px）"), checked: logDensity === "compact", action: () => setLogDensity("compact") },
          {
            label: t("舒适行高（30px）"),
            checked: logDensity === "comfortable",
            action: () => setLogDensity("comfortable"),
          },
          { separator: true },
          {
            label: t("重置日志栏宽为默认"),
            action: () => {
              setLogLeftW(defaultLogTableW);
              setDetailFilesW(288);
            },
          },
        ],
      });
    };

    const renderRefPill = (r: RefChip) => (
      <span
        key={`${r.kind}-${r.name}`}
        className={`ref-chip ${r.kind} ${r.head ? "head" : ""}`}
        title={r.kind === "tag" ? t("标签{v0}", { v0: (r.name) }) : t("分支{v0}", { v0: (r.name) })}
      >
        {r.kind === "tag" && <Icon name="tag" size={9} />}
        {r.kind === "local" && !r.head && <Icon name="branch" size={9} />}
        <span className="ref-chip-text">{r.name}</span>
      </span>
    );

    const renderCommitFileRow = (f: CommitFile) => {
      const { dir, name } = splitPath(f.path);
      return (
        <div
          key={f.path}
          className={`commit-file-row ${selectedCommitFile === f.path ? "selected" : ""}`}
          title={t("{v0}（点击预览差异，再次点击显示全部文件差异）", { v0: (f.path) })}
          onClick={() => setSelectedCommitFile((prev) => (prev === f.path ? null : f.path))}
          onContextMenu={(e) =>
            openMenu(e, [
              { label: t("查看整个提交差异"), action: () => setSelectedCommitFile(null) },
              { label: t("查看此文件完整历史"), action: () => setFileFilter(f.path) },
              { separator: true },
              { label: t("复制文件路径"), action: () => void navigator.clipboard.writeText(f.path) },
              { label: t("在访达中显示"), action: () => void api.revealInFinder(root, f.path) },
            ])
          }
        >
          <span className={`status-badge ${statusBadgeClass(f.status)}`}>{f.status}</span>
          <span className="change-file-name">{name}</span>
          {dir && <span className="change-file-dir">{dir}</span>}
        </div>
      );
    };

    const renderCommitFilesBody = () => {
      const files = commitDetail?.files ?? [];
      if (files.length === 0) return <div className="empty-state tiny">{t("无文件变更")}</div>;
      if (!commitTreeGrouped) return files.map((f) => renderCommitFileRow(f));
      const map = new Map<string, CommitFile[]>();
      files.forEach((f) => {
        const { dir } = splitPath(f.path);
        const key = dir || t("根目录");
        const arr = map.get(key) ?? [];
        arr.push(f);
        map.set(key, arr);
      });
      return [...map.entries()].map(([dir, list]) => (
        <div key={dir} className="commit-dir-group">
          <div className="commit-dir-group-head" title={dir}>
            <Icon name="folder" size={11} />
            <span>{dir}</span>
          </div>
          {list.map((f) => renderCommitFileRow(f))}
        </div>
      ));
    };

    const selectedFileObj = selectedCommitFile
      ? commitDetail?.files.find((f) => f.path === selectedCommitFile)
      : undefined;
    const selectedSplit = selectedCommitFile ? splitPath(selectedCommitFile) : null;
    const hasAnyFilter = Boolean(filter || branchFilter || authorFilter || fileFilter);

    return (
      <div className="log-view-shell">
        {/* Unified top filter bar (Fork / GitLens / IDEA style) */}
        <div className="log-topbar">
          <button
            ref={refFilterBtnRef}
            type="button"
            className={`filter-chip-btn ${branchFilter ? "active" : ""}`}
            title={t("按分支或引用范围筛选日志")}
            onClick={() => setRefFilterOpen((o) => !o)}
          >
            <Icon name="branch" size={13} />
            <span className="filter-chip-label">{refFilterLabel}</span>
            <Icon name="chevron-down" size={11} />
          </button>
          <LogRefFilterPopover
            open={refFilterOpen}
            onClose={() => setRefFilterOpen(false)}
            anchorRef={refFilterBtnRef}
            branchFilter={branchFilter}
            onSelect={(v) => {
              setBranchFilter(v);
              setRefFilterOpen(false);
            }}
            branches={branches}
            currentBranchName={currentBranchName}
          />

          <button
            ref={authorFilterBtnRef}
            type="button"
            className={`filter-chip-btn ${authorFilter ? "active" : ""}`}
            title={t("按作者筛选提交")}
            onClick={() => setAuthorFilterOpen((o) => !o)}
          >
            <Icon name="user" size={13} />
            <span className="filter-chip-label">{authorFilter || t("全部作者")}</span>
            <Icon name="chevron-down" size={11} />
          </button>
          <LogAuthorFilterPopover
            open={authorFilterOpen}
            onClose={() => setAuthorFilterOpen(false)}
            anchorRef={authorFilterBtnRef}
            authorFilter={authorFilter}
            onSelect={(name) => {
              setAuthorFilter(name);
              setAuthorFilterOpen(false);
            }}
            authors={uniqueAuthors}
          />

          <div className="search-box log-topbar-search">
            <Icon name="search" size={13} className="search-icon" />
            <input
              className="log-search-input"
              placeholder={t("搜索提交说明、作者、哈希或分支（⌘F）")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {filter && (
              <button className="icon-btn tiny-btn" type="button" title={t("清除搜索")} onClick={() => setFilter("")}>
                <Icon name="close" size={12} />
              </button>
            )}
          </div>

          {fileFilter && (
            <div className="file-filter-chip topbar-file-chip">
              <span className="file-filter-text" title={fileFilter}>{t("文件：{v0}", { v0: (fileFilter) })}</span>
              <button className="icon-btn tiny-btn" type="button" title={t("取消文件历史筛选")} onClick={() => setFileFilter(null)}>
                <Icon name="close" size={12} />
              </button>
            </div>
          )}

          {hasAnyFilter && (
            <button
              type="button"
              className="link-btn clear-filters-btn"
              onClick={() => {
                setFilter("");
                setBranchFilter("");
                setAuthorFilter("");
                setFileFilter(null);
              }}
            >{t("清除筛选")}</button>
          )}

          <div className="spacer" />
          <span className="log-count-hint">{t("{v0}条提交", { v0: (filteredCommits.length) })}</span>
          <button
            type="button"
            className="icon-btn"
            title={t("显示选项（列与行高）")}
            onClick={openLogDisplayMenu}
          >
            <Icon name="columns" size={15} />
          </button>
          <button type="button" className="icon-btn" title={t("刷新日志 (⌘R)")} onClick={refreshAll}>
            <Icon name="refresh" size={14} />
          </button>
        </div>

        {/* Three resizable panes: Commit Table | Commit Inspector | Diff Preview */}
        <div className="log-three-col">
          <div className="log-pane-table" style={{ width: logLeftW }}>
            <div className="log-table-head" style={{ gridTemplateColumns: gridCols }}>
              <span className="lth-main">{t("提交说明")}</span>
              {effShowAuthor && <span className="lth-author">{t("作者")}</span>}
              {effShowDate && <span className="lth-date">{t("日期")}</span>}
              <span className="lth-hash">{t("哈希")}</span>
            </div>

            <div className="log-list log-table-list">
              {!branchFilter && !fileFilter && !filter && !authorFilter && (status?.entries.length ?? 0) > 0 && (
                <div
                  className="log-wip-row"
                  style={{ height: rowH, gridTemplateColumns: gridCols }}
                  title={t("存在未提交更改，点击前往提交视图处理")}
                  onClick={() => setView("commit")}
                >
                  <div className="ltc-main">
                    <span className="wip-graph-spacer" />
                    <span className={`ref-chip wip ${wipHasConflict ? "danger" : ""}`}>
                      {wipHasConflict ? t("冲突处理中") : t("未提交更改")}
                    </span>
                    <span className="log-subject muted">{t("{v0}个文件待提交", { v0: (status?.entries.length ?? 0) })}</span>
                  </div>
                  {effShowAuthor && <div className="ltc-author">—</div>}
                  {effShowDate && <div className="ltc-date">—</div>}
                  <div className="ltc-hash">—</div>
                </div>
              )}

              {logLoading && !logData ? (
                <div className="empty-state small">{t("正在加载提交日志…")}</div>
              ) : filteredCommits.length === 0 ? (
                <div className="empty-state small">{hasAnyFilter ? t("没有匹配筛选条件的提交") : t("暂无提交")}</div>
              ) : (
                filteredCommits.map((c) => {
                  const gRow = graphByOid.get(c.oid);
                  const selected = c.oid === selectedOid;
                  const isHeadCommit = c.refs.some((r) => r.head && r.kind === "local");
                  const sortedRefs = sortRefsForRow(c.refs);
                  const shownRefs = sortedRefs.slice(0, 2);
                  const extraRefs = sortedRefs.length - shownRefs.length;
                  const checkoutableBranch = c.refs.find((r) => r.kind === "local" && r.name !== currentBranchName)?.name;
                  const ctxItems: MenuItem[] = [
                    ...(checkoutableBranch
                      ? [{ label: t("检出分支{v0}", { v0: (checkoutableBranch) }), action: () => doCheckout(checkoutableBranch) }, { separator: true }]
                      : []),
                    { label: t("基于此提交新建分支…"), action: () => doCreateBranch(c.oid, c.short) },
                    { label: t("在此提交创建标签…"), action: () => doCreateTag(c.oid) },
                    { separator: true },
                    {
                      label: t("拣选此提交到当前分支"),
                      disabled: mergeBlocked,
                      action: () =>
                        void runOp(t("拣选提交"), () => api.cherryPick(root, c.oid), t("已拣选提交{v0}", { v0: (c.short) })),
                    },
                    {
                      label: t("还原此提交（生成反向提交）"),
                      disabled: mergeBlocked,
                      action: () =>
                        void runOp(t("还原提交"), () => api.revertCommit(root, c.oid), t("已还原提交{v0}", { v0: (c.short) })),
                    },
                    { separator: true },
                    { label: t("按作者筛选：{v0}", { v0: (c.author) }), action: () => setAuthorFilter(c.author) },
                    { label: t("复制提交哈希"), shortcut: c.short, action: () => void navigator.clipboard.writeText(c.oid) },
                    { label: t("复制提交说明"), action: () => void navigator.clipboard.writeText(c.subject) },
                    { separator: true },
                    { label: t("软重置到此提交（保留暂存区与工作区）"), action: () => doReset(c.oid, "soft") },
                    { label: t("混合重置到此提交（清空暂存区）"), action: () => doReset(c.oid, "mixed") },
                    { label: t("硬重置到此提交（丢弃未提交更改）"), danger: true, action: () => doReset(c.oid, "hard") },
                  ];
                  return (
                    <div
                      key={c.oid}
                      data-oid={c.oid}
                      className={`log-row log-table-row ${selected ? "selected" : ""}`}
                      style={{ height: rowH, gridTemplateColumns: gridCols }}
                      onClick={() => selectCommit(c.oid)}
                      onContextMenu={(e) => openMenu(e, ctxItems)}
                    >
                      <div className="ltc-main">
                        {gRow ? (
                          <div className="graph-cell-wrap" style={{ flexShrink: 0 }}>
                            <GraphCell
                              row={gRow}
                              maxLane={logData?.maxLane ?? 0}
                              selected={selected}
                              height={rowH}
                              isHead={isHeadCommit}
                            />
                          </div>
                        ) : (
                          <div className="graph-placeholder" style={{ width: 24, height: rowH, flexShrink: 0 }} />
                        )}
                        {shownRefs.length > 0 && (
                          <div className="ltc-refs" title={sortedRefs.map((r) => r.name).join(", ")}>
                            {shownRefs.map((r) => renderRefPill(r))}
                            {extraRefs > 0 && <span className="ref-chip more">+{extraRefs}</span>}
                          </div>
                        )}
                        <span className="log-subject" title={c.subject}>
                          {c.subject}
                        </span>
                      </div>
                      {effShowAuthor && (
                        <div className="ltc-author" title={`${c.author} <${c.email}>`}>
                          {c.author}
                        </div>
                      )}
                      {effShowDate && (
                        <div className="ltc-date" title={fullTime(c.time)}>
                          {formatLogDate(c.time)}
                        </div>
                      )}
                      <div className="ltc-hash" title={c.oid}>
                        {c.short}
                      </div>
                    </div>
                  );
                })
              )}
              {logData?.hasMore && !filter && !authorFilter && (
                <div className="load-more-row">
                  <button type="button" onClick={() => setLogLimit((l) => l + 300)}>{t("加载更多提交")}</button>
                </div>
              )}
            </div>
          </div>

          <Splitter
            size={logLeftW}
            onChange={setLogLeftW}
            min={360}
            max={() => Math.max(420, window.innerWidth - detailFilesW - 360)}
            defaultSize={defaultLogTableW}
          />

          <div className="log-pane-inspector" style={{ width: detailFilesW }}>
            {!commitDetail || commitDetail.oid !== selectedOid ? (
              <div className="diff-empty">{selectedOid ? t("正在读取提交详情…") : t("选择左侧提交以查看详情")}</div>
            ) : (
              <>
                <div className="insp-head">
                  <div className="insp-nav-bar">
                    <button
                      type="button"
                      className="icon-btn tiny-btn"
                      title={t("返回上一个查看的提交")}
                      disabled={navHistRef.current.pos <= 0}
                      onClick={navBackCommit}
                    >
                      <Icon name="arrow-left" size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn tiny-btn"
                      title={t("前进到下一个查看的提交")}
                      disabled={navHistRef.current.pos < 0 || navHistRef.current.pos >= navHistRef.current.items.length - 1}
                      onClick={navForwardCommit}
                    >
                      <Icon name="arrow-right" size={13} />
                    </button>
                    <div className="spacer" />
                    <button
                      type="button"
                      className="icon-btn tiny-btn"
                      title={t("更多提交操作")}
                      onClick={(e) => {
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setMenu({
                          x: rect.right - 240,
                          y: rect.bottom + 4,
                          items: [
                            { label: t("基于此提交新建分支…"), action: () => doCreateBranch(commitDetail.oid, commitDetail.short) },
                            { label: t("在此提交创建标签…"), action: () => doCreateTag(commitDetail.oid) },
                            {
                              label: t("按作者筛选提交"),
                              action: () => setAuthorFilter(commitDetail.author),
                            },
                            { separator: true },
                            { label: t("软重置到此提交"), action: () => doReset(commitDetail.oid, "soft") },
                            { label: t("混合重置到此提交"), action: () => doReset(commitDetail.oid, "mixed") },
                            { label: t("硬重置到此提交"), danger: true, action: () => doReset(commitDetail.oid, "hard") },
                          ],
                        });
                      }}
                    >
                      <Icon name="more" size={14} />
                    </button>
                  </div>

                  <div className="insp-subject">{commitDetail.subject}</div>

                  {commitDetail.refs.length > 0 && (
                    <div className="insp-refs">{sortRefsForRow(commitDetail.refs).map((r) => renderRefPill(r))}</div>
                  )}

                  <div className="insp-author-row">
                    <div className={`author-avatar ${authorAvatarClass(commitDetail.author)}`}>
                      {authorInitials(commitDetail.author)}
                    </div>
                    <div className="insp-author-text">
                      <div className="insp-author-name" title={`${commitDetail.author} <${commitDetail.email}>`}>
                        {commitDetail.author}
                      </div>
                      <div className="insp-author-email" title={commitDetail.email}>
                        {commitDetail.email}
                      </div>
                    </div>
                  </div>

                  <div className="insp-meta-rows">
                    <div className="insp-meta-row">
                      <span className="insp-meta-label">{t("提交时间")}</span>
                      <span className="insp-meta-val">{fullTime(commitDetail.time)}</span>
                    </div>
                    <div className="insp-meta-row">
                      <span className="insp-meta-label">{t("提交哈希")}</span>
                      <span className="mono hash-inline" title={commitDetail.oid}>
                        {commitDetail.short}
                        <button
                          type="button"
                          className="icon-btn inline-icon"
                          title={t("复制完整哈希（{v0}）", { v0: (commitDetail.oid) })}
                          onClick={() => {
                            void navigator.clipboard.writeText(commitDetail.oid);
                            showToast(t("已复制提交哈希"), "info");
                          }}
                        >
                          <Icon name="copy" size={12} />
                        </button>
                      </span>
                    </div>
                    <div className="insp-meta-row">
                      <span className="insp-meta-label">{t("父提交")}</span>
                      <span className="insp-parents">
                        {commitDetail.parents.length === 0
                          ? t("（初始提交）")
                          : commitDetail.parents.map((p, idx) => (
                              <button
                                key={p}
                                type="button"
                                className="link-btn mono parent-link"
                                title={t("跳转到父提交 #{v0}（{v1}）", { v0: (idx + 1), v1: (p.slice(0, 8)) })}
                                onClick={() => selectCommit(p)}
                              >
                                {p.slice(0, 8)}
                              </button>
                            ))}
                      </span>
                    </div>
                  </div>

                  {commitDetail.parents.length > 1 && (
                    <div className="merge-parent-bar">
                      <span className="muted tiny">{t("对比基准")}</span>
                      {commitDetail.parents.map((p, i) => (
                        <button
                          key={p}
                          type="button"
                          className={`chip-btn ${(detailParent ?? commitDetail.parents[0]) === p ? "active" : ""}`}
                          onClick={() => setDetailParent(p)}
                        >
                          {t("父 #{v0}", { v0: (i + 1) })}
                        </button>
                      ))}
                    </div>
                  )}

                  {commitDetail.body && (
                    <div className="insp-body-wrap">
                      <pre className={`insp-body ${bodyExpanded ? "expanded" : ""}`}>{commitDetail.body}</pre>
                      {commitDetail.body.length > 80 && (
                        <button type="button" className="link-btn insp-body-toggle" onClick={() => setBodyExpanded((v) => !v)}>
                          {bodyExpanded ? t("收起") : t("展开完整正文")}
                        </button>
                      )}
                    </div>
                  )}

                  <div className="insp-actions">
                    <button type="button" title={t("基于此提交新建分支")} onClick={() => doCreateBranch(commitDetail.oid, commitDetail.short)}>
                      <Icon name="branch" size={12} />
                      <span>{t("分支")}</span>
                    </button>
                    <button type="button" title={t("在此提交创建标签")} onClick={() => doCreateTag(commitDetail.oid)}>
                      <Icon name="tag" size={12} />
                      <span>{t("标签")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={mergeBlocked || busy}
                      title={t("将提交拣选到当前分支")}
                      onClick={() =>
                        void runOp(t("拣选提交"), () => api.cherryPick(root, commitDetail.oid), t("已拣选{v0}", { v0: (commitDetail.short) }))
                      }
                    >
                      <span>{t("拣选")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={mergeBlocked || busy}
                      title={t("生成反向提交以还原此提交")}
                      onClick={() =>
                        void runOp(t("还原提交"), () => api.revertCommit(root, commitDetail.oid), t("已还原{v0}", { v0: (commitDetail.short) }))
                      }
                    >
                      <span>{t("还原")}</span>
                    </button>
                    <button type="button" title={t("重置当前分支到此提交")} onClick={() => openResetModeForm(commitDetail.oid)}>
                      <span>{t("重置…")}</span>
                    </button>
                  </div>
                </div>

                <div className="commit-files-head insp-files-head">
                  <span>{t("变更文件")}</span>
                  <span className="count-chip">{commitDetail.files.length}</span>
                  <div className="spacer" />
                  <button
                    type="button"
                    className={`chip-btn all-files-btn ${selectedCommitFile === null ? "active" : ""}`}
                    title={t("显示该提交全部文件合并差异")}
                    onClick={() => setSelectedCommitFile(null)}
                  >{t("全部")}</button>
                  <button
                    type="button"
                    className={`icon-btn tiny-btn ${commitTreeGrouped ? "active" : ""}`}
                    title={commitTreeGrouped ? t("切换为平铺文件列表") : t("按目录分组显示文件")}
                    onClick={() => setCommitTreeGrouped((v) => !v)}
                  >
                    <Icon name={commitTreeGrouped ? "flat" : "tree"} size={13} />
                  </button>
                </div>

                <div className="commit-files-list insp-files-list">{renderCommitFilesBody()}</div>
              </>
            )}
          </div>

          <Splitter
            size={detailFilesW}
            onChange={setDetailFilesW}
            min={220}
            max={() => Math.max(240, Math.min(900, window.innerWidth - logLeftW - 360))}
            defaultSize={288}
          />

          <div className="log-pane-diff">
            <div className="diff-toolbar log-diff-toolbar">
              {selectedFileObj && (
                <span className={`status-badge ${statusBadgeClass(selectedFileObj.status)}`}>{selectedFileObj.status}</span>
              )}
              {selectedSplit ? (
                <span className="log-diff-path" title={selectedCommitFile ?? ""}>
                  {selectedSplit.dir && <span className="log-diff-dir">{selectedSplit.dir}</span>}
                  <span className="log-diff-name">{selectedSplit.name}</span>
                </span>
              ) : (
                <span className="diff-file-path">{t("全部文件差异")}</span>
              )}
              {commitDiffStats && (
                <span className="diff-stats" title={t("新增 / 删除行数")}>
                  <span className="diff-stat-add">+{commitDiffStats.add}</span>
                  <span className="diff-stat-del">−{commitDiffStats.del}</span>
                </span>
              )}
              {selectedCommitFile && (
                <button type="button" className="link-btn diff-all-link" onClick={() => setSelectedCommitFile(null)}>{t("查看全部")}</button>
              )}
              <div className="spacer" />
              <button
                type="button"
                className={`icon-btn ${sideBySide ? "active" : ""}`}
                title={sideBySide ? t("切换为单栏差异") : t("切换为左右双栏差异")}
                onClick={onToggleSideBySide}
              >
                <Icon name={sideBySide ? "unified" : "split"} size={15} />
              </button>
            </div>
            <DiffView diff={commitDiff} loading={diffLoading && !commitDiff} sideBySide={sideBySide} />
          </div>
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
              label: t("检出此分支"),
              disabled: b.current || Boolean(b.worktreePath),
              action: () => doCheckout(b.name),
            },
            ...(b.worktreePath
              ? [
                  {
                    label: t("打开此分支所在的工作树"),
                    action: () => onOpenInCurrentWindow(b.worktreePath!),
                  },
                ]
              : []),
            { label: t("在日志中查看此分支"), action: () => { setBranchFilter(b.name); setView("log"); } },
            { separator: true },
            { label: t("合并到当前分支"), disabled: b.current || mergeBlocked, action: () => doMerge(b.name) },
            { label: t("当前分支变基到此分支"), disabled: b.current || mergeBlocked, action: () => doRebase(b.name) },
            { label: t("在此分支上新建分支…"), action: () => doCreateBranch(b.name, b.name) },
            {
              label: t("在此分支上新建工作树…"),
              action: () => openWorktreeForm({ mode: "new", branch: `${b.name}-wt`, start: b.name }),
            },
            { separator: true },
            { label: t("重命名分支…"), action: () => doRenameBranch(b) },
            { label: t("删除分支…"), danger: true, disabled: b.current, action: () => doDeleteBranch(b.name) },
            { separator: true },
            { label: t("复制分支名"), action: () => void navigator.clipboard.writeText(b.name) },
          ]
        : b.kind === "remote"
          ? [
              { label: t("检出为本地分支"), action: () => checkoutRemoteBranch(b) },
              { label: t("合并到当前分支"), disabled: mergeBlocked, action: () => doMerge(b.name) },
              { label: t("在此远程分支上新建工作树…"), action: () => openWorktreeForm({ mode: "new", start: b.name, branch: b.name.split("/").slice(1).join("/") || b.name }) },
              { label: t("在日志中查看此分支"), action: () => { setBranchFilter(b.name); setView("log"); } },
              { label: t("复制远程分支名"), action: () => void navigator.clipboard.writeText(b.name) },
            ]
          : [
              { label: t("在此标签上新建分支…"), action: () => doCreateBranch(b.name, b.name) },
              { label: t("在此标签上新建工作树…"), action: () => openWorktreeForm({ mode: "detach", start: b.name }) },
              { label: t("在日志中查看此标签"), action: () => { setBranchFilter(b.name); setView("log"); } },
              { separator: true },
              { label: t("删除本地标签…"), danger: true, action: () => {
                setConfirm({
                  title: t("删除标签"),
                  message: t("确定删除本地标签{v0}吗？远程同名标签不会被删除。", { v0: (b.name) }),
                  confirmLabel: t("删除标签"),
                  danger: true,
                  onConfirm: () => void runOp(t("删除标签"), () => api.deleteTag(root, b.name), t("已删除标签{v0}", { v0: (b.name) })),
                });
              } },
            ];

    return (
      <div
        key={b.fullRef}
        data-bref={b.fullRef}
        className={`branch-list-item ${selected ? "selected" : ""} ${b.current ? "is-current" : ""}`}
        title={b.worktreePath ? t("已在工作树检出：{v0}", { v0: (b.worktreePath) }) : b.name}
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
          <span className="current-tag">{t("当前")}{(status?.ahead ?? 0) > 0 || (status?.behind ?? 0) > 0 ? (
              <span className="ahead-behind">
                {status?.ahead ? `↑${status.ahead}` : ""}
                {status?.behind ? ` ↓${status.behind}` : ""}
              </span>
            ) : null}
          </span>
        )}
        {b.worktreePath && <span className="wt-tag" title={t("工作树：{v0}", { v0: (b.worktreePath) })}>{t("工作树")}</span>}
      </div>
    );
  };

  const renderBranchesView = () => {
    const cur = status?.branch ?? "HEAD";
    return (
      <div className="view-body row">
        <div className="list-col" style={{ width: branchesLeftW }}>
          <div className="panel-header">
            <span className="panel-title">{t("分支与标签")}</span>
            <button
              className="small-btn"
              onClick={() => doCreateBranch(null, "")}
              title={t("基于当前 HEAD 新建分支")}
            >
              <Icon name="plus" size={13} />{t("新建")}</button>
          </div>
          <div className="list-search-wrap">
            <div className="search-box">
              <Icon name="search" size={13} className="search-icon" />
              <input
                className="branch-search-input"
                placeholder={t("筛选分支或标签…")}
                value={branchSearch}
                onChange={(e) => setBranchSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="branch-list-scroll">
            <div className="list-group-title">{t("本地分支（{v0}）", { v0: (allFilteredBranches.locals.length) })}</div>
            {allFilteredBranches.locals.map(renderBranchRow)}
            <div className="list-group-title">{t("远程分支（{v0}）", { v0: (allFilteredBranches.remotes.length) })}</div>
            {allFilteredBranches.remotes.length === 0 ? (
              <div className="list-empty">{t("暂无远程分支")}</div>
            ) : (
              allFilteredBranches.remotes.map(renderBranchRow)
            )}
            {allFilteredBranches.tags.length > 0 && (
              <>
                <div className="list-group-title">{t("标签（{v0}）", { v0: (allFilteredBranches.tags.length) })}</div>
                {allFilteredBranches.tags.map(renderBranchRow)}
              </>
            )}
          </div>
          <div className="list-foot-hint">{t("双击检出分支 · 右键查看更多操作")}</div>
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
            <div className="diff-empty">{t("选择左侧分支查看详情与操作")}</div>
          ) : (
            <div className="branch-detail-card">
              <div className="branch-detail-head">
                <Icon name={selectedBranch.kind === "tag" ? "tag" : "branch"} size={20} className="accent-icon" />
                <h3 className="branch-detail-name">{selectedBranch.name}</h3>
                <span className="chip">
                  {selectedBranch.kind === "local" ? t("本地分支") : selectedBranch.kind === "remote" ? t("远程分支") : t("标签")}
                </span>
                {selectedBranch.current && <span className="chip blue">{t("当前分支")}</span>}
              </div>

              {selectedBranch.worktreePath && (
                <div className="info-banner blue">
                  <Icon name="worktree" size={15} />
                  <span>{t("此分支已在另一个工作树中检出：{v0}（不能直接在当前工作树切换，可打开对应工作树）", { v0: (selectedBranch.worktreePath) })}</span>
                </div>
              )}

              <div className="detail-section">
                <div className="section-label">
                  {selectedBranch.kind === "local"
                    ? t("分支操作（合并 / 变基均作用于当前分支{v0}）", { v0: (cur) })
                    : t("可用操作")}
                </div>
                <div className="action-btn-grid">
                  {selectedBranch.kind === "local" && (
                    <>
                      {selectedBranch.worktreePath ? (
                        <button
                          className="primary"
                          onClick={() => onOpenInCurrentWindow(selectedBranch.worktreePath!)}
                        >
                          <Icon name="worktree" size={14} />{t("打开所在工作树")}</button>
                      ) : (
                        <button
                          className="primary"
                          disabled={selectedBranch.current || busy}
                          onClick={() => doCheckout(selectedBranch.name)}
                        >{t("检出此分支")}</button>
                      )}
                      <button disabled={selectedBranch.current || mergeBlocked || busy} onClick={() => doMerge(selectedBranch.name)}>{t("合并到当前分支")}</button>
                      <button disabled={selectedBranch.current || mergeBlocked || busy} onClick={() => doRebase(selectedBranch.name)}>{t("当前分支变基到此分支")}</button>
                      <button onClick={() => doCreateBranch(selectedBranch.name, selectedBranch.name)}>{t("在此分支上新建分支…")}</button>
                      <button
                        onClick={() =>
                          openWorktreeForm({
                            mode: selectedBranch.current ? "new" : "existing",
                            branch: selectedBranch.current ? `${selectedBranch.name}-wt` : selectedBranch.name,
                            start: selectedBranch.name,
                          })
                        }
                      >
                        <Icon name="worktree" size={14} />{t("在此分支上新建工作树…")}</button>
                      <button onClick={() => doRenameBranch(selectedBranch)}>{t("重命名分支…")}</button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>{t("在日志中查看此分支")}</button>
                      <button className="danger-outline" disabled={selectedBranch.current || busy} onClick={() => doDeleteBranch(selectedBranch.name)}>{t("删除分支…")}</button>
                    </>
                  )}
                  {selectedBranch.kind === "remote" && (
                    <>
                      <button className="primary" disabled={busy} onClick={() => checkoutRemoteBranch(selectedBranch)}>{t("检出为本地分支")}</button>
                      <button disabled={mergeBlocked || busy} onClick={() => doMerge(selectedBranch.name)}>{t("合并到当前分支")}</button>
                      <button
                        onClick={() =>
                          openWorktreeForm({
                            mode: "new",
                            start: selectedBranch.name,
                            branch: selectedBranch.name.split("/").slice(1).join("/") || selectedBranch.name,
                          })
                        }
                      >{t("在此远程分支上新建工作树…")}</button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>{t("在日志中查看此分支")}</button>
                    </>
                  )}
                  {selectedBranch.kind === "tag" && (
                    <>
                      <button onClick={() => doCreateBranch(selectedBranch.name, selectedBranch.name)}>{t("在此标签上新建分支…")}</button>
                      <button onClick={() => openWorktreeForm({ mode: "detach", start: selectedBranch.name })}>{t("在此标签上新建工作树…")}</button>
                      <button onClick={() => { setBranchFilter(selectedBranch.name); setView("log"); }}>{t("在日志中查看此标签")}</button>
                      <button
                        className="danger-outline"
                        onClick={() =>
                          setConfirm({
                            title: t("删除本地标签"),
                            message: t("确定删除本地标签{v0}吗？远程同名标签不会被删除。", { v0: (selectedBranch.name) }),
                            confirmLabel: t("删除标签"),
                            danger: true,
                            onConfirm: () =>
                              void runOp(t("删除标签"), () => api.deleteTag(root, selectedBranch.name), t("已删除标签{v0}", { v0: (selectedBranch.name) })),
                          })
                        }
                      >{t("删除本地标签…")}</button>
                    </>
                  )}
                </div>
              </div>

              <div className="detail-section">
                <div className="section-label">{t("详细信息")}</div>
                <div className="kv-table">
                  {selectedBranch.upstream && (
                    <div className="kv-row">
                      <span className="kv-label">{t("上游分支")}</span>
                      <span className="mono">{selectedBranch.upstream}</span>
                    </div>
                  )}
                  <div className="kv-row">
                    <span className="kv-label">{t("最新提交")}</span>
                    <span className="mono">
                      {selectedBranch.oid.slice(0, 10)}
                      <button
                        className="link-btn inline-link"
                        onClick={() => {
                          setBranchFilter(selectedBranch.name);
                          setView("log");
                          setTimeout(() => setSelectedOid(selectedBranch.oid), 250);
                        }}
                      >{t("在日志中查看")}</button>
                    </span>
                  </div>
                  <div className="kv-row align-top">
                    <span className="kv-label">{t("提交说明")}</span>
                    <span className="branch-subject">{selectedBranch.subject || "—"}</span>
                  </div>
                  {selectedBranch.worktreePath && (
                    <div className="kv-row">
                      <span className="kv-label">{t("工作树位置")}</span>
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
            <span className="panel-title">{t("工作树（{v0}）", { v0: (worktrees.length) })}</span>
            <div className="panel-header-actions">
              <button
                className="icon-btn"
                title={t("清理已失效的工作树记录")}
                disabled={busy}
                onClick={() =>
                  void runOp(
                    t("清理失效工作树记录"),
                    () => api.pruneWorktrees(root),
                    t("已清理失效记录")
                  )
                }
              >
                <Icon name="refresh" size={14} />
              </button>
              <button className="small-btn primary-soft" onClick={() => openWorktreeForm()}>
                <Icon name="plus" size={13} />{t("新建工作树")}</button>
            </div>
          </div>

          <div className="worktree-info-bar">{t("工作树让多个目录共享同一仓库，各自检出不同分支，适合并行开发。")}</div>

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
                      { label: t("在当前窗口打开"), disabled: isCurrentRepoRoot, action: () => onOpenInCurrentWindow(w.path) },
                      { label: t("在新窗口打开"), disabled: isCurrentRepoRoot, action: () => onOpenInNewWindow(w.path) },
                      { label: t("在访达中显示"), action: () => void api.revealInFinder(w.path, null) },
                      { label: t("复制路径"), action: () => void navigator.clipboard.writeText(w.path) },
                      { separator: true },
                      w.locked
                        ? { label: t("解锁工作树"), action: () => void runOp(t("解锁工作树"), () => api.lockWorktree(root, w.path, true), t("已解锁")) }
                        : { label: t("锁定工作树（防止被清理）"), action: () => void runOp(t("锁定工作树"), () => api.lockWorktree(root, w.path, false, t("由 GitNest 锁定")), t("已锁定")) },
                      { separator: true },
                      {
                        label: t("移除工作树…"),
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
                    {w.isMain && <span className="chip blue">{t("主工作区")}</span>}
                    {w.path === root && <span className="chip ok">{t("当前所在")}</span>}
                    {w.locked && <Icon name="lock" size={12} className="warn-icon" />}
                  </div>
                  <div className="wt-card-branch">
                    {w.branch ? w.branch.replace(/^refs\/heads\//, "") : w.detached ? t("游离 @{v0}", { v0: (w.head?.slice(0, 8) ?? "") }) : t("（无分支）")}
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
            <div className="diff-empty">{t("选择左侧工作树查看详情")}</div>
          ) : (
            <div className="branch-detail-card">
              <div className="branch-detail-head">
                <Icon name="worktree" size={20} className="accent-icon" />
                <h3 className="branch-detail-name">{selectedWt.path}</h3>
              </div>
              <div className="tag-row">
                {selectedWt.isMain && <span className="chip blue">{t("主工作区")}</span>}
                {selectedWt.path === root && <span className="chip ok">{t("当前标签页所在工作树")}</span>}
                {selectedWt.detached && <span className="chip warn">{t("游离状态")}</span>}
                {selectedWt.locked && (
                  <span className="chip warn">{t("已锁定{v0}", { v0: (selectedWt.lockReason ? `：${selectedWt.lockReason}` : "") })}</span>
                )}
                {selectedWt.prunable && <span className="chip danger">{t("目录已不存在（可清理）")}</span>}
              </div>

              <div className="detail-section">
                <div className="section-label">{t("操作")}</div>
                <div className="action-btn-grid">
                  <button
                    className="primary"
                    disabled={selectedWt.path === root}
                    onClick={() => onOpenInCurrentWindow(selectedWt.path)}
                  >{t("在当前窗口打开")}</button>
                  <button disabled={selectedWt.path === root} onClick={() => onOpenInNewWindow(selectedWt.path)}>
                    <Icon name="window" size={14} />{t("在新窗口打开")}</button>
                  <button onClick={() => void api.revealInFinder(selectedWt.path, null)}>{t("在访达中显示")}</button>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(selectedWt.path);
                      showToast(t("已复制工作树路径"), "info");
                    }}
                  >{t("复制路径")}</button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      selectedWt.locked
                        ? void runOp(t("解锁工作树"), () => api.lockWorktree(root, selectedWt.path, true), t("已解锁工作树"))
                        : void runOp(
                            t("锁定工作树"),
                            () => api.lockWorktree(root, selectedWt.path, false, t("由 GitNest 锁定")),
                            t("已锁定工作树")
                          )
                    }
                  >
                    {selectedWt.locked ? t("解锁工作树") : t("锁定工作树")}
                  </button>
                  {selectedWt.prunable && (
                    <button
                      disabled={busy}
                      onClick={() => void runOp(t("清理失效工作树记录"), () => api.pruneWorktrees(root), t("已清理失效记录"))}
                    >{t("清理此失效记录")}</button>
                  )}
                  <button
                    className="danger-outline"
                    disabled={selectedWt.isMain || selectedWt.path === root || busy}
                    onClick={() => removeWorktreeFlow(selectedWt)}
                  >{t("移除工作树…")}</button>
                </div>
                {selectedWt.prunable && (
                  <div className="field-hint" style={{ marginTop: 8 }}>{t("该工作树目录已不存在。若只是想清理记录，点击「清理失效工作树记录」即可；若仍想强制移除，请先解锁。")}</div>
                )}
              </div>

              <div className="detail-section">
                <div className="section-label">{t("详细信息")}</div>
                <div className="kv-table">
                  <div className="kv-row">
                    <span className="kv-label">{t("检出分支")}</span>
                    <span>
                      {selectedWt.branch
                        ? selectedWt.branch.replace(/^refs\/heads\//, "")
                        : selectedWt.detached
                          ? t("游离状态（未关联分支）")
                          : "—"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">{t("当前提交")}</span>
                    <span className="mono">{selectedWt.head ?? "—"}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">{t("多工作树规则")}</span>
                    <span className="muted small">{t("同一分支不能同时在两个工作树检出")}</span>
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
            <span className="panel-title">{t("储藏（{v0}）", { v0: (stashes.length) })}</span>
            <button
              className="small-btn primary-soft"
              disabled={busy}
              onClick={() =>
                setPrompt({
                  title: t("储藏当前更改"),
                  label: t("将临时收起工作区与暂存区的改动（可填写备注，留空则自动命名）"),
                  placeholder: t("例如：半成品登录页调整"),
                  allowEmpty: true,
                  onSubmit: (msg) =>
                    void runOp(t("储藏更改"), () => api.stashSave(root, msg.trim() || null), t("已储藏当前更改")),
                })
              }
            >
              <Icon name="plus" size={13} />{t("储藏更改")}</button>
          </div>
          <div className="worktree-info-bar">{t("储藏会临时收起工作区的改动。应用时可选「保留在储藏列表」或「应用后移除」。")}</div>
          <div className="branch-list-scroll">
            {stashes.length === 0 ? (
              <div className="empty-state small">{t("暂无储藏记录")}</div>
            ) : (
              stashes.map((s) => (
                <div
                  key={s.index}
                  className={`stash-list-item ${selectedStash === s.index ? "selected" : ""}`}
                  onClick={() => setSelectedStash(s.index)}
                  onContextMenu={(ev) =>
                    openMenu(ev, [
                      { label: t("应用并保留在储藏列表"), action: () => doStashApply(s, false) },
                      { label: t("应用并移除储藏"), action: () => doStashApply(s, true) },
                      { separator: true },
                      { label: t("删除此储藏…"), danger: true, action: () => doStashDrop(s) },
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
            <div className="diff-empty">{t("选择一条储藏查看改动内容")}</div>
          ) : (
            <div className="detail-pane col">
              <div className="stash-detail-bar">
                <div className="stash-detail-title-wrap">
                  <div className="stash-detail-title">{cur.message}</div>
                  <div className="muted tiny">{cur.index} · {fullTime(cur.time)}</div>
                </div>
                <div className="spacer" />
                <button disabled={busy || mergeBlocked} onClick={() => doStashApply(cur, false)} title={t("恢复改动，同时保留这条储藏记录")}>{t("应用（保留储藏）")}</button>
                <button className="primary" disabled={busy || mergeBlocked} onClick={() => doStashApply(cur, true)} title={t("恢复改动并从储藏列表中删除此条记录")}>{t("应用并移除")}</button>
                <button className="danger-outline" disabled={busy} onClick={() => doStashDrop(cur)}>{t("删除")}</button>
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
      pop ? t("应用并移除储藏") : t("应用储藏"),
      () => (pop ? api.stashPop(root, s.index) : api.stashApply(root, s.index)),
      pop ? t("已应用并移除该储藏") : t("已应用储藏（原储藏仍保留）")
    );
  };

  const doStashDrop = (s: StashItem) => {
    setConfirm({
      title: t("删除储藏"),
      message: t("确定删除{v0}吗？\n「{v1}」\n删除后无法恢复。", { v0: (s.index), v1: (s.message) }),
      confirmLabel: t("删除储藏"),
      danger: true,
      onConfirm: () => void runOp(t("删除储藏"), () => api.stashDrop(root, s.index), t("已删除储藏")),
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
          <span>{t("正在进行")} <strong>{operationLabel(operation)}</strong>{conflicts.length > 0 ? t("，还有{v0}个文件冲突未解决", { v0: conflicts.length }) : t("，所有冲突已解决，可以继续操作")}</span>
          <div className="spacer" />
          {conflicts.length > 0 && (
            <button className="small-btn" onClick={() => setView("commit")}>{t("去处理冲突")}</button>
          )}
          <button
            className="small-btn primary"
            disabled={busy || conflicts.length > 0}
            onClick={() =>
              void runOp(t("继续{v0}", { v0: (operationLabel(operation)) }), () => api.continueOperation(root), t("已继续并完成{v0}", { v0: (operationLabel(operation)) }))
            }
          >{t("继续{v0}", { v0: (operationLabel(operation)) })}</button>
          <button
            className="small-btn"
            disabled={busy}
            onClick={() =>
              setConfirm({
                title: t("放弃{v0}", { v0: (operationLabel(operation)) }),
                message: t("确定放弃当前正在进行的{v0}操作并回到操作前状态吗？", { v0: (operationLabel(operation)) }),
                confirmLabel: t("放弃{v0}", { v0: (operationLabel(operation)) }),
                danger: true,
                onConfirm: () =>
                  void runOp(t("放弃{v0}", { v0: (operationLabel(operation)) }), () => api.abortOperation(root), t("已放弃{v0}", { v0: (operationLabel(operation)) })),
              })
            }
          >{t("放弃{v0}", { v0: (operationLabel(operation)) })}</button>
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
          <span>{busyLabel ?? t("正在执行操作")}…</span>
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
            showToast(t("冲突文件已保存并标记为已解决"), "ok");
          }}
          showToast={showToast}
        />
      )}
    </div>
  );
}

function formatLogDate(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sortRefsForRow(refs: RefChip[]): RefChip[] {
  const weight = (r: RefChip) => {
    if (r.kind === "local" && r.head) return 0;
    if (r.kind === "local") return 1;
    if (r.kind === "tag") return 2;
    if (r.kind === "remote") return 3;
    return 4;
  };
  return [...refs].sort((a, b) => weight(a) - weight(b));
}

function authorInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

function authorAvatarClass(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return `av-${h % 8}`;
}

interface LogRefFilterPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  branchFilter: string;
  onSelect: (value: string) => void;
  branches: BranchList | null;
  currentBranchName: string | null;
}

interface RefOpt {
  value: string;
  label: string;
  group: string;
  icon?: "branch" | "fetch" | "filter";
}

function LogRefFilterPopover({
  open,
  onClose,
  anchorRef,
  branchFilter,
  onSelect,
  branches,
  currentBranchName,
}: LogRefFilterPopoverProps) {
  useLang();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setActive(0);
    }
  }, [open]);

  const allOpts: RefOpt[] = [
    { value: "", label: t("全部分支与引用"), group: t("范围"), icon: "filter" },
    { value: "__head__", label: t("当前分支（{v0}）", { v0: (currentBranchName ?? "HEAD") }), group: t("范围"), icon: "branch" },
    ...(branches?.locals ?? []).map((b): RefOpt => ({ value: b.name, label: b.name, group: t("本地分支"), icon: "branch" })),
    ...(branches?.remotes ?? []).map((b): RefOpt => ({ value: b.name, label: b.name, group: t("远程分支"), icon: "fetch" })),
  ];
  const ql = q.trim().toLowerCase();
  const opts = ql ? allOpts.filter((o) => o.label.toLowerCase().includes(ql)) : allOpts;

  const move = (dir: number) => {
    if (!opts.length) return;
    const next = (active + dir + opts.length) % opts.length;
    setActive(next);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-idx="${next}"]`)?.scrollIntoView({ block: "nearest" }));
  };

  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} width={290} maxHeight={440} className="filter-pop">
      <div className="popover-search">
        <Icon name="search" size={13} />
        <input
          autoFocus
          value={q}
          placeholder={t("搜索分支或引用…")}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key=== "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key=== "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (opts[active]) onSelect(opts[active].value);
            }
          }}
        />
      </div>
      <div ref={listRef} className="branch-pop-list">
        {opts.length === 0 && <div className="list-empty">{t("无匹配的分支")}</div>}
        {opts.map((o, i) => {
          const showHead = i === 0 || opts[i - 1].group !== o.group;
          const selected = o.value === branchFilter;
          return (
            <div key={`${o.group}-${o.value || "__all__"}`}>
              {showHead && <div className="branch-section-head">{o.group}</div>}
              <button
                type="button"
                data-idx={i}
                className={`branch-option ${selected ? "current" : ""} ${i === active ? "active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => onSelect(o.value)}
              >
                <span className="branch-opt-check">
                  {selected ? <Icon name="check" size={13} /> : o.icon ? <Icon name={o.icon} size={12} /> : null}
                </span>
                <span className="branch-opt-name">{o.label}</span>
              </button>
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

interface LogAuthorFilterPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  authorFilter: string;
  onSelect: (name: string) => void;
  authors: { name: string; email: string; count: number }[];
}

function LogAuthorFilterPopover({
  open,
  onClose,
  anchorRef,
  authorFilter,
  onSelect,
  authors,
}: LogAuthorFilterPopoverProps) {
  useLang();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setActive(0);
    }
  }, [open]);

  const rows = [
    { name: "", label: t("全部作者"), count: 0, isAll: true },
    ...authors.map((a) => ({ name: a.name, label: a.name, count: a.count, isAll: false })),
  ].filter((r) => !q.trim() || r.label.toLowerCase().includes(q.trim().toLowerCase()));

  const move = (dir: number) => {
    if (!rows.length) return;
    const next = (active + dir + rows.length) % rows.length;
    setActive(next);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-idx="${next}"]`)?.scrollIntoView({ block: "nearest" }));
  };

  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} width={280} maxHeight={400} className="filter-pop">
      <div className="popover-search">
        <Icon name="search" size={13} />
        <input
          autoFocus
          value={q}
          placeholder={t("搜索作者…")}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key=== "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key=== "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (rows[active]) onSelect(rows[active].name);
            }
          }}
        />
      </div>
      <div ref={listRef} className="branch-pop-list">
        {rows.length === 0 && <div className="list-empty">{t("无匹配的作者")}</div>}
        {rows.map((r, i) => {
          const selected = r.name === authorFilter;
          return (
            <button
              key={r.name || "__all__"}
              type="button"
              data-idx={i}
              className={`branch-option ${selected ? "current" : ""} ${i === active ? "active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => onSelect(r.name)}
            >
              <span className="branch-opt-check">{selected && <Icon name="check" size={13} />}</span>
              <span className="branch-opt-name">{r.label}</span>
              {!r.isAll && <span className="count-chip">{r.count}</span>}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
