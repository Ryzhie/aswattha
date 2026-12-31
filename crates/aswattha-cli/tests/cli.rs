//! End-to-end tests for the `aswattha` binary.

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};

use serde_json::Value;
use tempfile::TempDir;

struct Runner {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl Runner {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        fs::create_dir_all(&root).unwrap();
        Runner {
            _dir: dir,
            root,
            state,
        }
    }

    fn raw(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_aswattha"))
            .args(args)
            .current_dir(&self.root)
            .env("ASWATTHA_STATE_DIR", &self.state)
            .env_remove("ASWATTHA_VAULT")
            .output()
            .unwrap()
    }

    fn run(&self, args: &[&str]) -> String {
        let out = self.raw(args);
        assert!(
            out.status.success(),
            "command {:?} failed:\nstdout: {}\nstderr: {}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    fn run_json(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        serde_json::from_str(&out)
            .unwrap_or_else(|e| panic!("invalid JSON from {args:?}: {e}\n{out}"))
    }

    fn init(&self) {
        let out = self.run(&["init", "--name", "cli-test"]);
        assert!(out.contains("Initialised vault 'cli-test'"));
    }
}

#[test]
fn full_cli_journey() {
    let r = Runner::new();
    r.init();

    // init wrote the vault; a second init fails cleanly.
    let second = r.raw(&["init"]);
    assert!(!second.status.success());
    assert!(String::from_utf8_lossy(&second.stderr).contains("already initialized"));

    let calc = r.run_json(&[
        "note",
        "new",
        "Calculus Notes",
        "--body",
        "The derivative of x squared is 2x.\n\nSee [[Physics]].",
        "--tags",
        "maths,calculus",
        "--type",
        "concept",
        "--json",
    ]);
    let calc_id = calc["id"].as_str().unwrap().to_string();
    assert_eq!(calc["path"], "notes/calculus-notes.md");
    assert_eq!(calc["block_count"], 2);
    assert_eq!(calc["tags"], serde_json::json!(["maths", "calculus"]));

    let phys = r.run_json(&[
        "note",
        "new",
        "Physics",
        "--body",
        "Force equals mass times acceleration.",
        "--json",
    ]);
    let phys_id = phys["id"].as_str().unwrap().to_string();

    let list = r.run_json(&["note", "list", "--json"]);
    assert_eq!(list.as_array().unwrap().len(), 2);
    let human_list = r.run(&["note", "list"]);
    assert!(human_list.contains("Calculus Notes"));

    let shown = r.run_json(&["note", "show", "calculus notes", "--json"]);
    let blocks = shown["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 2);
    let block_id = blocks[0]["id"].as_str().unwrap().to_string();
    let human_show = r.run(&["note", "show", "calculus-notes"]);
    assert!(human_show.contains("Calculus Notes"));
    assert!(human_show.contains(&block_id));
    let raw_show = r.run(&["note", "show", "calculus-notes", "--raw"]);
    assert!(raw_show.starts_with("---\n"));
    assert!(raw_show.contains("The derivative of x squared is 2x."));

    // Edit a block.
    let edited = r.run_json(&[
        "note",
        "edit",
        "calculus-notes",
        &block_id,
        "--text",
        "The derivative of x^2 is 2x.",
        "--json",
    ]);
    assert_eq!(edited["text"], "The derivative of x^2 is 2x.");
    assert!(fs::read_to_string(r.root.join("notes/calculus-notes.md"))
        .unwrap()
        .contains("x^2"));

    // Commit draft one.
    let c1 = r.run_json(&[
        "commit",
        "calculus-notes",
        "--block",
        &block_id,
        "--label",
        "draft one",
        "--json",
    ]);
    let m1 = c1["moments"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(c1["moments"][0]["text"], "The derivative of x^2 is 2x.");
    assert_eq!(c1["moments"][0]["kind"], "manual");

    // Edit again and commit draft two.
    r.run(&[
        "note",
        "edit",
        "calculus-notes",
        &block_id,
        "--text",
        "The derivative of x² is 2x (power rule).",
    ]);
    let c2 = r.run_json(&[
        "commit",
        "calculus-notes",
        "--block",
        &block_id,
        "--label",
        "draft two",
        "--json",
    ]);
    let m2 = c2["moments"][0]["id"].as_str().unwrap().to_string();

    let history = r.run_json(&["history", "calculus-notes", "--block", &block_id, "--json"]);
    let moments = history["blocks"][0]["takes"][0]["moments"]
        .as_array()
        .unwrap();
    assert_eq!(moments.len(), 3, "initial + draft one + draft two");
    assert!(moments.iter().any(|m| m["label"] == "draft one"));
    let human_history = r.run(&["history", "calculus-notes"]);
    assert!(human_history.contains("draft one"));

    // Diff between the two drafts.
    let unified = r.run(&[
        "diff",
        "calculus-notes",
        &block_id,
        "--from",
        &m1,
        "--to",
        &m2,
        "--format",
        "unified",
    ]);
    assert!(
        unified.contains("[-") && unified.contains("{+"),
        "unified: {unified}"
    );
    let diff_json = r.run_json(&[
        "diff",
        "calculus-notes",
        &block_id,
        "--from",
        &m1,
        "--to",
        &m2,
        "--format",
        "json",
    ]);
    assert!(diff_json["change_count"].as_u64().unwrap() >= 1);
    let old = r.run(&[
        "diff",
        "calculus-notes",
        &block_id,
        "--from",
        &m1,
        "--to",
        &m2,
        "--format",
        "old",
    ]);
    assert_eq!(old.trim_end(), "The derivative of x^2 is 2x.");

    // Restore draft one; the later draft still exists.
    let restored = r.run_json(&["restore", "calculus-notes", &block_id, &m1, "--json"]);
    assert_eq!(restored["text"], "The derivative of x^2 is 2x.");
    let history = r.run_json(&["history", "calculus-notes", "--block", &block_id, "--json"]);
    let moments = history["blocks"][0]["takes"][0]["moments"]
        .as_array()
        .unwrap();
    assert!(moments.iter().any(|m| m["id"] == m2.as_str()));
    assert!(moments.iter().any(|m| m["label"] == "before restore"));
    assert!(fs::read_to_string(r.root.join("notes/calculus-notes.md"))
        .unwrap()
        .contains("The derivative of x^2 is 2x."));

    // Whole-note versions.
    let version = r.run_json(&[
        "version",
        "save",
        "calculus-notes",
        "--label",
        "v1",
        "--json",
    ]);
    let version_id = version["id"].as_str().unwrap().to_string();
    assert_eq!(version["entries"].as_array().unwrap().len(), 2);
    let versions = r.run_json(&["version", "list", "calculus-notes", "--json"]);
    assert!(versions.as_array().unwrap().len() >= 2);
    let shown_version = r.run(&["version", "show", "calculus-notes", &version_id]);
    assert!(shown_version.contains("The derivative of x^2 is 2x."));
    assert!(shown_version.contains("See [[Physics]]."));

    // Search.
    let hits = r.run_json(&["search", "derivative", "--json"]);
    assert_eq!(hits.as_array().unwrap().len(), 1);
    assert_eq!(hits[0]["note_id"], calc_id.as_str());
    let hits = r.run_json(&["search", "force", "--json"]);
    assert_eq!(hits[0]["note_id"], phys_id.as_str());
    let human_search = r.run(&["search", "derivative"]);
    assert!(human_search.contains("Calculus Notes"));
    assert_eq!(r.run(&["search", "nothingmatches"]).trim(), "No matches.");

    // Graph, backlinks, links.
    let graph = r.run_json(&["graph"]);
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(graph["edges"].as_array().unwrap().len(), 1);
    assert_eq!(graph["edges"][0]["from"], calc_id.as_str());
    assert_eq!(graph["edges"][0]["to"], phys_id.as_str());
    let backlinks = r.run_json(&["backlinks", "physics", "--json"]);
    assert_eq!(backlinks.as_array().unwrap().len(), 1);
    assert_eq!(backlinks[0]["from_id"], calc_id.as_str());
    let links = r.run_json(&["links", "calculus-notes", "--json"]);
    assert_eq!(links[0]["target"], "Physics");
    assert_eq!(links[0]["to_id"], phys_id.as_str());

    // Rescan with no external changes is empty.
    assert_eq!(r.run_json(&["rescan", "--json"]), serde_json::json!([]));
    assert!(r.run(&["rescan"]).contains("in sync"));

    // External edit is picked up by rescan.
    let phys_path = r.root.join("notes/physics.md");
    let content = fs::read_to_string(&phys_path).unwrap();
    let updated = content.replace(
        "Force equals mass times acceleration.",
        "Energy equals mass times c squared.",
    );
    fs::write(&phys_path, updated).unwrap();
    let events = r.run_json(&["rescan", "--json"]);
    assert_eq!(events[0]["kind"], "updated");
    assert_eq!(events[0]["note_id"], phys_id.as_str());
    assert_eq!(
        r.run_json(&["search", "energy", "--json"])[0]["note_id"],
        phys_id.as_str()
    );

    // External deletion is restored, not deleted.
    fs::remove_file(&phys_path).unwrap();
    let events = r.run_json(&["rescan", "--json"]);
    assert_eq!(events[0]["kind"], "restored_from_deletion");
    assert!(phys_path.exists());

    // Delete note (tombstone).
    let deleted = r.run_json(&["note", "delete", "physics", "--json"]);
    assert_eq!(deleted["deleted"], phys_id.as_str());
    assert!(!phys_path.exists());
    assert_eq!(
        r.run_json(&["note", "list", "--json"])
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let graph = r.run_json(&["graph"]);
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(graph["unresolved"].as_array().unwrap().len(), 1);
    assert_eq!(graph["unresolved"][0]["target"], "Physics");

    // Status and policy.
    let status = r.run_json(&["status", "--json"]);
    assert_eq!(status["notes"], 1);
    assert_eq!(status["history_pruning"], "standard");
    let policy = r.run_json(&["policy", "never", "--json"]);
    assert_eq!(policy["history_pruning"], "never");
    let pruned = r.run_json(&["prune", "--json"]);
    assert_eq!(pruned["pruned"].as_array().unwrap().len(), 0);
    let status = r.run_json(&["status", "--json"]);
    assert_eq!(status["history_pruning"], "never");

    // Rebuild index.
    let rebuilt = r.run_json(&["index", "rebuild", "--json"]);
    assert_eq!(rebuilt["indexed"], 1);
    assert_eq!(
        r.run_json(&["search", "derivative", "--json"])
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn structural_cli_commands() {
    let r = Runner::new();
    r.init();
    let note = r.run_json(&[
        "note",
        "new",
        "Structure",
        "--body",
        "First paragraph.\n\nSecond paragraph.",
        "--json",
    ]);
    let id = note["id"].as_str().unwrap().to_string();
    let shown = r.run_json(&["note", "show", &id, "--json"]);
    let first = shown["blocks"][0]["id"].as_str().unwrap().to_string();

    let inserted = r.run_json(&["insert", &id, "Head block.", "--index", "0", "--json"]);
    assert_eq!(inserted["position"], 0);
    let inserted_id = inserted["id"].as_str().unwrap().to_string();
    r.run(&["move-block", &id, &inserted_id, "2"]);
    let shown = r.run_json(&["note", "show", &id, "--json"]);
    assert_eq!(shown["blocks"][2]["id"], inserted_id.as_str());

    let split = r.run_json(&["split-block", &id, &first, "--at", "5", "--json"]);
    assert_eq!(split["first"]["text"], "First");
    assert_eq!(split["second"]["text"], "paragraph.");
    let second_half = split["second"]["id"].as_str().unwrap().to_string();
    let merged = r.run_json(&["merge-blocks", &id, &first, &second_half, "--json"]);
    assert_eq!(merged["text"], "First\nparagraph.");

    r.run(&["delete-block", &id, &inserted_id]);
    let shown = r.run_json(&["note", "show", &id, "--json"]);
    assert_eq!(shown["blocks"].as_array().unwrap().len(), 2);
    let history = r.run_json(&["history", &id, "--json"]);
    assert!(history["note_moments"].as_array().unwrap().len() >= 5);
}

#[test]
fn capture_commit_all_and_sweep_commands() {
    let r = Runner::new();
    r.init();
    let note = r.run_json(&["note", "new", "Cadence", "--body", "One.\n\nTwo.", "--json"]);
    let id = note["id"].as_str().unwrap().to_string();
    let shown = r.run_json(&["note", "show", &id, "--json"]);
    let b1 = shown["blocks"][0]["id"].as_str().unwrap().to_string();

    r.run(&["note", "edit", &id, &b1, "--text", "One edited."]);
    let captured = r.run_json(&["capture", &id, "--json"]);
    assert_eq!(captured.as_array().unwrap().len(), 1);
    assert_eq!(captured[0]["kind"], "auto");
    assert_eq!(
        r.run_json(&["capture", &id, "--json"])
            .as_array()
            .unwrap()
            .len(),
        0
    );

    let all = r.run_json(&["commit", &id, "--label", "all blocks", "--json"]);
    assert_eq!(all["moments"].as_array().unwrap().len(), 2);
    assert!(all["note_moment"]["entries"].as_array().unwrap().len() == 2);

    // Sweep with a future now captures nothing new (no dirty takes).
    let sweep = r.run_json(&["sweep", "--idle-ms", "900000", "--json"]);
    assert_eq!(sweep.as_array().unwrap().len(), 0);
}

#[test]
fn errors_and_vault_discovery() {
    let r = Runner::new();
    // No vault yet: discovery fails with a helpful message.
    let out = r.raw(&["note", "list"]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("no Aswattha vault found"));

    r.init();

    // --vault works from an unrelated directory.
    let elsewhere = tempfile::tempdir().unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_aswattha"))
        .args([
            "--vault",
            r.root.to_str().unwrap(),
            "note",
            "new",
            "From Elsewhere",
            "--body",
            "Initial block.",
        ])
        .current_dir(elsewhere.path())
        .env("ASWATTHA_STATE_DIR", &r.state)
        .env_remove("ASWATTHA_VAULT")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    // Missing note.
    let out = r.raw(&["note", "show", "no-such-note"]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("note not found"));

    // Edit without a text source.
    let shown = r.run_json(&["note", "show", "from-elsewhere", "--json"]);
    let block = shown["blocks"][0]["id"].as_str().unwrap().to_string();
    let out = r.raw(&["note", "edit", "from-elsewhere", &block]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("provide exactly one of"));

    // Invalid block text (multi-paragraph).
    let out = r.raw(&["note", "edit", "from-elsewhere", &block, "--text", "A\n\nB"]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("invalid block text"));

    // Body via stdin.
    let mut child = Command::new(env!("CARGO_BIN_EXE_aswattha"))
        .args(["note", "body", "from-elsewhere", "--stdin", "--json"])
        .current_dir(&r.root)
        .env("ASWATTHA_STATE_DIR", &r.state)
        .env_remove("ASWATTHA_VAULT")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    use std::io::Write;
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"New first.\n\nNew second.\n")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let outcome: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(outcome["blocks_added"], 1);
    assert_eq!(outcome["blocks_updated"], 1);
    assert_eq!(outcome["blocks_removed"], 0);

    // Import an external file.
    let src = r._dir.path().join("outside.md");
    fs::write(
        &src,
        "---\ntitle: Imported From Outside\ntags: [imported]\n---\n\nBody of the imported note.\n",
    )
    .unwrap();
    let imported = r.run_json(&["import", src.to_str().unwrap(), "--json"]);
    assert_eq!(imported[0]["status"], "created");
    assert_eq!(imported[0]["title"], "Imported From Outside");
    assert_eq!(
        r.run_json(&["search", "imported", "--json"])[0]["title"],
        "Imported From Outside"
    );
}

#[test]
fn note_rename_move_version_and_backstop_commands() {
    let r = Runner::new();
    r.init();
    let alpha = r.run_json(&["note", "new", "Alpha", "--body", "Alpha body.", "--json"]);
    let alpha_id = alpha["id"].as_str().unwrap().to_string();
    let alpha_path = alpha["path"].as_str().unwrap().to_string();
    let beta = r.run_json(&[
        "note",
        "new",
        "Beta",
        "--body",
        "Links to [[Alpha]].",
        "--json",
    ]);
    let beta_id = beta["id"].as_str().unwrap().to_string();

    let graph = r.run_json(&["graph", "--json"]);
    assert_eq!(graph["edges"].as_array().unwrap().len(), 1);
    assert_eq!(graph["edges"][0]["to"], alpha_id.as_str());

    // Rename keeps the id, moves the file to the new slug, and keeps the old
    // title as an alias.
    let renamed = r.run_json(&["note", "rename", &alpha_id, "Alpha Renamed", "--json"]);
    assert_eq!(renamed["id"], alpha_id.as_str());
    assert_eq!(renamed["title"], "Alpha Renamed");
    assert_eq!(renamed["path"], "notes/alpha-renamed.md");
    assert_eq!(renamed["aliases"], serde_json::json!(["Alpha"]));
    assert!(!r.root.join(&alpha_path).exists());
    assert!(r.root.join("notes/alpha-renamed.md").exists());
    let graph = r.run_json(&["graph", "--json"]);
    assert_eq!(graph["edges"][0]["to"], alpha_id.as_str());
    assert_eq!(graph["unresolved"].as_array().unwrap().len(), 0);

    // Move keeps the id and links, removes the old file, writes the new one.
    let moved = r.run_json(&[
        "note",
        "move",
        &alpha_id,
        "notes/archive/alpha.md",
        "--json",
    ]);
    assert_eq!(moved["id"], alpha_id.as_str());
    assert_eq!(moved["path"], "notes/archive/alpha.md");
    assert!(!r.root.join(&alpha_path).exists());
    assert!(r.root.join("notes/archive/alpha.md").exists());
    let graph = r.run_json(&["graph", "--json"]);
    assert_eq!(graph["edges"][0]["to"], alpha_id.as_str());

    // Whole-note versions: save, list, show, diff, restore.
    let beta_block = r.run_json(&["note", "show", &beta_id, "--json"])["blocks"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let v1 = r.run_json(&["version", "save", &beta_id, "--label", "v1", "--json"]);
    let v1_id = v1["id"].as_str().unwrap().to_string();
    r.run(&[
        "note",
        "edit",
        &beta_id,
        &beta_block,
        "--text",
        "See [[Alpha Renamed]] for details.",
    ]);
    let v2 = r.run_json(&["version", "save", &beta_id, "--label", "v2", "--json"]);
    let v2_id = v2["id"].as_str().unwrap().to_string();

    let versions = r.run_json(&["version", "list", &beta_id, "--json"]);
    let ids: Vec<&str> = versions
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&v1_id.as_str()));
    assert!(ids.contains(&v2_id.as_str()));
    let human_versions = r.run(&["version", "list", &beta_id]);
    assert!(human_versions.contains("v1") && human_versions.contains("v2"));

    let unified = r.run(&[
        "version", "diff", &beta_id, "--from", &v1_id, "--to", &v2_id, "--format", "unified",
    ]);
    assert!(
        unified.contains("[-") && unified.contains("{+"),
        "unified: {unified}"
    );
    let no_change = r.run_json(&[
        "version", "diff", &beta_id, "--from", &v2_id, "--to", "now", "--format", "json",
    ]);
    assert_eq!(no_change["change_count"], 0);

    let shown = r.run(&["version", "show", &beta_id, &v1_id]);
    assert!(shown.contains("Links to [[Alpha Renamed]]."));
    assert!(!shown.contains("updated"));

    let restored = r.run_json(&["version", "restore", &beta_id, &v1_id, "--json"]);
    assert_eq!(restored["blocks"][0]["text"], "Links to [[Alpha Renamed]].");
    let shown_now = r.run_json(&["note", "show", &beta_id, "--json"]);
    assert_eq!(shown_now["blocks"][0]["text"], "Links to [[Alpha Renamed]].");
    assert!(fs::read_to_string(r.root.join("notes/beta.md"))
        .unwrap()
        .contains("Links to [[Alpha Renamed]]."));
    let versions = r.run_json(&["version", "list", &beta_id, "--json"]);
    let labels: Vec<&str> = versions
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v["label"].as_str())
        .collect();
    assert!(labels.iter().any(|l| l.starts_with("restored from v1")));
    assert!(labels.contains(&"before restore"));
    assert!(labels.contains(&"v2"));

    // Daily backstop: nothing now, captures both notes two days later.
    assert_eq!(
        r.run_json(&["backstop", "--json"])
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let future = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 2 * 24 * 60 * 60 * 1000;
    let captured = r.run_json(&["backstop", "--now-ms", &future.to_string(), "--json"]);
    assert_eq!(captured.as_array().unwrap().len(), 2);
    assert_eq!(
        r.run_json(&["backstop", "--now-ms", &future.to_string(), "--json"])
            .as_array()
            .unwrap()
            .len(),
        0
    );
}
