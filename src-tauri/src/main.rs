#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Write as IoWrite;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, TitleBarStyle, WebviewUrl, WebviewWindowBuilder};

// ---------------------------------------------------------------------------
// Git console log (in-memory ring buffer, surfaced in the UI's Git 控制台)
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleEntry {
    command: String,
    cwd: String,
    ok: bool,
    output: String,
    time: f64,
}

static CONSOLE: OnceLock<Mutex<Vec<ConsoleEntry>>> = OnceLock::new();
static CONSOLE_NOTIFY: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();

fn console_log() -> &'static Mutex<Vec<ConsoleEntry>> {
    CONSOLE.get_or_init(|| Mutex::new(Vec::new()))
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn now_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        let mut end = max;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}\n…（输出过长，已截断）", &s[..end])
    }
}

fn quote_arg(a: &str) -> String {
    if a.is_empty() {
        return "''".into();
    }
    let safe = a.chars().all(|c| {
        c.is_ascii_alphanumeric() || "-_./=:@{}%+,^".contains(c)
    });
    if safe {
        a.to_string()
    } else {
        format!("'{}'", a.replace('\'', "'\\''"))
    }
}

struct GitOutput {
    code: i32,
    stdout: String,
    stderr: String,
    ok: bool,
}

fn friendly_err(o: &GitOutput) -> String {
    let e = o.stderr.trim();
    if !e.is_empty() {
        e.to_string()
    } else if !o.stdout.trim().is_empty() {
        o.stdout.trim().to_string()
    } else {
        format!("git 退出码 {}", o.code)
    }
}

fn record_console(repo: &str, args: &[&str], extra_note: Option<&str>, out: &GitOutput) {
    let mut cmdline = String::from("git");
    for a in args {
        cmdline.push(' ');
        cmdline.push_str(&quote_arg(a));
    }
    if let Some(note) = extra_note {
        cmdline.push_str(&format!("  # {note}"));
    }
    let mut combined = out.stdout.clone();
    if !out.stderr.trim().is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&out.stderr);
    }
    let entry = ConsoleEntry {
        command: cmdline,
        cwd: repo.to_string(),
        ok: out.ok,
        output: truncate(&combined, 12_000),
        time: now_secs(),
    };
    if let Ok(mut list) = console_log().lock() {
        list.push(entry);
        if list.len() > 300 {
            let overflow = list.len() - 300;
            list.drain(0..overflow);
        }
    }
    if let Some(lock) = CONSOLE_NOTIFY.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("console-updated", ());
            }
        }
    }
}

fn run_git_inner(
    repo: &str,
    args: &[&str],
    extra_env: &[(&str, String)],
    input: Option<&str>,
    console_note: Option<String>,
) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(repo)
        .arg("-c")
        .arg("core.quotepath=false")
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .env("EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }

    let out = if let Some(text) = input {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法执行 git：{e}（请确认已安装 git）"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("写入 git 标准输入失败：{e}"))?;
        }
        child
            .wait_with_output()
            .map_err(|e| format!("读取 git 输出失败：{e}"))?
    } else {
        cmd.output()
            .map_err(|e| format!("无法执行 git：{e}（请确认已安装 git）"))?
    };

    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let ok = out.status.success();

    let result = GitOutput {
        code,
        stdout,
        stderr,
        ok,
    };
    record_console(repo, args, console_note.as_deref(), &result);
    Ok(result)
}

fn run_git_env(
    repo: &str,
    args: &[&str],
    extra_env: &[(&str, String)],
) -> Result<GitOutput, String> {
    run_git_inner(repo, args, extra_env, None, None)
}

fn run_git(repo: &str, args: &[&str]) -> Result<GitOutput, String> {
    run_git_env(repo, args, &[])
}

fn run_git_stdin(repo: &str, args: &[&str], extra_env: &[(&str, String)], input: &str) -> Result<GitOutput, String> {
    let lines = input.lines().count();
    run_git_inner(
        repo,
        args,
        extra_env,
        Some(input),
        Some(format!("通过标准输入传入补丁，共 {lines} 行")),
    )
}

fn git_ok(repo: &str, args: &[&str]) -> Result<String, String> {
    let out = run_git(repo, args)?;
    if out.ok {
        Ok(out.stdout)
    } else {
        Err(friendly_err(&out))
    }
}

