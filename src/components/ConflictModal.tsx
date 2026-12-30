import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Icon } from "./Icon";

type Choice = "ours" | "theirs" | "both" | null;

interface CommonSeg {
  type: "common";
  lines: string[];
}

interface ConflictSeg {
  type: "conflict";
  ours: string[];
  theirs: string[];
  oursLabel: string;
  theirsLabel: string;
  choice: Choice;
}

type Seg = CommonSeg | ConflictSeg;

interface Parsed {
  segs: Seg[];
  endsWithNewline: boolean;
  conflictCount: number;
}

export function parseConflicts(content: string): Parsed {
  const endsWithNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (endsWithNewline) lines.pop();

  const segs: Seg[] = [];
  let common: string[] = [];
  let state: "normal" | "ours" | "base" | "theirs" = "normal";
  let ours: string[] = [];
  let theirs: string[] = [];
  let oursLabel = "";
  let theirsLabel = "";
  let conflictCount = 0;

  const flushCommon = () => {
    if (common.length > 0) {
      segs.push({ type: "common", lines: common });
      common = [];
    }
  };

  for (const line of lines) {
    if (state === "normal") {
      if (line.startsWith("<<<<<<<")) {
        flushCommon();
        oursLabel = line.slice(7).trim();
        ours = [];
        theirs = [];
        theirsLabel = "";
        state = "ours";
        conflictCount++;
      } else {
        common.push(line);
      }
    } else if (state === "ours") {
      if (line.startsWith("|||||||")) {
        state = "base";
      } else if (line.startsWith("=======")) {
        state = "theirs";
      } else {
        ours.push(line);
      }
    } else if (state === "base") {
      if (line.startsWith("=======")) state = "theirs";
    } else if (state === "theirs") {
      if (line.startsWith(">>>>>>>")) {
        theirsLabel = line.slice(7).trim();
        segs.push({ type: "conflict", ours, theirs, oursLabel, theirsLabel, choice: null });
        state = "normal";
      } else {
        theirs.push(line);
      }
    }
  }
  if (state !== "normal") {
    // Unterminated conflict marker: keep whatever was collected so the user can still edit it.
    segs.push({ type: "conflict", ours, theirs, oursLabel, theirsLabel, choice: null });
  }
  flushCommon();
  return { segs, endsWithNewline, conflictCount };
}

function choiceLines(c: ConflictSeg): string[] {
  if (c.choice === "ours") return c.ours;
  if (c.choice === "theirs") return c.theirs;
  if (c.choice === "both") return [...c.ours, ...c.theirs];
  return [];
}

export function buildResolved(segs: Seg[], endsWithNewline: boolean): string {
  const out: string[] = [];
  for (const s of segs) {
    if (s.type === "common") {
      out.push(...s.lines);
    } else if (s.choice === null) {
      out.push(`<<<<<<< ${s.oursLabel || "当前"}（未解决）`);
      out.push(...s.ours);
      out.push("=======");
      out.push(...s.theirs);
      out.push(`>>>>>>> ${s.theirsLabel || "传入"}`);
    } else {
      out.push(...choiceLines(s));
    }
  }
  return out.join("\n") + (endsWithNewline ? "\n" : "");
}

interface ConflictModalProps {
  repoRoot: string;
  file: string;
  onClose: () => void;
  onResolved: () => void;
  showToast: (text: string, kind?: "info" | "ok" | "error") => void;
}

