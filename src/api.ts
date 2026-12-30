import { invoke } from "@tauri-apps/api/core";

export interface RepoInfo {
  root: string;
  name: string;
  branch: string | null;
  head: string | null;
  detached: boolean;
  operation: string | null;
  commonDir: string;
}

export interface StatusEntry {
  path: string;
  origPath: string | null;
  index: string;
  worktree: string;
  conflict: boolean;
  kind: string; // "changed" | "untracked" | "conflict"
}

export interface StatusResult {
  branch: string | null;
  detached: boolean;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  entries: StatusEntry[];
  operation: string | null;
}

export interface RefChip {
  name: string;
  kind: string;
  head: boolean;
}

export interface CommitItem {
  oid: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  subject: string;
  refs: RefChip[];
}

export interface GraphRow {
  lane: number;
  before: number[];
  parentLanes: number[];
}

export interface LogResult {
  commits: CommitItem[];
  graph: GraphRow[];
  maxLane: number;
  hasMore: boolean;
}

export interface CommitFile {
  path: string;
  origPath: string | null;
  status: string;
}

export interface CommitDetail {
  oid: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  subject: string;
  body: string;
  refs: RefChip[];
  files: CommitFile[];
}

export interface DiffResult {
  text: string;
  binary: boolean;
  raw: boolean;
}

export interface FilePatch {
  file: string;
  patch: string;
}

export interface OpResult {
  success: boolean;
  output: string;
  friendly: string;
}

export interface BranchInfo {
  name: string;
  fullRef: string;
  kind: string;
  current: boolean;
  upstream: string | null;
  oid: string;
  subject: string;
  worktreePath: string | null;
}

export interface BranchList {
  locals: BranchInfo[];
  remotes: BranchInfo[];
  tags: BranchInfo[];
}

export interface StashItem {
  index: string;
  oid: string;
  time: number;
  message: string;
}

export interface WorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  lockReason: string | null;
  prunable: boolean;
  isMain: boolean;
}

export interface ConsoleEntry {
  command: string;
  cwd: string;
  ok: boolean;
  output: string;
  time: number;
}

export interface RepoSummary {
  root: string;
  branch: string | null;
  detached: boolean;
  changes: number;
  ahead: number;
  behind: number;
  operation: string | null;
  view?: string;
  stashCount?: number;
  worktreeCount?: number;
}