/// Map common git failures to a concise Chinese explanation for toasts, while
/// keeping the full original output available in the console.
fn chinese_error_hint(raw: &str) -> String {
    let lower = raw.to_lowercase();
    let hint = if lower.contains("not a git repository") {
        Some("此目录不是 Git 仓库")
    } else if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("terminal prompts disabled")
    {
        Some("远程认证失败：请先在终端或钥匙串中配置好账号凭据")
    } else if lower.contains("could not resolve host")
        || lower.contains("failed to connect")
        || lower.contains("connection timed out")
    {
        Some("无法连接远程服务器，请检查网络或远程仓库地址")
    } else if lower.contains("non-fast-forward") || lower.contains("fetch first") || lower.contains("tip behind") {
        Some("推送被拒绝：远程分支包含本地还没有的新提交，请先拉取合并后再推送")
    } else if lower.contains("no upstream branch") || lower.contains("no tracking information") {
        Some("当前分支尚未设置上游跟踪分支")
    } else if lower.contains("would be overwritten by") || lower.contains("local changes to the following") {
        Some("工作区中有未提交的更改会被覆盖，请先提交、暂存或储藏后再操作")
    } else if lower.contains("already used by worktree") || lower.contains("already checked out at") {
        Some("该分支已在另一个工作树中检出：请直接打开那个工作树，或为其新建工作树")
    } else if lower.contains("already exists") {
        Some("同名的分支、标签、储藏或目标目录已存在")
    } else if lower.contains("conflict") && (lower.contains("merge") || lower.contains("cherry-pick") || lower.contains("rebase")) {
        Some("产生了冲突：请在变更列表中逐个解决冲突文件后继续操作")
    } else if lower.contains("empty") && lower.contains("commit") {
        Some("暂存区为空，没有可提交的更改")
    } else if lower.contains("pathspec") && lower.contains("did not match") {
        Some("指定的分支、文件或路径不存在（可能已被移动或删除）")
    } else if lower.contains("corrupt patch") || lower.contains("patch does not apply") {
        Some("补丁无法干净地应用：文件内容已发生变化，请刷新后重试")
    } else {
        None
    };
    match hint {
        Some(h) => h.to_string(),
        None => {
            let first = raw
                .lines()
                .map(|l| l.trim())
                .find(|l| !l.is_empty())
                .unwrap_or("操作失败");
            first.to_string()
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpResult {
    success: bool,
    output: String,
    friendly: String,
}

fn op_result(out: GitOutput) -> OpResult {
    let mut s = out.stdout.trim().to_string();
    let err = out.stderr.trim();
    if !err.is_empty() {
        if !s.is_empty() {
            s.push('\n');
        }
        s.push_str(err);
    }
    let friendly = if out.ok {
        String::new()
    } else {
        chinese_error_hint(&s)
    };
    OpResult {
        success: out.ok,
        output: s,
        friendly,
    }
}

fn literal_spec(p: &str) -> String {
    format!(":(literal){}", p)
}

fn expand_tilde(p: &str) -> String {
    if p == "~" || p.starts_with("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return format!("{}{}", home, &p[1..]);
        }
    }
    p.to_string()
}

fn parents_of(repo: &str, oid: &str) -> Result<Vec<String>, String> {
    let out = git_ok(repo, &["rev-list", "--parents", "-n", "1", oid])?;
    let mut parts = out.split_whitespace();
    let _self = parts.next();
    Ok(parts.map(|s| s.to_string()).collect())
}

fn detect_operation(repo: &str) -> Option<String> {
    let out = run_git(repo, &["rev-parse", "--absolute-git-dir"]).ok()?;
    if !out.ok {
        return None;
    }
    let dir = PathBuf::from(out.stdout.trim());
    if dir.join("MERGE_HEAD").exists() {
        return Some("merge".into());
    }
    let rebase_merge = dir.join("rebase-merge");
    let rebase_apply = dir.join("rebase-apply");
    if rebase_merge.exists() || (rebase_apply.exists() && !rebase_apply.join("applying").exists()) {
        return Some("rebase".into());
    }
    if dir.join("CHERRY_PICK_HEAD").exists() {
        return Some("cherry-pick".into());
    }
    if dir.join("REVERT_HEAD").exists() {
        return Some("revert".into());
    }
    None
}

fn resolve_common_dir(repo: &str) -> String {
    if let Ok(out) = run_git(repo, &["rev-parse", "--git-common-dir"]) {
        if out.ok {
            let raw = PathBuf::from(out.stdout.trim());
            let abs = if raw.is_absolute() { raw } else { Path::new(repo).join(raw) };
            if let Ok(c) = fs::canonicalize(&abs) {
                return c.to_string_lossy().to_string();
            }
            return abs.to_string_lossy().to_string();
        }
    }
    repo.to_string()
}

// ---------------------------------------------------------------------------
// Repo & status
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoInfo {
    root: String,
    name: String,
    branch: Option<String>,
    head: Option<String>,
    detached: bool,
    operation: Option<String>,
    common_dir: String,
}

#[tauri::command]
fn open_repo(path: String) -> Result<RepoInfo, String> {
    let p = expand_tilde(path.trim());
    if p.is_empty() {
        return Err("路径为空".into());
    }
    let abs = fs::canonicalize(&p).map_err(|e| format!("无法打开路径：{e}"))?;
    let abs_str = abs.to_string_lossy().to_string();
    let root_out = run_git(&abs_str, &["rev-parse", "--show-toplevel"])?;
    if !root_out.ok {
        return Err("这个目录不是 Git 仓库".into());
    }
    let root = root_out.stdout.trim().to_string();
    let branch_out = run_git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let branch = if branch_out.ok && !branch_out.stdout.trim().is_empty() {
        Some(branch_out.stdout.trim().to_string())
    } else {
        None
    };
    let head_out = run_git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"])?;
    let head = if head_out.ok && !head_out.stdout.trim().is_empty() {
        Some(head_out.stdout.trim().to_string())
    } else {
        None
    };
    let name = Path::new(&root)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root.clone());
    let operation = detect_operation(&root);
    let common_dir = resolve_common_dir(&root);
    Ok(RepoInfo {
        root,
        name,
        detached: branch.is_none() && head.is_some(),
        branch,
        head,
        operation,
        common_dir,
    })
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusEntry {
    path: String,
    orig_path: Option<String>,
    index: String,
    worktree: String,
    conflict: bool,
    kind: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusResult {
    branch: Option<String>,
    detached: bool,
    head: Option<String>,
    upstream: Option<String>,
    ahead: i32,
    behind: i32,
    entries: Vec<StatusEntry>,
    operation: Option<String>,
}

#[tauri::command]
fn get_status(path: String) -> Result<StatusResult, String> {
    let out = run_git(&path, &["status", "--porcelain=v2", "--branch", "-z", "-uall"])?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    let mut branch: Option<String> = None;
    let mut detached = false;
    let mut head: Option<String> = None;
    let mut upstream: Option<String> = None;
    let mut ahead = 0i32;
    let mut behind = 0i32;
    let mut entries: Vec<StatusEntry> = Vec::new();

    let tokens: Vec<&str> = out.stdout.split('\0').collect();
    let mut i = 0usize;
    while i < tokens.len() {
        let t = tokens[i];
        if t.is_empty() {
            i += 1;
            continue;
        }
        if let Some(rest) = t.strip_prefix("# branch.oid ") {
            if rest != "(initial)" {
                head = Some(rest.to_string());
            }
        } else if let Some(rest) = t.strip_prefix("# branch.head ") {
            if rest == "(detached)" {
                detached = true;
            } else {
                branch = Some(rest.to_string());
            }
        } else if let Some(rest) = t.strip_prefix("# branch.upstream ") {
            upstream = Some(rest.to_string());
        } else if let Some(rest) = t.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if t.starts_with("1 ") {
            let parts: Vec<&str> = t.splitn(9, ' ').collect();
            if parts.len() == 9 {
                let xy = parts[1];
                let x = xy.chars().next().unwrap_or('.').to_string();
                let y = xy.chars().nth(1).unwrap_or('.').to_string();
                entries.push(StatusEntry {
                    path: parts[8].to_string(),
                    orig_path: None,
                    index: x,
                    worktree: y,
                    conflict: false,
                    kind: "changed".into(),
                });
            }
        } else if t.starts_with("2 ") {
            let parts: Vec<&str> = t.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let xy = parts[1];
                let x = xy.chars().next().unwrap_or('.').to_string();
                let y = xy.chars().nth(1).unwrap_or('.').to_string();
                let orig = tokens.get(i + 1).map(|s| s.to_string());
                entries.push(StatusEntry {
                    path: parts[9].to_string(),
                    orig_path: orig,
                    index: x,
                    worktree: y,
                    conflict: false,
                    kind: "changed".into(),
                });
                i += 1;
            }
        } else if t.starts_with("u ") {
            let parts: Vec<&str> = t.splitn(11, ' ').collect();
            if parts.len() == 11 {
                entries.push(StatusEntry {
                    path: parts[10].to_string(),
                    orig_path: None,
                    index: "U".into(),
                    worktree: "U".into(),
                    conflict: true,
                    kind: "conflict".into(),
                });
            }
        } else if let Some(rest) = t.strip_prefix("? ") {
            entries.push(StatusEntry {
                path: rest.to_string(),
                orig_path: None,
                index: "?".into(),
                worktree: "?".into(),
                conflict: false,
                kind: "untracked".into(),
            });
        }
        i += 1;
    }

    let operation = detect_operation(&path);
    Ok(StatusResult {
        branch,
        detached,
        head,
        upstream,
        ahead,
        behind,
        entries,
        operation,
    })
}

// ---------------------------------------------------------------------------
// Log & commit graph
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RefChip {
    name: String,
    kind: String,
    head: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitItem {
    oid: String,
    short: String,
    parents: Vec<String>,
    author: String,
    email: String,
    time: i64,
    subject: String,
    refs: Vec<RefChip>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GraphRow {
    lane: usize,
    before: Vec<usize>,
    parent_lanes: Vec<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LogResult {
    commits: Vec<CommitItem>,
    graph: Vec<GraphRow>,
    max_lane: usize,
    has_more: bool,
}

fn parse_refs(d: &str) -> Vec<RefChip> {
    let mut refs = Vec::new();
    for raw in d.split(", ") {
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        if raw == "HEAD" {
            refs.push(RefChip {
                name: "HEAD".into(),
                kind: "other".into(),
                head: true,
            });
        } else if let Some(rest) = raw.strip_prefix("HEAD -> ") {
            if let Some(name) = rest.strip_prefix("refs/heads/") {
                refs.push(RefChip {
                    name: name.into(),
                    kind: "local".into(),
                    head: true,
                });
            } else if let Some(name) = rest.strip_prefix("refs/remotes/") {
                refs.push(RefChip {
                    name: name.into(),
                    kind: "remote".into(),
                    head: true,
                });
            } else {
                refs.push(RefChip {
                    name: rest.into(),
                    kind: "other".into(),
                    head: true,
                });
            }
        } else if let Some(name) = raw.strip_prefix("refs/heads/") {
            refs.push(RefChip {
                name: name.into(),
                kind: "local".into(),
                head: false,
            });
        } else if let Some(name) = raw.strip_prefix("refs/remotes/") {
            refs.push(RefChip {
                name: name.into(),
                kind: "remote".into(),
                head: false,
            });
        } else if let Some(name) = raw.strip_prefix("refs/tags/") {
            refs.push(RefChip {
                name: name.into(),
                kind: "tag".into(),
                head: false,
            });
        } else if let Some(name) = raw.strip_prefix("tag: ") {
            let name = name.strip_prefix("refs/tags/").unwrap_or(name);
            refs.push(RefChip {
                name: name.into(),
                kind: "tag".into(),
                head: false,
            });
        } else {
            refs.push(RefChip {
                name: raw.into(),
                kind: "other".into(),
                head: false,
            });
        }
    }
    refs
}

fn build_graph(commits: &[CommitItem]) -> (Vec<GraphRow>, usize) {
    let mut lanes: Vec<Option<String>> = Vec::new();
    let mut rows: Vec<GraphRow> = Vec::with_capacity(commits.len());
    let mut max_lane = 0usize;

    for c in commits {
        let before: Vec<usize> = lanes
            .iter()
            .enumerate()
            .filter_map(|(i, x)| if x.is_some() { Some(i) } else { None })
            .collect();

        let lane = match lanes.iter().position(|x| x.as_deref() == Some(c.oid.as_str())) {
            Some(i) => i,
            None => {
                if let Some(i) = lanes.iter().position(|x| x.is_none()) {
                    i
                } else {
                    lanes.push(None);
                    lanes.len() - 1
                }
            }
        };
        lanes[lane] = None;

        let mut parent_lanes: Vec<usize> = Vec::new();
        for (pi, p) in c.parents.iter().enumerate() {
            if let Some(pl) = lanes.iter().position(|x| x.as_deref() == Some(p.as_str())) {
                parent_lanes.push(pl);
            } else if pi == 0 && lanes[lane].is_none() {
                lanes[lane] = Some(p.clone());
                parent_lanes.push(lane);
            } else {
                let pl = if let Some(i) = lanes.iter().position(|x| x.is_none()) {
                    i
                } else {
                    lanes.push(None);
                    lanes.len() - 1
                };
                lanes[pl] = Some(p.clone());
                parent_lanes.push(pl);
            }
        }

        while lanes.last().map(|x| x.is_none()).unwrap_or(false) {
            lanes.pop();
        }

        for &l in before
            .iter()
            .chain(parent_lanes.iter())
            .chain(std::iter::once(&lane))
        {
            if l > max_lane {
                max_lane = l;
            }
        }
        rows.push(GraphRow {
            lane,
            before,
            parent_lanes,
        });
    }

    (rows, max_lane + 1)
}

#[tauri::command]
fn get_log(
    path: String,
    limit: usize,
    branch: Option<String>,
    file: Option<String>,
) -> Result<LogResult, String> {
    let limit = limit.clamp(1, 5000);
    let n = (limit + 1).to_string();
    let fmt = "--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e";

    let mut args: Vec<String> = vec!["log".into()];
    let has_file = file.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).is_some();
    if has_file {
        args.push("--follow".into());
    }
    match branch.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(b) => args.push(b.to_string()),
        None => {
            args.push("--branches".into());
            args.push("--remotes".into());
            args.push("--tags".into());
            args.push("HEAD".into());
        }
    }
    args.push("--topo-order".into());
    args.push("--decorate=full".into());
    args.push(fmt.into());
    args.push("-n".into());
    args.push(n);
    if let Some(f) = file.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        args.push("--".into());
        args.push(literal_spec(f));
    }
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let out = run_git(&path, &arg_refs)?;
    if !out.ok {
        let err = friendly_err(&out);
        if err.contains("does not have any commits") || err.contains("unknown revision") || err.contains("bad revision") {
            return Ok(LogResult {
                commits: vec![],
                graph: vec![],
                max_lane: 1,
                has_more: false,
            });
        }
        return Err(err);
    }

    let mut commits: Vec<CommitItem> = Vec::new();
    for rec in out.stdout.split('\u{1e}') {
        let rec = rec.trim_start_matches(['\n', '\r']);
        if rec.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = rec.split('\u{1f}').collect();
        if parts.len() < 7 {
            continue;
        }
        let oid = parts[0].to_string();
        let parents: Vec<String> = parts[1]
            .split_whitespace()
            .map(|s| s.to_string())
            .collect();
        let short = oid.chars().take(7).collect::<String>();
        commits.push(CommitItem {
            short,
            oid,
            parents,
            author: parts[2].to_string(),
            email: parts[3].to_string(),
            time: parts[4].parse().unwrap_or(0),
            refs: parse_refs(parts[5]),
            subject: parts[6].to_string(),
        });
    }
    let has_more = commits.len() > limit;
    if has_more {
        commits.truncate(limit);
    }
    let (graph, max_lane) = build_graph(&commits);
    Ok(LogResult {
        commits,
        graph,
        max_lane: max_lane.max(1),
        has_more,
    })
}

// ---------------------------------------------------------------------------
// Commit detail & diffs
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitFile {
    path: String,
    orig_path: Option<String>,
    status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitDetail {
    oid: String,
    short: String,
    parents: Vec<String>,
    author: String,
    email: String,
    time: i64,
    subject: String,
    body: String,
    refs: Vec<RefChip>,
    files: Vec<CommitFile>,
}

fn parse_name_status_z(data: &str) -> Vec<CommitFile> {
    let tokens: Vec<&str> = data.split('\0').collect();
    let mut files = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let status = tokens[i];
        if status.trim().is_empty() {
            i += 1;
            continue;
        }
        let letter = status.chars().next().unwrap_or('M').to_string();
        if letter == "R" || letter == "C" {
            if i + 2 < tokens.len() {
                files.push(CommitFile {
                    path: tokens[i + 2].to_string(),
                    orig_path: Some(tokens[i + 1].to_string()),
                    status: letter,
                });
                i += 3;
                continue;
            }
        } else if i + 1 < tokens.len() {
            files.push(CommitFile {
                path: tokens[i + 1].to_string(),
                orig_path: None,
                status: letter,
            });
            i += 2;
            continue;
        }
        i += 1;
    }
    files
}

fn pick_parent(parents: &[String], parent: &Option<String>) -> Option<String> {
    if let Some(p) = parent.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if parents.iter().any(|x| x == p || x.starts_with(p)) {
            return parents.iter().find(|x| x.starts_with(p)).cloned();
        }
    }
    parents.first().cloned()
}

#[tauri::command]
fn get_commit_detail(path: String, oid: String, parent: Option<String>) -> Result<CommitDetail, String> {
    let fmt = "--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1f%b";
    let out = run_git(&path, &["show", "-s", "--decorate=full", fmt, &oid])?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    let parts: Vec<&str> = out.stdout.splitn(8, '\u{1f}').collect();
    if parts.len() < 8 {
        return Err("无法解析提交信息".into());
    }
    let full_oid = parts[0].to_string();
    let parents: Vec<String> = parts[1].split_whitespace().map(|s| s.to_string()).collect();
    let chosen = pick_parent(&parents, &parent);

    let files_out = if let Some(p0) = chosen.as_deref() {
        run_git(&path, &["diff", "--name-status", "-M", "-z", p0, &oid])?
    } else {
        run_git(
            &path,
            &["diff-tree", "--root", "--no-commit-id", "-r", "-M", "--name-status", "-z", &oid],
        )?
    };
    let files = if files_out.ok {
        parse_name_status_z(&files_out.stdout)
    } else {
        Vec::new()
    };

    Ok(CommitDetail {
        short: full_oid.chars().take(7).collect(),
        oid: full_oid,
        parents,
        author: parts[2].to_string(),
        email: parts[3].to_string(),
        time: parts[4].parse().unwrap_or(0),
        refs: parse_refs(parts[5]),
        subject: parts[6].to_string(),
        body: parts[7].trim().to_string(),
        files,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffResult {
    text: String,
    binary: bool,
    raw: bool,
}

/// A chunk is binary only if git's binary metadata marker appears before any @@ hunk header.
/// Source lines inside hunks (starting with +, -, or space) never match this check.
fn is_binary_chunk(chunk: &str) -> bool {
    for line in chunk.lines() {
        if line.starts_with("@@ ") {
            return false;
        }
        if (line.starts_with("Binary files ") && line.ends_with(" differ")) || line == "GIT binary patch" {
            return true;
        }
    }
    false
}

fn process_diff_text(raw: &str, single_file: bool) -> (String, bool) {
    let mut chunks: Vec<String> = Vec::new();
    let mut cur = String::new();
    for line in raw.split_inclusive('\n') {
        if line.starts_with("diff --git ") && !cur.is_empty() {
            chunks.push(std::mem::take(&mut cur));
        }
        cur.push_str(line);
    }
    if !cur.is_empty() {
        chunks.push(cur);
    }
    if chunks.is_empty() {
        return (String::new(), false);
    }
    if single_file {
        if chunks.iter().any(|c| is_binary_chunk(c)) {
            return (String::new(), true);
        }
        return (raw.to_string(), false);
    }
    let text_chunks: Vec<&str> = chunks
        .iter()
        .map(|s| s.as_str())
        .filter(|c| !is_binary_chunk(c))
        .collect();
    if text_chunks.is_empty() {
        return (String::new(), true);
    }
    (text_chunks.concat(), false)
}

fn diff_output(repo: &str, args: &[&str], single_file: bool) -> Result<DiffResult, String> {
    let out = run_git(repo, args)?;
    let (text, binary) = process_diff_text(&truncate(&out.stdout, 700_000), single_file);
    Ok(DiffResult {
        text,
        binary,
        raw: false,
    })
}

#[tauri::command]
fn get_commit_diff(
    path: String,
    oid: String,
    file: Option<String>,
    parent: Option<String>,
) -> Result<DiffResult, String> {
    let parents = parents_of(&path, &oid)?;
    let chosen = pick_parent(&parents, &parent);
    let spec_owned = file.as_ref().map(|f| literal_spec(f));
    let spec_ref: Vec<&str> = match spec_owned.as_deref() {
        Some(s) => vec!["--", s],
        None => vec![],
    };
    if let Some(p0) = chosen.as_deref() {
        let mut args = vec!["diff", "--no-color", "-M", p0, &oid];
        args.extend(spec_ref);
        diff_output(&path, &args, file.is_some())
    } else {
        let mut args = vec!["show", "--no-color", "-M", "--format=", "--patch", &oid];
        args.extend(spec_ref);
        diff_output(&path, &args, file.is_some())
    }
}

fn pseudo_new_file_diff(file: &str, content: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let mut out = String::new();
    out.push_str(&format!(
        "diff --git a/{0} b/{0}\nnew file mode 100644\n--- /dev/null\n+++ b/{0}\n@@ -0,0 +1,{1} @@\n",
        file,
        lines.len()
    ));
    for l in lines {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    out
}

#[tauri::command]
fn get_worktree_diff(
    path: String,
    file: String,
    untracked: bool,
    conflict: bool,
    mode: Option<String>,
) -> Result<DiffResult, String> {
    let full = Path::new(&path).join(&file);

    if conflict {
        let text = fs::read(&full)
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .unwrap_or_default();
        return Ok(DiffResult {
            text: truncate(&text, 700_000),
            binary: false,
            raw: true,
        });
    }

    if untracked {
        let bytes = fs::read(&full).map_err(|e| format!("读取文件失败：{e}"))?;
        if bytes.iter().take(8000).any(|b| *b == 0) {
            return Ok(DiffResult {
                text: String::new(),
                binary: true,
                raw: false,
            });
        }
        let content = String::from_utf8_lossy(&bytes).to_string();
        return Ok(DiffResult {
            text: truncate(&pseudo_new_file_diff(&file, &content), 700_000),
            binary: false,
            raw: false,
        });
    }

    let spec = literal_spec(&file);
    let m = mode.as_deref().unwrap_or("head");
    let out = if m == "staged" {
        run_git(&path, &["diff", "--no-color", "-M", "--cached", "--", &spec])?
    } else if m == "unstaged" {
        run_git(&path, &["diff", "--no-color", "-M", "--", &spec])?
    } else {
        run_git(&path, &["diff", "--no-color", "-M", "HEAD", "--", &spec])?
    };
    if out.ok {
        let (text, binary) = process_diff_text(&truncate(&out.stdout, 700_000), true);
        return Ok(DiffResult {
            text,
            binary,
            raw: false,
        });
    }

    if m == "head" {
        // Unborn HEAD: for tracked entries diff against index, otherwise show as new.
        let fallback = run_git(&path, &["diff", "--no-color", "-M", "--", &spec])?;
        if fallback.ok && !fallback.stdout.trim().is_empty() {
            let (text, binary) = process_diff_text(&truncate(&fallback.stdout, 700_000), true);
            return Ok(DiffResult {
                binary,
                text,
                raw: false,
            });
        }
    }

    if m != "staged" && full.is_file() {
        let bytes = fs::read(&full).map_err(|e| format!("读取文件失败：{e}"))?;
        if bytes.iter().take(8000).any(|b| *b == 0) {
            return Ok(DiffResult {
                text: String::new(),
                binary: true,
                raw: false,
            });
        }
        let content = String::from_utf8_lossy(&bytes).to_string();
        return Ok(DiffResult {
            text: truncate(&pseudo_new_file_diff(&file, &content), 700_000),
            binary: false,
            raw: false,
        });
    }
    Err(friendly_err(&out))
}

#[tauri::command]
fn get_conflict(path: String, file: String) -> Result<String, String> {
    let full = Path::new(&path).join(&file);
    let bytes = fs::read(&full).map_err(|e| format!("读取文件失败：{e}"))?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

#[tauri::command]
fn resolve_conflict(path: String, file: String, content: String) -> Result<OpResult, String> {
    let full = Path::new(&path).join(&file);
    if let Some(parent) = full.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&full, content).map_err(|e| format!("写入文件失败：{e}"))?;
    let spec = literal_spec(&file);
    let out = run_git(&path, &["add", "--", &spec])?;
    Ok(op_result(out))
}

// ---------------------------------------------------------------------------
// Commit, staging area & patch-level operations
// ---------------------------------------------------------------------------

fn with_temp_index<F>(repo: &str, head_exists: bool, f: F) -> Result<GitOutput, String>
where
    F: FnOnce(&[(&str, String)]) -> Result<GitOutput, String>,
{
    let tmp: PathBuf = std::env::temp_dir().join(format!(
        "gitnest-index-{}-{}",
        std::process::id(),
        now_nanos()
    ));
    let tmp_str = tmp.to_string_lossy().to_string();
    let env_refs: Vec<(&str, String)> = vec![("GIT_INDEX_FILE", tmp_str.clone())];

    let read_tree_args: Vec<&str> = if head_exists {
        vec!["read-tree", "HEAD"]
    } else {
        vec!["read-tree", "--empty"]
    };
    let r = run_git_env(repo, &read_tree_args, &env_refs)?;
    if !r.ok {
        let _ = fs::remove_file(&tmp);
        return Ok(r);
    }
    let out = f(&env_refs);
    let _ = fs::remove_file(&tmp);
    out
}

fn sync_real_index(repo: &str, selected: &[String]) {
    if selected.is_empty() {
        return;
    }
    let mut reset_args: Vec<String> = vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()];
    for f in selected {
        reset_args.push(literal_spec(f));
    }
    let argv: Vec<&str> = reset_args.iter().map(|s| s.as_str()).collect();
    let _ = run_git(repo, &argv);
}

#[tauri::command]
fn commit(
    path: String,
    message: String,
    files: Vec<String>,
    amend: bool,
) -> Result<OpResult, String> {
    let msg = message.trim().to_string();
    if msg.is_empty() && !amend {
        return Err("提交信息不能为空".into());
    }
    let st = get_status(path.clone())?;
    let changes: Vec<&StatusEntry> = st.entries.iter().filter(|e| e.kind != "conflict").collect();

    let mut selected: Vec<String> = Vec::new();
    let mut selected_entries = 0usize;
    for e in &changes {
        if files.iter().any(|f| f == &e.path) {
            selected_entries += 1;
            selected.push(e.path.clone());
            if let Some(o) = &e.orig_path {
                selected.push(o.clone());
            }
        }
    }
    selected.sort();
    selected.dedup();
    if selected.is_empty() {
        if amend {
            let mut args: Vec<&str> = vec!["commit", "--amend"];
            if !msg.is_empty() {
                args.push("-m");
                args.push(&msg);
            }
            return Ok(op_result(run_git(&path, &args)?));
        }
        return Err("没有勾选要提交的更改".into());
    }

    let commit_all = selected_entries == changes.len();
    let head_exists = st.head.is_some();

    if commit_all {
        let mut add_args = vec!["add", "-A", "--"];
        let specs: Vec<String> = selected.iter().map(|f| literal_spec(f)).collect();
        for s in &specs {
            add_args.push(s.as_str());
        }
        let add = run_git(&path, &add_args)?;
        if !add.ok {
            return Ok(op_result(add));
        }
        let mut args: Vec<&str> = vec!["commit", "-m", &msg];
        if amend {
            args.push("--amend");
        }
        return Ok(op_result(run_git(&path, &args)?));
    }

    let msg_owned = msg.clone();
    let selected_for_apply = selected.clone();
    let result = with_temp_index(&path, head_exists, |env| {
        for f in &selected_for_apply {
            let spec = literal_spec(f);
            let add = run_git_env(&path, &["add", "-A", "--", &spec], env)?;
            if !add.ok {
                return Ok(add);
            }
        }
        let mut args: Vec<&str> = vec!["commit", "-m", &msg_owned];
        if amend {
            args.push("--amend");
        }
        run_git_env(&path, &args, env)
    })?;

    let res = op_result(result);
    if res.success {
        sync_real_index(&path, &selected);
    }
    Ok(res)
}

/// Commit exactly what is in the real staging area (SourceTree staging mode).
#[tauri::command]
fn commit_index(path: String, message: String, amend: bool) -> Result<OpResult, String> {
    let msg = message.trim().to_string();
    if msg.is_empty() && !amend {
        return Ok(OpResult {
            success: false,
            friendly: "提交信息不能为空".into(),
            output: "empty commit message".into(),
        });
    }
    let st = get_status(path.clone())?;
    if st.entries.iter().any(|e| e.conflict) {
        return Ok(OpResult {
            success: false,
            friendly: "仍有未解决的冲突文件，请先处理冲突".into(),
            output: "unresolved conflicts".into(),
        });
    }
    let has_staged = st.entries.iter().any(|e| e.index != "." && e.index != "?" && e.index != " ");
    if !has_staged && !amend {
        return Ok(OpResult {
            success: false,
            friendly: "暂存区为空：请先暂存要提交的文件或差异块".into(),
            output: "empty index".into(),
        });
    }
    let mut args: Vec<&str> = vec!["commit"];
    if amend {
        args.push("--amend");
    }
    if !msg.is_empty() {
        args.push("-m");
        args.push(&msg);
    }
    Ok(op_result(run_git(&path, &args)?))
}

#[derive(Clone, serde::Deserialize)]
struct FilePatch {
    file: String,
    patch: String,
}

#[tauri::command]
fn apply_patch(
    path: String,
    target: String,
    reverse: bool,
    patches: Vec<FilePatch>,
) -> Result<OpResult, String> {
    if patches.is_empty() {
        return Err("没有选中的差异块".into());
    }
    let mut combined = String::new();
    for p in &patches {
        combined.push_str(&p.patch);
        if !combined.ends_with('\n') {
            combined.push('\n');
        }
    }
    let mut args: Vec<&str> = vec!["apply", "--whitespace=nowarn"];
    if target == "index" {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    Ok(op_result(run_git_stdin(&path, &args, &[], &combined)?))
}

#[tauri::command]
fn commit_hunks(
    path: String,
    message: String,
    amend: bool,
    patches: Vec<FilePatch>,
) -> Result<OpResult, String> {
    let msg = message.trim().to_string();
    if msg.is_empty() && !amend {
        return Err("提交信息不能为空".into());
    }
    if patches.is_empty() && !amend {
        return Err("没有选中的差异块".into());
    }
    let st = get_status(path.clone())?;
    if st.entries.iter().any(|e| e.conflict) {
        return Err("仍有未解决的冲突文件，请先处理冲突".into());
    }
    let head_exists = st.head.is_some();

    let result = with_temp_index(&path, head_exists, |env| {
        for p in &patches {
            if p.patch.trim().is_empty() {
                continue;
            }
            let out = run_git_stdin(&path, &["apply", "--cached", "--whitespace=nowarn", "-"], env, &p.patch)?;
            if !out.ok {
                return Ok(out);
            }
        }
        if patches.is_empty() && amend {
            let mut args: Vec<&str> = vec!["commit", "--amend"];
            if !msg.is_empty() {
                args.push("-m");
                args.push(&msg);
            }
            return run_git_env(&path, &args, env);
        }
        let mut args: Vec<&str> = vec!["commit", "-m", &msg];
        if amend {
            args.push("--amend");
        }
        run_git_env(&path, &args, env)
    })?;

    let res = op_result(result);
    if res.success {
        let mut files: Vec<String> = patches.into_iter().map(|p| p.file).collect();
        files.sort();
        files.dedup();
        sync_real_index(&path, &files);
    }
    Ok(res)
}

#[tauri::command]
fn stage_files(path: String, files: Vec<String>) -> Result<OpResult, String> {
    if files.is_empty() {
        return Ok(OpResult {
            success: true,
            output: String::new(),
            friendly: String::new(),
        });
    }
    let mut args = vec!["add", "-A", "--"];
    let specs: Vec<String> = files.iter().map(|f| literal_spec(f)).collect();
    for s in &specs {
        args.push(s.as_str());
    }
    Ok(op_result(run_git(&path, &args)?))
}

#[tauri::command]
fn unstage_files(path: String, files: Vec<String>) -> Result<OpResult, String> {
    if files.is_empty() {
        return Ok(OpResult {
            success: true,
            output: String::new(),
            friendly: String::new(),
        });
    }
    let specs: Vec<String> = files.iter().map(|f| literal_spec(f)).collect();
    let head_exists = run_git(&path, &["rev-parse", "--verify", "--quiet", "HEAD"])?.ok;
    if head_exists {
        let mut args = vec!["reset", "-q", "HEAD", "--"];
        for s in &specs {
            args.push(s.as_str());
        }
        Ok(op_result(run_git(&path, &args)?))
    } else {
        let mut args = vec!["rm", "--cached", "-q", "-r", "--ignore-unmatch", "--"];
        for s in &specs {
            args.push(s.as_str());
        }
        Ok(op_result(run_git(&path, &args)?))
    }
}

#[tauri::command]
fn discard_files(path: String, files: Vec<String>, remove: bool) -> Result<OpResult, String> {
    let st = get_status(path.clone())?;
    let mut tracked: Vec<String> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();
    for f in &files {
        if let Some(e) = st.entries.iter().find(|e| &e.path == f) {
            if e.conflict {
                continue;
            }
            if e.kind == "untracked" {
                untracked.push(f.clone());
            } else {
                tracked.push(f.clone());
                if let Some(o) = &e.orig_path {
                    tracked.push(o.clone());
                }
            }
        }
    }
    tracked.sort();
    tracked.dedup();

    if !tracked.is_empty() {
        // Restore worktree from index only: staged content is preserved.
        let mut args = vec!["checkout", "-q", "--"];
        let specs: Vec<String> = tracked.iter().map(|f| literal_spec(f)).collect();
        for s in &specs {
            args.push(s.as_str());
        }
        let out = run_git(&path, &args)?;
        if !out.ok {
            return Ok(op_result(out));
        }
    }

    if remove && !untracked.is_empty() {
        let root_abs = fs::canonicalize(&path)
            .map_err(|e| format!("无法确认仓库路径：{e}"))?;
        for rel in &untracked {
            // Reject traversal outside the repository.
            if Path::new(rel).components().any(|c| matches!(c, Component::ParentDir | Component::RootDir)) {
                return Err(format!("拒绝删除越界路径：{rel}"));
            }
            let target = root_abs.join(rel);
            if target.is_symlink() || target.is_file() {
                let _ = fs::remove_file(&target);
            } else if target.is_dir() {
                let _ = fs::remove_dir_all(&target);
            }
        }
    }
    Ok(OpResult {
        success: true,
        output: String::new(),
        friendly: String::new(),
    })
}

#[tauri::command]
fn ignore_files(path: String, files: Vec<String>) -> Result<OpResult, String> {
    if files.is_empty() {
        return Err("没有选择要忽略的文件".into());
    }
    let common = resolve_common_dir(&path);
    let info_dir = Path::new(&common).join("info");
    fs::create_dir_all(&info_dir).map_err(|e| format!("无法创建 info 目录：{e}"))?;
    let exclude_path = info_dir.join("exclude");
    let existing = fs::read_to_string(&exclude_path).unwrap_or_default();
    let mut content = existing.clone();
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    let existing_lines: Vec<&str> = existing.lines().collect();
    let mut added = 0usize;
    for f in &files {
        let line = format!("/{}", f.replace('\\', "\\\\").replace(' ', "\\ "));
        if !existing_lines.iter().any(|l| l.trim() == line) {
            content.push_str(&line);
            content.push('\n');
            added += 1;
        }
    }
    fs::write(&exclude_path, content).map_err(|e| format!("写入本机忽略规则失败：{e}"))?;
    Ok(OpResult {
        success: true,
        output: format!("已添加 {added} 条本机忽略规则到 info/exclude"),
        friendly: String::new(),
    })
}

// ---------------------------------------------------------------------------
// Sync / branches / tags / operations
// ---------------------------------------------------------------------------

#[tauri::command]
fn fetch_repo(path: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["fetch", "--all", "--prune"])?))
}

#[tauri::command]
fn pull_repo(path: String, mode: Option<String>) -> Result<OpResult, String> {
    let args: Vec<&str> = match mode.as_deref() {
        Some("rebase") => vec!["pull", "--rebase"],
        Some("ff-only") => vec!["pull", "--ff-only"],
        _ => vec!["pull", "--no-edit"],
    };
    Ok(op_result(run_git(&path, &args)?))
}

fn default_remote(repo: &str) -> String {
    if let Ok(out) = run_git(repo, &["remote"]) {
        let remotes: Vec<&str> = out.stdout.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
        if remotes.iter().any(|r| *r == "origin") {
            return "origin".into();
        }
        if let Some(first) = remotes.first() {
            return first.to_string();
        }
    }
    "origin".into()
}

#[tauri::command]
fn push_repo(path: String, mode: Option<String>) -> Result<OpResult, String> {
    let br_out = run_git(&path, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let br = if br_out.ok { br_out.stdout.trim().to_string() } else { String::new() };
    if br.is_empty() {
        return Ok(OpResult {
            success: false,
            output: "detached HEAD".into(),
            friendly: "当前处于游离状态（不在任何分支上），请先切换到分支再推送".into(),
        });
    }
    let upstream = run_git(&path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])?;
    if !upstream.ok || mode.as_deref() == Some("set-upstream") {
        let remote = default_remote(&path);
        return Ok(op_result(run_git(
            &path,
            &["push", "--set-upstream", &remote, &br],
        )?));
    }
    if mode.as_deref() == Some("force") {
        return Ok(op_result(run_git(&path, &["push", "--force-with-lease"])?));
    }
    Ok(op_result(run_git(&path, &["push"])?))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchInfo {
    name: String,
    full_ref: String,
    kind: String,
    current: bool,
    upstream: Option<String>,
    oid: String,
    subject: String,
    worktree_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchList {
    locals: Vec<BranchInfo>,
    remotes: Vec<BranchInfo>,
    tags: Vec<BranchInfo>,
}

#[tauri::command]
fn get_branches(path: String) -> Result<BranchList, String> {
    let sep = '\u{1f}';
    let fmt = format!("--format=%(refname){sep}%(objectname){sep}%(upstream:short){sep}%(HEAD){sep}%(subject)");
    let out = run_git(
        &path,
        &["for-each-ref", &fmt, "refs/heads", "refs/remotes", "refs/tags"],
    )?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    let mut branch_wt: HashMap<String, String> = HashMap::new();
    if let Ok(wts) = read_worktrees(&path) {
        for wt in wts {
            if let Some(b) = wt.branch {
                branch_wt.insert(b, wt.path);
            }
        }
    }
    let mut locals = Vec::new();
    let mut remotes = Vec::new();
    let mut tags = Vec::new();
    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split(sep).collect();
        if parts.len() < 5 {
            continue;
        }
        let full = parts[0];
        let oid = parts[1].to_string();
        let upstream = if parts[2].is_empty() {
            None
        } else {
            Some(parts[2].to_string())
        };
        let current = parts[3] == "*";
        let subject = parts[4].to_string();
        if let Some(n) = full.strip_prefix("refs/heads/") {
            let wt = branch_wt.get(n).cloned().filter(|p| {
                fs::canonicalize(p)
                    .map(|c| c.to_string_lossy() != path.as_str())
                    .unwrap_or(true)
            });
            locals.push(BranchInfo {
                name: n.to_string(),
                full_ref: full.to_string(),
                kind: "local".into(),
                current,
                upstream,
                oid,
                subject,
                worktree_path: wt,
            });
        } else if let Some(n) = full.strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            remotes.push(BranchInfo {
                name: n.to_string(),
                full_ref: full.to_string(),
                kind: "remote".into(),
                current: false,
                upstream: None,
                oid,
                subject,
                worktree_path: None,
            });
        } else if let Some(n) = full.strip_prefix("refs/tags/") {
            tags.push(BranchInfo {
                name: n.to_string(),
                full_ref: full.to_string(),
                kind: "tag".into(),
                current: false,
                upstream: None,
                oid,
                subject,
                worktree_path: None,
            });
        }
    }
    locals.sort_by(|a, b| b.current.cmp(&a.current).then(a.name.cmp(&b.name)));
    remotes.sort_by(|a, b| a.name.cmp(&b.name));
    tags.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(BranchList {
        locals,
        remotes,
        tags,
    })
}

#[tauri::command]
fn checkout_branch(path: String, branch: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["checkout", &branch])?))
}

