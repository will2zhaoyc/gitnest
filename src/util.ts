export function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() / 1000 - ts);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  if (diff < 86400 * 365) return `${Math.floor(diff / 86400 / 30)} 个月前`;
  return `${Math.floor(diff / 86400 / 365)} 年前`;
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

export function statusLetter(e: { index: string; worktree: string; conflict: boolean; kind: string }): string {
  if (e.conflict) return "!";
  if (e.kind === "untracked") return "?";
  const pick = (c: string) => (c && c !== "." && c !== " " ? c : "");
  return pick(e.worktree) || pick(e.index) || "M";
}

export function firstLine(s: string): string {
  const lines = s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  // Skip porcelain-style status lines like "M\tREADME.md" emitted by checkout/merge.
  const meaningful = lines.find((l) => !/^[MADRCU?!]{1,2}\s/.test(l));
  return meaningful ?? lines[0] ?? "";
}

export function operationLabel(op: string | null): string {
  switch (op) {
    case "merge":
      return "Merge";
    case "rebase":
      return "Rebase";
    case "cherry-pick":
      return "Cherry-Pick";
    case "revert":
      return "Revert";
    default:
      return op ?? "";
  }
}
