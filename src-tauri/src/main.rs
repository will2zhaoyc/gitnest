#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

// ---------------------------------------------------------------------------
// Git console log (in-memory ring buffer, surfaced in the UI's "Git 控制台")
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
static CONSOLE_NOTIFY: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();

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

fn run_git_env(
    repo: &str,
    args: &[&str],
    extra_env: &[(&str, String)],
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
    let out = cmd
        .output()
        .map_err(|e| format!("无法执行 git：{e}（请确认已安装 git 并在 PATH 中）"))?;
    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let ok = out.status.success();

    // Record to console
    let mut cmdline = String::from("git");
    for a in args {
        cmdline.push(' ');
        cmdline.push_str(&quote_arg(a));
    }
    let mut combined = stdout.clone();
    if !stderr.trim().is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    let entry = ConsoleEntry {
        command: cmdline,
        cwd: repo.to_string(),
        ok,
        output: truncate(&combined, 12000),
        time: now_secs(),
    };
    if let Ok(mut list) = console_log().lock() {
        list.push(entry);
        if list.len() > 200 {
            let overflow = list.len() - 200;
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

    Ok(GitOutput {
        code,
        stdout,
        stderr,
        ok,
    })
}

fn run_git(repo: &str, args: &[&str]) -> Result<GitOutput, String> {
    run_git_env(repo, args, &[])
}

fn git_ok(repo: &str, args: &[&str]) -> Result<String, String> {
    let out = run_git(repo, args)?;
    if out.ok {
        Ok(out.stdout)
    } else {
        Err(friendly_err(&out))
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpResult {
    success: bool,
    output: String,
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
    OpResult {
        success: out.ok,
        output: s,
    }
}

fn literal_spec(p: &str) -> String {
    format!(":(literal){}", p)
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
}

#[tauri::command]
fn open_repo(path: String) -> Result<RepoInfo, String> {
    let p = path.trim().to_string();
    if p.is_empty() {
        return Err("路径为空".into());
    }
    let abs = fs::canonicalize(&p).map_err(|e| format!("无法打开路径：{e}"))?;
    let abs_str = abs.to_string_lossy().to_string();
    let root_out = run_git(&abs_str, &["rev-parse", "--show-toplevel"])?;
    if !root_out.ok {
        return Err("这个目录不是一个 Git 仓库".into());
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
    Ok(RepoInfo {
        root,
        name,
        detached: branch.is_none() && head.is_some(),
        branch,
        head,
        operation,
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

        // Trim trailing empty lanes so graphs stay compact.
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
fn get_log(path: String, limit: usize) -> Result<LogResult, String> {
    let limit = limit.clamp(1, 2000);
    let n = (limit + 1).to_string();
    let fmt = "--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e";
    let out = run_git(
        &path,
        &[
            "log",
            "--branches",
            "--remotes",
            "--tags",
            "HEAD",
            "--topo-order",
            "--decorate=full",
            fmt,
            "-n",
            &n,
        ],
    )?;
    if !out.ok {
        let err = friendly_err(&out);
        if err.contains("does not have any commits") || err.contains("unknown revision") {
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

#[tauri::command]
fn get_commit_detail(path: String, oid: String) -> Result<CommitDetail, String> {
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

    let files_out = if let Some(p0) = parents.first() {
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

#[tauri::command]
fn get_commit_diff(path: String, oid: String, file: Option<String>) -> Result<DiffResult, String> {
    let parents = parents_of(&path, &oid)?;
    let spec_owned = file.as_ref().map(|f| literal_spec(f));
    let mut out = if let Some(p0) = parents.first() {
        match spec_owned.as_deref() {
            Some(spec) => run_git(&path, &["diff", "--no-color", p0, &oid, "--", spec])?,
            None => run_git(&path, &["diff", "--no-color", p0, &oid])?,
        }
    } else {
        match spec_owned.as_deref() {
            Some(spec) => run_git(&path, &["show", "--no-color", "--format=", "--patch", &oid, "--", spec])?,
            None => run_git(&path, &["show", "--no-color", "--format=", "--patch", &oid])?,
        }
    };
    if !out.ok {
        return Ok(DiffResult {
            text: String::new(),
            binary: false,
            raw: false,
        });
    }
    // Weird edge: git diff writes binary markers to stdout anyway. Keep text.
    let _ = &mut out;
    let text = truncate(&out.stdout, 700_000);
    let binary = text.contains("Binary files ") || text.contains("GIT binary patch");
    Ok(DiffResult {
        text,
        binary,
        raw: false,
    })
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
    let out = run_git(&path, &["diff", "--no-color", "HEAD", "--", &spec])?;
    if out.ok {
        let text = truncate(&out.stdout, 700_000);
        let binary = text.contains("Binary files ") || text.contains("GIT binary patch");
        return Ok(DiffResult {
            text,
            binary,
            raw: false,
        });
    }

    // HEAD may not exist yet (unborn branch) — fall back to showing the file as new.
    if full.is_file() {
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
// Commit (IDEA-style: commit the checked files, no manual staging area)
// ---------------------------------------------------------------------------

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
    let changes: Vec<&StatusEntry> = st
        .entries
        .iter()
        .filter(|e| e.kind != "conflict")
        .collect();
    if files.is_empty() && !amend {
        return Err("没有勾选要提交的文件".into());
    }

    // Expand selected entries (rename entries need both old and new paths).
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
            // Message-only amend: nothing selected, just rewrite the last commit message.
            let mut args: Vec<&str> = vec!["commit", "--amend"];
            if !msg.is_empty() {
                args.push("-m");
                args.push(&msg);
            }
            return Ok(op_result(run_git(&path, &args)?));
        }
        return Err("勾选的文件没有变更".into());
    }

    let commit_all = selected_entries == changes.len();
    let head_exists = st.head.is_some();

    if commit_all {
        let add = run_git(&path, &["add", "-A"])?;
        if !add.ok {
            return Ok(op_result(add));
        }
        let mut args: Vec<&str> = vec!["commit", "-m", &msg];
        if amend {
            args.push("--amend");
        }
        return Ok(op_result(run_git(&path, &args)?));
    }

    // Partial commit through a temporary index: the real index is left untouched
    // until the commit succeeds, so other staged work is preserved.
    let tmp: PathBuf = std::env::temp_dir().join(format!(
        "gitnest-index-{}-{}",
        std::process::id(),
        now_nanos()
    ));
    let tmp_str = tmp.to_string_lossy().to_string();
    let env = [("GIT_INDEX_FILE", tmp_str)];

    let read_tree_args: Vec<&str> = if head_exists {
        vec!["read-tree", "HEAD"]
    } else {
        vec!["read-tree", "--empty"]
    };
    let r = run_git_env(&path, &read_tree_args, &env)?;
    if !r.ok {
        let _ = fs::remove_file(&tmp);
        return Ok(op_result(r));
    }
    for f in &selected {
        let spec = literal_spec(f);
        let add = run_git_env(&path, &["add", "-A", "--", &spec], &env)?;
        if !add.ok {
            let _ = fs::remove_file(&tmp);
            return Ok(op_result(add));
        }
    }
    let mut args: Vec<&str> = vec!["commit", "-m", &msg];
    if amend {
        args.push("--amend");
    }
    let out = run_git_env(&path, &args, &env)?;
    let res = op_result(out);
    let _ = fs::remove_file(&tmp);

    if res.success {
        // Bring the real index in sync with the new HEAD for the committed paths.
        let mut reset_args: Vec<String> = vec![
            "reset".into(),
            "-q".into(),
            "HEAD".into(),
            "--".into(),
        ];
        for f in &selected {
            reset_args.push(literal_spec(f));
        }
        let argv: Vec<&str> = reset_args.iter().map(|s| s.as_str()).collect();
        let _ = run_git(&path, &argv);
    }
    Ok(res)
}

// ---------------------------------------------------------------------------
// Sync / branches / operations
// ---------------------------------------------------------------------------

#[tauri::command]
fn fetch_repo(path: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["fetch", "--all", "--prune"])?))
}

#[tauri::command]
fn pull_repo(path: String) -> Result<OpResult, String> {
    Ok(op_result(run_git(&path, &["pull"])?))
}

#[tauri::command]
fn push_repo(path: String) -> Result<OpResult, String> {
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
    let out = run_git(
        &path,
        &[
            "for-each-ref",
            "--format=%(refname)%1f%(objectname)%1f%(upstream:short)%1f%(HEAD)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    if !out.ok {
        return Err(friendly_err(&out));
    }
    let mut locals = Vec::new();
    let mut remotes = Vec::new();
    let mut tags = Vec::new();
    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() < 4 {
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
        if let Some(n) = full.strip_prefix("refs/heads/") {
            locals.push(BranchInfo {
                name: n.to_string(),
                full_ref: full.to_string(),
                kind: "local".into(),
                current,
                upstream,
                oid,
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
            });
        } else if let Some(n) = full.strip_prefix("refs/tags/") {
            tags.push(BranchInfo {
                name: n.to_string(),
                full_ref: full.to_string(),
                kind: "tag".into(),
                current: false,
                upstream: None,
                oid,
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
fn continue_operation(path: String) -> Result<OpResult, String> {
    let op = detect_operation(&path).ok_or_else(|| "当前没有进行中的 Git 操作".to_string())?;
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
    let op = detect_operation(&path).ok_or_else(|| "当前没有进行中的 Git 操作".to_string())?;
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
        let text = truncate(&out.stdout, 700_000);
        return Ok(DiffResult {
            binary: text.contains("Binary files ") || text.contains("GIT binary patch"),
            raw: false,
            text,
        });
    }
    // Older git may not support --include-untracked on `stash show`.
    let out2 = run_git(&path, &["stash", "show", "-p", &index])?;
    if !out2.ok {
        return Err(friendly_err(&out2));
    }
    let text = truncate(&out2.stdout, 700_000);
    Ok(DiffResult {
        binary: text.contains("Binary files ") || text.contains("GIT binary patch"),
        raw: false,
        text,
    })
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_console() -> Vec<ConsoleEntry> {
    console_log()
        .lock()
        .map(|l| l.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn clear_console() {
    if let Ok(mut l) = console_log().lock() {
        l.clear();
    }
}

#[tauri::command]
fn initial_repo() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && Path::new(a).is_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(oid: &str, parents: &[&str]) -> CommitItem {
        CommitItem {
            oid: oid.into(),
            short: oid.chars().take(7).collect(),
            parents: parents.iter().map(|s| s.to_string()).collect(),
            author: "a".into(),
            email: "e".into(),
            time: 0,
            subject: "s".into(),
            refs: vec![],
        }
    }

    #[test]
    fn graph_linear_history() {
        let commits = vec![mk("c", &["b"]), mk("b", &["a"]), mk("a", &[])];
        let (rows, max) = build_graph(&commits);
        assert_eq!(max, 1);
        assert_eq!(rows[0].lane, 0);
        assert_eq!(rows[1].lane, 0);
        assert_eq!(rows[2].lane, 0);
        assert_eq!(rows[1].before, vec![0]);
    }

    #[test]
    fn graph_merge_opens_second_lane() {
        // m is a merge of b (first parent) and x (second parent); x's history is separate.
        let commits = vec![
            mk("m", &["b", "x"]),
            mk("x", &[]),
            mk("b", &[]),
        ];
        let (rows, max) = build_graph(&commits);
        assert_eq!(max, 2);
        assert_eq!(rows[0].lane, 0);
        assert_eq!(rows[0].parent_lanes.len(), 2);
        assert_eq!(rows[0].parent_lanes[0], 0);
        assert_eq!(rows[0].parent_lanes[1], 1);
        // next commit (x) should be placed on lane 1
        assert_eq!(rows[1].lane, 1);
        assert_eq!(rows[2].lane, 0);
    }

    #[test]
    fn parse_refs_full_names() {
        let refs = parse_refs("HEAD -> refs/heads/main, refs/remotes/origin/main, refs/tags/v1.0");
        assert_eq!(refs.len(), 3);
        assert!(refs[0].head && refs[0].kind == "local" && refs[0].name == "main");
        assert_eq!(refs[1].kind, "remote");
        assert_eq!(refs[2].kind, "tag");
    }

    #[test]
    fn parse_refs_full_decorate_tag() {
        // `git log --decorate=full` emits annotated/lightweight tags as "tag: refs/tags/x".
        let refs = parse_refs("tag: refs/tags/v1.0.0, HEAD -> refs/heads/main");
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].kind, "tag");
        assert_eq!(refs[0].name, "v1.0.0");
        assert!(refs[1].head && refs[1].name == "main");
    }

    #[test]
    fn name_status_rename() {
        let files = parse_name_status_z("M\0a.txt\0R100\0old.txt\0new.txt\0A\0b c.txt\0");
        assert_eq!(files.len(), 3);
        assert_eq!(files[1].orig_path.as_deref(), Some("old.txt"));
        assert_eq!(files[1].path, "new.txt");
        assert_eq!(files[2].path, "b c.txt");
    }

    #[test]
    fn literal_pathspec() {
        assert_eq!(literal_spec("a[b].txt"), ":(literal)a[b].txt");
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Ok(mut guard) = CONSOLE_NOTIFY
                .get_or_init(|| Mutex::new(None))
                .lock()
            {
                *guard = Some(app.handle().clone());
            }
            Ok(())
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
            fetch_repo,
            pull_repo,
            push_repo,
            get_branches,
            checkout_branch,
            create_branch,
            delete_branch,
            merge_branch,
            rebase_branch,
            cherry_pick,
            revert_commit,
            reset_to,
            create_tag,
            continue_operation,
            abort_operation,
            stash_list,
            stash_save,
            stash_pop,
            stash_drop,
            stash_diff,
            get_console,
            clear_console,
            initial_repo,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitNest");
}

#[cfg(test)]
mod flow_tests {
    //! End-to-end checks of the core commands against a throwaway git repository.
    use super::*;
    use std::fs;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed:\n{}\n{}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    fn make_repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gitnest-flow-{}-{}-{}",
            name,
            std::process::id(),
            now_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-b", "main"]);
        git(&dir, &["config", "user.name", "Test"]);
        git(&dir, &["config", "user.email", "t@example.com"]);
        git(&dir, &["config", "commit.gpgsign", "false"]);
        dir
    }

    #[test]
    fn status_log_partial_commit_and_conflict_flow() {
        let dir = make_repo("core");
        let p = dir.to_string_lossy().to_string();

        fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(&dir, &["add", "-A"]);
        git(&dir, &["commit", "-m", "init"]);
        let st = get_status(p.clone()).unwrap();
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert!(st.entries.is_empty());

        let log = get_log(p.clone(), 10).unwrap();
        assert_eq!(log.commits.len(), 1);
        assert_eq!(log.commits[0].subject, "init");
        let detail = get_commit_detail(p.clone(), log.commits[0].oid.clone()).unwrap();
        assert_eq!(detail.files.len(), 1);
        assert_eq!(detail.files[0].path, "a.txt");
        let diff = get_commit_diff(p.clone(), log.commits[0].oid.clone(), Some("a.txt".into())).unwrap();
        assert!(diff.text.contains("+one"));

        // working tree changes: modified + untracked
        fs::write(dir.join("a.txt"), "two\n").unwrap();
        fs::write(dir.join("b.txt"), "new\n").unwrap();
        let st = get_status(p.clone()).unwrap();
        assert_eq!(st.entries.len(), 2);
        let b = st.entries.iter().find(|e| e.path == "b.txt").unwrap();
        assert_eq!(b.kind, "untracked");
        let ud = get_worktree_diff(p.clone(), "b.txt".into(), true, false).unwrap();
        assert!(ud.text.contains("+new"));

        // partial commit: only a.txt, real index must stay clean
        let res = commit(p.clone(), "change a only".into(), vec!["a.txt".into()], false).unwrap();
        assert!(res.success, "{}", res.output);
        let st = get_status(p.clone()).unwrap();
        assert_eq!(st.entries.len(), 1);
        assert_eq!(st.entries[0].path, "b.txt");
        let staged = git(&dir, &["diff", "--cached", "--name-only"]);
        assert!(staged.trim().is_empty(), "real index should be clean, got {staged:?}");

        // commit remaining file
        let res = commit(p.clone(), "add b".into(), vec!["b.txt".into()], false).unwrap();
        assert!(res.success, "{}", res.output);

        // branch + conflicting merge
        let res = create_branch(p.clone(), "feature".into(), None, true).unwrap();
        assert!(res.success, "{}", res.output);
        fs::write(dir.join("a.txt"), "feature version\n").unwrap();
        let res = commit(p.clone(), "feature edit".into(), vec!["a.txt".into()], false).unwrap();
        assert!(res.success, "{}", res.output);
        let res = checkout_branch(p.clone(), "main".into()).unwrap();
        assert!(res.success, "{}", res.output);
        fs::write(dir.join("a.txt"), "main version\n").unwrap();
        let res = commit(p.clone(), "main edit".into(), vec!["a.txt".into()], false).unwrap();
        assert!(res.success, "{}", res.output);
        let res = merge_branch(p.clone(), "feature".into()).unwrap();
        assert!(!res.success, "merge should conflict");

        let st = get_status(p.clone()).unwrap();
        assert_eq!(st.operation.as_deref(), Some("merge"));
        let c = st.entries.iter().find(|e| e.path == "a.txt").unwrap();
        assert!(c.conflict);
        assert_eq!(c.kind, "conflict");
        let raw = get_conflict(p.clone(), "a.txt".into()).unwrap();
        assert!(raw.contains("<<<<<<<") && raw.contains(">>>>>>>"));

        let res = resolve_conflict(p.clone(), "a.txt".into(), "merged\n".into()).unwrap();
        assert!(res.success, "{}", res.output);
        let st = get_status(p.clone()).unwrap();
        assert!(st.entries.iter().all(|e| !e.conflict));
        let res = continue_operation(p.clone()).unwrap();
        assert!(res.success, "{}", res.output);
        let log = get_log(p.clone(), 10).unwrap();
        assert_eq!(log.commits[0].parents.len(), 2);
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "merged\n");

        // stash round trip
        fs::write(dir.join("c.txt"), "stash me\n").unwrap();
        let res = stash_save(p.clone(), Some("wip stash".into())).unwrap();
        assert!(res.success, "{}", res.output);
        let list = stash_list(p.clone()).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].message.contains("wip stash"));
        let sd = stash_diff(p.clone(), list[0].index.clone()).unwrap();
        assert!(sd.text.contains("stash me"));
        let res = stash_pop(p.clone(), list[0].index.clone()).unwrap();
        assert!(res.success, "{}", res.output);
        assert_eq!(fs::read_to_string(dir.join("c.txt")).unwrap(), "stash me\n");

        let _ = fs::remove_dir_all(&dir);
    }
}