#[tauri::command]
fn create_branch(
    path: String,
    name: String,
    start: Option<String>,
    checkout: bool,
) -> Result<OpResult, String> {
    let n = name.trim().to_string();
    if n.is_empty() {
        return Err("分支名不能为空".into());
    }
    let out = match start.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => run_git(&path, &["branch", &n, s])?,
        None => run_git(&path, &["branch", &n])?,
    };
    if !out.ok {
        return Ok(op_result(out));
    }
    if checkout {
        return Ok(op_result(run_git(&path, &["checkout", &n])?));
    }
    Ok(op_result(out))
}

#[tauri::command]
fn rename_branch(path: String, name: String, next: String) -> Result<OpResult, String> {
    let n = next.trim().to_string();
    if n.is_empty() {
        return Err("新分支名不能为空".into());
    }
    Ok(op_result(run_git(&path, &["branch", "-m", &name, &n])?))
}

#[tauri::command]
fn delete_branch(path: String, name: String, force: bool) -> Result<OpResult, String> {
    let flag = if force { "-D" } else { "-d" };
    Ok(op_result(run_git(&path, &["branch", flag, &name])?))
}

#[tauri::command]
fn merge_branch(path: String, name: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["merge", &name])?))
}

#[tauri::command]
fn rebase_branch(path: String, name: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["rebase", &name])?))
}

