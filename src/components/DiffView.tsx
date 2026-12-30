import { useMemo } from "react";
import type { DiffResult } from "../api";

interface Row {
  kind: "meta" | "hunk" | "add" | "del" | "ctx" | "note";
  text: string;
  oldNo?: string;
  newNo?: string;
}

const MAX_ROWS = 4000;

function parseUnifiedDiff(text: string): Row[] {
  const rows: Row[] = [];
  const lines = text.split("\n");
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      rows.push({ kind: "meta", text: line });
      continue;
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (m) {
      oldNo = parseInt(m[1], 10);
      newNo = parseInt(m[2], 10);
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) {
      if (line.length > 0) rows.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ kind: "add", text: line.slice(1), newNo: String(newNo++) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line.slice(1), oldNo: String(oldNo++) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "ctx", text: line.slice(1), oldNo: String(oldNo++), newNo: String(newNo++) });
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "note", text: line });
    } else if (line === "") {
      // trailing newline artifact: skip
    } else {
      rows.push({ kind: "ctx", text: line, oldNo: String(oldNo++), newNo: String(newNo++) });
    }
    if (rows.length > MAX_ROWS) break;
  }
  return rows;
}

interface DiffViewProps {
  diff: DiffResult | null;
  loading?: boolean;
  emptyText?: string;
}

export function DiffView({ diff, loading, emptyText }: DiffViewProps) {
  const rows = useMemo(() => (diff && !diff.binary && !diff.raw ? parseUnifiedDiff(diff.text) : []), [diff]);

  if (loading) {
    return <div className="diff-empty">正在加载 diff…</div>;
  }
  if (!diff) {
    return <div className="diff-empty">{emptyText ?? "选择一项以查看差异"}</div>;
  }
  if (diff.binary) {
    return <div className="diff-empty">二进制文件，无法显示文本差异</div>;
  }
  if (diff.raw) {
    const lines = diff.text.split("\n");
    return (
      <div className="diff-scroll raw">
        <pre className="raw-content">
          {lines.map((l, i) => {
            const marker =
              l.startsWith("<<<<<<<") ||
              l.startsWith("=======") ||
              l.startsWith(">>>>>>>") ||
              l.startsWith("|||||||");
            return (
              <div key={i} className={marker ? "raw-line raw-marker" : "raw-line"}>
                {l || " "}
              </div>
            );
          })}
        </pre>
      </div>
    );
  }
  if (!diff.text.trim()) {
    return <div className="diff-empty">{emptyText ?? "没有差异"}</div>;
  }

  return (
    <div className="diff-scroll">
      <table className="diff-table">
        <tbody>
          {rows.map((r, i) => {
            if (r.kind === "meta") {
              return (
                <tr key={i} className="diff-meta">
                  <td colSpan={3}>{r.text}</td>
                </tr>
              );
            }
            if (r.kind === "hunk") {
              return (
                <tr key={i} className="diff-hunk">
                  <td colSpan={3}>{r.text}</td>
                </tr>
              );
            }
            if (r.kind === "note") {
              return (
                <tr key={i} className="diff-note">
                  <td colSpan={3}>{r.text}</td>
                </tr>
              );
            }
            const cls = r.kind === "add" ? "diff-add" : r.kind === "del" ? "diff-del" : "diff-ctx";
            const sign = r.kind === "add" ? "+" : r.kind === "del" ? "-" : " ";
            return (
              <tr key={i} className={cls}>
                <td className="diff-num">{r.oldNo ?? ""}</td>
                <td className="diff-num">{r.newNo ?? ""}</td>
                <td className="diff-code">
                  <span className="diff-sign">{sign}</span>
                  <span>{r.text}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length >= MAX_ROWS && <div className="diff-truncated">差异过大，仅显示前 {MAX_ROWS} 行</div>}
    </div>
  );
}
