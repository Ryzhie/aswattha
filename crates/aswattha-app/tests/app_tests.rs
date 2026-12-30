use std::path::PathBuf;

use aswattha_app::thoughts;
use aswattha_app::{AppState, NewNoteInput};
use aswattha_core::model::MomentKind;
use tempfile::TempDir;

fn temp_vault() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

#[test]
fn open_requires_an_initialised_vault() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    let err = state.open(root.to_str().unwrap()).unwrap_err().to_string();
    assert!(err.contains("not an Aswattha vault"), "{err}");
    assert!(!state.is_open());
}

#[test]
fn create_open_and_reopen_keep_notes() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    let info = state.create(root.to_str().unwrap(), Some("Demo")).unwrap();
    assert_eq!(info.name, "Demo");
    assert_eq!(info.note_count, 0);

    let a = state
        .create_note(NewNoteInput {
            title: "First note".into(),
            body: "Hello [[Second note]].".into(),
            tags: vec!["maths".into()],
            ..Default::default()
        })
        .unwrap();
    let b = state
        .create_note(NewNoteInput {
            title: "Second note".into(),
            body: "Body two.".into(),
            folder: Some("03 ANALYSIS".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(b.path.starts_with("notes/03 ANALYSIS/"), "{}", b.path);

    let read = state.read_note(&a.id).unwrap();
    assert_eq!(read.markdown, "Hello [[Second note]].\n");
    assert_eq!(read.note.blocks.len(), 1);
    assert_eq!(read.note.blocks[0].text, "Hello [[Second note]].");
    assert!(read.links.iter().any(|l| l.to_id.as_deref() == Some(b.id.as_str())));

    let back = state.backlinks(&b.id).unwrap();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].from_id, a.id);

    // Reopen in a fresh state: the note survives with the same id.
    let state2 = AppState::new();
    let info2 = state2.open(root.to_str().unwrap()).unwrap();
    assert_eq!(info2.note_count, 2);
    let again = state2.read_note("First note").unwrap();
    assert_eq!(again.note.note.id, a.id);
}

#[test]
fn write_note_projects_markdown_and_preserves_block_ids() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let note = state
        .create_note(NewNoteInput {
            title: "Draft".into(),
            body: "First paragraph.\n\nSecond paragraph.".into(),
            ..Default::default()
        })
        .unwrap();
    let before = state.read_note(&note.id).unwrap();
    let first_block = before.note.blocks[0].id.clone();

    let res = state
        .write_note(&note.id, "First paragraph, tightened.\n\nSecond paragraph.\n\nThird.")
        .unwrap();
    assert_eq!(res.note.id, note.id);
    assert_eq!(res.markdown, "First paragraph, tightened.\n\nSecond paragraph.\n\nThird.\n");
    let after = state.read_note(&note.id).unwrap();
    assert_eq!(after.note.blocks[0].id, first_block);
    assert_eq!(after.note.blocks.len(), 3);
    // On disk the Markdown projection matches.
    let disk = std::fs::read_to_string(root.join(&note.path)).unwrap();
    assert!(disk.contains("First paragraph, tightened."));
    assert!(disk.contains("Third."));
}

#[test]
fn rename_keeps_identity_and_links() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let a = state
        .create_note(NewNoteInput {
            title: "Alpha".into(),
            body: "See [[Beta]].".into(),
            ..Default::default()
        })
        .unwrap();
    let b = state
        .create_note(NewNoteInput {
            title: "Beta".into(),
            body: "Body.".into(),
            ..Default::default()
        })
        .unwrap();
    let renamed = state.rename_note(&b.id, "Beta prime").unwrap();
    assert_eq!(renamed.title, "Beta prime");
    let read_a = state.read_note(&a.id).unwrap();
    assert!(read_a.links.iter().any(|l| l.to_id.as_deref() == Some(b.id.as_str())));
}

