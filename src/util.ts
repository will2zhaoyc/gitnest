import { t, translateBackendText } from "./i18n";
import type { StatusEntry } from "./api";

export function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() / 1000 - ts);
  if (diff < 60) return t("刚刚");
  if (diff < 3600) return t("{n} 分钟前", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("{n} 小时前", { n: Math.floor(diff / 3600) });
  if (diff < 86400 * 30) return t("{n} 天前", { n: Math.floor(diff / 86400) });
  if (diff < 86400 * 365) return t("{n} 个月前", { n: Math.floor(diff / 86400 / 30) });
  return t("{n} 年前", { n: Math.floor(diff / 86400 / 365) });
}

export function fullTime(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}:${pad(d.getSeconds())}`;
}

export function splitPath(p: string): { dir: string; name: string } {
  const i = p.lastIndexOf("/");
  if (i < 0) return { dir: "", name: p };
  return { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
}

export function baseName(p: string): string {
  return splitPath(p.replace(/\/$/, "")).name;
}

export function statusLetter(e: { index: string; worktree: string; conflict: boolean; kind: string }): string {
  if (e.conflict) return "!";
  if (e.kind === "untracked") return "?";
  const pick = (c: string) => (c && c !== "." && c !== " " ? c : "");
  return pick(e.worktree) || pick(e.index) || "M";
}

export function statusBadgeClass(code: string): string {
  switch (code.toUpperCase()) {
    case "A":
    case "R":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "U":
    case "!":
      return "conflict";
    case "?":
      return "untracked";
    default:
      return "modified";
  }
}

export function statusCodeLabel(code: string): string {
  switch (code.toUpperCase()) {
    case "M":
      return t("已修改");
    case "A":
      return t("新增");
    case "D":
      return t("已删除");
    case "R":
      return t("已重命名");
    case "C":
      return t("已复制");
    case "?":
      return t("未跟踪");
    case "!":
    case "U":
      return t("存在冲突");
    default:
      return t("已修改");
  }
}

export function isStagedEntry(e: StatusEntry): boolean {
  return !e.conflict && e.kind !== "untracked" && e.index !== "." && e.index !== " ";
}

export function isUnstagedEntry(e: StatusEntry): boolean {
  return !e.conflict && (e.kind === "untracked" || (e.worktree !== "." && e.worktree !== " "));
}

export function operationLabel(op: string | null): string {
  switch (op) {
    case "merge":
      return t("合并");
    case "rebase":
      return t("变基");
    case "cherry-pick":
      return t("拣选");
    case "revert":
      return t("还原");
    default:
      return op ?? "";
  }
}

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

function hasChinese(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}

export function cleanErrorText(e: unknown, label?: string): string {
  const lbl = label ?? t("操作失败");
  const raw = translateBackendText(errorMessage(e).trim());
  if (!raw) return t("{v0}未完成：请打开底部控制台查看详情", { v0: lbl });
  if (hasChinese(raw)) {
    return raw.replace(/\s*\(os error \d+\)/g, "");
  }
  const s = raw.toLowerCase();
  if (s.includes("not a git repository")) return t("此目录不是 Git 仓库");
  if (s.includes("no such file") || s.includes("cannot find") || s.includes("does not exist")) {
    return t("{v0}：路径或文件不存在", { v0: lbl });
  }
  if (s.includes("permission denied") || s.includes("operation not permitted")) {
    return t("{v0}：没有访问权限", { v0: lbl });
  }
  return friendlyFailure(lbl, raw, "");
}

export function friendlyFailure(label: string, output: string, friendly: string): string {
  const f = friendly ? translateBackendText(friendly.trim()) : "";
  const s = `${output}\n${friendly}`.toLowerCase();
  // If backend friendly message was translated to English, trust it as a precise reason.
  if (f && !hasChinese(f) && !hasChinese(friendly)) {
    // Pure English backend/OS message: still apply git-specific patterns below for raw stderr if friendlier.
    if (!f.toLowerCase().startsWith("git ")) return f;
  }
  if (s.includes("non-fast-forward") || s.includes("non-fastforward") || s.includes("fetch first") || s.includes("rejected")) {
    if (f && !hasChinese(f)) return f;
    return t("{v0}被拒绝：远程分支有你本地没有的新提交，请先拉取合并远程更新后再推送", { v0: label });
  }
  if (s.includes("no remote repository") || s.includes("no configured push destination") || s.includes("does not appear to be a git repository") || s.includes("could not read from remote")) {
    return t("{v0}失败：远程地址不可达或尚未配置远程仓库，请在控制台查看详情", { v0: label });
  }
  if (s.includes("authentication failed") || s.includes("could not read username") || s.includes("permission denied")) {
    return t("{v0}失败：远程认证未通过，请检查密钥或账号权限", { v0: label });
  }
  if (s.includes("conflict") || s.includes("automatic merge failed") || s.includes("merge conflict")) {
    return t("{v0}产生了合并冲突，请在提交页解决冲突后继续", { v0: label });
  }
  if (s.includes("nothing to commit") || s.includes("no changes added to commit")) {
    return t("没有可提交的内容");
  }
  if (s.includes("already exists")) {
    return t("{v0}失败：目标名称已存在", { v0: label });
  }
  if (s.includes("uncommitted changes") || s.includes("would be overwritten")) {
    return t("{v0}失败：本地有未提交的修改会被覆盖，请先提交或储藏这些更改", { v0: label });
  }
  if (s.includes("upstream branch") || s.includes("no tracking information")) {
    return t("{v0}失败：当前分支尚未关联上游分支", { v0: label });
  }
  if (f) return f;
  return t("{v0}未成功，具体输出请打开底部控制台查看", { v0: label });
}

// ---------------------------------------------------------------------------
// Diff parsing, hunk extraction and side-by-side layout
// ---------------------------------------------------------------------------

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "note";
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffSection {
  preamble: string[];
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  sections: DiffSection[];
  add: number;
  del: number;
  truncated: boolean;
}

const MAX_PARSE_LINES = 5000;

export function parseDiff(text: string): ParsedDiff {
  const rawLines = text.split("\n");
  const truncated = rawLines.length > MAX_PARSE_LINES;
  const lines = truncated ? rawLines.slice(0, MAX_PARSE_LINES) : rawLines;
  const sections: DiffSection[] = [];
  let cur: DiffSection | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let add = 0;
  let del = 0;

  const ensureSection = (): DiffSection => {
    if (!cur) {
      cur = { preamble: [], hunks: [] };
      sections.push(cur);
    }
    return cur;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      cur = { preamble: [line], hunks: [] };
      sections.push(cur);
      hunk = null;
      continue;
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (m) {
      oldNo = parseInt(m[1], 10);
      newNo = parseInt(m[2], 10);
      hunk = { header: line, lines: [] };
      ensureSection().hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (line.trim().length > 0) ensureSection().preamble.push(line);
      continue;
    }
    if (line.startsWith("+")) {
      hunk.lines.push({ kind: "add", text: line.slice(1), newNo: newNo++ });
      add++;
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ });
      del++;
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    } else if (line.startsWith("\\")) {
      hunk.lines.push({ kind: "note", text: line });
    } else if (line === "") {
      // trailing newline artifact
    } else {
      hunk.lines.push({ kind: "ctx", text: line, oldNo: oldNo++, newNo: newNo++ });
    }
  }

  return {
    sections: sections.filter((s) => s.preamble.length > 0 || s.hunks.length > 0),
    add,
    del,
    truncated,
  };
}

function isFileHeaderLine(l: string): boolean {
  return (
    l.startsWith("diff --git ") ||
    l.startsWith("--- ") ||
    l.startsWith("+++ ") ||
    l.startsWith("new file") ||
    l.startsWith("deleted file") ||
    l.startsWith("old mode") ||
    l.startsWith("new mode") ||
    l.startsWith("similarity ") ||
    l.startsWith("rename from ") ||
    l.startsWith("rename to ")
  );
}

export function buildHunkPatch(section: DiffSection, hunkIndices: number[]): string {
  const headerLines = section.preamble.filter(isFileHeaderLine);
  const lines: string[] = [...headerLines];
  section.hunks.forEach((h, i) => {
    if (!hunkIndices.includes(i)) return;
    lines.push(h.header);
    for (const l of h.lines) {
      if (l.kind === "note") lines.push(l.text);
      else if (l.kind === "add") lines.push(`+${l.text}`);
      else if (l.kind === "del") lines.push(`-${l.text}`);
      else lines.push(` ${l.text}`);
    }
  });
  return lines.join("\n") + "\n";
}

export interface SideBySideRow {
  kind: "ctx" | "change";
  left: DiffLine | null;
  right: DiffLine | null;
}

export function buildSideBySide(hunk: DiffHunk): SideBySideRow[] {
  const out: SideBySideRow[] = [];
  let i = 0;
  while (i < hunk.lines.length) {
    const l = hunk.lines[i];
    if (l.kind === "note") {
      out.push({ kind: "ctx", left: l, right: l });
      i++;
      continue;
    }
    if (l.kind === "ctx") {
      out.push({ kind: "ctx", left: l, right: l });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < hunk.lines.length && hunk.lines[i].kind !== "ctx" && hunk.lines[i].kind !== "note") {
      const cur = hunk.lines[i];
      if (cur.kind === "del") dels.push(cur);
      else adds.push(cur);
      i++;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      out.push({ kind: "change", left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Directory tree for commit view (IDEA-style collapsible folders)
// ---------------------------------------------------------------------------

export interface DirGroup {
  dir: string; // "" for root-level files, otherwise full path like "src/components"
  label: string;
  files: StatusEntry[];
}

export function groupByDirectory(entries: StatusEntry[]): DirGroup[] {
  const map = new Map<string, StatusEntry[]>();
  for (const e of entries) {
    const { dir } = splitPath(e.path);
    const key = dir.replace(/\/$/, "");
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(e);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => {
      if (a === "") return -1;
      if (b === "") return 1;
      return a.localeCompare(b);
    })
    .map(([dir, files]) => ({
      dir,
      label: dir === "" ? t("根目录") : `${dir.split("/").pop()}/`,
      files: files.slice().sort((a, b) => a.path.localeCompare(b.path)),
    }));
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
