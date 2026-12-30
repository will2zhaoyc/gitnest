# GitNest

> IDEA Git 的手感，终于不用开 IDE 了。

GitNest 是一个 macOS 原生 Git 桌面客户端（Tauri 2 + React/TypeScript + Rust），把 IntelliJ IDEA 的 Git 工具窗体验（Changelist 勾选提交、提交日志图、三栏冲突解决器）与 Sourcetree 式的轻量独立窗口结合起来。

![GitNest](app-icon.png)

## MVP 已实现的功能

- **打开 / 切换仓库**：欢迎页选择目录、最近仓库列表（`localStorage` 记忆）、顶栏仓库下拉切换；也支持命令行参数 `gitnest /path/to/repo`。
- **日志（⌘9）**
  - 泳道式提交图（后端计算 lane 布局，SVG 绘制直线 + 贝塞尔分支）。
  - 分支 / 远程分支 / 标签徽标（HEAD 加粗），作者、相对时间、短哈希，列表内即时筛选。
  - 提交详情：标题、正文、作者、时间、父提交、变更文件列表 + 逐文件 unified diff。
  - 右键菜单：从此提交新建分支、打标签、Cherry-Pick、Revert、重置当前分支到此提交（`--mixed`）、复制完整哈希。
  - 「加载更多」分页（每次 +200）。
- **提交（⌘K）**
  - IDEA 风格「默认变更列表」：默认全选、逐文件勾选，无需手动 `git add`；显示 M / A / D / R / ? / ! 状态。
  - 选中文件即时查看工作区 diff（含未跟踪文件、冲突文件原始内容）。
  - 提交信息、修订上次提交（Amend，自动带入上次提交信息；不勾选文件时也可只修改提交信息）、「提交」「提交并推送」。
  - 部分文件提交：后端用临时 `GIT_INDEX_FILE` 实现只提交勾选文件，成功后同步真实 index。
  - 冲突文件显示「解决冲突…」，打开三栏合并工具；合并 / 变基 / Cherry-Pick / Revert 进行中时顶部显示操作横幅（继续 / 中止）。
  - 「提交并推送」/ Push 失败（如未设置上游）会把 git 原始输出展示在通知里。
- **三栏冲突解决器**
  - 解析 `<<<<<<<` / `|||||||`（diff3 base，忽略）/ `=======` / `>>>>>>>` 冲突块。
  - 左（当前分支）| 中（合并结果预览）| 右（传入分支），逐块选择「采纳左侧 / 采纳右侧 / 两侧都保留」，支持全部采纳、上一处 / 下一处、进度显示。
  - 「最终文件内容」可手动编辑（或一键重置回按块选择的结果）；保存后写回文件并 `git add` 标记已解决。
  - 没有冲突标记（如二进制冲突）时可直接「标记为已解决」。
- **分支**
  - 本地 / 远程 / 标签列表；本地分支行内按钮：检出、合并、变基、删除（未合并时可二次确认强制删除）。
  - 远程分支一键检出为本地跟踪分支；新建分支并检出；标签创建（通过日志右键）。
  - 主区域展示 HEAD、上游、ahead/behind 与进行中的操作。
- **贮藏（Stash）**
  - 贮藏当前更改（含未跟踪文件，可填说明）、列表、查看 diff、应用（pop）、删除。
- **Git 控制台**
  - 底部抽屉实时记录每一条 git 命令（cwd、成功 / 失败、输出），最多保留 200 条，可清空。
- **快捷键**：⌘K 提交视图、⌘9 日志视图、⌘⇧K Push、⌘T Pull、⌘R 刷新、⌘Enter 提交、Esc 关闭菜单 / 弹窗。
- **IDEA New UI 深色主题**：`#1e1f22` 背景 / `#2b2d30` 面板 / `#3574f0` 强调色，等宽字体展示 diff 与哈希。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 壳 | Tauri 2（`@tauri-apps/cli` 2.13、`tauri-plugin-dialog` 2） |
| 前端 | React 19 + TypeScript 7 + Vite 8，纯手写 CSS（无 UI 库） |
| 后端 | Rust（`src-tauri/src/main.rs`，32 个 `#[tauri::command]`） |
| Git 读写 | MVP 全部调用系统 `git` CLI（`-c core.quotepath=false`、`GIT_TERMINAL_PROMPT=0`、`GIT_EDITOR=true`），未引入 libgit2 |

## 目录结构