#[tauri::command]
fn cherry_pick(path: String, oid: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["cherry-pick", &oid])?))
}

#[tauri::command]
fn revert_commit(path: String, oid: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["revert", "--no-edit", &oid])?))
}

#[tauri::command]
fn reset_to(path: String, oid: String, mode: String) -> Result<OpResult, String> {
    let m = match mode.as_str() {
        "soft" => "--soft",
        "hard" => "--hard",
        _ => "--mixed",
    };
    Ok(op_result(run_git(&path, &["reset", m, &oid])?))
}

#[tauri::command]
fn create_tag(path: String, name: String, oid: Option<String>) -> Result<OpResult, String> {
    let n = name.trim().to_string();
    if n.is_empty() {
        return Err("标签名不能为空".into());
    }
    let out = match oid.as_deref().filter(|s| !s.is_empty()) {
        Some(o) => run_git(&path, &["tag", &n, o])?,
        None => run_git(&path, &["tag", &n])?,
    };
    Ok(op_result(out))
}

#[tauri::command]
fn delete_tag(path: String, name: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["tag", "-d", &name])?))
}

#[tauri::command]
fn continue_operation(path: String) -> Result<OpResult, String> {
    let op = detect_operation(&path).ok_or_else(|| "当前没有进行中的操作".to_string())?;
    let args: Vec<&str> = match op.as_str() {
        "merge" => vec!["merge", "--continue"],
        "rebase" => vec!["rebase", "--continue"],
        "cherry-pick" => vec!["cherry-pick", "--continue"],
        "revert" => vec!["revert", "--continue"],
        _ => return Err("未知的操作类型".into()),
    };
    Ok(op_result(run_git(&path, &args)?))
}

