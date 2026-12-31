//! W32 app-layer tag tests: set_note_tags, rename_tag, delete_tag, tag counts
//! and inline tags on the note read view.

use aswattha_app::{AppState, NewNoteInput};
use tempfile::TempDir;

fn state_with_vault() -> (TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Tags")).unwrap();
    (dir, state)
}

#[test]
fn set_note_tags_persists_and_returns_updated_summary() {
    let (_dir, state) = state_with_vault();
    let note = state
        .create_note(NewNoteInput {
            title: "Calculus".into(),
            body: "About #limits.".into(),
            tags: vec!["maths".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(note.tags, vec!["maths"]);

    let updated = state
        .set_note_tags(&note.id, vec!["Analysis".into(), "maths".into(), "analysis".into()])
        .unwrap();
    assert_eq!(updated.id, note.id);
    assert_eq!(updated.tags, vec!["analysis", "maths"]);

    let read = state.read_note(&note.id).unwrap();
    assert_eq!(read.note.note.tags, vec!["analysis", "maths"]);
    assert_eq!(read.note.inline_tags, vec!["limits"]);

    let counts = state.tag_counts().unwrap();
    let maths = counts.iter().find(|c| c.tag == "maths").unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 0));
    let limits = counts.iter().find(|c| c.tag == "limits").unwrap();
    assert_eq!((limits.count, limits.frontmatter_count, limits.inline_count), (1, 0, 1));
    assert_eq!(state.notes_with_tag("limits").unwrap(), vec![note.id.clone()]);

    // The graph node picks up the merged tag set.
    let graph = state.graph().unwrap();
    let node = graph.nodes.iter().find(|n| n.id == note.id).unwrap();
    assert_eq!(node.tags, vec!["analysis", "maths", "limits"]);
}

#[test]
fn rename_and_delete_tag_across_notes() {
    let (_dir, state) = state_with_vault();
    let a = state
        .create_note(NewNoteInput {
            title: "A".into(),
            body: "Inline #maths here.".into(),
            tags: vec!["maths".into()],
            ..Default::default()
        })
        .unwrap();
    let b = state
        .create_note(NewNoteInput {
            title: "B".into(),
            body: "Only inline #maths.".into(),
            tags: vec![],
            ..Default::default()
        })
        .unwrap();

    let renamed = state.rename_tag("maths", "mathematics").unwrap();
    assert_eq!(renamed.notes_changed, 2);
    assert_eq!(state.read_note(&a.id).unwrap().note.note.tags, vec!["mathematics"]);
    assert_eq!(state.read_note(&a.id).unwrap().markdown, "Inline #mathematics here.\n");
    assert_eq!(state.read_note(&b.id).unwrap().markdown, "Only inline #mathematics.\n");
    assert_eq!(state.read_note(&b.id).unwrap().note.inline_tags, vec!["mathematics"]);
    let counts = state.tag_counts().unwrap();
    assert!(counts.iter().all(|c| c.tag != "maths"));
    let m = counts.iter().find(|c| c.tag == "mathematics").unwrap();
    assert_eq!((m.count, m.frontmatter_count, m.inline_count), (2, 1, 2));

    let deleted = state.delete_tag("mathematics").unwrap();
    assert_eq!(deleted.notes_changed, 2);
    assert_eq!(state.read_note(&a.id).unwrap().markdown, "Inline here.\n");
    assert_eq!(state.read_note(&b.id).unwrap().markdown, "Only inline.\n");
    assert!(state.tag_counts().unwrap().is_empty());
}

#[test]
fn invalid_tag_names_are_rejected() {
    let (_dir, state) = state_with_vault();
    let note = state
        .create_note(NewNoteInput {
            title: "N".into(),
            body: "Body".into(),
            ..Default::default()
        })
        .unwrap();
    assert!(state.rename_tag("###", "x").is_err());
    assert!(state.rename_tag("x", "###").is_err());
    assert!(state.delete_tag("###").is_err());
    // set_note_tags ignores empty entries rather than failing.
    let updated = state
        .set_note_tags(&note.id, vec!["  ".into(), "#Maths".into()])
        .unwrap();
    assert_eq!(updated.tags, vec!["maths"]);
}
