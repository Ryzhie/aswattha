//! W113 — the Sunday reset and the vision board, on a real vault.

use aswattha_app::life::ResetAnswers;
use aswattha_app::vision::{photo_dir, store_path};
use aswattha_app::AppState;

const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn open_state() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("W113 test")).unwrap();
    (dir, state)
}

#[test]
fn the_sunday_reset_writes_one_review_note_into_the_vault() {
    let (_dir, state) = open_state();

    let saved = state
        .life_reset_save(ResetAnswers {
            went_well: "The stream filled out.".into(),
            can_wait: String::new(),
            next: "Draft the vision board.".into(),
        })
        .unwrap();

    assert!(saved.note.title.starts_with("Weekly review — "), "title: {}", saved.note.title);
    assert_eq!(saved.note.tags, vec!["review".to_string()]);
    assert_eq!(saved.note.note_type.as_deref(), Some("permanent"));
    assert!(saved.note.path.starts_with("notes/"), "path: {}", saved.note.path);

    let root = state.vault_root().unwrap();
    let file = root.join(&saved.note.path);
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("title: Weekly review — "));
    assert!(text.contains("review"));
    assert!(text.contains("What went well: The stream filled out."));
    assert!(text.contains("What's next: Draft the vision board."));
    assert!(!text.contains("What can wait"), "a skipped step writes no block");

    // the note is a real note in the vault, readable through the app
    let read = state.read_note(&saved.note.id).unwrap();
    assert!(read.markdown.contains("What went well: The stream filled out."));

    // the life store remembers the review it wrote
    let after = state.life_state().unwrap();
    assert_eq!(after.reviews.len(), 1);
    assert_eq!(after.reviews[0].note_id, saved.note.id);
    assert_eq!(after.reviews[0].title, saved.note.title);
}

#[test]
fn an_empty_reset_writes_nothing_and_a_second_one_still_lands() {
    let (_dir, state) = open_state();

    assert!(state.life_reset_save(ResetAnswers::default()).is_err());
    assert!(state.life_state().unwrap().reviews.is_empty());

    let first = state
        .life_reset_save(ResetAnswers { went_well: "A".into(), ..Default::default() })
        .unwrap();
    let second = state
        .life_reset_save(ResetAnswers { went_well: "B".into(), ..Default::default() })
        .unwrap();
    assert_ne!(first.note.id, second.note.id);
    assert_ne!(first.note.path, second.note.path, "the second review finds its own file");
    assert_eq!(state.life_state().unwrap().reviews.len(), 2);
}

#[test]
fn the_vision_board_adds_edits_and_removes_cards_in_its_own_store() {
    let (_dir, state) = open_state();
    let root = state.vault_root().unwrap();

    assert!(state.vision_state().unwrap().cards.is_empty());
    assert!(state.vision_add("   ", None).is_err());

    let one = state.vision_add("A quiet study", Some("Clear the desk on Friday")).unwrap();
    assert_eq!(one.cards.len(), 1);
    let id = one.cards[0].id.clone();
    assert!(id.starts_with("vis_"));
    assert_eq!(one.cards[0].next_step.as_deref(), Some("Clear the desk on Friday"));
    assert!(store_path(&root).exists());

    let two = state.vision_add("Read the shelf", None).unwrap();
    let second_id = two.cards[1].id.clone();
    assert_eq!(two.cards[1].next_step, None);

    let edited = state.vision_update(&id, "A quiet study", Some("Clear the desk")).unwrap();
    assert_eq!(edited.cards[0].next_step.as_deref(), Some("Clear the desk"));
    assert!(state.vision_update(&id, " ", Some("x")).is_err());
    assert!(state.vision_update("vis_missing", "x", None).is_err());

    let left = state.vision_remove(&second_id).unwrap();
    assert_eq!(left.cards.len(), 1);
    assert!(state.vision_remove(&second_id).is_err());
}

#[test]
fn a_picked_photo_is_copied_into_the_vault_and_read_back() {
    let (_dir, state) = open_state();
    let root = state.vault_root().unwrap();
    let id = state.vision_add("The room", None).unwrap().cards[0].id.clone();

    let after = state.vision_set_photo(&id, PNG).unwrap();
    let name = after.cards[0].photo.clone().unwrap();
    assert_eq!(name, format!("{id}.png"));
    let copied = photo_dir(&root).join(&name);
    assert!(copied.exists(), "the photo lives inside the vault");
    assert!(std::fs::read(&copied).unwrap().starts_with(&[0x89, b'P', b'N', b'G']));

    let back = state.vision_photo(&id).unwrap().unwrap();
    assert!(back.starts_with("data:image/png;base64,"));
    assert_eq!(back, PNG);

    assert!(state.vision_set_photo(&id, "data:image/png;base64,bm90IGEgcGhvdG8=").is_err());
    assert!(state.vision_set_photo("vis_missing", PNG).is_err());

    // removing the card takes its photo with it
    state.vision_remove(&id).unwrap();
    assert!(!copied.exists());
    assert!(state.vision_photo(&id).unwrap().is_none());
}