```
gitnest/
├── app-icon.png                 # 1024 源图标（scripts/gen-icon.mjs 纯 Node 生成）
├── index.html
├── package.json / vite.config.ts / tsconfig.json
├── scripts/
│   ├── gen-icon.mjs             # 生成 app-icon.png（无第三方依赖）
│   └── demo-repo.sh             # 生成一个带分支/标签/冲突/贮藏的演示仓库
├── src/
│   ├── main.tsx / App.tsx / api.ts / util.ts / styles.css
│   └── components/
│       ├── DiffView.tsx         # unified diff 解析与渲染（+/- 行号、hunk、raw 冲突高亮）
│       ├── GraphCell.tsx        # 提交图泳道 SVG 单元格
│       ├── ConflictModal.tsx    # 三栏冲突解决器
│       ├── PromptModal.tsx      # 文本输入弹窗（WKWebView 中 window.prompt 不可靠）
│       └── Icon.tsx             # 线性 SVG 图标
└── src-tauri/
    ├── Cargo.toml / build.rs / tauri.conf.json
    ├── capabilities/default.json
    ├── icons/                   # 由 `npx tauri icon app-icon.png` 生成
    └── src/main.rs              # 全部后端命令 + 图布局 + 部分提交 + 单元测试
```

## 开发与构建

前置：macOS 11+（Apple Silicon / Intel）、Node 20+、Rust stable（`brew install rust`）、Xcode Command Line Tools、系统 `git`。

```bash
# 1. 安装前端依赖
npm install

# 2. 开发模式（热更新 + 打开应用窗口）
npm run tauri dev

# 3. 生产构建（生成 .app 与 .dmg）
npm run tauri build

# 4. 仅前端类型检查与打包
npm run build

# 5. Rust 单元测试
cd src-tauri && cargo test
```

构建产物：

- `src-tauri/target/release/bundle/macos/GitNest.app`
- `src-tauri/target/release/bundle/dmg/GitNest_0.1.0_aarch64.dmg`

本机已经构建好的一份拷贝放在项目根目录的 `out/`：`out/GitNest.app`、`out/GitNest_0.1.0_aarch64.dmg`，以及源码归档 `out/GitNest-0.1.0-source.tar.gz`。

> 本地构建未做 Apple Developer ID 签名与公证，首次打开如被 Gatekeeper 拦截，可右键 → 打开，或执行
> `xattr -dr com.apple.quarantine /Applications/GitNest.app`。

## 演示仓库

```bash
bash scripts/demo-repo.sh /tmp/gitnest-demo
```

脚本会在目标目录生成一个包含多条分支、合并、标签、未提交修改 / 未跟踪文件以及一次待解决合并冲突的仓库，用来体验提交图、Changelist、冲突解决器与贮藏功能。随后在 GitNest 中「打开 Git 仓库」选择该目录即可。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| ⌘K | 切到「提交」视图 |
| ⌘9 | 切到「日志」视图 |
| ⌘⇧K | Push |
| ⌘T | Pull |
| ⌘R | 刷新（重新读取 status / branches / stashes / log） |
| ⌘Enter | 在提交信息框内提交 |
| Esc | 关闭右键菜单 / 下拉 / 弹窗 |

## MVP 已知限制（后续路线）

- 仅支持文件级勾选提交，**暂不支持块级 / 行级部分提交**；暂不支持从变更列表中取消暂存（`git restore --staged`）。
- Diff 目前是 unified 单栏视图，**没有 side-by-side 双栏**与语法高亮。
- 冲突解决器针对文本冲突；二进制 / 删除-修改类冲突只提供「直接标记为已解决」。
- 没有文件系统监听，外部改动需要 ⌘R 或点击刷新（操作完成后会自动刷新）。
- 全部读写通过 `git` 子进程完成，**尚未用 libgit2 做只读加速**；超大仓库日志可能偏慢。
- 无 AI 提交信息 / 解释、无 reflog / worktree / submodule / 交互式 rebase 编辑器、无内置三方 diff 配置。
- 未实现自动更新、签名、公证与多语言（仅简体中文）。
- 刷新时会重新加载当前 limit 条日志；「加载更多」后单次上限为 2000 条。

## 设计取舍备忘

- **部分提交为什么用临时 index**：不污染真实暂存区、也不依赖 stash 来回倒腾；失败时不会留下中间状态（临时 index 文件会自动清理）。
- **为什么不用 `window.prompt/confirm`**：macOS WKWebView 对原生 prompt 支持不稳定；文本输入用自绘 `PromptModal`，确认框用 `plugin-dialog` 的 `ask()`。
- **图布局在后端算**：`build_graph` 一次扫描 `--topo-order` 的提交流，为每行输出 `lane / before / parentLanes`，前端只负责把圆点和连线画出来。

---

工作名：**GitNest**（bundle id `dev.gitnest.app`），版本 0.1.0。
