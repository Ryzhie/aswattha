//! Folder creation/rename, note rename (file move + link rewrite), and the
//! real-directory folder tree.

use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::frontmatter::parse_note_file;
use aswattha_core::model::*;
use aswattha_core::projector::render_note;
use aswattha_core::{AswatthaError, Vault, VaultOptions};

struct TestVault {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl TestVault {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        let vault = Vault::init_with_options(
            &root,
            Some("test"),
            VaultOptions {
                state_dir: Some(state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap();
        drop(vault);
        TestVault {
            _dir: dir,
            root,
            state,
        }
    }

    fn open(&self) -> Vault {
        Vault::open_with_options(
            &self.root,
            VaultOptions {
                state_dir: Some(self.state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap()
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

fn add_note(vault: &mut Vault, title: &str, body: &str, path: Option<&str>) -> NoteSummary {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            path: path.map(str::to_string),
            ..Default::default()
        })
        .unwrap()
}

fn assert_projection_matches(vault: &Vault, note_id: &str) {
    let doc = vault.load_doc(note_id).unwrap();
    let meta = doc.meta().unwrap();
    let rendered = render_note(&doc).unwrap();
    let on_disk = fs::read_to_string(vault.root().join(&meta.path)).unwrap();
    assert_eq!(rendered, on_disk, "projection must match {}", meta.path);
}

#[test]
fn create_folder_nested_and_empty_folders_appear_in_tree() {
    let tv = TestVault::new();
    let mut v = tv.open();
    assert!(v.list_folders().unwrap().is_empty());

    // A nested empty folder is created on disk and shows up immediately.
    let tree = v.create_folder("01 SPECS/Nested/Deep").unwrap();
    assert_eq!(
        tree.folders,
        vec![
            "01 SPECS".to_string(),
            "01 SPECS/Nested".to_string(),
            "01 SPECS/Nested/Deep".to_string(),
        ]
    );
    assert!(tree.notes.is_empty());
    assert!(tv.path("notes/01 SPECS/Nested/Deep").is_dir());
    assert_eq!(v.list_folders().unwrap(), tree.folders);

    // Creating a folder that already exists is a no-op; a `notes/` prefix is accepted.
    let again = v.create_folder("notes/01 SPECS").unwrap();
    assert_eq!(again.folders, tree.folders);
    let root_level = v.create_folder("02 TOPICS").unwrap();
    assert!(root_level.folders.contains(&"02 TOPICS".to_string()));
    assert!(tv.path("notes/02 TOPICS").is_dir());

    // Notes in a folder still merge with the real folder list.
    add_note(&mut v, "Alpha Spec", "Alpha body.", Some("notes/01 SPECS/alpha.md"));
    let tree = v.vault_tree().unwrap();
    assert_eq!(tree.notes.len(), 1);
    assert_eq!(tree.notes[0].path, "notes/01 SPECS/alpha.md");
    assert!(tree.folders.contains(&"01 SPECS".to_string()));

    // Hidden / metadata / attachment directories never appear in the tree.
    for hidden in [".hidden", "attachments", "assets", "sources", ".aswattha", ".git"] {
        fs::create_dir_all(tv.path(&format!("notes/{hidden}"))).unwrap();
    }
    fs::create_dir_all(tv.path("notes/01 SPECS/attachments")).unwrap();
    let folders = v.list_folders().unwrap();
    assert!(!folders.iter().any(|f| f.contains("hidden")
        || f.contains("attachments")
        || f.contains("assets")
        || f.contains("sources")
        || f.contains(".git")));

    // A file occupying the folder path is rejected.
    fs::write(tv.path("notes/blocked"), "not a dir").unwrap();
    let err = v.create_folder("blocked").unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)), "{err:?}");
}

#[test]
fn folder_paths_and_names_reject_traversal_and_empty_segments() {
    let tv = TestVault::new();
    let mut v = tv.open();
    v.create_folder("01 SPECS").unwrap();

    for bad in [
        "",
        "   ",
        "/absolute",
        "../escape",
        "a/../../escape",
        "..",
        ".",
        "a//b",
        "a/./b",
        "notes/",
        "notes",
        ".aswattha/x",
        ".hidden",
        ".git/hooks",
        "01 SPECS/..",
        "attachments",
        "assets",
        "sources",
        "nested/attachments",
    ] {
        let err = v.create_folder(bad).unwrap_err();
        assert!(
            matches!(err, AswatthaError::InvalidArgument(_)),
            "create_folder({bad:?}) should be rejected, got {err:?}"
        );
    }
    assert!(!tv.root.join("escape").exists());
    assert!(!tv.root.join("..").join("escape").exists());

    for bad_name in [
        "",
        "   ",
        ".",
        "..",
        "a/b",
        "a\\b",
        ".hidden",
        "assets",
        "attachments",
        "sources",
    ] {
        let err = v.rename_folder("01 SPECS", bad_name).unwrap_err();
        assert!(
            matches!(err, AswatthaError::InvalidArgument(_)),
            "rename_folder(name={bad_name:?}) should be rejected, got {err:?}"
        );
    }
    assert!(tv.path("notes/01 SPECS").is_dir(), "failed renames leave the folder intact");

    // Renaming a folder that does not exist is an error, not a silent no-op.
    let err = v.rename_folder("missing folder", "Renamed").unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)));
}

