//! Agent instructions: `agent_instructions_plan` says which files of the
//! workspace folder Add Agent Instructions… would create or change and the text
//! it adds; `add_agent_instructions` writes that plan, and only that plan.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use tauri::Manager;

use super::Harness;

/// The block as written into a file with `\n` line endings.
const BLOCK: &str = "<!-- httpdesk -->\nThis folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.\n<!-- /httpdesk -->\n";

/// A repository folder holding the workspace folder `api`, opened as the workspace.
struct Fixture {
    h: Harness,
    _repo: tempfile::TempDir,
    repo: PathBuf,
    ws: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        Self::with(|_, _| {})
    }

    /// `setup(repo, ws)` lays out files before the workspace opens.
    fn with(setup: impl FnOnce(&Path, &Path)) -> Self {
        let h = Harness::new();
        let dir = tempfile::tempdir().unwrap();
        let repo = crate::paths::canonicalize(dir.path()).unwrap();
        let ws = repo.join("api");
        std::fs::create_dir(&ws).unwrap();
        std::fs::write(ws.join("pets.http"), "GET https://pets\n").unwrap();
        setup(&repo, &ws);
        h.ok("open_workspace", json!({ "path": ws }));
        Fixture { h, _repo: dir, repo, ws }
    }

    fn plan(&self) -> Value {
        self.h.ok("agent_instructions_plan", json!({}))
    }

    fn add(&self, plan: &Value) -> Result<Value, Value> {
        self.h.call("add_agent_instructions", json!({ "plan": plan }))
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.ws.join(name)).unwrap()
    }
}

/// The plan's files as (name relative to the workspace folder, change, text).
fn files(plan: &Value, ws: &Path) -> Vec<(String, String, String)> {
    plan["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            let path = PathBuf::from(f["path"].as_str().unwrap());
            let name = path.strip_prefix(ws).unwrap().to_string_lossy().into_owned();
            (name, f["change"].as_str().unwrap().to_string(), f["text"].as_str().unwrap().to_string())
        })
        .collect()
}

fn row(name: &str, change: &str, text: &str) -> (String, String, String) {
    (name.into(), change.into(), text.into())
}

#[test]
fn without_agents_md_the_plan_creates_one_holding_only_the_block() {
    let f = Fixture::new();

    let plan = f.plan();
    assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "create", BLOCK)]);

    f.add(&plan).unwrap();
    assert_eq!(f.read("AGENTS.md"), BLOCK);
    assert!(!f.ws.join("CLAUDE.md").exists() && !f.repo.join("CLAUDE.md").exists());
}

#[test]
fn an_agents_md_without_the_block_gets_it_at_the_end_after_one_blank_line() {
    let f = Fixture::with(|_, ws| std::fs::write(ws.join("AGENTS.md"), "# Our agents\n\nBe nice.\n").unwrap());

    let plan = f.plan();
    assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "add", BLOCK)]);

    f.add(&plan).unwrap();
    assert_eq!(f.read("AGENTS.md"), format!("# Our agents\n\nBe nice.\n\n{BLOCK}"));
}

#[test]
fn a_crlf_agents_md_keeps_every_byte_and_the_block_takes_its_line_endings() {
    let mine = "# Our agents\r\n\r\nBe nice.";
    let f = Fixture::with(|_, ws| std::fs::write(ws.join("AGENTS.md"), mine).unwrap());

    f.add(&f.plan()).unwrap();
    assert_eq!(f.read("AGENTS.md"), format!("{mine}\r\n\r\n{}", BLOCK.replace('\n', "\r\n")));
}

#[test]
fn an_older_block_is_replaced_not_duplicated_and_the_rest_is_kept() {
    let before = "# Ours\r\n\r\n<!-- httpdesk -->\r\nRun httpdesk guide.\r\nOld wording.\r\n<!-- /httpdesk -->\r\n\r\nMore of ours.\r\n";
    let f = Fixture::with(|_, ws| std::fs::write(ws.join("AGENTS.md"), before).unwrap());

    let plan = f.plan();
    assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "replace", BLOCK)]);

    f.add(&plan).unwrap();
    let after = f.read("AGENTS.md");
    assert_eq!(after, format!("# Ours\r\n\r\n{}\r\nMore of ours.\r\n", BLOCK.replace('\n', "\r\n")));
    assert_eq!(after.matches("<!-- httpdesk -->").count(), 1);
}

#[test]
fn when_the_block_is_current_there_is_nothing_to_write() {
    let f = Fixture::new();
    f.add(&f.plan()).unwrap();

    assert_eq!(f.plan()["files"], json!([]));
}

