import { useSyncExternalStore } from "react";
import { api } from "./api";
import { EN } from "./i18n-en";

export type Lang = "en" | "zh";

type Entry = string | { one: string; other: string };

const EN_MAP = EN as Record<string, Entry>;

function loadInitialLang(): Lang {
  try {
    return localStorage.getItem("gitnest.lang") === "zh" ? "zh" : "en";
  } catch {
    return "en";
  }
}

let currentLang: Lang = loadInitialLang();
const listeners = new Set<() => void>();

function syncHtmlLang() {
  try {
    document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
  } catch {
    /* ignore */
  }
}
syncHtmlLang();

export function getLang(): Lang {
  return currentLang;
}

export function applyLangLocal(lang: Lang) {
  const next: Lang = lang === "zh" ? "zh" : "en";
  const changed = currentLang !== next;
  currentLang = next;
  try {
    localStorage.setItem("gitnest.lang", next);
  } catch {
    /* ignore */
  }
  syncHtmlLang();
  if (changed) listeners.forEach((fn) => fn());
}

export function setLang(lang: Lang) {
  applyLangLocal(lang);
  void api.setAppLanguage(lang).catch(() => {});
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang);
}

export function t(text: string, vars?: Record<string, unknown>): string {
  let out: string = text;
  if (currentLang === "en") {
    const hit = EN_MAP[text];
    if (typeof hit === "string") {
      out = hit;
    } else if (hit) {
      const c = Number(vars?.count ?? vars?.n ?? vars?.v0 ?? 0);
      out = c === 1 ? hit.one : hit.other;
    }
  }
  if (!vars) return out;
  return out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}

// ---------------------------------------------------------------------------
// Backend Chinese error / friendly message localization
// ---------------------------------------------------------------------------

const BACKEND_EXACT: Record<string, string> = {
  "此目录不是 Git 仓库": "This directory is not a Git repository",
  "这个目录不是 Git 仓库": "This directory is not a Git repository (no .git found). Please check the path.",
  "路径为空": "Path cannot be empty",
  "操作失败": "Operation failed",
  "无法解析提交信息": "Could not parse commit message",
  "提交信息不能为空": "Commit message cannot be empty",
  "没有勾选要提交的更改": "No changes selected to commit",
  "仍有未解决的冲突文件，请先处理冲突": "Unresolved conflict files remain. Please resolve conflicts first",
  "暂存区为空：请先暂存要提交的文件或差异块": "Staging area is empty. Stage files or hunks before committing",
  "没有选中的差异块": "No hunks selected",
  "没有选择要忽略的文件": "No files selected to ignore",
  "远程认证失败：请先在终端或钥匙串中配置好账号凭据": "Remote authentication failed. Configure credentials in Terminal or Keychain first",
  "无法连接远程服务器，请检查网络或远程仓库地址": "Cannot reach the remote server. Check your network or remote URL",
  "推送被拒绝：远程分支包含本地还没有的新提交，请先拉取合并后再推送": "Push rejected: remote branch has new commits. Pull and merge them first",
  "当前分支尚未设置上游跟踪分支": "Current branch has no upstream tracking branch",
  "工作区中有未提交的更改会被覆盖，请先提交、暂存或储藏后再操作": "Local uncommitted changes would be overwritten. Commit, stage or stash them first",
  "该分支已在另一个工作树中检出：请直接打开那个工作树，或为其新建工作树": "This branch is checked out in another worktree. Open that worktree or create a new one",
  "同名的分支、标签、储藏或目标目录已存在": "A branch, tag, stash or target directory with this name already exists",
  "产生了冲突：请在变更列表中逐个解决冲突文件后继续操作": "Merge conflicts occurred. Resolve them in the Commit view to continue",
  "暂存区为空，没有可提交的更改": "Staging area is empty; there is nothing to commit",
  "指定的分支、文件或路径不存在（可能已被移动或删除）": "The specified branch, file or path does not exist (it may have been moved or deleted)",
  "补丁无法干净地应用：文件内容已发生变化，请刷新后重试": "Patch does not apply cleanly because file contents changed. Refresh and try again",
  "当前处于游离状态（不在任何分支上），请先切换到分支再推送": "HEAD is detached. Switch to a branch before pushing",
  "分支名不能为空": "Branch name cannot be empty",
  "新分支名不能为空": "New branch name cannot be empty",
  "标签名不能为空": "Tag name cannot be empty",
  "当前没有进行中的操作": "There is no operation in progress",
  "未知的操作类型": "Unknown operation type",
  "请填写工作树目录路径": "Please enter a worktree directory path",
  "请填写要创建的新分支名称": "Please enter a name for the new branch",
  "请选择要检出的已有分支": "Please select an existing branch to check out",
  "工作树路径为空": "Worktree path cannot be empty",
  "当前系统暂不支持该选择器": "This folder picker is not supported on the current system",
  "文件当前不在工作区中（可能已删除）": "File is not currently in the working tree (it may have been deleted)",
  "在访达中显示失败": "Could not reveal in Finder",
  "打开目录失败": "Could not open directory",
};

const BACKEND_PREFIX: [string, string][] = [
  ["无法执行 git：", "Failed to run git: "],
  ["写入 git 标准输入失败：", "Failed to write to git stdin: "],
  ["读取 git 输出失败：", "Failed to read git output: "],
  ["无法打开路径：", "Unable to open path: "],
  ["读取文件失败：", "Failed to read file: "],
  ["写入文件失败：", "Failed to write file: "],
  ["无法确认仓库路径：", "Unable to resolve repository path: "],
  ["拒绝删除越界路径：", "Refused to delete path outside repository: "],
  ["无法创建 info 目录：", "Failed to create info directory: "],
  ["写入本机忽略规则失败：", "Failed to write exclude rules: "],
  ["无法创建新窗口：", "Failed to create new window: "],
  ["无法打开系统选择器：", "Failed to open system folder picker: "],
  ["调用访达失败：", "Failed to invoke Finder: "],
  ["打开目录失败：", "Failed to open directory: "],
  ["git 退出码 ", "git exited with code "],
];

export function translateBackendText(raw: string): string {
  if (currentLang === "zh" || !raw) return raw;
  const trimmed = raw.trim();
  let out: string | null = BACKEND_EXACT[trimmed] ?? null;
  if (!out) {
    for (const [cn, en] of BACKEND_PREFIX) {
      if (trimmed.startsWith(cn)) {
        out = en + trimmed.slice(cn.length);
        break;
      }
    }
  }
  if (!out) {
    const m = /^已添加 (\d+) 条本机忽略规则到 info\/exclude$/.exec(trimmed);
    if (m) out = `Added ${m[1]} local exclude rule(s) to info/exclude`;
  }
  if (!out) return raw;
  return out
    .replace(/（请确认已安装 git）/g, " (check that git is installed)")
    .replace(/（没有找到 \.git）/g, " (no .git found)")
    .replace(/\n?…（输出过长，已截断）/g, "\n… (output truncated)");
}