#[tauri::command]
fn abort_operation(path: String) -> Result<OpResult, String> {
    let op = detect_operation(&path).ok_or_else(|| "当前没有进行中的操作".to_string())?;
    let args: Vec<&str> = match op.as_str() {
        "merge" => vec!["merge", "--abort"],
        "rebase" => vec!["rebase", "--abort"],
        "cherry-pick" => vec!["cherry-pick", "--abort"],
        "revert" => vec!["revert", "--abort"],
        _ => return Err("未知的操作类型".into()),
    };
    Ok(op_result(run_git(&path, &args)?))
}

// ---------------------------------------------------------------------------
// Worktrees (工作树)
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorktreeInfo {
    path: String,
    head: Option<String>,
    branch: Option<String>,
    detached: bool,
    bare: bool,
    locked: bool,
    lock_reason: Option<String>,
    prunable: bool,
    is_main: bool,
}

fn parse_worktree_porcelain(text: &str) -> Vec<WorktreeInfo> {
    let mut list: Vec<WorktreeInfo> = Vec::new();
    let mut cur: Option<WorktreeInfo> = None;

    let flush = |cur: &mut Option<WorktreeInfo>, list: &mut Vec<WorktreeInfo>| {
        if let Some(mut wt) = cur.take() {
            wt.is_main = list.is_empty();
            list.push(wt);
        }
    };

    for line in text.lines() {
        if line.is_empty() {
            flush(&mut cur, &mut list);
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            flush(&mut cur, &mut list);
            cur = Some(WorktreeInfo {
                path: p.to_string(),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                lock_reason: None,
                prunable: false,
                is_main: false,
            });
        } else if let Some(c) = cur.as_mut() {
            if let Some(h) = line.strip_prefix("HEAD ") {
                c.head = Some(h.to_string());
            } else if let Some(b) = line.strip_prefix("branch ") {
                c.branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_string());
            } else if line == "bare" {
                c.bare = true;
            } else if line == "detached" {
                c.detached = true;
            } else if let Some(rest) = line.strip_prefix("locked") {
                c.locked = true;
                let r = rest.trim();
                c.lock_reason = if r.is_empty() { None } else { Some(r.to_string()) };
            } else if line.starts_with("prunable") {
                c.prunable = true;
            }
        }
    }
    flush(&mut cur, &mut list);
    list
}

