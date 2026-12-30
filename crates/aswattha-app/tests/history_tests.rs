use std::path::{Path, PathBuf};

use aswattha_app::{AppState, NewNoteInput};
use aswattha_core::model::MomentKind;
use tempfile::TempDir;

fn temp_vault() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

fn open_state(root: &Path) -> AppState {
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Demo")).unwrap();
    state
}

#[test]
fn compare_versions_and_moments_are_word_level() {
    let (_dir, root) = temp_vault();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "A claim about the future.".into(),
            ..Default::default()
        })
        .unwrap();
    let saved = state.version_save(&note.id, Some("draft")).unwrap();
    state
        .write_note(&note.id, "A claim about the future, stated plainly.")
        .unwrap();

    let diff = state.compare_versions(&note.id, &saved.id, "now").unwrap();
    assert!(diff.change_count >= 1, "{:?}", diff.changes);
    assert!(diff.changes.iter().any(|c| c.new.contains("stated plainly")));
    // old/new renderings reproduce their inputs (rendered bodies end in a newline)
    assert_eq!(diff.render_old().trim_end(), "A claim about the future.");
    assert_eq!(
        diff.render_new().trim_end(),
        "A claim about the future, stated plainly."
    );

    let hist = state.history(&note.id).unwrap();
    let block = &hist.blocks[0];
    let moments = &block.takes[0].moments;
    let first = moments
        .iter()
        .find(|m| m.text == "A claim about the future.")
        .unwrap();
    let mdiff = state
        .compare_moments(&note.id, &block.block_id, &first.id, "now")
        .unwrap();
    assert!(mdiff.change_count >= 1);
    assert!(mdiff.changes.iter().any(|c| c.new.contains("stated plainly")));
}

#[test]
fn block_commit_adds_manual_moment_and_quiet_capture_skips_clean_takes() {
    let (_dir, root) = temp_vault();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "First paragraph.\n\nSecond paragraph.".into(),
            ..Default::default()
        })
        .unwrap();
    let read = state.read_note(&note.id).unwrap();
    let block0 = read.note.blocks[0].id.clone();

    let commit = state.block_commit(&note.id, &block0, Some("named")).unwrap();
    assert_eq!(commit.moments.len(), 1);
    assert_eq!(commit.moments[0].kind, MomentKind::Manual);
    assert_eq!(commit.moments[0].label.as_deref(), Some("named"));

    // Clean takes gain nothing on a quiet capture.
    assert!(state.quiet_capture(&note.id).unwrap().is_empty());

    state
        .write_note(&note.id, "First paragraph, revised.\n\nSecond paragraph.")
        .unwrap();
    // write_note already records an auto moment for the changed take, so the
    // take is clean and a quiet capture adds nothing.
    assert!(state.quiet_capture(&note.id).unwrap().is_empty());
    let hist = state.history(&note.id).unwrap();
    assert!(hist.blocks[0].takes[0]
        .moments
        .iter()
        .any(|m| m.kind == MomentKind::Auto && m.text == "First paragraph, revised."));
}

#[test]
fn takes_branch_inherits_text_and_blank_take_is_distinct() {
    let (_dir, root) = temp_vault();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "Original take.".into(),
            ..Default::default()
        })
        .unwrap();
    let read = state.read_note(&note.id).unwrap();
    let block = read.note.blocks[0].id.clone();
    let original_take = read.note.blocks[0].takes[0].id.clone();

    let branched = state.branch_take(&note.id, &block, None, Some("B")).unwrap();
    assert_eq!(branched.takes.len(), 2);
    let new_take = branched.take_id.clone();
    assert_ne!(new_take, original_take);
    assert_eq!(branched.text, "Original take.");
    assert!(branched.takes.iter().any(|t| t.id == new_take && t.chosen && t.label.as_deref() == Some("B")));

    let blank = state.new_blank_take(&note.id, &block, Some("C")).unwrap();
    assert_eq!(blank.takes.len(), 3);
    assert_eq!(blank.text, "");
    assert_ne!(blank.take_id, new_take);

    // Branch from a specific take inherits that take's text, not the chosen one.
    let from_original = state
        .branch_take(&note.id, &block, Some(&original_take), Some("D"))
        .unwrap();
    assert_eq!(from_original.text, "Original take.");
    assert_eq!(from_original.takes.len(), 4);

    // Choose back to the original take.
    let chosen = state.choose_take(&note.id, &block, &original_take).unwrap();
    assert_eq!(chosen.take_id, original_take);
    assert_eq!(chosen.text, "Original take.");

    let labelled = state
        .label_take(&note.id, &block, &original_take, Some("first"))
        .unwrap();
    assert!(labelled
        .takes
        .iter()
        .any(|t| t.id == original_take && t.label.as_deref() == Some("first")));

    // History exposes per-take moments.
    let hist = state.history(&note.id).unwrap();
    assert_eq!(hist.blocks[0].takes.len(), 4);
    assert_eq!(hist.blocks[0].chosen_take_id, original_take);
    let blank_hist = hist.blocks[0]
        .takes
        .iter()
        .find(|t| t.label.as_deref() == Some("C"))
        .unwrap();
    assert!(blank_hist.moments.iter().any(|m| m.label.as_deref() == Some("new blank take")));
}

