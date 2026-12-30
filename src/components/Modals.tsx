import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "./Icon";
import { SelectDropdown } from "./Popover";

import { t, useLang } from "../i18n";
// ---------------------------------------------------------------------------
// ConfirmModal: pure Chinese confirmation dialog replacing English ask() boxes
// ---------------------------------------------------------------------------

interface ConfirmModalProps {
  title: string;
  message: string;
  files?: string[];
  confirmLabel?: string;
  danger?: boolean;
  checkboxLabel?: string;
  initialChecked?: boolean;
  onConfirm: (checked: boolean) => void;
  onCancel: () => void;
}

export function ConfirmModal({
  title,
  message,
  files,
  confirmLabel = t("确定"),
  danger = false,
  checkboxLabel,
  initialChecked = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useLang();
  const [checked, setChecked] = useState(initialChecked);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      if (danger) cancelRef.current?.focus();
      else confirmRef.current?.focus();
    }, 15);
    return () => clearTimeout(t);
  }, [danger]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal confirm-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <h3>{title}</h3>
        </header>
        <div className="modal-body">
          <div className="confirm-message">{message}</div>
          {files && files.length > 0 && (
            <div className="confirm-file-list">
              {files.slice(0, 12).map((f) => (
                <div key={f} className="confirm-file-item" title={f}>
                  {f}
                </div>
              ))}
              {files.length > 12 && <div className="confirm-file-more">{t("… 等共{v0}项", { v0: (files.length) })}</div>}
            </div>
          )}
          {checkboxLabel && (
            <label className="check-label confirm-check">
              <input
                type="checkbox"
                className="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
              />
              <span>{checkboxLabel}</span>
            </label>
          )}
        </div>
        <footer className="modal-foot right">
          <button ref={cancelRef} onClick={onCancel}>{t("取消")}</button>
          <button
            ref={confirmRef}
            className={danger ? "danger-btn" : "primary"}
            onClick={() => onConfirm(checked)}
          >
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// FormModal: multi-field form dialog (worktree creation, reset mode, etc.)
// ---------------------------------------------------------------------------

export interface FieldSpec {
  key: string;
  label: string;
  type: "text" | "select" | "radio" | "checkbox";
  options?: { value: string; label: string }[];
  initial?: string | boolean;
  placeholder?: string;
  hint?: string;
  browseDirectory?: boolean;
  showIf?: (values: Record<string, string | boolean>) => boolean;
}