fn read_worktrees(repo: &str) -> Result<Vec<WorktreeInfo>, String> {
    let out = run_git(repo, &["worktree", "list", "--porcelain"])?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    Ok(parse_worktree_porcelain(&out.stdout))
}

#[tauri::command]
fn list_worktrees(path: String) -> Result<Vec<WorktreeInfo>, String> {
    read_worktrees(&path)
}

#[tauri::command]
fn add_worktree(
    path: String,
    dest: String,
    mode: String,
    branch: Option<String>,
    start: Option<String>,
) -> Result<OpResult, String> {
    let dest_expanded = expand_tilde(dest.trim());
    if dest_expanded.is_empty() {
        return Err("请填写工作树目录路径".into());
    }
    let dest_path = PathBuf::from(&dest_expanded);
    if let Some(parent) = dest_path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let dest_str = dest_path.to_string_lossy().to_string();
    let branch_clean = branch.unwrap_or_default().trim().to_string();
    let start_clean = start.unwrap_or_default().trim().to_string();

    let mut args: Vec<String> = vec!["worktree".into(), "add".into()];
    match mode.as_str() {
        "new" => {
            if branch_clean.is_empty() {
                return Err("请填写要创建的新分支名称".into());
            }
            args.push("-b".into());
            args.push(branch_clean);
            args.push("--".into());
            args.push(dest_str);
            if !start_clean.is_empty() {
                args.push(start_clean);
            }
        }
        "existing" => {
            if branch_clean.is_empty() {
                return Err("请选择要检出的已有分支".into());
            }
            args.push("--".into());
            args.push(dest_str);
            args.push(branch_clean);
        }
        _ => {
            // detach
            args.push("--detach".into());
            args.push("--".into());
            args.push(dest_str);
            args.push(if start_clean.is_empty() { "HEAD".into() } else { start_clean });
        }
    }
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    Ok(op_result(run_git(&path, &refs)?))
}

#[tauri::command]
fn remove_worktree(path: String, target: String, force: bool) -> Result<OpResult, String> {
    if target.trim().is_empty() {
        return Err("工作树路径为空".into());
    }
    let mut args: Vec<&str> = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push("--");
    args.push(target.as_str());
    Ok(op_result(run_git(&path, &args)?))
}

#[tauri::command]
fn prune_worktrees(path: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["worktree", "prune", "-v"])?))
}

#[tauri::command]
fn lock_worktree(
    path: String,
    target: String,
    unlock: bool,
    reason: Option<String>,
) -> Result<OpResult, String> {
    if unlock {
        return Ok(op_result(run_git(&path, &["worktree", "unlock", "--", &target])?));
    }
    let r = reason.unwrap_or_default().trim().to_string();
    if r.is_empty() {
        Ok(op_result(run_git(&path, &["worktree", "lock", "--", &target])?))
    } else {
        Ok(op_result(run_git(
            &path,
            &["worktree", "lock", "--reason", &r, "--", &target],
        )?))
    }
}

// ---------------------------------------------------------------------------
// Stash
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StashItem {
    index: String,
    oid: String,
    time: i64,
    message: String,
}

