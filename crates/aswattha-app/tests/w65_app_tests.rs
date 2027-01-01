//! W65 app-layer tests: the writing-analysis commands the desktop shell calls.

use aswattha_app::{AppState, NewNoteInput};
use tempfile::TempDir;

fn open_state(root: &std::path::Path) -> AppState {
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("W65 app test")).unwrap();
    state
}

#[test]
fn voice_note_and_voice_vault_answer_through_the_app_state() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = open_state(&root);

    let note = state
        .create_note(NewNoteInput {
            title: "Copper".into(),
            body: "Copper corrodes like a slow river; verdigris hoards its own green. Why does oxide flake? Watch the hinge.".into(),
            note_type: None,
            tags: vec![],
            folder: None,
            extra: Default::default(),
        })
        .unwrap();

    let report = state.voice_note(&note.id).unwrap();
    assert!(report.words > 10);
    assert_eq!(report.profile.buckets.len(), 5);
    assert!(!report.works.is_empty());

    let vault = state.voice_vault().unwrap();
    assert_eq!(vault.streams, 1);
    assert!(vault.words >= report.words);
    assert_eq!(vault.list.len(), 1);

    let _keep: TempDir = dir;
}