export interface FormAction {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

interface FormModalProps {
  title: string;
  subtitle?: string;
  fields: FieldSpec[];
  actions?: FormAction[];
  validate?: (values: Record<string, string | boolean>) => string | null;
  onSubmit: (values: Record<string, string | boolean>, action: string) => void;
  onCancel: () => void;
}

export function FormModal({ title, subtitle, fields, actions, validate, onSubmit, onCancel }: FormModalProps) {
  useLang();
  const [values, setValues] = useState<Record<string, string | boolean>>(() => {
    const init: Record<string, string | boolean> = {};
    for (const f of fields) {
      if (f.initial !== undefined) init[f.key] = f.initial;
      else if (f.type === "checkbox") init[f.key] = false;
      else if ((f.type === "select" || f.type === "radio") && f.options && f.options.length > 0) init[f.key] = f.options[0].value;
      else init[f.key] = "";
    }
    return init;
  });
  const [error, setError] = useState<string | null>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => firstInputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const acts: FormAction[] = actions ?? [{ id: "ok", label: t("确定"), primary: true }];

  const submit = (actionId: string) => {
    const err = validate?.(values) ?? null;
    if (err) {
      setError(err);
      return;
    }
    onSubmit(values, actionId);
  };

  let firstTextAssigned = false;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal form-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <div className="modal-title-wrap">
            <h3>{title}</h3>
            {subtitle && <div className="modal-sub">{subtitle}</div>}
          </div>
          <button className="icon-btn" title={t("关闭 (Esc)")} onClick={onCancel}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="modal-body form-body">
          {fields.map((f) => {
            if (f.showIf && !f.showIf(values)) return null;
            const setVal = (v: string | boolean) => {
              setError(null);
              setValues((prev) => ({ ...prev, [f.key]: v }));
            };
            if (f.type === "radio") {
              return (
                <div key={f.key} className="form-field">
                  <div className="field-label">{f.label}</div>
                  <div className="radio-group col">
                    {(f.options ?? []).map((opt) => (
                      <label key={opt.value} className={`radio-card ${values[f.key] === opt.value ? "selected" : ""}`}>
                        <input
                          type="radio"
                          name={f.key}
                          checked={values[f.key] === opt.value}
                          onChange={() => setVal(opt.value)}
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            }
            if (f.type === "select") {
              return (
                <div key={f.key} className="form-field">
                  <label className="field-label">{f.label}</label>
                  <select
                    className="select-input"
                    value={String(values[f.key] ?? "")}
                    onChange={(e) => setVal(e.target.value)}
                  >
                    {(f.options ?? []).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {f.hint && <div className="field-hint">{f.hint}</div>}
                </div>
              );
            }
            if (f.type === "checkbox") {
              return (
                <div key={f.key} className="form-field">
                  <label className="check-label">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={Boolean(values[f.key])}
                      onChange={(e) => setVal(e.target.checked)}
                    />
                    <span>{f.label}</span>
                  </label>
                  {f.hint && <div className="field-hint">{f.hint}</div>}
                </div>
              );
            }
            const showFocus = !firstTextAssigned;
            if (!firstTextAssigned) firstTextAssigned = true;
            return (
              <div key={f.key} className="form-field">
                <label className="field-label">{f.label}</label>
                <div className="input-with-btn">
                  <input
                    ref={showFocus ? firstInputRef : undefined}
                    className="text-input"
                    value={String(values[f.key] ?? "")}
                    placeholder={f.placeholder}
                    spellCheck={false}
                    onChange={(e) => setVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && acts[0]) {
                        e.preventDefault();
                        submit(acts[0].id);
                      }
                    }}
                  />
                  {f.browseDirectory && (
                    <button
                      className="small-btn"
                      onClick={async () => {
                        try {
                          const picked = await api.browseDirectory(
                            t("选择工作树所在位置"),
                            String(values[f.key] ?? "") || null
                          );
                          if (picked) setVal(picked);
                        } catch {
                          /* ignore */
                        }
                      }}
                    >{t("浏览…")}</button>
                  )}
                </div>
              </div>
            );
          })}
          {error && <div className="error-box">{error}</div>}
        </div>
        <footer className="modal-foot right">
          <button onClick={onCancel}>{t("取消")}</button>
          {acts.map((a) => (
            <button
              key={a.id}
              className={a.danger ? "danger-btn" : a.primary ? "primary" : ""}
              onClick={() => submit(a.id)}
            >
              {a.label}
            </button>
          ))}
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ShortcutsModal
// ---------------------------------------------------------------------------

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  useLang();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const groups: { title: string; rows: [string, string][] }[] = [
    {
      title: t("窗口与多仓库标签"),
      rows: [
        [t("打开仓库到当前窗口"), "⌘O"],
        [t("在新窗口打开仓库"), "⇧⌘O"],
        [t("新建空窗口"), "⌘N"],
        [t("关闭当前标签页"), "⌘W"],
        [t("关闭整个窗口"), "⇧⌘W"],
        [t("上一个 / 下一个仓库标签"), t("⌥⌘← / ⌥⌘→ 或 ⌃⇧Tab / ⌃Tab")],
        [t("在访达中显示当前仓库"), t("顶部更多菜单")],
      ],
    },
    {
      title: t("视图与刷新"),
      rows: [
        [t("切到提交视图"), "⌘K"],
        [t("切到日志视图"), "⌘9"],
        [t("刷新当前仓库"), "⌘R"],
        [t("设置（语言与主题）"), "⌘,"],
  [t("显示 / 隐藏控制台"), "⌘J"],
        [t("在日志中聚焦搜索框"), t("⌘F（日志视图内）")],
        [t("日志 / 文件列表上下移动"), "↑ / ↓"],
        [t("提交 / 修订提交"), t("⌘Enter（在提交框内）")],
        [t("关闭菜单、弹窗或筛选"), "Esc"],
      ],
    },
    {
      title: t("远程同步"),
      rows: [
        [t("获取全部远程更新"), t("顶部「获取」")],
        [t("拉取当前分支"), "⌘T"],
        [t("推送当前分支"), "⇧⌘K"],
      ],
    },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal shortcuts-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <h3>{t("键盘快捷键")}</h3>
          <button className="icon-btn" onClick={onClose} title={t("关闭")}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="modal-body shortcuts-body">
          {groups.map((g) => (
            <div key={g.title} className="shortcut-group">
              <div className="section-label">{g.title}</div>
              {g.rows.map(([label, key]) => (
                <div key={label} className="shortcut-row">
                  <span>{label}</span>
                  <kbd>{key}</kbd>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