#[tauri::command]
fn stash_list(path: String) -> Result<Vec<StashItem>, String> {
    let out = run_git(
        &path,
        &["stash", "list", "--pretty=format:%gd%x1f%H%x1f%at%x1f%s"],
    )?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    let mut items = Vec::new();
    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() < 4 {
            continue;
        }
        items.push(StashItem {
            index: parts[0].to_string(),
            oid: parts[1].to_string(),
            time: parts[2].parse().unwrap_or(0),
            message: parts[3].to_string(),
        });
    }
    Ok(items)
}

#[tauri::command]
fn stash_save(path: String, message: Option<String>) -> Result<OpResult, String> {
    let mut args: Vec<&str> = vec!["stash", "push", "-u"];
    let m = message.unwrap_or_default();
    let m = m.trim();
    if !m.is_empty() {
        args.push("-m");
        args.push(m);
    }
    Ok(op_result(run_git(&path, &args)?))
}

/// Apply stash without removing it from the stash list.
#[tauri::command]
fn stash_apply(path: String, index: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["stash", "apply", &index])?))
}

/// Apply stash and remove it from the stash list.
#[tauri::command]
fn stash_pop(path: String, index: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["stash", "pop", &index])?))
}

#[tauri::command]
fn stash_drop(path: String, index: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["stash", "drop", &index])?))
}

#[tauri::command]
fn stash_diff(path: String, index: String) -> Result<DiffResult, String> {
    let out = run_git(&path, &["stash", "show", "-p", "--include-untracked", &index])?;
    if out.ok {
        let (text, binary) = process_diff_text(&truncate(&out.stdout, 700_000), false);
        return Ok(DiffResult {
            binary,
            raw: false,
            text,
        });
    }
    let out2 = run_git(&path, &["stash", "show", "-p", &index])?;
    if !out2.ok {
        return Err(friendly_err(&out2));
    }
    let (text, binary) = process_diff_text(&truncate(&out2.stdout, 700_000), false);
    Ok(DiffResult {
        binary,
        raw: false,
        text,
    })
}

// ---------------------------------------------------------------------------
// Windows, finder & console commands
// ---------------------------------------------------------------------------

static WINDOW_SEQ: AtomicU64 = AtomicU64::new(1);
static PENDING_REPOS: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();

fn pending_repos() -> &'static Mutex<HashMap<String, Vec<String>>> {
    PENDING_REPOS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
fn initial_repos(window: tauri::WebviewWindow) -> Vec<String> {
    pending_repos()
        .lock()
        .ok()
        .and_then(|mut m| m.remove(window.label()))
        .unwrap_or_default()
}

#[tauri::command]
fn open_window(app: AppHandle, repos: Vec<String>) -> Result<String, String> {
    let initial_title = repos
        .first()
        .and_then(|p| std::path::Path::new(p).file_name().map(|n| format!("{} — GitNest", n.to_string_lossy())))
        .unwrap_or_else(|| "GitNest".to_string());
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let label = format!("repo-{}-{}", std::process::id(), seq);
    if let Ok(mut m) = pending_repos().lock() {
        m.insert(label.clone(), repos);
    }

    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(&initial_title)
        .inner_size(1400.0, 880.0)
        .min_inner_size(1060.0, 640.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(14.0, 12.0));

    if let Some(cur) = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false)) {
        if let Ok(pos) = cur.outer_position() {
            builder = builder.position(pos.x as f64 + 36.0, pos.y as f64 + 36.0);
        } else {
            builder = builder.center();
        }
    } else {
        builder = builder.center();
    }

    builder.build().map_err(|e| format!("无法创建新窗口：{e}"))?;
    Ok(label)
}

#[tauri::command]
async fn browse_directory(
    app: tauri::AppHandle,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
        app.run_on_main_thread(move || {
            let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                use objc2_app_kit::NSOpenPanel;
                use objc2_foundation::{MainThreadMarker, NSString, NSURL};
                (|| {
                    let mtm = MainThreadMarker::new()?;
                    unsafe {
                        let panel = NSOpenPanel::openPanel(mtm);
                        panel.setCanChooseDirectories(true);
                        panel.setCanChooseFiles(false);
                        panel.setAllowsMultipleSelection(false);
                        panel.setResolvesAliases(true);
                        panel.setCanCreateDirectories(true);
                        let t = title.unwrap_or_else(|| if is_zh() { "选择文件夹".to_string() } else { "Select Folder".to_string() });
                        panel.setTitle(Some(&NSString::from_str(&t)));
                        panel.setMessage(Some(&NSString::from_str(&t)));
                        panel.setPrompt(Some(&NSString::from_str(if is_zh() { "选择" } else { "Choose" })));
                        if let Some(dp) = default_path {
                            let ex = expand_tilde(&dp);
                            if !ex.is_empty() {
                                let p = std::path::Path::new(&ex);
                                let dir = if p.is_dir() {
                                    ex
                                } else if let Some(parent) = p.parent() {
                                    parent.to_string_lossy().to_string()
                                } else {
                                    ex
                                };
                                let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&dir), true);
                                panel.setDirectoryURL(Some(&url));
                            }
                        }
                        // 1 == NSModalResponseOK
                        if panel.runModal() != 1 {
                            return None;
                        }
                        let url = panel.URL()?;
                        let path = url.path()?;
                        Some(path.to_string())
                    }
                })()
            }))
            .ok()
            .flatten();
            let _ = tx.send(out);
        })
        .map_err(|e| format!("无法打开系统选择器：{e}"))?;
        Ok(rx.recv().unwrap_or(None))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title, default_path);
        Err("当前系统暂不支持该选择器".into())
    }
}

#[tauri::command]
fn reveal_in_finder(path: String, file: Option<String>) -> Result<(), String> {
    match file.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(f) => {
            let full = Path::new(&path).join(f);
            if !full.exists() {
                return Err("文件当前不在工作区中（可能已删除）".into());
            }
            let st = Command::new("/usr/bin/open")
                .arg("-R")
                .arg(&full)
                .status()
                .map_err(|e| format!("调用访达失败：{e}"))?;
            if st.success() {
                Ok(())
            } else {
                Err("在访达中显示失败".into())
            }
        }
        None => {
            let st = Command::new("/usr/bin/open")
                .arg(&path)
                .status()
                .map_err(|e| format!("打开目录失败：{e}"))?;
            if st.success() {
                Ok(())
            } else {
                Err("打开目录失败".into())
            }
        }
    }
}

#[tauri::command]
fn get_console() -> Vec<ConsoleEntry> {
    console_log().lock().map(|l| l.clone()).unwrap_or_default()
}

#[tauri::command]
fn clear_console() {
    if let Ok(mut l) = console_log().lock() {
        l.clear();
    }
}

// ---------------------------------------------------------------------------
// Native menu (English default, Chinese switchable)

static APP_LANG: OnceLock<Mutex<String>> = OnceLock::new();

fn app_lang_lock() -> &'static Mutex<String> {
    APP_LANG.get_or_init(|| Mutex::new("en".to_string()))
}

fn current_lang() -> String {
    app_lang_lock().lock().map(|s| s.clone()).unwrap_or_else(|_| "en".to_string())
}

fn is_zh() -> bool {
    current_lang() == "zh"
}

