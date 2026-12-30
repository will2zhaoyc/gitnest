# GitNest

> IDEA 式的 Git 日志与提交手感，融合 SourceTree 式的暂存区、多工作树与多仓库并行。

GitNest 是一款 macOS 桌面 Git 客户端（Tauri 2 + React 19 + TypeScript + Rust），调用系统 `git` CLI，无内嵌 Web 服务。当前版本 **0.3.0**。

- **默认英文界面与英文原生菜单栏**，可在设置（`⌘,`）中一键切换为简体中文；界面文案、后端错误提示与原生 macOS 菜单栏同步切换。
- **四套主题可切换**：Dark（默认）/ Light / Midnight / Auto（跟随系统），设置面板带缩略预览卡，也可通过原生菜单 `View → Appearance` 切换。

## 0.3.0 主要变化与已实现能力

### 语言与主题（Settings）
- 右上角齿轮（`Settings (Language & Theme, ⌘,)`）打开设置弹窗：
  - **Language**：`English`（默认）/ `简体中文`。切换后 React 全部界面文案、toast 与后端常见报错翻译立即更新，同时通过 Tauri `set_app_language` 命令重建原生菜单（File/Edit/View/Remote/Window/Help）并同步所有窗口。
  - **Theme**：`Dark` / `Light` / `Midnight` / `Auto (System)` 四张带窗口缩略预览的选择卡；CSS 变量驱动全界面（提交图泳道、ref 胶囊、diff 增删底色、浮层、菜单、弹窗、滚动条），无深色/浅色残留。`Auto` 监听系统 `prefers-color-scheme` 实时切换。
- 语言与主题选择持久化在 `localStorage`，重启应用保持。

### 顶部快速切分支（已修复下拉不可操作问题）
- 点击工具栏右侧当前分支胶囊打开分支浮层（Portal 渲染，层级高于弹窗）：
  - 顶部搜索框实时过滤本地与远程分支；
  - 本地分支列表显示当前分支 `✓`、分支名、最新提交说明摘要；正被其他工作树检出的分支显示 `Worktree` 徽标，点击改为打开对应工作树标签；
  - 点击分支立即执行 `git checkout`：干净工作区切换成功并刷新分支胶囊、日志与底部状态栏；若有未提交更改冲突，弹出明确错误提示且不破坏工作区；
  - 底部 `+ New Branch…` 与 `Manage Branches & Tags`（跳转到分支与标签视图）。

### 三栏日志（Commit Log 重构，参考 IDEA Git Log / Fork / GitLens）
- 顶部筛选栏：
  - `All Branches and Refs` 浮层：Scope 可选「全部分支与引用」或「当前分支 (main)」，也可单独搜索/选择某个本地或远程分支；筛选生效时显示 `Branch: xxx` 高亮胶囊与 `Clear filter`。
  - `All Authors` 浮层：按提交作者筛选。
  - 即时搜索框（`⌘F` 聚焦）：匹配提交说明、作者、短哈希或分支名；从文件右键「查看文件历史」可进入按路径 `--follow` 筛选模式。
- **左栏：提交表格**：泳道式提交图（按提交所在 lane 对齐，不与文字错位）、着色 ref 胶囊（当前分支绿、本地分支蓝、远程分支、金色 tag、worktree 标识）、提交说明；可显示/隐藏 Author 与 Date 列、切换 30px 舒适 / 24px 紧凑行高（右上角 Display options 菜单，可一键重置列宽）。顶部 WIP 行显示未提交更改数量与 `Conflicted` 冲突标记。
- **中栏：提交检查器（Commit Inspector）**：
  - 前进/后退浏览历史按钮（真实历史栈：初始查看的提交也会入栈，点父提交或行选后立即可用返回）；
  - 提交标题、ref 胶囊、作者彩色首字母头像、姓名与邮箱、提交时间与短哈希（一键复制完整哈希）、Parents 父提交哈希链接（点击跳转父提交；合并提交可切换 `Diff base: Parent #1 / #2` 对比基准）；
  - `Branch`（从此提交新建分支）、`Tags`（打标签）、`Cherry-pick`、`Revert`、`Reset…` 操作按钮与右上角更多菜单；
  - `Changed Files`：状态字母徽标 + 文件名（亮色在前）+ 目录（灰色在后）、`All` 合并全部文件 diff、按目录分组/平铺切换。
