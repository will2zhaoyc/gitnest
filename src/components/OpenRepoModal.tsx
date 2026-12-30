import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { cleanErrorText } from "../util";
import { Icon } from "./Icon";

import { t, useLang } from "../i18n";
interface RecentRepoItem {
  root: string;
  name: string;
}

interface OpenRepoModalProps {
  initialTarget: "current" | "new";
  recent: RecentRepoItem[];
  onClose: () => void;
  onOpen: (canonicalRoot: string, target: "current" | "new") => void | Promise<void>;
}

export function OpenRepoModal({ initialTarget, recent, onClose, onOpen }: OpenRepoModalProps) {
  useLang();
  const [path, setPath] = useState("");
  const [target, setTarget] = useState<"current" | "new">(initialTarget);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [browseBusy, setBrowseBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!busyRef.current) onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (overridePath?: string) => {
    const p = (overridePath ?? path).trim();
    if (!p) {
      setError(t("请先填写仓库目录路径"));
      inputRef.current?.focus();
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const info = await api.openRepo(p);
      await onOpen(info.root, target);
      onClose();
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      let msg = raw;
      if (raw.includes("这个目录不是 Git 仓库")) msg = t("这个目录不是 Git 仓库（没有找到 .git），请确认路径后重试");
      else if (raw.includes("无法打开路径")) msg = t("找不到这个目录或没有访问权限，请检查路径是否正确");
      else msg = cleanErrorText(e, t("打开仓库"));
      setError(msg);
      setBusy(false);
    }
  };

  const browse = async () => {
    setBrowseBusy(true);
    setError(null);
    try {
      const picked = await api.browseDirectory(t("选择 Git 仓库目录"), path.trim() || null);
      if (picked) {
        setPath(picked);
        inputRef.current?.focus();
      }
    } catch (e) {
      setError(cleanErrorText(e, t("打开系统目录选择器")));
    } finally {
      setBrowseBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal form-modal" role="dialog" aria-modal="true" aria-label={t("打开 Git 仓库")}>
        <header className="modal-head">
          <div className="modal-title-wrap">
            <h3>{t("打开 Git 仓库")}</h3>
            <div className="modal-sub">{t("粘贴或输入本地仓库目录路径，也可以点击「浏览…」在访达中选择。")}</div>
          </div>
          <button className="icon-btn" title={t("关闭 (Esc)")} onClick={onClose} disabled={busy}>
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="modal-body form-body">
          <div className="form-field">
            <label className="field-label">{t("仓库目录路径")}</label>
            <div className="input-with-btn">
              <input
                ref={inputRef}
                className="text-input"
                value={path}
                placeholder={t("输入或粘贴路径，支持 ~/ 开头，如 ~/code/my-project")}
                onChange={(e) => {
                  setPath(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submit();
                  }
                }}
                disabled={busy}
              />
              <button className="small-btn" onClick={() => void browse()} disabled={busy || browseBusy}>
                {browseBusy ? t("打开中…") : t("浏览…")}
              </button>
            </div>
            <div className="field-hint">{t("支持本地路径与 ~ 缩写；也可以直接把访达中的仓库文件夹拖进窗口打开。")}</div>
          </div>

          {error && (
            <div className="error-box open-repo-error" role="alert">
              <Icon name="warning" size={14} />
              <span>{error}</span>
            </div>
          )}

          <div className="form-field">
            <div className="field-label">{t("打开方式")}</div>
            <div className="radio-group col">
              <label className={`radio-card ${target === "current" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="openTarget"
                  checked={target === "current"}
                  onChange={() => setTarget("current")}
                />
                <span>{t("在当前窗口打开（作为新的仓库标签页）")}</span>
              </label>
              <label className={`radio-card ${target === "new" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="openTarget"
                  checked={target === "new"}
                  onChange={() => setTarget("new")}
                />
                <span>{t("在新窗口中打开（独立窗口，互不干扰）")}</span>
              </label>
            </div>
          </div>

          {recent.length > 0 && (
            <div className="form-field">
              <div className="field-label">{t("最近打开过的仓库（点击填入路径）")}</div>
              <div className="open-repo-recent-list">
                {recent.slice(0, 6).map((r) => (
                  <button
                    key={r.root}
                    type="button"
                    className={`open-repo-recent-item ${path === r.root ? "active" : ""}`}
                    title={r.root}
                    onClick={() => {
                      setPath(r.root);
                      setError(null);
                      inputRef.current?.focus();
                    }}
                    onDoubleClick={() => void submit(r.root)}
                  >
                    <Icon name="folder" size={14} />
                    <span className="open-repo-recent-name">{r.name}</span>
                    <span className="open-repo-recent-path">{r.root.replace(/^\/Users\/[^/]+/, "~")}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <footer className="modal-foot right">
          <button onClick={onClose} disabled={busy}>{t("取消")}</button>
          <button className="primary" onClick={() => void submit()} disabled={busy || !path.trim()}>
            {busy ? t("正在打开…") : target === "new" ? t("在新窗口打开") : t("打开仓库")}
          </button>
        </footer>
      </div>
    </div>
  );
}
