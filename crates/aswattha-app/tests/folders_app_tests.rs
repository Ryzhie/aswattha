//! App-state commands for folders and note rename (file move + link rewrite).

use std::path::PathBuf;

use aswattha_app::{AppState, NewNoteInput};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

#[test]
fn folder_commands_create_rename_and_rename_note() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Demo")).unwrap();

    // Nested empty folder shows up in the list immediately.
    let tree = state.create_folder("01 SPECS/Sub").unwrap();
    assert_eq!(tree.folders, vec!["01 SPECS".to_string(), "01 SPECS/Sub".to_string()]);
    assert_eq!(state.list_folders().unwrap(), tree.folders);
    assert!(root.join("notes/01 SPECS/Sub").is_dir());

    let alpha = state
        .create_note(NewNoteInput {
            title: "Alpha".into(),
            body: "Alpha body.".into(),
            folder: Some("01 SPECS".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(alpha.path, "notes/01 SPECS/alpha.md");
    let path_link = state
        .create_note(NewNoteInput {
            title: "Path Link".into(),
            body: "See [[01 SPECS/alpha]].".into(),
            ..Default::default()
        })
        .unwrap();
    let title_link = state
        .create_note(NewNoteInput {
            title: "Title Link".into(),
            body: "See [[Alpha]].".into(),
            ..Default::default()
        })
        .unwrap();

    // Rename folder: notes move, path links rewrite, tree refreshes.
    let tree = state.rename_folder("01 SPECS", "10 SPECS").unwrap();
    let moved = tree.notes.iter().find(|n| n.id == alpha.id).unwrap();
    assert_eq!(moved.path, "notes/10 SPECS/alpha.md");
    assert!(tree.folders.contains(&"10 SPECS".to_string()));
    assert!(tree.folders.contains(&"10 SPECS/Sub".to_string()));
    assert!(!tree.folders.iter().any(|f| f.starts_with("01 SPECS")));
    assert!(root.join("notes/10 SPECS/alpha.md").is_file());
    assert!(!root.join("notes/01 SPECS").exists());
    let read = state.read_note(&path_link.id).unwrap();
    assert_eq!(read.markdown, "See [[10 SPECS/alpha]].\n");
    assert!(read.links.iter().any(|l| l.to_id.as_deref() == Some(alpha.id.as_str())));

    // Rename note: title + filename move together, title links rewrite, id kept.
    let renamed = state.rename_note(&alpha.id, "Alpha Prime").unwrap();
    assert_eq!(renamed.id, alpha.id);
    assert_eq!(renamed.title, "Alpha Prime");
    assert_eq!(renamed.path, "notes/10 SPECS/alpha-prime.md");
    assert!(root.join("notes/10 SPECS/alpha-prime.md").is_file());
    assert!(!root.join("notes/10 SPECS/alpha.md").exists());
    let read = state.read_note(&title_link.id).unwrap();
    assert_eq!(read.markdown, "See [[Alpha Prime]].\n");
    assert!(read.links.iter().any(|l| l.to_id.as_deref() == Some(alpha.id.as_str())));
    assert!(state
        .search("Alpha body", 5)
        .unwrap()
        .iter()
        .any(|h| h.note_id == alpha.id && h.path == "notes/10 SPECS/alpha-prime.md"));

    // Errors bubble up through the app layer.
    assert!(state.create_folder("../escape").is_err());
    assert!(state.create_folder(".aswattha/evil").is_err());
    assert!(state.rename_folder("10 SPECS", "bad/name").is_err());
    state.create_folder("02 TOPICS").unwrap();
    assert!(state.rename_folder("10 SPECS", "02 TOPICS").is_err());
    assert!(root.join("notes/10 SPECS/alpha-prime.md").is_file());
}
