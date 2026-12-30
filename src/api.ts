import { invoke } from "@tauri-apps/api/core";

export interface RepoInfo {
  root: string;
  name: string;
  branch: string | null;
  head: string | null;
  detached: boolean;
  operation: string | null;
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
  kind: string; // "local" | "remote" | "tag" | "other"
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

export interface OpResult {
  success: boolean;
  output: string;
}

export interface BranchInfo {
  name: string;
  fullRef: string;
  kind: string;
  current: boolean;
  upstream: string | null;
  oid: string;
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

export interface ConsoleEntry {
  command: string;
  cwd: string;
  ok: boolean;
  output: string;
  time: number;
}

export const api = {
  initialRepo: () => invoke<string | null>("initial_repo"),
  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  getStatus: (path: string) => invoke<StatusResult>("get_status", { path }),
  getLog: (path: string, limit: number) => invoke<LogResult>("get_log", { path, limit }),
  getCommitDetail: (path: string, oid: string) =>
    invoke<CommitDetail>("get_commit_detail", { path, oid }),
  getCommitDiff: (path: string, oid: string, file: string | null) =>
    invoke<DiffResult>("get_commit_diff", { path, oid, file }),
  getWorktreeDiff: (path: string, file: string, untracked: boolean, conflict: boolean) =>
    invoke<DiffResult>("get_worktree_diff", { path, file, untracked, conflict }),
  getConflict: (path: string, file: string) => invoke<string>("get_conflict", { path, file }),
  resolveConflict: (path: string, file: string, content: string) =>
    invoke<OpResult>("resolve_conflict", { path, file, content }),
  commit: (path: string, message: string, files: string[], amend: boolean) =>
    invoke<OpResult>("commit", { path, message, files, amend }),
  fetchRepo: (path: string) => invoke<OpResult>("fetch_repo", { path }),
  pullRepo: (path: string) => invoke<OpResult>("pull_repo", { path }),
  pushRepo: (path: string) => invoke<OpResult>("push_repo", { path }),
  getBranches: (path: string) => invoke<BranchList>("get_branches", { path }),
  checkoutBranch: (path: string, branch: string) =>
    invoke<OpResult>("checkout_branch", { path, branch }),
  createBranch: (path: string, name: string, start: string | null, checkout: boolean) =>
    invoke<OpResult>("create_branch", { path, name, start, checkout }),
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
  continueOperation: (path: string) => invoke<OpResult>("continue_operation", { path }),
  abortOperation: (path: string) => invoke<OpResult>("abort_operation", { path }),
  stashList: (path: string) => invoke<StashItem[]>("stash_list", { path }),
  stashSave: (path: string, message: string | null) => invoke<OpResult>("stash_save", { path, message }),
  stashPop: (path: string, index: string) => invoke<OpResult>("stash_pop", { path, index }),
  stashDrop: (path: string, index: string) => invoke<OpResult>("stash_drop", { path, index }),
  stashDiff: (path: string, index: string) => invoke<DiffResult>("stash_diff", { path, index }),
  getConsole: () => invoke<ConsoleEntry[]>("get_console"),
  clearConsole: () => invoke<void>("clear_console"),
};