fn build_app_menu<R: tauri::Runtime>(handle: &AppHandle<R>, lang: &str) -> tauri::Result<Menu<R>> {
    let zh = lang == "zh";
    let pick = |en: &'static str, cn: &'static str| -> &'static str { if zh { cn } else { en } };
    let menu = Menu::new(handle)?;

    let app_menu = Submenu::new(handle, "GitNest", true)?;
    app_menu.append(&PredefinedMenuItem::about(
        handle,
        if zh { Some(pick("About GitNest", "关于 GitNest")) } else { None },
        None,
    )?)?;
    app_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    app_menu.append(&MenuItem::with_id(
        handle,
        "gn.settings",
        pick("Settings…", "设置…"),
        true,
        Some("CmdOrCtrl+,"),
    )?)?;
    app_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    app_menu.append(&PredefinedMenuItem::services(
        handle,
        if zh { Some(pick("Services", "服务")) } else { None },
    )?)?;
    app_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    app_menu.append(&PredefinedMenuItem::hide(
        handle,
        if zh { Some(pick("Hide GitNest", "隐藏 GitNest")) } else { None },
    )?)?;
    app_menu.append(&PredefinedMenuItem::hide_others(
        handle,
        if zh { Some(pick("Hide Others", "隐藏其他")) } else { None },
    )?)?;
    app_menu.append(&PredefinedMenuItem::show_all(
        handle,
        if zh { Some(pick("Show All", "全部显示")) } else { None },
    )?)?;
    app_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    app_menu.append(&PredefinedMenuItem::quit(
        handle,
        if zh { Some(pick("Quit GitNest", "退出 GitNest")) } else { None },
    )?)?;
    menu.append(&app_menu)?;

    let file_menu = Submenu::new(handle, pick("File", "文件"), true)?;
    file_menu.append(&MenuItem::with_id(handle, "gn.openRepo", pick("Open Repository…", "打开仓库…"), true, Some("CmdOrCtrl+O"))?)?;
    file_menu.append(&MenuItem::with_id(
        handle,
        "gn.openRepoNewWindow",
        pick("Open Repository in New Window…", "在新窗口打开仓库…"),
        true,
        Some("CmdOrCtrl+Shift+O"),
    )?)?;
    file_menu.append(&MenuItem::with_id(handle, "gn.newWindow", pick("New Window", "新建空窗口"), true, Some("CmdOrCtrl+N"))?)?;
    file_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    file_menu.append(&MenuItem::with_id(handle, "gn.closeTab", pick("Close Current Tab", "关闭当前标签页"), true, Some("CmdOrCtrl+W"))?)?;
    file_menu.append(&MenuItem::with_id(
        handle,
        "gn.closeWindow",
        pick("Close Window", "关闭窗口"),
        true,
        Some("CmdOrCtrl+Shift+W"),
    )?)?;
    menu.append(&file_menu)?;

    let edit_menu = Submenu::new(handle, pick("Edit", "编辑"), true)?;
    edit_menu.append(&PredefinedMenuItem::undo(handle, if zh { Some(pick("Undo", "撤销")) } else { None })?)?;
    edit_menu.append(&PredefinedMenuItem::redo(handle, if zh { Some(pick("Redo", "重做")) } else { None })?)?;
    edit_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    edit_menu.append(&PredefinedMenuItem::cut(handle, if zh { Some(pick("Cut", "剪切")) } else { None })?)?;
    edit_menu.append(&PredefinedMenuItem::copy(handle, if zh { Some(pick("Copy", "拷贝")) } else { None })?)?;
    edit_menu.append(&PredefinedMenuItem::paste(handle, if zh { Some(pick("Paste", "粘贴")) } else { None })?)?;
    edit_menu.append(&PredefinedMenuItem::select_all(handle, if zh { Some(pick("Select All", "全选")) } else { None })?)?;
    menu.append(&edit_menu)?;

    let view_menu = Submenu::new(handle, pick("View", "视图"), true)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.refresh", pick("Refresh Repository", "刷新当前仓库"), true, Some("CmdOrCtrl+R"))?)?;
    view_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.viewCommit", pick("Commit", "提交"), true, Some("CmdOrCtrl+K"))?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.viewLog", pick("Log", "日志"), true, Some("CmdOrCtrl+9"))?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.viewBranches", pick("Branches", "分支"), true, None::<&str>)?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.viewWorktrees", pick("Worktrees", "工作树"), true, None::<&str>)?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.viewStashes", pick("Stashes", "储藏"), true, None::<&str>)?)?;
    view_menu.append(&PredefinedMenuItem::separator(handle)?)?;

    let appearance_menu = Submenu::new(handle, pick("Appearance", "外观"), true)?;
    appearance_menu.append(&MenuItem::with_id(handle, "gn.theme.auto", pick("Auto (Follow System)", "跟随系统（自动）"), true, None::<&str>)?)?;
    appearance_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    appearance_menu.append(&MenuItem::with_id(handle, "gn.theme.dark", "Dark", true, None::<&str>)?)?;
    appearance_menu.append(&MenuItem::with_id(handle, "gn.theme.light", "Light", true, None::<&str>)?)?;
    appearance_menu.append(&MenuItem::with_id(handle, "gn.theme.midnight", "Midnight", true, None::<&str>)?)?;
    view_menu.append(&appearance_menu)?;

    view_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    view_menu.append(&MenuItem::with_id(handle, "gn.toggleConsole", pick("Toggle Git Console", "显示 / 隐藏控制台"), true, Some("CmdOrCtrl+J"))?)?;
    view_menu.append(&MenuItem::with_id(
        handle,
        "gn.toggleSplit",
        pick("Toggle Unified / Side-by-Side Diff", "切换单栏 / 并排差异"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&view_menu)?;

    let remote_menu = Submenu::new(handle, pick("Remote", "远程"), true)?;
    remote_menu.append(&MenuItem::with_id(
        handle,
        "gn.fetch",
        pick("Fetch All Remotes", "获取全部远程更新"),
        true,
        Some("CmdOrCtrl+Alt+F"),
    )?)?;
    remote_menu.append(&MenuItem::with_id(
        handle,
        "gn.pull",
        pick("Pull Current Branch (Merge)", "拉取当前分支（合并）"),
        true,
        Some("CmdOrCtrl+T"),
    )?)?;
    remote_menu.append(&MenuItem::with_id(handle, "gn.pullRebase", pick("Pull with Rebase", "拉取并变基"), true, None::<&str>)?)?;
    remote_menu.append(&MenuItem::with_id(
        handle,
        "gn.pullFfOnly",
        pick("Pull (Fast-Forward Only)", "拉取（仅快进，不产生合并提交）"),
        true,
        None::<&str>,
    )?)?;
    remote_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    remote_menu.append(&MenuItem::with_id(handle, "gn.push", pick("Push Current Branch", "推送当前分支"), true, Some("CmdOrCtrl+Shift+K"))?)?;
    remote_menu.append(&MenuItem::with_id(
        handle,
        "gn.pushForce",
        pick("Safe Force Push (--force-with-lease)…", "安全强制推送（--force-with-lease）…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&remote_menu)?;

    let window_menu = Submenu::new(handle, pick("Window", "窗口"), true)?;
    window_menu.append(&PredefinedMenuItem::minimize(handle, if zh { Some(pick("Minimize", "最小化")) } else { None })?)?;
    window_menu.append(&PredefinedMenuItem::fullscreen(handle, if zh { Some(pick("Toggle Full Screen", "进入全屏")) } else { None })?)?;
    window_menu.append(&PredefinedMenuItem::separator(handle)?)?;
    window_menu.append(&PredefinedMenuItem::bring_all_to_front(
        handle,
        if zh { Some(pick("Bring All to Front", "前置全部窗口")) } else { None },
    )?)?;
    window_menu.set_as_windows_menu_for_nsapp()?;
    menu.append(&window_menu)?;

    let help_menu = Submenu::new(handle, pick("Help", "帮助"), true)?;
    help_menu.append(&MenuItem::with_id(
        handle,
        "gn.shortcuts",
        pick("Keyboard Shortcuts", "键盘快捷键"),
        true,
        Some("CmdOrCtrl+/"),
    )?)?;
    help_menu.set_as_help_menu_for_nsapp()?;
    menu.append(&help_menu)?;

    Ok(menu)
}

#[tauri::command]
fn filter_existing_dirs(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| std::path::Path::new(p).is_dir())
        .collect()
}

#[tauri::command]
fn set_app_language(app: AppHandle, lang: String) -> Result<(), String> {
    let norm = if lang == "zh" { "zh".to_string() } else { "en".to_string() };
    if let Ok(mut g) = app_lang_lock().lock() {
        *g = norm.clone();
    }
    let menu = build_app_menu(&app, &norm).map_err(|e| format!("menu: {e}"))?;
    app.set_menu(menu).map_err(|e| format!("menu: {e}"))?;
    let _ = app.emit("app-language-changed", norm);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(mut guard) = CONSOLE_NOTIFY
                .get_or_init(|| Mutex::new(None))
                .lock()
            {
                *guard = Some(app.handle().clone());
            }
            let menu = build_app_menu(app.handle(), &current_lang())?;
            app.set_menu(menu)?;

            // Command-line directory argument only applies to the initial main window.
            if let Some(dir) = std::env::args()
                .skip(1)
                .find(|a| !a.starts_with('-') && Path::new(a).is_dir())
            {
                if let Ok(mut m) = pending_repos().lock() {
                    m.entry("main".to_string()).or_insert_with(|| vec![dir]);
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if !id.starts_with("gn.") {
                return;
            }
            let target = app
                .webview_windows()
                .into_values()
                .find(|w| w.is_focused().unwrap_or(false))
                .map(|w| w.label().to_string())
                .or_else(|| Some("main".to_string()));
            if let Some(label) = target {
                let _ = app.emit_to(&label, "menu-action", id.to_string());
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_repo,
            get_status,
            get_log,
            get_commit_detail,
            get_commit_diff,
            get_worktree_diff,
            get_conflict,
            resolve_conflict,
            commit,
            commit_index,
            commit_hunks,
            apply_patch,
            stage_files,
            unstage_files,
            discard_files,
            ignore_files,
            fetch_repo,
            pull_repo,
            push_repo,
            get_branches,
            checkout_branch,
            create_branch,
            rename_branch,
            delete_branch,
            merge_branch,
            rebase_branch,
            cherry_pick,
            revert_commit,
            reset_to,
            create_tag,
            delete_tag,
            continue_operation,
            abort_operation,
            list_worktrees,
            add_worktree,
            remove_worktree,
            prune_worktrees,
            lock_worktree,
            stash_list,
            stash_save,
            stash_apply,
            stash_pop,
            stash_drop,
            stash_diff,
            initial_repos,
            open_window,
            browse_directory,
            reveal_in_finder,
            get_console,
            clear_console,
            set_app_language,
            filter_existing_dirs,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitNest");
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