#[test]
fn search_and_graph_reflect_the_vault() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    state
        .create_note(NewNoteInput {
            title: "Integration as accumulation".into(),
            body: "Areas under curves connect to [[By parts without the table]].".into(),
            tags: vec!["maths".into()],
            ..Default::default()
        })
        .unwrap();
    state
        .create_note(NewNoteInput {
            title: "By parts without the table".into(),
            body: "Integration by parts, derived from the product rule.".into(),
            ..Default::default()
        })
        .unwrap();
    let hits = state.search("accumulation", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].title, "Integration as accumulation");

    let graph = state.graph().unwrap();
    assert_eq!(graph.nodes.len(), 2);
    assert_eq!(graph.edges.len(), 1);
    assert_eq!(graph.edges[0].kind, "link");
}

#[test]
fn versions_history_and_restore_roundtrip() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let note = state
        .create_note(NewNoteInput {
            title: "Spec".into(),
            body: "A claim about the future.".into(),
            ..Default::default()
        })
        .unwrap();
    state
        .write_note(&note.id, "A claim about the future, stated plainly.")
        .unwrap();
    let saved = state.version_save(&note.id, Some("tighten the claim")).unwrap();
    assert_eq!(saved.kind, MomentKind::Manual);
    assert_eq!(saved.label.as_deref(), Some("tighten the claim"));

    state.write_note(&note.id, "Rewritten.").unwrap();
    let hist = state.history(&note.id).unwrap();
    assert!(hist.note_moments.iter().any(|m| m.id == saved.id));
    let block = &hist.blocks[0];
    assert!(block.takes[0].moments.len() >= 2);

    // Restore the snapshot moment that holds the saved version's text.
    let snapshot = block
        .takes
        .iter()
        .flat_map(|t| t.moments.iter())
        .find(|m| m.text == "A claim about the future, stated plainly.")
        .unwrap();
    let restored = state
        .restore_moment(&note.id, &block.block_id, &snapshot.id)
        .unwrap();
    assert_eq!(restored.markdown, "A claim about the future, stated plainly.\n");

    // History is append-only: the "Rewritten." text is still there as a moment.
    let hist2 = state.history(&note.id).unwrap();
    let texts: Vec<&str> = hist2.blocks[0].takes[0]
        .moments
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert!(texts.contains(&"Rewritten."));
    assert!(texts.contains(&"A claim about the future, stated plainly."));

    // Version restore also round-trips.
    let restored_v = state.restore_version(&note.id, &saved.id).unwrap();
    assert_eq!(restored_v.markdown, "A claim about the future, stated plainly.\n");
}

#[test]
fn thought_layer_keeps_lists_and_crystallizes() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    assert!(state.keep_thought("   ").is_err());
    let t1 = state
        .keep_thought("Maybe a note should argue with something first.")
        .unwrap();
    let t2 = state.keep_thought("The friction is the feature.").unwrap();
    let list = state.list_thoughts().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].id, t2.id);
    assert_eq!(list[1].id, t1.id);

    // Thoughts are not notes and are not in the graph.
    assert_eq!(state.list_notes().unwrap().len(), 0);
    assert_eq!(state.graph().unwrap().nodes.len(), 0);

    // Crystallize turns one thought into a note and removes it from the stream.
    let note = state.crystallize_thought(&t1.id, None).unwrap();
    assert!(note.title.starts_with("Maybe a note should argue"), "{}", note.title);
    assert_eq!(state.list_thoughts().unwrap().len(), 1);
    let read = state.read_note(&note.id).unwrap();
    assert_eq!(read.markdown, "Maybe a note should argue with something first.\n");
}

#[test]
fn home_summary_reflects_real_counts() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();

    let empty = state.home_summary().unwrap();
    assert_eq!(empty.notes, 0);
    assert!(empty.last_note.is_none());
    assert!(empty.tends.is_empty());
    assert_eq!(empty.week.len(), 7);

    let fleeting = state
        .create_note(NewNoteInput {
            title: "spec.ma".into(),
            body: "Fleeting claim linking [[Hub note]] and [[Third]].".into(),
            note_type: Some("fleeting".into()),
            ..Default::default()
        })
        .unwrap();
    let hub = state
        .create_note(NewNoteInput {
            title: "Hub note".into(),
            body: "Hub body.".into(),
            ..Default::default()
        })
        .unwrap();
    state
        .create_note(NewNoteInput {
            title: "Third".into(),
            body: "Third body.".into(),
            ..Default::default()
        })
        .unwrap();
    state.keep_thought("A thought for today.").unwrap();
    state.version_save(&hub.id, Some("v1")).unwrap();

    let sum = state.home_summary().unwrap();
    assert_eq!(sum.notes, 3);
    assert_eq!(sum.written_this_week, 3);
    assert_eq!(sum.new_this_week, 3);
    assert_eq!(sum.thoughts_kept, 1);
    assert!(sum.versions_this_week >= 4, "{}", sum.versions_this_week);
    assert!(sum.streak_days >= 1);
    assert_eq!(sum.last_note.as_ref().unwrap().id, hub.id);
    let tend = &sum.tends[0];
    assert_eq!(tend.id, fleeting.id);
    assert_eq!(tend.state, "fleeting");
    assert_eq!(tend.links, 2);
    assert!(sum.tends.iter().all(|t| t.id != tend.id || t.state == "fleeting"));
}

