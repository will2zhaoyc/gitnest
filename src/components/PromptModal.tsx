import { useEffect, useRef, useState } from "react";

import { t, useLang } from "../i18n";
interface PromptModalProps {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptModal({
  title,
  label,
  initial = "",
  placeholder,
  confirmLabel = t("确定"),
  allowEmpty = false,
  onSubmit,
  onCancel,
}: PromptModalProps) {
  useLang();
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 10);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const submit = () => {
    const v = value.trim();
    if (!v && !allowEmpty) return;
    onSubmit(v);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal prompt-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <h3>{title}</h3>
        </header>
        <div className="modal-body">
          {label && <div className="field-label">{label}</div>}
          <input
            ref={inputRef}
            className="text-input"
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>
        <footer className="modal-foot right">
          <button onClick={onCancel}>{t("取消")}</button>
          <button className="primary" disabled={!allowEmpty && !value.trim()} onClick={submit}>
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}