export const api = {
  initialRepos: () => invoke<string[]>("initial_repos"),
  openWindow: (repos: string[]) => invoke<string>("open_window", { repos }),
  revealInFinder: (path: string, file: string | null = null) =>
    invoke<void>("reveal_in_finder", { path, file }),

  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  browseDirectory: (title?: string, defaultPath?: string | null) =>
    invoke<string | null>("browse_directory", { title: title ?? null, defaultPath: defaultPath ?? null }),
  getStatus: (path: string) => invoke<StatusResult>("get_status", { path }),
  getLog: (path: string, limit: number, branch: string | null = null, file: string | null = null) =>
    invoke<LogResult>("get_log", { path, limit, branch, file }),
  getCommitDetail: (path: string, oid: string, parent: string | null = null) =>
    invoke<CommitDetail>("get_commit_detail", { path, oid, parent }),
  getCommitDiff: (path: string, oid: string, file: string | null, parent: string | null = null) =>
    invoke<DiffResult>("get_commit_diff", { path, oid, file, parent }),
  getWorktreeDiff: (
    path: string,
    file: string,
    untracked: boolean,
    conflict: boolean,
    mode: "head" | "staged" | "unstaged" = "head"
  ) => invoke<DiffResult>("get_worktree_diff", { path, file, untracked, conflict, mode }),

  getConflict: (path: string, file: string) => invoke<string>("get_conflict", { path, file }),
  resolveConflict: (path: string, file: string, content: string) =>
    invoke<OpResult>("resolve_conflict", { path, file, content }),

  commit: (path: string, message: string, files: string[], amend: boolean) =>
    invoke<OpResult>("commit", { path, message, files, amend }),
  commitIndex: (path: string, message: string, amend: boolean) =>
    invoke<OpResult>("commit_index", { path, message, amend }),
  commitHunks: (path: string, message: string, amend: boolean, patches: FilePatch[]) =>
    invoke<OpResult>("commit_hunks", { path, message, amend, patches }),
  applyPatch: (path: string, target: "index" | "worktree", reverse: boolean, patches: FilePatch[]) =>
    invoke<OpResult>("apply_patch", { path, target, reverse, patches }),
  stageFiles: (path: string, files: string[]) => invoke<OpResult>("stage_files", { path, files }),
  unstageFiles: (path: string, files: string[]) => invoke<OpResult>("unstage_files", { path, files }),
  discardFiles: (path: string, files: string[], remove: boolean) =>
    invoke<OpResult>("discard_files", { path, files, remove }),
  ignoreFiles: (path: string, files: string[]) => invoke<OpResult>("ignore_files", { path, files }),

  fetchRepo: (path: string) => invoke<OpResult>("fetch_repo", { path }),
  pullRepo: (path: string, mode: "merge" | "rebase" | "ff-only" = "merge") =>
    invoke<OpResult>("pull_repo", { path, mode }),
  pushRepo: (path: string, mode: "default" | "set-upstream" | "force" = "default") =>
    invoke<OpResult>("push_repo", { path, mode }),

  getBranches: (path: string) => invoke<BranchList>("get_branches", { path }),
  checkoutBranch: (path: string, branch: string) =>
    invoke<OpResult>("checkout_branch", { path, branch }),
  createBranch: (path: string, name: string, start: string | null, checkout: boolean) =>
    invoke<OpResult>("create_branch", { path, name, start, checkout }),
  renameBranch: (path: string, name: string, next: string) =>
    invoke<OpResult>("rename_branch", { path, name, next }),
  deleteBranch: (path: string, name: string, force: boolean) =>
    invoke<OpResult>("delete_branch", { path, name, force }),
  mergeBranch: (path: string, name: string) => invoke<OpResult>("merge_branch", { path, name }),
  rebaseBranch: (path: string, name: string) => invoke<OpResult>("rebase_branch", { path, name }),
  cherryPick: (path: string, oid: string) => invoke<OpResult>("cherry_pick", { path, oid }),
  revertCommit: (path: string, oid: string) => invoke<OpResult>("revert_commit", { path, oid }),
  resetTo: (path: string, oid: string, mode: string) =>
    invoke<OpResult>("reset_to", { path, oid, mode }),
  createTag: (path: string, name: string, oid: string | null) =>
    invoke<OpResult>("create_tag", { path, name, oid }),
  deleteTag: (path: string, name: string) => invoke<OpResult>("delete_tag", { path, name }),
  continueOperation: (path: string) => invoke<OpResult>("continue_operation", { path }),
  abortOperation: (path: string) => invoke<OpResult>("abort_operation", { path }),

  listWorktrees: (path: string) => invoke<WorktreeInfo[]>("list_worktrees", { path }),
  addWorktree: (
    path: string,
    dest: string,
    mode: "new" | "existing" | "detach",
    branch: string | null,
    start: string | null
  ) => invoke<OpResult>("add_worktree", { path, dest, mode, branch, start }),
  removeWorktree: (path: string, target: string, force: boolean) =>
    invoke<OpResult>("remove_worktree", { path, target, force }),
  pruneWorktrees: (path: string) => invoke<OpResult>("prune_worktrees", { path }),
  lockWorktree: (path: string, target: string, unlock: boolean, reason: string | null = null) =>
    invoke<OpResult>("lock_worktree", { path, target, unlock, reason }),

  stashList: (path: string) => invoke<StashItem[]>("stash_list", { path }),
  stashSave: (path: string, message: string | null) => invoke<OpResult>("stash_save", { path, message }),
  stashApply: (path: string, index: string) => invoke<OpResult>("stash_apply", { path, index }),
  stashPop: (path: string, index: string) => invoke<OpResult>("stash_pop", { path, index }),
  stashDrop: (path: string, index: string) => invoke<OpResult>("stash_drop", { path, index }),
  stashDiff: (path: string, index: string) => invoke<DiffResult>("stash_diff", { path, index }),

  getConsole: () => invoke<ConsoleEntry[]>("get_console"),
  clearConsole: () => invoke<void>("clear_console"),
  setAppLanguage: (lang: string) => invoke<void>("set_app_language", { lang }),
  filterExistingDirs: (paths: string[]) => invoke<string[]>("filter_existing_dirs", { paths }),
};

export interface RepoCommandMsg {
  root: string | null;
  action: string;
  value?: string;
}

export const REPO_CMD_EVENT = "gitnest-repo-command";

export function sendRepoCommand(msg: RepoCommandMsg) {
  window.dispatchEvent(new CustomEvent<RepoCommandMsg>(REPO_CMD_EVENT, { detail: msg }));
}