#[test]
fn thoughts_file_is_outside_notes_and_tolerates_blank_lines() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let t = state.keep_thought("first").unwrap();
    let path = thoughts::thoughts_path(&root);
    assert!(path.starts_with(root.join(".aswattha")));
    let mut raw = std::fs::read_to_string(&path).unwrap();
    raw.push_str("\n\n");
    std::fs::write(&path, raw).unwrap();
    let list = state.list_thoughts().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, t.id);
    assert!(state.delete_thought(&t.id).unwrap());
    assert!(state.list_thoughts().unwrap().is_empty());
}

// ----- boards (edgeless canvas) ------------------------------------------

fn board_file(id: &str, title: &str, items: serde_json::Value) -> aswattha_app::BoardFile {
    aswattha_app::BoardFile {
        schema: 1,
        id: id.to_string(),
        title: title.to_string(),
        created_at_ms: 1000,
        updated_at_ms: 0,
        items: serde_json::from_value(items).unwrap(),
    }
}

#[test]
fn board_create_save_read_list_delete_round_trip() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();

    let created = state.create_board(Some("Argument map")).unwrap();
    assert!(created.id.starts_with("brd_"));
    assert_eq!(created.title, "Argument map");
    assert!(root.join("boards").join(format!("{}.json", created.id)).exists());
    assert!(root
        .join(".aswattha/sync/boards")
        .join(format!("{}.loro", hex::encode(created.id.as_bytes())))
        .exists());

    let items = serde_json::json!({
        "__meta__": {"id": "__meta__", "kind": "meta", "x": 0, "y": 0, "w": 0, "h": 0, "z": "", "payload": {"mode": "board"}},
        "crd_1": {"id": "crd_1", "kind": "note", "x": 150, "y": 132, "w": 284, "h": 150, "z": "V", "payload": {"noteId": "n1"}},
        "txt_1": {"id": "txt_1", "kind": "text", "x": 936, "y": 236, "w": 238, "h": 112, "z": "W", "payload": {"text": "Check it against the build."}},
        "edg_1": {"id": "edg_1", "kind": "edge", "x": 0, "y": 0, "w": 0, "h": 0, "z": "X", "payload": {"from": "crd_1", "to": "txt_1", "label": "supports", "relation": "supports"}}
    });
    let summary = state
        .save_board(board_file(&created.id, "Argument map v2", items.clone()))
        .unwrap();
    assert_eq!(summary.title, "Argument map v2");
    assert_eq!(summary.item_count, 3);
    assert_eq!(summary.mode, "board");
    assert!(summary.updated_at_ms > 0);

    // The projection on disk is the readable board file.
    let raw = std::fs::read_to_string(root.join("boards").join(format!("{}.json", created.id))).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["schema"], 1);
    assert_eq!(parsed["title"], "Argument map v2");
    assert_eq!(parsed["items"]["txt_1"]["payload"]["text"], "Check it against the build.");
    assert!(parsed["items"]["crd_1"].is_object());

    // A fresh session reads the same records back.
    let state2 = AppState::new();
    state2.open(root.to_str().unwrap()).unwrap();
    let read = state2.read_board(&created.id).unwrap();
    assert_eq!(read.title, "Argument map v2");
    assert_eq!(read.items.len(), 4);
    assert_eq!(read.items["crd_1"]["x"], 150);
    let list = state2.list_boards().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, created.id);
    assert_eq!(list[0].item_count, 3);

    // Deleting a record removes it from the doc and the projection.
    let mut fewer = items.clone();
    fewer.as_object_mut().unwrap().remove("txt_1");
    fewer.as_object_mut().unwrap().remove("edg_1");
    let summary = state2.save_board(board_file(&created.id, "Argument map v2", fewer)).unwrap();
    assert_eq!(summary.item_count, 1);
    assert_eq!(state2.read_board(&created.id).unwrap().items.len(), 2);

    assert!(state2.delete_board(&created.id).unwrap());
    assert!(!root.join("boards").join(format!("{}.json", created.id)).exists());
    assert!(state2.read_board(&created.id).is_err());
    assert!(state2.list_boards().unwrap().is_empty());
}

