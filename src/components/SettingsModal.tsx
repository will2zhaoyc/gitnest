import { useEffect } from "react";
import { setLang, t, useLang } from "../i18n";
import { setTheme, useTheme, type ThemeId } from "../theme";
import { Icon } from "./Icon";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
}

function ThemePreview({ id }: { id: ThemeId }) {
  useLang();
  return (
    <div className={`theme-thumb thumb-${id}`} aria-hidden="true">
      <div className="tt-bar">
        <span className="tt-dot" />
        <span className="tt-dot" />
        <span className="tt-pill" />
      </div>
      <div className="tt-body">
        <div className="tt-side">
          <div className="tt-line w70" />
          <div className="tt-line w90" />
          <div className="tt-line w60" />
        </div>
        <div className="tt-main">
          <div className="tt-row">
            <span className="tt-node c1" />
            <span className="tt-barline" />
            <span className="tt-chip blue" />
          </div>
          <div className="tt-row">
            <span className="tt-node c2" />
            <span className="tt-barline" />
            <span className="tt-chip gold" />
          </div>
          <div className="tt-diff add">
            <span>+</span>
          </div>
          <div className="tt-diff del">
            <span>−</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SettingsModal({ open, onClose, onOpenShortcuts }: SettingsModalProps) {
  const lang = useLang();
  const theme = useTheme();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const themeOptions: { id: ThemeId; name: string; desc: string }[] = [
    { id: "auto", name: t("跟随系统"), desc: t("随系统深浅色自动切换") },
    { id: "dark", name: t("深色"), desc: t("经典 IDE 深灰主题") },
    { id: "light", name: t("浅色"), desc: t("清爽明亮，适合白天") },
    { id: "midnight", name: t("午夜蓝"), desc: t("深邃蓝黑背景") },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings-modal" role="dialog" aria-label={t("设置")}>
        <div className="modal-head">
          <span className="modal-title">
            <Icon name="settings" size={16} /> {t("设置")}
          </span>
          <button className="icon-btn" type="button" onClick={onClose} title={t("关闭")}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="modal-body settings-body">
          <section className="settings-section">
            <div className="settings-section-head">
              <div className="settings-section-title">{t("语言")}</div>
              <div className="settings-section-desc">{t("切换界面文案和 macOS 顶部菜单栏语言，立即生效")}</div>
            </div>
            <div className="lang-grid">
              <button
                type="button"
                className={`lang-card ${lang === "en" ? "selected" : ""}`}
                onClick={() => setLang("en")}
              >
                <div className="lang-card-top">
                  <span className="lang-card-name">English</span>
                  <span className="lang-card-check">
                    {lang === "en" && <Icon name="check" size={14} />}
                  </span>
                </div>
                <div className="lang-card-sub">{t("英文界面与原生菜单")}</div>
              </button>
              <button
                type="button"
                className={`lang-card ${lang === "zh" ? "selected" : ""}`}
                onClick={() => setLang("zh")}
              >
                <div className="lang-card-top">
                  <span className="lang-card-name">{t("简体中文")}</span>
                  <span className="lang-card-check">
                    {lang === "zh" && <Icon name="check" size={14} />}
                  </span>
                </div>
                <div className="lang-card-sub">{t("中文界面与原生菜单")}</div>
              </button>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <div className="settings-section-title">{t("主题")}</div>
              <div className="settings-section-desc">{t("配色应用到分支图、标签、差异对比和全部面板")}</div>
            </div>
            <div className="theme-grid">
              {themeOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`theme-card ${theme === opt.id ? "selected" : ""}`}
                  onClick={() => setTheme(opt.id)}
                >
                  <ThemePreview id={opt.id} />
                  <div className="theme-card-info">
                    <div className="theme-card-head-row">
                      <span className="theme-card-name">{opt.name}</span>
                      {theme === opt.id && (
                        <span className="theme-card-active">
                          <Icon name="check" size={13} />
                        </span>
                      )}
                    </div>
                    <span className="theme-card-desc">{opt.desc}</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>

        <div className="modal-foot settings-foot">
          <span className="settings-save-hint">{t("更改会自动保存并同步到所有打开的窗口")}</span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onOpenShortcuts}>
            {t("键盘快捷键")}
          </button>
          <button type="button" className="btn primary" onClick={onClose} autoFocus>
            {t("完成")}
          </button>
        </div>
      </div>
    </div>
  );
}
