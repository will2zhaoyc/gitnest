//! Unit and end-to-end tests for GitNest backend commands against throwaway repos.
use super::*;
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
        "gitnest-test-{}-{}-{}",
        name,
        std::process::id(),
        now_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-b", "main"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "t@example.com"]);
    git(&dir, &["config", "commit.gpgsign", "false"]);
    git(&dir, &["config", "gc.auto", "0"]);
    dir
}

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

/// Extract file headers + selected `@@` hunks from a unified diff (mirrors frontend logic).
fn patch_from_diff(diff: &str, selected: &[usize]) -> String {
    let mut header: Vec<&str> = Vec::new();
    let mut hunks: Vec<Vec<&str>> = Vec::new();
    let mut cur: Option<Vec<&str>> = None;
    for line in diff.lines() {
        if line.starts_with("diff --git ") && !hunks.is_empty() {
            // only single-file diffs expected here
            break;
        }
        if line.starts_with("@@ ") {
            if let Some(c) = cur.take() {
                hunks.push(c);
            }
            cur = Some(vec![line]);
        } else if let Some(c) = cur.as_mut() {
            c.push(line);
        } else if !line.starts_with("index ") {
            header.push(line);
        }
    }
    if let Some(c) = cur.take() {
        hunks.push(c);
    }
    let mut out = header.join("\n");
    out.push('\n');
    for (i, h) in hunks.iter().enumerate() {
        if selected.contains(&i) {
            out.push_str(&h.join("\n"));
            out.push('\n');
        }
    }
    out
}

#[test]
fn graph_and_ref_parsing() {
    let commits = vec![mk("c", &["b"]), mk("b", &["a"]), mk("a", &[])];
    let (rows, max) = build_graph(&commits);
    assert_eq!(max, 1);
    assert_eq!(rows[0].lane, 0);
    assert_eq!(rows[1].before, vec![0]);

    let merge = vec![mk("m", &["b", "x"]), mk("x", &[]), mk("b", &[])];
    let (rows, max) = build_graph(&merge);
    assert_eq!(max, 2);
    assert_eq!(rows[0].parent_lanes.len(), 2);
    assert_eq!(rows[1].lane, 1);

    let refs = parse_refs("HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1.0");
    assert_eq!(refs.len(), 3);
    assert!(refs[0].head && refs[0].kind == "local" && refs[0].name == "main");
    assert_eq!(refs[2].kind, "tag");
    assert_eq!(refs[2].name, "v1.0");

    let files = parse_name_status_z("M\0a.txt\0R100\0old.txt\0new.txt\0A\0b c.txt\0");
    assert_eq!(files.len(), 3);
    assert_eq!(files[1].orig_path.as_deref(), Some("old.txt"));
    assert_eq!(literal_spec("a[b].txt"), ":(literal)a[b].txt");
}

#[test]
fn worktree_porcelain_parser() {
    let sample = "worktree /Users/leo/main repo\nHEAD abc123\nbranch refs/heads/main\n\nworktree /Users/leo/wt feature\nHEAD def456\nbranch refs/heads/feature\nlocked moving to external drive\n\nworktree /tmp/gone\nHEAD 123\nprunable gitdir file points to non-existent location\n\nworktree /Users/leo/wt-detach\nHEAD 456\ndetached\n";
    let list = parse_worktree_porcelain(sample);
    assert_eq!(list.len(), 4);
    assert!(list[0].is_main && !list[1].is_main);
    assert_eq!(list[0].path, "/Users/leo/main repo");
    assert_eq!(list[1].branch.as_deref(), Some("feature"));
    assert!(list[1].locked);
    assert_eq!(list[1].lock_reason.as_deref(), Some("moving to external drive"));
    assert!(list[2].prunable);
    assert!(list[3].detached && list[3].branch.is_none());
}

