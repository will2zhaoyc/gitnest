import { useMemo } from "react";
import type { DiffResult, FilePatch } from "../api";
import { buildHunkPatch, buildSideBySide, parseDiff, type DiffLine } from "../util";

import { t, useLang } from "../i18n";
export interface HunkActionInfo {
  label: string;
  danger?: boolean;
}

interface DiffViewProps {
  diff: DiffResult | null;
  loading?: boolean;
  emptyText?: string;
  sideBySide?: boolean;
  filePath?: string | null;
  selectableHunks?: boolean;
  checkedHunks?: Set<string>;
  onToggleHunk?: (key: string) => void;
  hunkAction?: HunkActionInfo | null;
  onHunkAction?: (patch: FilePatch) => void;
}

function renderCellContent(l: DiffLine | null | undefined, side: "left" | "right", sideBySide: boolean) {
  if (!l) return <span className="sbs-empty-line" />;
  if (l.kind === "note") return l.text;
  const sign = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ";
  if (sideBySide) {
    return <span className="diff-code-inner">{l.text || " "}</span>;
  }
  return (
    <>
      <span className="diff-sign">{sign}</span>
      <span className="diff-code-inner">{l.text || " "}</span>
    </>
  );
}

export function DiffView({
  diff,
  loading,
  emptyText,
  sideBySide = false,
  filePath,
  selectableHunks = false,
  checkedHunks,
  onToggleHunk,
  hunkAction,
  onHunkAction,
}: DiffViewProps) {
  useLang();
  const parsed = useMemo(() => (diff && !diff.binary && !diff.raw ? parseDiff(diff.text) : null), [diff]);

  if (loading) {
    return <div className="diff-empty">{t("正在加载差异…")}</div>;
  }
  if (!diff) {
    return <div className="diff-empty">{emptyText ?? t("选择一项以查看差异")}</div>;
  }
  if (diff.binary) {
    return <div className="diff-empty">{t("二进制文件，无法显示文本差异")}</div>;
  }
  if (diff.raw) {
    return (
      <div className="diff-scroll raw">
        <pre className="raw-content">
          {diff.text.split("\n").map((l, i) => {
            const marker =
              l.startsWith("<<<<<<<") || l.startsWith("=======") || l.startsWith(">>>>>>>") || l.startsWith("|||||||");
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
  if (!parsed || parsed.sections.length === 0 || parsed.sections.every((s) => s.hunks.length === 0)) {
    return <div className="diff-empty">{emptyText ?? t("当前文件没有文本差异（可能仅有权限或模式变更）")}</div>;
  }

  const multi = parsed.sections.length > 1;

  return (
    <div className="diff-scroll">
      {parsed.sections.map((sec, si) => {
        const newLine = sec.preamble.find((l) => l.startsWith("+++ "));
        const fileLabel = newLine ? newLine.slice(4).replace(/^b\//, "") : t("差异{v0}", { v0: (si + 1) });
        return (
          <div className="diff-section" key={si}>
            {multi && <div className="diff-section-title">{fileLabel}</div>}
            <table className={`diff-table ${sideBySide ? "sbs" : "unified"}`}>
              <tbody>
                {sec.hunks.map((h, hi) => {
                  const key = `${si}:${hi}`;
                  const checked = checkedHunks?.has(key) ?? false;
                  return (
                    <HunkRows
                      key={key}
                      hunk={h}
                      sideBySide={sideBySide}
                      checkbox={
                        selectableHunks && !parsed.truncated ? (
                          <input
                            type="checkbox"
                            className="checkbox hunk-checkbox"
                            checked={checked}
                            title={t("勾选此差异块参与部分提交")}
                            onChange={() => onToggleHunk?.(key)}
                          />
                        ) : null
                      }
                      action={
                        hunkAction && onHunkAction && filePath && !parsed.truncated ? (
                          <button
                            className={`hunk-action-btn ${hunkAction.danger ? "danger" : ""}`}
                            onClick={() => onHunkAction({ file: filePath, patch: buildHunkPatch(sec, [hi]) })}
                          >
                            {hunkAction.label}
                          </button>
                        ) : null
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
      {parsed.truncated && <div className="diff-truncated">{t("差异过大，仅显示前 5000 行；超大差异请按整个文件操作")}</div>}
    </div>
  );
}

function HunkRows({
  hunk,
  sideBySide,
  checkbox,
  action,
}: {
  hunk: { header: string; lines: DiffLine[] };
  sideBySide: boolean;
  checkbox?: React.ReactNode;
  action?: React.ReactNode;
}) {
  const rows = useMemo(() => (sideBySide ? buildSideBySide(hunk) : null), [hunk, sideBySide]);
  const hunkRange = hunk.header.replace(/^(@@ .*? @@)(.*)$/, "$1");

  return (
    <>
      <tr className="diff-hunk">
        <td colSpan={sideBySide ? 4 : 4}>
          <div className="hunk-bar">
            <div className="hunk-bar-left">
              {checkbox}
              <span className="hunk-range">{hunkRange}</span>
            </div>
            {action && <div className="hunk-bar-action">{action}</div>}
          </div>
        </td>
      </tr>
      {sideBySide && rows
        ? rows.map((r, i) => {
            if (r.left?.kind === "note") {
              return (
                <tr key={i} className="diff-note">
                  <td colSpan={4}>{r.left.text}</td>
                </tr>
              );
            }
            const lKind = r.left ? r.left.kind : "blank";
            const rKind = r.right ? r.right.kind : "blank";
            const lCls = lKind === "del" ? "diff-del" : lKind === "add" ? "diff-add" : "diff-ctx";
            const rCls = rKind === "del" ? "diff-del" : rKind === "add" ? "diff-add" : "diff-ctx";
            return (
              <tr key={i} className="sbs-row">
                <td className={`diff-num ${lKind === "blank" ? "sbs-blank" : lCls}`}>
                  {r.left?.oldNo ?? ""}
                </td>
                <td className={`diff-code sbs-code ${lKind === "blank" ? "sbs-blank" : lCls}`}>
                  {renderCellContent(r.left, "left", true)}
                </td>
                <td className={`diff-num ${rKind === "blank" ? "sbs-blank" : rCls}`}>
                  {r.right?.newNo ?? ""}
                </td>
                <td className={`diff-code sbs-code ${rKind === "blank" ? "sbs-blank" : rCls}`}>
                  {renderCellContent(r.right, "right", true)}
                </td>
              </tr>
            );
          })
        : hunk.lines.map((l, i) => {
            if (l.kind === "note") {
              return (
                <tr key={i} className="diff-note">
                  <td colSpan={4}>{l.text}</td>
                </tr>
              );
            }
            const cls = l.kind === "add" ? "diff-add" : l.kind === "del" ? "diff-del" : "diff-ctx";
            return (
              <tr key={i} className={cls}>
                <td className="diff-num">{l.oldNo ?? ""}</td>
                <td className="diff-num">{l.newNo ?? ""}</td>
                <td className="diff-code" colSpan={2}>
                  {renderCellContent(l, "left", false)}
                </td>
              </tr>
            );
          })}
    </>
  );
}