- **右栏：差异区（Diff）**：文件状态徽标、完整路径、`+增 −删` 统计、`View All`、单栏 / 并排双栏（side-by-side）切换；hunk 标题栏清晰分隔，大 diff 分页/截断保护。
- 左｜中｜右两条分隔条均可拖动调宽、双击恢复默认并记忆（同时支持聚焦后方向键微调）。

### 多仓库标签与原生多窗口
- 顶部标签栏内嵌仓库标签（显示分支状态色点与未提交更改数角标），支持拖拽排序、右键菜单（关闭当前、关闭其他、在新窗口打开、移动到新窗口、在访达中显示、复制路径）。
- 每个标签常驻挂载互不干扰：提交草稿、勾选集合、选中提交、浏览历史、筛选条件切换标签后原样保留。
- 原生多窗口：`⌘O` 当前窗口新标签打开、`⇧⌘O` 新窗口打开、`⌘N` 新建空窗口、`⌘W` 关闭当前标签、`⇧⌘W` 关闭窗口。原生菜单事件通过 `emit_to` 只发给当前聚焦窗口。
- 启动恢复上次打开的标签；最近仓库列表自动剔除已被删除或移动的目录；命令行 `GitNest /path/to/repo` 可直接打开指定目录。

### 工作树（Worktree）
- 顶部导航独立 `Worktree` 入口（徽标显示数量），左侧工作树列表 + 右侧详情与操作区：
  - 展示主工作区标记、检出分支（或游离状态）、完整路径、锁定状态；
  - 支持 `New Worktree`（新建分支 / 检出已有分支 / 游离检出三种方式，可选起点目录与检出目录），创建后可在当前窗口打开、仅创建或在新窗口打开；
  - 在当前窗口或新窗口打开任一工作树、锁定/解锁、清理失效记录（`worktree prune`）、访达显示、复制路径、移除（有未提交更改需二次确认强制移除）。

### 提交、暂存与部分提交
- **变更列表**（IDEA 手感）：勾选文件提交，目录树（可折叠）/ 平铺切换，文件名在前、目录在后，`⌘` / `Shift` 多选；展开文件差异可勾选特定 hunk 组成临时 `GIT_INDEX_FILE` 子补丁提交，不污染真实暂存区与未勾选文件。
- **暂存区**（SourceTree 手感）：上「已暂存」下「未暂存」两段视图，整文件或单个 hunk「暂存 / 取消暂存」，提交真实暂存区。
- 放弃工作区更改只从暂存区恢复（不清空暂存区），未跟踪文件需明确确认才删除；右键忽略写入 `.git/info/exclude`。
- Amend（修订上次提交）、Commit & Push；有未解决冲突时禁止提交并引导到三栏冲突解决器；合并 / 变基 / 拣选 / 还原进行中显示顶部横幅（Continue / Abort）。

### 分支、标签、储藏与远程同步
- **分支与标签**：左列表 + 右详情与操作按钮网格；本地分支检出、合并到当前分支、变基到所选分支、重命名、删除（含强制删除确认）；远程分支检出为跟踪分支；标签创建/删除。
- **储藏（Stash）**：含未跟踪文件贮藏与备注；区分「应用（保留储藏）」与「应用并移除（pop）」；删除前确认。
- **远程**：获取 `fetch --all --prune`（`⌥⌘F`）、拉取（合并 `⌘T` / 变基 / 仅快进）、推送（`⇧⌘K`，首次自动设置上游，`--force-with-lease` 安全强推需确认）。
- **三栏冲突解决器**：左（当前分支）｜中（合并结果预览，可手动编辑）｜右（传入分支），逐块采纳左/右/两侧保留、全部采纳、上一处/下一处导航，保存后 `git add` 标记已解决。