#[test]
fn with_no_claude_md_anywhere_no_claude_md_is_created() {
    let f = Fixture::new();

    let plan = f.plan();
    assert_eq!(files(&plan, &f.ws).len(), 1, "{plan}");
    f.add(&plan).unwrap();
    assert!(!f.ws.join("CLAUDE.md").exists());
}

#[test]
fn a_claude_md_only_above_the_workspace_folder_gets_a_new_claude_md_beside_agents_md_holding_only_the_import() {
    let f = Fixture::with(|repo, _| std::fs::write(repo.join("CLAUDE.md"), "# Repo rules\n").unwrap());

    let plan = f.plan();
    assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "create", BLOCK), row("CLAUDE.md", "create", "@AGENTS.md\n")]);

    f.add(&plan).unwrap();
    assert_eq!(f.read("CLAUDE.md"), "@AGENTS.md\n");
    assert_eq!(
        std::fs::read_to_string(f.repo.join("CLAUDE.md")).unwrap(),
        "# Repo rules\n",
        "nothing written above the workspace folder"
    );
    assert!(!f.repo.join("AGENTS.md").exists());
}

#[test]
fn a_claude_folder_or_local_file_above_counts_as_a_claude_md() {
    for name in [".claude/CLAUDE.md", "CLAUDE.local.md"] {
        let f = Fixture::with(|repo, _| {
            std::fs::create_dir_all(repo.join(name).parent().unwrap()).unwrap();
            std::fs::write(repo.join(name), "rules\n").unwrap();
        });
        assert_eq!(files(&f.plan(), &f.ws)[1], row("CLAUDE.md", "create", "@AGENTS.md\n"), "{name}");
    }
}

#[test]
fn a_claude_md_in_the_workspace_folder_that_imports_agents_md_is_left_alone() {
    for import in ["@AGENTS.md", "@./AGENTS.md"] {
        let mine = format!("# Ours\n{import}\nMore.\n");
        let f = Fixture::with(|_, ws| std::fs::write(ws.join("CLAUDE.md"), &mine).unwrap());

        let plan = f.plan();
        assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "create", BLOCK)], "{import}");
        f.add(&plan).unwrap();
        assert_eq!(f.read("CLAUDE.md"), mine);
    }
}

#[test]
fn a_claude_md_in_the_workspace_folder_without_the_import_gets_it_in_its_own_block() {
    let mine = "# Ours\r\nUse tabs.\r\n";
    let f = Fixture::with(|_, ws| std::fs::write(ws.join("CLAUDE.md"), mine).unwrap());

    let plan = f.plan();
    let import_block = "<!-- httpdesk -->\n@AGENTS.md\n<!-- /httpdesk -->\n";
    assert_eq!(files(&plan, &f.ws), [row("AGENTS.md", "create", BLOCK), row("CLAUDE.md", "add", import_block)]);

    f.add(&plan).unwrap();
    assert_eq!(f.read("CLAUDE.md"), format!("{mine}\r\n{}", import_block.replace('\n', "\r\n")));
    assert_eq!(f.plan()["files"], json!([]), "the import is now there");
}

#[test]
fn a_failing_write_names_the_file_and_changes_no_other_file() {
    // AGENTS.md can be written; CLAUDE.md, which also needs the import, is read-only.
    let f = Fixture::with(|repo, ws| {
        std::fs::write(repo.join("CLAUDE.md"), "# Repo\n").unwrap();
        std::fs::write(ws.join("AGENTS.md"), "# Ours\n").unwrap();
        std::fs::write(ws.join("CLAUDE.md"), "# Ours too\n").unwrap();
        let mut read_only = std::fs::metadata(ws.join("CLAUDE.md")).unwrap().permissions();
        read_only.set_readonly(true);
        std::fs::set_permissions(ws.join("CLAUDE.md"), read_only).unwrap();
    });

    let err = f.h.call("agent_instructions_plan", json!({})).unwrap_err();
    assert!(err.as_str().unwrap().contains(&f.ws.join("CLAUDE.md").display().to_string()), "{err}");
    let any_plan = json!({ "files": [], "instructions": INSTRUCTIONS });
    let err = f.add(&any_plan).unwrap_err();
    assert!(err.as_str().unwrap().contains("CLAUDE.md"), "{err}");

    assert_eq!(f.read("AGENTS.md"), "# Ours\n");
    assert_eq!(f.read("CLAUDE.md"), "# Ours too\n");
}

