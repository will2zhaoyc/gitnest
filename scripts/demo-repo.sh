#!/usr/bin/env bash
# 生成一个用于体验 GitNest 的演示仓库：
#   - 多条分支、一次 --no-ff 合并、标签
#   - 一条贮藏（stash）
#   - 工作区残留：一个未解决冲突（src/app.js）、一个未跟踪文件（notes.txt）
# 用法：bash scripts/demo-repo.sh [目标目录]（默认 /tmp/gitnest-demo）
set -euo pipefail

DIR="${1:-/tmp/gitnest-demo}"

if [ -e "$DIR/.git" ]; then
  echo "目标目录已经是一个 git 仓库：$DIR"
  echo "请换一个目录，或先手动删除它：rm -rf \"$DIR\""
  exit 1
fi
if [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null || true)" ]; then
  echo "目标目录非空：$DIR"
  exit 1
fi

mkdir -p "$DIR/src"
cd "$DIR"

git init -q -b main
git config user.name "GitNest Demo"
git config user.email "demo@gitnest.dev"
git config commit.gpgsign false

cat > README.md <<'EOF'
# GitNest Demo Repo

这是一个用来体验 GitNest 的演示仓库。

- `main`：包含了多条合并与一个标签
- `feature/graph`：已合并的特性分支
- `feature/conflict`：与 `main` 有冲突
EOF

cat > src/app.js <<'EOF'
export function greet(name) {
  return `Hello, ${name}!`;
}

export function sum(a, b) {
  return a + b;
}
EOF

cat > src/util.js <<'EOF'
export function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}
EOF

git add -A
git commit -q -m "Initial commit: project skeleton"

cat >> src/util.js <<'EOF'

export function pad2(n) {
  return String(n).padStart(2, "0");
}
EOF
git add -A
git commit -q -m "Add pad2 helper"

# ---- feature/graph: 两条提交 + 一次普通合并 ----
git checkout -q -b feature/graph

cat > src/graph.js <<'EOF'
// 极简的泳道分配示例：把提交图的一行描述成 lane 布局
export function layoutLanes(rows) {
  const lanes = [];
  return rows.map((row) => {
    let lane = lanes.indexOf(row.id);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push(row.id);
    }
    lanes[lane] = row.parent ?? null;
    return lane;
  });
}
EOF
git add -A
git commit -q -m "Add lane layout helper for commit graph"

cat >> src/graph.js <<'EOF'

export function laneColor(lane) {
  return ["#6aa8ff", "#f2994a", "#7bd88f"][lane % 3];
}
EOF
git add -A
git commit -q -m "Add lane colors"

git checkout -q main
cat >> README.md <<'EOF'

## 开发

```bash
npm run tauri dev
```
EOF
git add -A
git commit -q -m "Document dev commands in README"

git merge -q --no-ff feature/graph -m "Merge branch 'feature/graph'"
git tag v1.0.0

# ---- 一条贮藏 ----
cat >> README.md <<'EOF'

<!-- WIP: 待补充截图 -->
EOF
git stash push -q -u -m "WIP: 尝试补充截图章节"

# ---- feature/conflict：与 main 修改同一行，留一个未解决冲突 ----
git checkout -q -b feature/conflict
cat > src/app.js <<'EOF'
export function greet(name) {
  return `你好，${name}！`;
}

export function sum(a, b) {
  return a + b;
}
EOF
git add -A
git commit -q -m "Localize greeting to Chinese"

git checkout -q main
cat > src/app.js <<'EOF'
export function greet(name) {
  return `Hi, ${name}! Nice to meet you.`;
}

export function sum(a, b) {
  return a + b;
}
EOF
git add -A
git commit -q -m "Make greeting more friendly"

echo "准备合并 feature/conflict 并制造冲突..."
if git merge feature/conflict >/dev/null 2>&1; then
  echo "意外：合并没有产生冲突" >&2
  exit 1
fi

# 工作区里再来一个未跟踪文件
cat > notes.txt <<'EOF'
- 这是一条未跟踪的笔记，可以在「提交」视图里勾选并提交。
- 冲突文件 src/app.js 可以点击「解决冲突…」体验三栏合并。
EOF

echo ""
echo "演示仓库已生成：$DIR"
echo "  当前分支：$(git branch --show-current)"
echo "  进行中的操作：$( [ -f .git/MERGE_HEAD ] && echo 'merge（存在冲突，待解决）' || echo '无' )"
echo "  贮藏数量：$(git stash list | wc -l | tr -d ' ')"
echo "  提交数量：$(git rev-list --all --count)"