#[test]
fn lenses_save_apply_and_reset_readings() {
    let (_dir, root) = temp_vault();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "First paragraph.\n\nSecond paragraph.".into(),
            ..Default::default()
        })
        .unwrap();
    let read = state.read_note(&note.id).unwrap();
    let block0 = read.note.blocks[0].id.clone();
    let block1 = read.note.blocks[1].id.clone();

    // Branch block0 and choose the branch.
    let branched = state.branch_take(&note.id, &block0, None, Some("short")).unwrap();
    let short_take = branched.take_id.clone();
    assert_eq!(branched.text, "First paragraph.");

    let lens = state.save_lens(&note.id, "Brief").unwrap();
    assert_eq!(lens.name, "Brief");
    assert_eq!(lens.choices.get(&block0).map(String::as_str), Some(short_take.as_str()));
    assert!(!lens.choices.contains_key(&block1));

    // Reset to default: every block shows its default take.
    let default_read = state.apply_lens(&note.id, "default").unwrap();
    assert_ne!(default_read.note.blocks[0].take_id, short_take);
    assert_eq!(default_read.note.blocks[0].text, "First paragraph.");

    // Apply the lens by name: block0 switches back to the branch.
    let lens_read = state.apply_lens(&note.id, "Brief").unwrap();
    assert_eq!(lens_read.note.blocks[0].take_id, short_take);
    assert_eq!(
        lens_read.markdown,
        "First paragraph.\n\nSecond paragraph.\n"
    );

    // Lenses persist across reopen.
    let state2 = AppState::new();
    state2.open(root.to_str().unwrap()).unwrap();
    let lenses = state2.lenses(&note.id).unwrap();
    assert_eq!(lenses.len(), 1);
    assert_eq!(lenses[0].name, "Brief");
    assert_eq!(lenses[0].choices.get(&block0).map(String::as_str), Some(short_take.as_str()));
}

#[test]
fn fork_note_and_save_diff_note_mint_notes() {
    let (_dir, root) = temp_vault();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "A claim about the future.".into(),
            ..Default::default()
        })
        .unwrap();
    let saved = state.version_save(&note.id, Some("draft one")).unwrap();
    state
        .write_note(&note.id, "A claim about the future, stated plainly.")
        .unwrap();

    let fork = state.fork_note(&note.id, Some(&saved.id)).unwrap();
    assert_eq!(fork.title, "Spec (fork)");
    let fork_read = state.read_note(&fork.id).unwrap();
    assert_eq!(fork_read.markdown, "A claim about the future.\n");
    let forks = state.forks(&note.id).unwrap();
    assert_eq!(forks.len(), 1);
    assert_eq!(forks[0].note_id, fork.id);
    assert_eq!(forks[0].from_moment_id.as_deref(), Some(saved.id.as_str()));
    assert_eq!(forks[0].from_label.as_deref(), Some("draft one"));

    let diff_note = state
        .save_diff_note(&note.id, &saved.id, "now", Some("draft one"), Some("now"))
        .unwrap();
    assert!(diff_note.title.starts_with("Diff · Spec"));
    let diff_read = state.read_note(&diff_note.id).unwrap();
    assert!(diff_read.markdown.contains("stated plainly"));
    assert!(diff_read.markdown.contains("draft one"));
    assert!(diff_read.markdown.contains("→"));
    assert!(diff_read.markdown.contains("*now*"));
    assert_eq!(state.list_notes().unwrap().len(), 3);
}