#[test]
fn board_ids_are_validated_and_json_only_boards_are_adopted() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();

    for bad in ["", "../escape", "a/b", "a\\b", "has space", "x.y"] {
        let err = state.read_board(bad).unwrap_err().to_string();
        assert!(err.contains("invalid board id"), "{bad}: {err}");
    }
    assert!(state.create_board(None).unwrap().title == "Untitled board");

    // A hand-written projection (e.g. an imported JSON Canvas) is adopted
    // into a Loro doc on first read.
    std::fs::create_dir_all(root.join("boards")).unwrap();
    let hand = serde_json::json!({
        "schema": 1,
        "id": "handwritten",
        "title": "From Obsidian",
        "items": {
            "txt_a": {"id": "txt_a", "kind": "text", "x": 10, "y": 20, "w": 200, "h": 100, "z": "V", "payload": {"text": "hello"}}
        }
    });
    std::fs::write(
        root.join("boards/handwritten.json"),
        serde_json::to_string_pretty(&hand).unwrap(),
    )
    .unwrap();
    let read = state.read_board("handwritten").unwrap();
    assert_eq!(read.title, "From Obsidian");
    assert_eq!(read.items["txt_a"]["payload"]["text"], "hello");
    assert!(root
        .join(".aswattha/sync/boards")
        .join(format!("{}.loro", hex::encode("handwritten")))
        .exists());
    assert_eq!(state.list_boards().unwrap().len(), 2);
}

#[test]
fn board_docs_interop_with_aswattha_sync_boarddoc() {
    use aswattha_sync::{BoardDoc, SyncStore};

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let created = state.create_board(Some("Interop")).unwrap();
    let items = serde_json::json!({
        "crd_1": {"id": "crd_1", "kind": "note", "x": 1, "y": 2, "w": 284, "h": 150, "z": "V", "payload": {"noteId": "n1"}}
    });
    state.save_board(board_file(&created.id, "Interop", items)).unwrap();

    // The sync crate reads the doc the app wrote, with the same records.
    let store = SyncStore::open(&root).unwrap();
    let doc: BoardDoc = store.board_doc(&created.id).unwrap();
    assert_eq!(doc.title(), "Interop");
    assert_eq!(doc.item("crd_1").unwrap()["x"], 1);
    assert!(doc.items().contains_key("__meta__"));

    // And a doc written through the sync crate is read back by the app.
    let synced = store.create_board("from-sync", "Synced board", 5000).unwrap();
    synced
        .upsert_item(
            "txt_s",
            &serde_json::json!({"id": "txt_s", "kind": "text", "x": 5, "y": 6, "w": 210, "h": 90, "z": "V", "payload": {"text": "from sync"}}),
            5001,
        )
        .unwrap();
    store.save_board_doc(&synced).unwrap();
    let read = state.read_board("from-sync").unwrap();
    assert_eq!(read.title, "Synced board");
    assert_eq!(read.items["txt_s"]["payload"]["text"], "from sync");

    // Saving through the app keeps the sync doc's CRDT identity and updates it.
    let mut updated = read.clone();
    updated.title = "Synced board v2".into();
    state.save_board(updated).unwrap();
    let again = store.board_doc("from-sync").unwrap();
    assert_eq!(again.title(), "Synced board v2");
    assert_eq!(again.item("txt_s").unwrap()["payload"]["text"], "from sync");
}