#[test]
fn a_folder_named_agents_md_is_reported_and_nothing_is_written() {
    let f = Fixture::with(|repo, ws| {
        std::fs::write(repo.join("CLAUDE.md"), "# Repo\n").unwrap();
        std::fs::create_dir(ws.join("AGENTS.md")).unwrap();
    });

    let err = f.h.call("agent_instructions_plan", json!({})).unwrap_err();
    assert_eq!(err, json!(format!("Could not read {}: it is a folder", f.ws.join("AGENTS.md").display())));
    assert!(!f.ws.join("CLAUDE.md").exists());
}

#[test]
fn a_plan_the_files_no_longer_give_is_refused_and_nothing_is_written() {
    let f = Fixture::new();
    let plan = f.plan();
    std::fs::write(f.ws.join("AGENTS.md"), "# Written meanwhile\n").unwrap();

    let err = f.add(&plan).unwrap_err();
    assert!(err.as_str().unwrap().contains("changed since"), "{err}");
    assert_eq!(f.read("AGENTS.md"), "# Written meanwhile\n");
}

#[test]
fn without_a_workspace_there_is_no_plan() {
    let h = Harness::new();
    assert_eq!(h.call("agent_instructions_plan", json!({})).unwrap_err(), json!("No workspace is open"));
}

#[cfg(unix)]
#[test]
fn a_claude_md_linked_to_a_file_above_the_workspace_folder_is_refused_and_nothing_is_written() {
    let f = Fixture::with(|repo, ws| {
        std::fs::write(repo.join("CLAUDE.md"), "# Repo rules\n").unwrap();
        std::os::unix::fs::symlink("../CLAUDE.md", ws.join("CLAUDE.md")).unwrap();
    });

    let err = f.h.call("agent_instructions_plan", json!({})).unwrap_err();
    assert!(err.as_str().unwrap().contains(&f.ws.join("CLAUDE.md").display().to_string()), "{err}");
    assert_eq!(std::fs::read_to_string(f.repo.join("CLAUDE.md")).unwrap(), "# Repo rules\n");
    assert!(!f.ws.join("AGENTS.md").exists());
}

#[cfg(unix)]
#[test]
fn a_write_that_fails_after_another_file_was_prepared_leaves_that_file_as_it_was() {
    // CLAUDE.md links to a file in a folder that doesn't exist, so it can't be written;
    // AGENTS.md, prepared first, must not be changed either.
    let f = Fixture::with(|repo, ws| {
        std::fs::write(repo.join("CLAUDE.md"), "# Repo\n").unwrap();
        std::fs::write(ws.join("AGENTS.md"), "# Ours\n").unwrap();
        std::os::unix::fs::symlink("gone/CLAUDE.md", ws.join("CLAUDE.md")).unwrap();
    });

    let plan = f.plan();
    let err = f.add(&plan).unwrap_err();
    assert!(
        err.as_str().unwrap().starts_with(&format!("Could not write {}", f.ws.join("CLAUDE.md").display())),
        "{err}"
    );
    assert_eq!(f.read("AGENTS.md"), "# Ours\n");
    let mut names: Vec<_> =
        std::fs::read_dir(&f.ws).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    assert_eq!(names, ["AGENTS.md", "CLAUDE.md", "pets.http"], "no file is left half written beside them");
}

#[test]
fn the_terminal_hint_dismissed_in_a_workspace_stays_dismissed_across_a_restart_and_writes_nothing_there() {
    let f = Fixture::new();
    let root = f.ws.to_string_lossy().to_string();
    let mut settings = f.h.ok("get_settings", json!({}));
    assert_eq!(settings["agentHintDismissed"], json!([]));
    settings["agentHintDismissed"] = json!([root.clone()]);
    f.h.ok("save_settings", json!({ "settings": settings }));

    // A restart: the defaults, then whatever settings.json holds.
    *f.h.app.state::<crate::AppState>().settings.lock().unwrap() = crate::AppSettings::default();
    crate::load_settings(f.h.app.handle());
    assert_eq!(f.h.ok("get_settings", json!({}))["agentHintDismissed"], json!([root]));
    let mut names: Vec<_> = std::fs::read_dir(&f.ws).unwrap().map(|e| e.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, ["pets.http"], "the workspace folder holds only its own files");
}

/// The Agent instructions text as the block holds it (Ask agent starts a prompt with it, ADR-0018).
const INSTRUCTIONS: &str = "This folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.";

#[test]
fn the_plan_carries_the_instructions_text_whether_or_not_it_has_files_to_write() {
    let f = Fixture::new();
    let plan = f.plan();
    assert_eq!(plan["instructions"], INSTRUCTIONS);

    f.add(&plan).unwrap();
    let after = f.plan();
    assert_eq!(files(&after, &f.ws), []);
    assert_eq!(after["instructions"], INSTRUCTIONS);
}