#[test]
fn rename_folder_moves_notes_and_rewrites_paths_index_and_links() {
    let tv = TestVault::new();
    let mut v = tv.open();
    v.create_folder("01 SPECS/Sub").unwrap();
    v.create_folder("02 NOTES").unwrap();
    let alpha = add_note(
        &mut v,
        "Alpha Spec",
        "Spec body words that should stay searchable.",
        Some("notes/01 SPECS/alpha.md"),
    );
    let beta = add_note(
        &mut v,
        "Beta Spec",
        "Nested body text.",
        Some("notes/01 SPECS/Sub/beta.md"),
    );
    let gamma = add_note(
        &mut v,
        "Gamma",
        "See [[01 SPECS/alpha]] and [[notes/01 SPECS/Sub/beta.md|the beta]] and [[Alpha Spec]] and `[[01 SPECS/alpha]]`.",
        Some("notes/02 NOTES/gamma.md"),
    );

    // Sanity: links resolve before the rename (two links to alpha merge into
    // one edge with count 2; one to beta).
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges.len(), 2);
    assert!(graph.unresolved.is_empty());

    let tree = v.rename_folder("01 SPECS", "10 SPECS").unwrap();
    assert_eq!(tree.notes.len(), 3);
    assert!(tree.folders.contains(&"10 SPECS".to_string()));
    assert!(tree.folders.contains(&"10 SPECS/Sub".to_string()));
    assert!(tree.folders.contains(&"02 NOTES".to_string()));
    assert!(!tree.folders.iter().any(|f| f.starts_with("01 SPECS")));

    // Disk: directory moved; documents and projections follow.
    assert!(!tv.path("notes/01 SPECS").exists());
    assert!(tv.path("notes/10 SPECS/alpha.md").is_file());
    assert!(tv.path("notes/10 SPECS/alpha.md.json").is_file());
    assert!(tv.path("notes/10 SPECS/Sub/beta.md").is_file());
    assert!(!tv.path("notes/01 SPECS/alpha.md").exists());

    let by_id: std::collections::HashMap<String, NoteSummary> =
        tree.notes.iter().map(|n| (n.id.clone(), n.clone())).collect();
    assert_eq!(by_id[&alpha.id].path, "notes/10 SPECS/alpha.md");
    assert_eq!(by_id[&beta.id].path, "notes/10 SPECS/Sub/beta.md");
    assert_eq!(by_id[&gamma.id].path, "notes/02 NOTES/gamma.md");
    assert_eq!(by_id[&alpha.id].title, "Alpha Spec");

    // Index / search / resolve / graph all use the new paths.
    let hits = v.search("searchable", 5).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note_id, alpha.id);
    assert_eq!(hits[0].path, "notes/10 SPECS/alpha.md");
    assert_eq!(v.resolve_note("10 SPECS/alpha").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("notes/10 SPECS/Sub/beta.md").unwrap().id, beta.id);
    assert!(matches!(
        v.resolve_note("notes/01 SPECS/alpha.md"),
        Err(AswatthaError::NoteNotFound(_))
    ));
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges.len(), 2);
    assert!(graph.unresolved.is_empty());
    let node_alpha = graph.nodes.iter().find(|n| n.id == alpha.id).unwrap();
    assert_eq!(node_alpha.path, "notes/10 SPECS/alpha.md");
    let node_beta = graph.nodes.iter().find(|n| n.id == beta.id).unwrap();
    assert_eq!(node_beta.path, "notes/10 SPECS/Sub/beta.md");

    // Links that used the old folder path were rewritten; title links and code
    // spans were left alone.
    let gamma_doc = v.load_doc(&gamma.id).unwrap();
    let gamma_body = aswattha_core::projector::render_body(&gamma_doc);
    assert!(gamma_body.contains("[[10 SPECS/alpha]]"), "{gamma_body}");
    assert!(
        gamma_body.contains("[[notes/10 SPECS/Sub/beta.md|the beta]]"),
        "{gamma_body}"
    );
    assert!(gamma_body.contains("[[Alpha Spec]]"), "{gamma_body}");
    assert!(gamma_body.contains("`[[01 SPECS/alpha]]`"), "{gamma_body}");

    // Backlinks/links reflect the moved notes.
    let backlinks = v.backlinks(&alpha.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].from_id, gamma.id);
    assert_eq!(backlinks[0].from_path, "notes/02 NOTES/gamma.md");

    for id in [&alpha.id, &beta.id, &gamma.id] {
        assert_projection_matches(&v, id);
    }
    assert!(
        v.rescan().unwrap().is_empty(),
        "reconcile after folder rename must be a no-op"
    );

    // Duplicate target name is an error and leaves both folders intact.
    let err = v.rename_folder("10 SPECS", "02 NOTES").unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)), "{err:?}");
    assert!(tv.path("notes/10 SPECS/alpha.md").is_file());
    assert!(tv.path("notes/02 NOTES/gamma.md").is_file());

    // Renaming a nested folder rewrites only the notes below it.
    let tree = v.rename_folder("10 SPECS/Sub", "Inner").unwrap();
    let beta_now = tree.notes.iter().find(|n| n.id == beta.id).unwrap();
    assert_eq!(beta_now.path, "notes/10 SPECS/Inner/beta.md");
    let alpha_now = tree.notes.iter().find(|n| n.id == alpha.id).unwrap();
    assert_eq!(alpha_now.path, "notes/10 SPECS/alpha.md");
    assert!(tv.path("notes/10 SPECS/Inner/beta.md").is_file());
    assert!(!tv.path("notes/10 SPECS/Sub").exists());
    assert!(tree.folders.contains(&"10 SPECS/Inner".to_string()));
    assert!(v.rescan().unwrap().is_empty());
}