#[test]
fn core_status_partial_commit_and_conflict_flow() {
    let dir = make_repo("core");
    let p = dir.to_string_lossy().to_string();

    fs::write(dir.join("a.txt"), "one\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "init"]);
    let st = get_status(p.clone()).unwrap();
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert!(st.entries.is_empty());

    let log = get_log(p.clone(), 10, None, None).unwrap();
    assert_eq!(log.commits.len(), 1);
    let detail = get_commit_detail(p.clone(), log.commits[0].oid.clone(), None).unwrap();
    assert_eq!(detail.files[0].path, "a.txt");
    let diff = get_commit_diff(p.clone(), log.commits[0].oid.clone(), Some("a.txt".into()), None).unwrap();
    assert!(diff.text.contains("+one"));

    fs::write(dir.join("a.txt"), "two\n").unwrap();
    fs::write(dir.join("b.txt"), "new\n").unwrap();
    let res = commit(p.clone(), "change a only".into(), vec!["a.txt".into()], false).unwrap();
    assert!(res.success, "{}", res.output);
    let st = get_status(p.clone()).unwrap();
    assert_eq!(st.entries.len(), 1);
    assert_eq!(st.entries[0].path, "b.txt");
    assert!(git(&dir, &["diff", "--cached", "--name-only"]).trim().is_empty());

    assert!(commit(p.clone(), "add b".into(), vec!["b.txt".into()], false).unwrap().success);

    assert!(create_branch(p.clone(), "feature".into(), None, true).unwrap().success);
    fs::write(dir.join("a.txt"), "feature version\n").unwrap();
    assert!(commit(p.clone(), "feature edit".into(), vec!["a.txt".into()], false).unwrap().success);
    assert!(checkout_branch(p.clone(), "main".into()).unwrap().success);
    fs::write(dir.join("a.txt"), "main version\n").unwrap();
    assert!(commit(p.clone(), "main edit".into(), vec!["a.txt".into()], false).unwrap().success);
    assert!(!merge_branch(p.clone(), "feature".into()).unwrap().success);

    let st = get_status(p.clone()).unwrap();
    assert_eq!(st.operation.as_deref(), Some("merge"));
    assert!(st.entries.iter().any(|e| e.conflict));
    assert!(resolve_conflict(p.clone(), "a.txt".into(), "merged\n".into()).unwrap().success);
    assert!(continue_operation(p.clone()).unwrap().success);
    let log = get_log(p.clone(), 10, None, None).unwrap();
    assert_eq!(log.commits[0].parents.len(), 2);

    fs::write(dir.join("c.txt"), "stash me\n").unwrap();
    assert!(stash_save(p.clone(), Some("wip stash".into())).unwrap().success);
    assert!(stash_apply(p.clone(), "stash@{0}".into()).unwrap().success);
    assert_eq!(stash_list(p.clone()).unwrap().len(), 1, "apply must keep stash entry");
    assert_eq!(fs::read_to_string(dir.join("c.txt")).unwrap(), "stash me\n");
    git(&dir, &["reset", "--hard", "HEAD"]);
    fs::remove_file(dir.join("c.txt")).unwrap();
    assert!(stash_pop(p.clone(), "stash@{0}".into()).unwrap().success);
    assert_eq!(stash_list(p.clone()).unwrap().len(), 0, "pop removes stash entry");
    assert_eq!(fs::read_to_string(dir.join("c.txt")).unwrap(), "stash me\n");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn staging_unstage_discard_and_hunk_flow() {
    let dir = make_repo("hunks");
    let p = dir.to_string_lossy().to_string();

    let base: String = (1..=20).map(|i| format!("line {i}\n")).collect();
    fs::write(dir.join("src.txt"), &base).unwrap();
    fs::create_dir_all(dir.join("sub")).unwrap();
    fs::write(dir.join("sub/staged.txt"), "staged-base\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "base"]);

    // staged change in sub/staged.txt
    fs::write(dir.join("sub/staged.txt"), "staged-changed\n").unwrap();
    assert!(stage_files(p.clone(), vec!["sub/staged.txt".into()]).unwrap().success);

    // unstaged edits far apart in src.txt (hunk 0 near top, hunk 1 near bottom)
    let mut lines: Vec<String> = (1..=20).map(|i| format!("line {i}\n")).collect();
    lines[1] = "CHANGED top line 2\n".into();
    lines[17] = "CHANGED bottom line 18\n".into();
    let worktree_text: String = lines.concat();
    fs::write(dir.join("src.txt"), &worktree_text).unwrap();
    fs::write(dir.join("untracked.txt"), "keep or remove\n").unwrap();

    let unstaged_diff = get_worktree_diff(p.clone(), "src.txt".into(), false, false, Some("unstaged".into())).unwrap();
    let p_hunk0 = patch_from_diff(&unstaged_diff.text, &[0]);
    assert!(p_hunk0.contains("CHANGED top line 2") && !p_hunk0.contains("CHANGED bottom line 18"));

    // stage hunk 0 to real index
    let r = apply_patch(
        p.clone(),
        "index".into(),
        false,
        vec![FilePatch { file: "src.txt".into(), patch: p_hunk0.clone() }],
    )
    .unwrap();
    assert!(r.success, "stage hunk failed: {}", r.output);

    let staged_diff = get_worktree_diff(p.clone(), "src.txt".into(), false, false, Some("staged".into())).unwrap();
    assert!(staged_diff.text.contains("CHANGED top line 2"));
    assert!(!staged_diff.text.contains("CHANGED bottom line 18"));
    // worktree still contains both edits
    assert_eq!(fs::read_to_string(dir.join("src.txt")).unwrap(), worktree_text);

    // unstage that hunk with reverse apply to index
    let r = apply_patch(
        p.clone(),
        "index".into(),
        true,
        vec![FilePatch { file: "src.txt".into(), patch: p_hunk0.clone() }],
    )
    .unwrap();
    assert!(r.success, "unstage hunk failed: {}", r.output);
    let staged_diff = get_worktree_diff(p.clone(), "src.txt".into(), false, false, Some("staged".into())).unwrap();
    assert!(!staged_diff.text.contains("CHANGED top line 2"), "hunk should be unstaged");

    // partial commit of hunk 0 via commit_hunks: real index staged file in sub/ must stay staged & uncommitted
    let r = commit_hunks(
        p.clone(),
        "only top hunk".into(),
        false,
        vec![FilePatch { file: "src.txt".into(), patch: p_hunk0 }],
    )
    .unwrap();
    assert!(r.success, "commit_hunks failed: {}", r.output);

    let head_show = git(&dir, &["show", "--format=", "HEAD"]);
    assert!(head_show.contains("CHANGED top line 2") && !head_show.contains("CHANGED bottom line 18"));
    // sub/staged.txt should still be staged and uncommitted
    let staged_names = git(&dir, &["diff", "--cached", "--name-only"]);
    assert_eq!(staged_names.trim(), "sub/staged.txt");
    // src.txt worktree still has bottom edit, unstaged
    let after_st = get_status(p.clone()).unwrap();
    let src_entry = after_st.entries.iter().find(|e| e.path == "src.txt").unwrap();
    assert_eq!(src_entry.worktree, "M");
    assert_eq!(src_entry.index, ".");

    // discard_files restores worktree from index, keeps staged content, only removes untracked when remove=true
    let r = discard_files(p.clone(), vec!["sub/staged.txt".into(), "untracked.txt".into()], false).unwrap();
    assert!(r.success);
    assert_eq!(fs::read_to_string(dir.join("sub/staged.txt")).unwrap(), "staged-changed\n");
    assert!(dir.join("untracked.txt").exists(), "untracked preserved when remove=false");

    let r = discard_files(p.clone(), vec!["untracked.txt".into()], true).unwrap();
    assert!(r.success);
    assert!(!dir.join("untracked.txt").exists(), "untracked removed when remove=true");

    // commit_index commits staged file
    let r = commit_index(p.clone(), "commit staged".into(), false).unwrap();
    assert!(r.success, "{}", r.output);
    let r2 = commit_index(p.clone(), "nothing".into(), false).unwrap();
    assert!(!r2.success, "commit_index must refuse empty index");

    // ignore_files writes info/exclude and hides untracked file
    fs::write(dir.join("temp.log"), "log\n").unwrap();
    assert!(get_status(p.clone()).unwrap().entries.iter().any(|e| e.path == "temp.log"));
    assert!(ignore_files(p.clone(), vec!["temp.log".into()]).unwrap().success);
    assert!(!get_status(p.clone()).unwrap().entries.iter().any(|e| e.path == "temp.log"));
    assert!(fs::read_to_string(dir.join(".git/info/exclude")).unwrap().contains("/temp.log"));
    assert!(!dir.join(".gitignore").exists(), "must not touch .gitignore");

    // unstage on repo with HEAD
    fs::write(dir.join("sub/staged.txt"), "more staged\n").unwrap();
    assert!(stage_files(p.clone(), vec!["sub/staged.txt".into()]).unwrap().success);
    assert!(unstage_files(p.clone(), vec!["sub/staged.txt".into()]).unwrap().success);
    assert!(git(&dir, &["diff", "--cached", "--name-only"]).trim().is_empty());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn worktree_and_branch_full_lifecycle() {
    let dir = make_repo("wt");
    let p = dir.to_string_lossy().to_string();
    fs::write(dir.join("a.txt"), "v1\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "init"]);

    assert!(create_branch(p.clone(), "wt-new".into(), Some("HEAD".into()), false).unwrap().success);
    assert!(checkout_branch(p.clone(), "wt-new".into()).unwrap().success);
    fs::write(dir.join("wt.txt"), "in worktree\n").unwrap();
    assert!(commit(p.clone(), "wt work".into(), vec!["wt.txt".into()], false).unwrap().success);
    assert!(checkout_branch(p.clone(), "main".into()).unwrap().success);

    // 1. add existing branch worktree
    let dest1 = std::env::temp_dir().join(format!("gitnest-wt-existing-{}", now_nanos()));
    let d1 = dest1.to_string_lossy().to_string();
    let r = add_worktree(p.clone(), d1.clone(), "existing".into(), Some("wt-new".into()), None).unwrap();
    assert!(r.success, "add existing worktree failed: {}", r.output);

    // 2. add new branch worktree
    let dest2 = std::env::temp_dir().join(format!("gitnest-wt-new-{}", now_nanos()));
    let d2 = dest2.to_string_lossy().to_string();
    let r = add_worktree(p.clone(), d2.clone(), "new".into(), Some("feat/from-wt".into()), Some("HEAD".into())).unwrap();
    assert!(r.success, "add new worktree failed: {}", r.output);

    let wts = list_worktrees(p.clone()).unwrap();
    assert_eq!(wts.len(), 3);
    assert!(wts[0].is_main);
    assert!(wts.iter().any(|w| w.branch.as_deref() == Some("feat/from-wt")));

    // open_repo inside worktree shares common_dir with main repo
    let info_main = open_repo(p.clone()).unwrap();
    let info_wt = open_repo(d2.clone()).unwrap();
    assert_eq!(info_main.common_dir, info_wt.common_dir);
    assert_eq!(info_wt.branch.as_deref(), Some("feat/from-wt"));

    // branch list marks worktree_path for branches checked out in linked worktrees
    let bl = get_branches(p.clone()).unwrap();
    let b_wt_new = bl.locals.iter().find(|b| b.name == "wt-new").unwrap();
    assert!(b_wt_new.worktree_path.is_some(), "worktree-occupied branch should be marked");
    assert!(!b_wt_new.subject.is_empty());

    // checking out a worktree-occupied branch into main fails with friendly hint
    let co = checkout_branch(p.clone(), "wt-new".into()).unwrap();
    assert!(!co.success);
    assert!(co.friendly.contains("工作树"), "friendly hint should mention worktree, got {}", co.friendly);

    // lock & unlock worktree
    assert!(lock_worktree(p.clone(), d2.clone(), false, Some("勿删".into())).unwrap().success);
    assert!(list_worktrees(p.clone()).unwrap().into_iter().any(|w| w.locked && w.lock_reason.as_deref() == Some("勿删")));
    assert!(lock_worktree(p.clone(), d2.clone(), true, None).unwrap().success);
    assert!(list_worktrees(p.clone()).unwrap().into_iter().all(|w| !w.locked));

    // dirty worktree refuses non-force remove, succeeds with force
    fs::write(Path::new(&d2).join("dirty.txt"), "dirty\n").unwrap();
    assert!(!remove_worktree(p.clone(), d2.clone(), false).unwrap().success);
    assert!(remove_worktree(p.clone(), d2.clone(), true).unwrap().success);
    assert!(!Path::new(&d2).exists());

    assert!(remove_worktree(p.clone(), d1.clone(), false).unwrap().success);
    assert!(!Path::new(&d1).exists());

    // branch rename & tag create/delete
    assert!(rename_branch(p.clone(), "wt-new".into(), "wt-renamed".into()).unwrap().success);
    assert!(get_branches(p.clone()).unwrap().locals.iter().any(|b| b.name == "wt-renamed"));
    assert!(create_tag(p.clone(), "v9.9.9".into(), None).unwrap().success);
    assert!(get_branches(p.clone()).unwrap().tags.iter().any(|t| t.name == "v9.9.9"));
    assert!(delete_tag(p.clone(), "v9.9.9".into()).unwrap().success);
    assert!(get_branches(p.clone()).unwrap().tags.iter().all(|t| t.name != "v9.9.9"));

    // prune after deleting a worktree folder manually
    assert!(add_worktree(p.clone(), d1.clone(), "detach".into(), None, None).unwrap().success);
    let _ = fs::remove_dir_all(&d1);
    assert!(prune_worktrees(p.clone()).unwrap().success);
    assert_eq!(list_worktrees(p.clone()).unwrap().len(), 1);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn log_filters_multi_parent_and_push_upstream() {
    let dir = make_repo("logfilter");
    let p = dir.to_string_lossy().to_string();

    fs::write(dir.join("a.txt"), "one\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "first a"]);
    git(&dir, &["mv", "a.txt", "renamed.txt"]);
    git(&dir, &["commit", "-m", "rename a"]);
    fs::write(dir.join("b.txt"), "b only\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "touch b"]);

    // file history with --follow sees pre-rename commit too
    let hist = get_log(p.clone(), 50, None, Some("renamed.txt".into())).unwrap();
    let subjects: Vec<&str> = hist.commits.iter().map(|c| c.subject.as_str()).collect();
    assert!(subjects.contains(&"rename a") && subjects.contains(&"first a"));
    assert!(!subjects.contains(&"touch b"));

    // branch filter
    assert!(create_branch(p.clone(), "side".into(), None, true).unwrap().success);
    fs::write(dir.join("side.txt"), "side\n").unwrap();
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-m", "only on side"]);
    assert!(checkout_branch(p.clone(), "main".into()).unwrap().success);
    let main_log = get_log(p.clone(), 50, Some("main".into()), None).unwrap();
    assert!(main_log.commits.iter().all(|c| c.subject != "only on side"));
    let side_log = get_log(p.clone(), 50, Some("side".into()), None).unwrap();
    assert!(side_log.commits.iter().any(|c| c.subject == "only on side"));

    // merge with two distinct parents -> parent selector changes diff/files
    git(&dir, &["merge", "side", "--no-ff", "-m", "merge side"]);
    let log = get_log(p.clone(), 1, None, None).unwrap();
    let merge_oid = log.commits[0].oid.clone();
    let det = get_commit_detail(p.clone(), merge_oid.clone(), None).unwrap();
    assert_eq!(det.parents.len(), 2);
    let d_p1 = get_commit_diff(p.clone(), merge_oid.clone(), None, Some(det.parents[0].clone())).unwrap();
    let d_p2 = get_commit_diff(p.clone(), merge_oid.clone(), None, Some(det.parents[1].clone())).unwrap();
    assert!(d_p1.text.contains("side.txt") && !d_p2.text.contains("side.txt"));

    // push without upstream auto-sets upstream to origin
    let bare = std::env::temp_dir().join(format!("gitnest-bare-{}", now_nanos()));
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-b", "main"]);
    git(&dir, &["remote", "add", "origin", &bare.to_string_lossy()]);
    let pr = push_repo(p.clone(), None).unwrap();
    assert!(pr.success, "auto set-upstream push failed: {}", pr.output);
    let st = get_status(p.clone()).unwrap();
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));
    assert!(pull_repo(p.clone(), Some("ff-only".into())).unwrap().success);
    assert!(fetch_repo(p.clone()).unwrap().success);

    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&bare);
}

#[test]
fn chinese_error_mappings() {
    assert_eq!(
        chinese_error_hint("fatal: 'feature' is already used by worktree at '/tmp/x'"),
        "该分支已在另一个工作树中检出：请直接打开那个工作树，或为其新建工作树"
    );
    assert!(chinese_error_hint("error: failed to push some refs\nhint: non-fast-forward").contains("推送被拒绝"));
    assert_eq!(chinese_error_hint("fatal: not a git repository"), "此目录不是 Git 仓库");
}


#[test]
fn binary_diff_detection_never_false_positives_on_code_strings() {
    // 1. Source code containing literal "Binary files " inside hunk lines is TEXT
    let code_diff = "diff --git a/src/main.rs b/src/main.rs\nindex 111..222 100644\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,2 +1,3 @@\n let x = 1;\n+let binary = text.contains(\"Binary files \") || text.contains(\"GIT binary patch\");\n+fn process_diff_text() {}\n";
    let (out1, bin1) = super::process_diff_text(code_diff, true);
    assert!(!bin1, "source code mentioning 'Binary files ' must not be flagged as binary");
    assert_eq!(out1, code_diff);

    // 2. Genuine binary file git metadata before @@ is flagged binary for single-file diff
    let bin_diff = "diff --git a/logo.png b/logo.png\nindex 111..222 100644\nBinary files a/logo.png and b/logo.png differ\n";
    let (out2, bin2) = super::process_diff_text(bin_diff, true);
    assert!(bin2 && out2.is_empty());

    // 3. Combined multi-file diff with one binary + one text keeps text diff and binary=false
    let mixed = format!("{}{}", bin_diff, code_diff);
    let (out3, bin3) = super::process_diff_text(&mixed, false);
    assert!(!bin3, "one binary file must not poison combined text diff");
    assert!(out3.contains("let x = 1;"));
    assert!(out3.contains("diff --git a/src/main.rs"));
    assert!(!out3.contains("logo.png"), "binary chunk omitted from combined patch");
}