### Diff 正确性与细节修复（0.3.0 验收中修复）
- **二进制误判修复**：原先 `text.contains("Binary files ")` 会把源码里含该字符串的 diff（包括 `main.rs` 自身的二进制判断代码行）误判为二进制文件并隐藏全部文本内容；现改为按 `diff --git` 切分文件段，仅在首个 `@@` 前的 git 元数据区精确识别二进制标记。单文件真二进制才标记 `binary`；提交合并 diff 与储藏合并 diff 中即使含二进制文件，也会跳过其二进制段、完整渲染其余文本文件 diff。含专门 Rust 单元测试。
- **检查器历史栈修复**：初始加载自动选中的首个提交现在正确入栈，点击父提交或任意一行后立即可以 Back，Back 后立即可用 Forward。
- **菜单与浮层交互**：右键菜单与 Display options 使用原生 `<button>` 角色 + roving `tabIndex` + 打开时焦点管理，点击执行后立即关闭；支持 `pointerdown` / `mousedown` / `click` 外部关闭与 `Esc` 关闭；切换视图或仓库时自动关闭遗留上下文菜单，不再残留漂浮在新视图上。
- **主题缩略图与文本细节**：修复 Settings 主题卡内部布局重叠、卡片描述文字溢出互相重叠问题；`Commit date` / `Commit hash` 标签单行不折行；禁用按钮统一灰色样式。
- 左上角无重复品牌图标（仅系统红绿灯 + 仓库标签），右上角仅保留设置齿轮与打开仓库/更多按钮；Git 控制台唯一入口在底部状态栏右侧（`⌘J`）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 壳 | Tauri 2（`@tauri-apps/cli` 2.13） |
| 前端 | React 19 + TypeScript + Vite 8，纯手写 CSS 变量主题（无第三方 UI 库） |
| 后端 | Rust（`src-tauri/src/main.rs`，52 个 `#[tauri::command]`） |
| Git 读写 | 系统 `git` CLI（`-c core.quotepath=false`、`GIT_TERMINAL_PROMPT=0`、`GIT_EDITOR=true`） |

## 目录结构

```
gitnest/
├── app-icon.png                 # 1024 源图标（scripts/gen-icon.mjs 生成）
├── index.html
├── package.json / vite.config.ts / tsconfig.json
├── docs/
│   └── DESIGN-v0.2.md           # 0.2 多仓库/多窗口与工作树历史设计文档
├── scripts/
│   ├── gen-icon.mjs
│   └── demo-repo.sh
├── src/
│   ├── main.tsx / App.tsx       # 窗口外壳：标签栏、工具栏、原生菜单事件、状态栏、控制台抽屉
│   ├── api.ts / util.ts / toast.ts / styles.css
│   ├── i18n.ts / i18n-en.ts     # 中英文词条与运行时 t() 上下文（默认 en）
│   ├── theme.ts                 # Dark / Light / Midnight / Auto 主题管理
│   └── components/
│       ├── RepoWorkspace.tsx    # 单仓库工作区（Commit / Log / Branch / Worktree / Stash）
│       ├── SettingsModal.tsx    # 语言与主题设置弹窗（含主题缩略预览）
│       ├── Popover.tsx          # 通用浮层（分支下拉、分支/作者筛选）与 SelectDropdown
│       ├── Splitter.tsx         # 可拖拽分隔条（双击复原、方向键微调、本地记忆）
│       ├── DiffView.tsx         # 单栏 / 并排双栏差异、hunk 勾选与按块操作
│       ├── ContextMenu.tsx      # 上下文菜单（原生 button、焦点管理、防出屏）
│       ├── Modals.tsx           # 确认框、多字段表单弹窗、快捷键说明弹窗
│       ├── OpenRepoModal.tsx    # 打开仓库弹窗（当前窗口标签 / 新窗口）
│       ├── PromptModal.tsx      # 文本输入弹窗
│       ├── ConflictModal.tsx    # 三栏冲突解决器
│       ├── GraphCell.tsx        # 提交图泳道 SVG
│       └── Icon.tsx             # 线性 SVG 图标
└── src-tauri/
    ├── Cargo.toml / build.rs / tauri.conf.json
    ├── capabilities/default.json
    └── src/
        ├── main.rs              # 后端命令、双语原生菜单、多窗口、diff 处理
        └── tests.rs             # 后端单元与集成测试（cargo test）
```