#[test]
fn rename_note_moves_file_to_new_slug_and_rewrites_title_links() {
    let tv = TestVault::new();
    let mut v = tv.open();
    v.create_folder("01 SPECS").unwrap();
    let alpha = add_note(
        &mut v,
        "Alpha",
        "Alpha body text.",
        Some("notes/01 SPECS/alpha.md"),
    );
    let beta = add_note(
        &mut v,
        "Beta",
        "Links to [[Alpha]], [[alpha|the alpha]], ![[Alpha#Intro]] and `[[Alpha]]` code.",
        Some("notes/02 NOTES/beta.md"),
    );
    assert_eq!(v.graph().unwrap().edges.len(), 2);

    let renamed = v.rename_note(&alpha.id, "Alpha Renamed").unwrap();
    assert_eq!(renamed.id, alpha.id);
    assert_eq!(renamed.title, "Alpha Renamed");
    assert_eq!(renamed.path, "notes/01 SPECS/alpha-renamed.md");
    assert_eq!(renamed.aliases, vec!["Alpha"]);

    // Old files removed, new files present, frontmatter updated.
    assert!(!tv.path("notes/01 SPECS/alpha.md").exists());
    assert!(!tv.path("notes/01 SPECS/alpha.md.json").exists());
    assert!(tv.path("notes/01 SPECS/alpha-renamed.md").is_file());
    assert!(tv.path("notes/01 SPECS/alpha-renamed.md.json").is_file());
    let content = fs::read_to_string(tv.path("notes/01 SPECS/alpha-renamed.md")).unwrap();
    let (parsed, _) = parse_note_file(&content).unwrap();
    let parsed = parsed.unwrap();
    assert_eq!(parsed.title.as_deref(), Some("Alpha Renamed"));
    assert_eq!(parsed.aliases, vec!["Alpha"]);
    assert_eq!(parsed.id.as_deref(), Some(alpha.id.as_str()));
    assert_projection_matches(&v, &alpha.id);

    // Index / search / resolve follow the moved file.
    let hits = v.search("Alpha body", 5).unwrap();
    assert_eq!(hits[0].note_id, alpha.id);
    assert_eq!(hits[0].path, "notes/01 SPECS/alpha-renamed.md");
    assert_eq!(v.resolve_note("Alpha Renamed").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("Alpha").unwrap().id, alpha.id);
    assert_eq!(v.resolve_note("01 SPECS/alpha-renamed").unwrap().id, alpha.id);

    // Links that used the old title were rewritten; the code span was not.
    let beta_doc = v.load_doc(&beta.id).unwrap();
    let beta_body = aswattha_core::projector::render_body(&beta_doc);
    assert!(
        beta_body.contains("[[Alpha Renamed]], [[Alpha Renamed|the alpha]], ![[Alpha Renamed#Intro]]"),
        "{beta_body}"
    );
    assert!(beta_body.contains("`[[Alpha]]`"), "{beta_body}");
    let graph = v.graph().unwrap();
    assert_eq!(graph.edges.len(), 2);
    assert!(graph.unresolved.is_empty());
    let backlinks = v.backlinks(&alpha.id).unwrap();
    assert_eq!(backlinks.len(), 2, "one link group + one embed group");
    assert!(backlinks.iter().all(|b| b.from_id == beta.id));
    assert_projection_matches(&v, &beta.id);
    assert!(v.rescan().unwrap().is_empty());

    // Same slug (only punctuation changed): title updates, path stays.
    let same = v.rename_note(&alpha.id, "Alpha Renamed!").unwrap();
    assert_eq!(same.title, "Alpha Renamed!");
    assert_eq!(same.path, "notes/01 SPECS/alpha-renamed.md");

    // Collision: another note renamed to the same title gets a `-2` filename.
    let delta = add_note(&mut v, "Delta", "Delta body.", Some("notes/01 SPECS/delta.md"));
    let renamed_delta = v.rename_note(&delta.id, "Alpha Renamed!").unwrap();
    assert_eq!(renamed_delta.path, "notes/01 SPECS/alpha-renamed-2.md");
    assert_eq!(renamed_delta.id, delta.id);
    assert!(tv.path("notes/01 SPECS/alpha-renamed-2.md").is_file());
    assert!(tv.path("notes/01 SPECS/alpha-renamed.md").is_file());
    assert_eq!(v.load_doc(&alpha.id).unwrap().meta().unwrap().title, "Alpha Renamed!");

    // Invalid titles are rejected.
    assert!(matches!(
        v.rename_note(&alpha.id, "   "),
        Err(AswatthaError::InvalidArgument(_))
    ));
    assert!(matches!(
        v.rename_note(&alpha.id, "Line\nBreak"),
        Err(AswatthaError::InvalidArgument(_))
    ));

    // move_note still works after the rename flow.
    let moved = v.move_note(&alpha.id, "notes/archive/alpha.md").unwrap();
    assert_eq!(moved.path, "notes/archive/alpha.md");
    assert!(tv.path("notes/archive/alpha.md").is_file());
    assert!(!tv.path("notes/01 SPECS/alpha-renamed.md").exists());
    assert_eq!(v.resolve_note("Alpha Renamed!").unwrap().id, alpha.id);
    assert!(v.rescan().unwrap().is_empty());
}