export function ConflictModal({ repoRoot, file, onClose, onResolved, showToast }: ConflictModalProps) {
  const [loading, setLoading] = useState(true);
  const [segs, setSegs] = useState<Seg[]>([]);
  const [endsWithNewline, setEndsWithNewline] = useState(true);
  const [idx, setIdx] = useState(0);
  const [finalText, setFinalText] = useState("");
  const [manual, setManual] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getConflict(repoRoot, file)
      .then((text) => {
        if (cancelled) return;
        const parsed = parseConflicts(text);
        setSegs(parsed.segs);
        setEndsWithNewline(parsed.endsWithNewline);
        setFinalText(buildResolved(parsed.segs, parsed.endsWithNewline));
        setIdx(0);
        setManual(false);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoRoot, file]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const conflicts = useMemo(() => segs.filter((s): s is ConflictSeg => s.type === "conflict"), [segs]);
  const resolvedCount = conflicts.filter((c) => c.choice !== null).length;
  const allResolved = conflicts.length > 0 && resolvedCount === conflicts.length;
  const safeIdx = Math.min(idx, Math.max(0, conflicts.length - 1));
  const current = conflicts[safeIdx];

  const applyChoice = (conflictIndex: number, choice: Choice) => {
    let k = -1;
    const next = segs.map((s) => {
      if (s.type === "conflict") {
        k++;
        if (k === conflictIndex) return { ...s, choice };
      }
      return s;
    });
    setSegs(next);
    if (!manual) setFinalText(buildResolved(next, endsWithNewline));
  };

  const applyAll = (choice: Choice) => {
    const next = segs.map((s) => (s.type === "conflict" ? { ...s, choice } : s));
    setSegs(next);
    if (!manual) setFinalText(buildResolved(next, endsWithNewline));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.resolveConflict(repoRoot, file, finalText);
      if (!res.success) {
        setError(res.output || "保存失败");
        return;
      }
      showToast(`已解决冲突：${file}`, "ok");
      onResolved();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const resultPreview = current
    ? current.choice === "ours"
      ? current.ours.join("\n")
      : current.choice === "theirs"
      ? current.theirs.join("\n")
      : current.choice === "both"
      ? [...current.ours, ...current.theirs].join("\n")
      : ""
    : "";

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal conflict-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <div className="modal-title-wrap">
            <h3>解决冲突</h3>
            <div className="modal-sub">{file}</div>
          </div>
          <button className="icon-btn" title="关闭 (Esc)" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>

        {loading ? (
          <div className="modal-body center">正在读取文件…</div>
        ) : error && conflicts.length === 0 && segs.length === 0 ? (
          <div className="modal-body center">
            <div className="error-box">{error}</div>
          </div>
        ) : conflicts.length === 0 ? (
          <div className="modal-body col center">
            <p className="muted">未发现标准的冲突标记（可能已经解决，或为二进制冲突）。</p>
            <div className="modal-actions">
              <button onClick={onClose}>取消</button>
              <button className="primary" disabled={saving} onClick={save}>
                直接标记为已解决
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="conflict-toolbar">
              <span className="conflict-progress">
                第 <b>{safeIdx + 1}</b> / {conflicts.length} 处 · 已解决 <b>{resolvedCount}</b> / {conflicts.length}
              </span>
              <div className="spacer" />
              <button className="ghost" onClick={() => applyAll("ours")}>
                全部采纳左侧
              </button>
              <button className="ghost" onClick={() => applyAll("theirs")}>
                全部采纳右侧
              </button>
              <span className="toolbar-sep" />
              <button className="ghost" disabled={safeIdx === 0} onClick={() => setIdx(safeIdx - 1)}>
                上一处
              </button>
              <button
                className="ghost"
                disabled={safeIdx >= conflicts.length - 1}
                onClick={() => setIdx(safeIdx + 1)}
              >
                下一处
              </button>
            </div>

            {current && (
              <div className="conflict-cols">
                <div className={`conflict-col ${current.choice === "ours" ? "chosen" : ""}`}>
                  <div className="conflict-col-head">
                    <span>左侧 · 当前分支</span>
                    {current.oursLabel && <span className="chip">{current.oursLabel}</span>}
                  </div>
                  <pre className="conflict-code">{current.ours.join("\n") || "（空）"}</pre>
                  <button className="conflict-btn" onClick={() => applyChoice(safeIdx, "ours")}>
                    « 采纳左侧
                  </button>
                </div>

                <div className="conflict-col result">
                  <div className="conflict-col-head">
                    <span>合并结果</span>
                    {current.choice === null ? (
                      <span className="chip warn">未解决</span>
                    ) : current.choice === "ours" ? (
                      <span className="chip ok">已采纳左侧</span>
                    ) : current.choice === "theirs" ? (
                      <span className="chip ok">已采纳右侧</span>
                    ) : (
                      <span className="chip ok">两侧都保留</span>
                    )}
                  </div>
                  <pre className={`conflict-code ${current.choice === null ? "placeholder" : ""}`}>
                    {current.choice === null ? "请在左侧或右侧选择要保留的内容" : resultPreview || "（空）"}
                  </pre>
                  <div className="conflict-result-actions">
                    <button onClick={() => applyChoice(safeIdx, "ours")}>保留左侧</button>
                    <button onClick={() => applyChoice(safeIdx, "both")}>两侧都保留</button>
                    <button onClick={() => applyChoice(safeIdx, "theirs")}>保留右侧</button>
                  </div>
                </div>

                <div className={`conflict-col ${current.choice === "theirs" ? "chosen" : ""}`}>
                  <div className="conflict-col-head">
                    <span>右侧 · 传入分支</span>
                    {current.theirsLabel && <span className="chip">{current.theirsLabel}</span>}
                  </div>
                  <pre className="conflict-code">{current.theirs.join("\n") || "（空）"}</pre>
                  <button className="conflict-btn" onClick={() => applyChoice(safeIdx, "theirs")}>
                    采纳右侧 »
                  </button>
                </div>
              </div>
            )}

            <details className="conflict-final" open={manual}>
              <summary>
                最终文件内容（可手动编辑）{manual ? " · 已手动修改" : ""}
                {manual && (
                  <button
                    className="ghost small"
                    onClick={(e) => {
                      e.preventDefault();
                      setManual(false);
                      setFinalText(buildResolved(segs, endsWithNewline));
                    }}
                  >
                    重置为按块选择的结果
                  </button>
                )}
              </summary>
              <textarea
                className="conflict-final-text"
                spellCheck={false}
                value={finalText}
                onChange={(e) => {
                  setManual(true);
                  setFinalText(e.target.value);
                }}
              />
            </details>
          </>
        )}

        {error && conflicts.length > 0 && <div className="error-box modal-error">{error}</div>}

        {conflicts.length > 0 && (
          <footer className="modal-foot">
            <span className="muted small">
              {allResolved ? "全部冲突已处理，可保存并标记为已解决。" : "还有未处理的冲突块。"}
            </span>
            <div className="spacer" />
            <button onClick={onClose}>取消</button>
            <button className="primary" disabled={saving || (!allResolved && !manual)} onClick={save}>
              {saving ? "保存中…" : "保存并标记为已解决"}
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}