## 开发与构建

前置：macOS 11+、Node 20+、Rust stable（通过 Homebrew / mise 管理）、Xcode Command Line Tools、系统 `git`。

```bash
# 1. 安装前端依赖
npm install

# 2. 开发模式
npm run tauri dev

# 3. 生产构建（生成 .app 与 .dmg）
npm run tauri build

# 4. 前端类型检查与打包
npm run build

# 5. Rust 测试（8 个测试）
cd src-tauri && cargo test --offline
```

构建产物位于 `src-tauri/target/release/bundle/`。项目 `out/` 目录（已加入 `.gitignore`）放有可直接运行的交付件：
- `out/GitNest.app`（0.3.0）
- `out/GitNest_0.3.0_aarch64.dmg`
- `out/GitNest-0.3.0-source.tar.gz`

> 本地构建未做 Apple Developer ID 签名与公证。首次从下载或拷贝位置打开若被 Gatekeeper 拦截，可右键 → 打开，或执行
> `xattr -dr com.apple.quarantine <路径>/GitNest.app`。

## 演示仓库

```bash
bash scripts/demo-repo.sh ~/LeoWorkspace/scratch/gitnest-demo-03
```

脚本会生成包含多条分支、合并、标签、储藏、一个额外工作树和一次未解决合并冲突的演示仓库。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `⌘,` | 打开设置（语言与主题） |
| `⌘O` / `⇧⌘O` / `⌘N` | 在当前窗口打开仓库 / 在新窗口打开仓库 / 新建空窗口 |
| `⌘W` / `⇧⌘W` | 关闭当前标签页 / 关闭窗口 |
| `⌘K` / `⌘9` | 切到 Commit（提交）视图 / Log（日志）视图 |
| `⌘R` | 刷新当前仓库 |
| `⌥⌘F` / `⌘T` / `⇧⌘K` | 获取（Fetch）/ 拉取当前分支 / 推送当前分支 |
| `⌘J` | 显示 / 隐藏 Git 控制台 |
| `⌘F` | 聚焦日志搜索框 |
| `⌘Enter` | 在提交信息框内提交 |
| `⌘/` | 查看键盘快捷键说明 |
| `↑` / `↓` | 在日志列表、文件列表、菜单项中上下移动 |
| `←` / `→`（聚焦分隔条时） | 键盘微调左右分栏宽度（`Shift` 大步进，`Home` 复原） |
| `Esc` | 关闭菜单 / 浮层 / 弹窗 |

## 已知边界与尚未实现的能力（事实说明）

- **系统目录选择器按钮语言跟随 macOS 系统语言**：目录浏览使用原生 `NSOpenPanel`（标题随应用语言切换，但「Cancel / New Folder」等系统预置按钮跟随系统语言，不通过私有 API 修改以避免崩溃）。
- 交互式变基（`rebase -i`）逐提交编辑界面、子模块专用界面、Git LFS 专用界面、`reflog` 图形界面未实现。
- 差异区按行颜色区分增删，无代码语法高亮。
- 无文件系统实时监听，靠操作后自动刷新、窗口重新聚焦刷新与手动 `⌘R`。
- 二进制冲突或「修改/删除」冲突无专门合并视图（可手动编辑文件或直接标记已解决）。
- 未做 Apple Developer ID 签名、公证与自动更新。

---

产品名：**GitNest**（bundle id `dev.gitnest.app`），版本 0.3.0。

- GitHub: <https://github.com/will2zhaoyc/gitnest>
- Releases: <https://github.com/will2zhaoyc/gitnest/releases>

## License

[MIT](./LICENSE) © 2026 Leo
