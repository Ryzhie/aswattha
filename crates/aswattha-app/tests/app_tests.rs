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

#[test]
fn thought_stream_commands_roundtrip() {
    use aswattha_core::model::BlockKind;
    use aswattha_core::ReferenceStatus;

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state
        .create(root.to_str().unwrap(), Some("Stream"))
        .unwrap();
    let target = state
        .create_note(NewNoteInput {
            title: "Target".into(),
            body: "## Section\n\nBody line.".into(),
            ..Default::default()
        })
        .unwrap();
    let note = state
        .create_note(NewNoteInput {
            title: "Stream".into(),
            body: "! A claim.\n\n  ? A question.\n\nOther note.".into(),
            ..Default::default()
        })
        .unwrap();
    let tree = state.thought_tree(&note.id).unwrap();
    assert_eq!(tree.roots.len(), 2);
    assert_eq!(tree.roots[0].block.kind, BlockKind::Claim);
    assert_eq!(tree.roots[0].children.len(), 1);
    assert_eq!(tree.roots[0].children[0].block.kind, BlockKind::Question);
    let root_id = tree.roots[0].block.id.clone();

    let child = state
        .thought_branch(&note.id, &root_id, "Branched child.")
        .unwrap();
    assert_eq!(child.kind, BlockKind::Branch);
    let evidence = state
        .thought_set_kind(&note.id, &child.id, "evidence")
        .unwrap();
    assert_eq!(evidence.kind, BlockKind::Evidence);
    assert!(state
        .thought_set_kind(&note.id, &child.id, "nonsense")
        .is_err());
    let out = state.thought_outdent(&note.id, &child.id).unwrap();
    assert!(out.parent.is_none());
    let indented = state.thought_indent(&note.id, &child.id).unwrap();
    assert_eq!(indented.parent.as_deref(), Some(root_id.as_str()));

    let other_id = tree.roots[1].block.id.clone();
    state
        .thought_edit_block(&note.id, &other_id, "One thing. Two things.")
        .unwrap();
    let parts = state.thought_split_sentences(&note.id, &other_id).unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].text, "One thing.");
    assert_eq!(parts[1].text, "Two things.");

    let marked = state
        .thought_mark(&note.id, &other_id, 0, 3, "bold", None)
        .unwrap();
    assert_eq!(marked.text, "**One** thing.");
    let linked = state
        .thought_mark_link(&note.id, &other_id, 0, 9, "https://example.com")
        .unwrap();
    assert!(linked.text.contains("https://example.com"));
    let unmarked = state.thought_unmark(&note.id, &other_id).unwrap();
    assert_eq!(unmarked.text, "One thing.");

    let (left, right) = state.thought_split_block(&note.id, &other_id, 3).unwrap();
    assert_eq!(left.text, "One");
    assert_eq!(right.text, "thing.");
    state.thought_delete_block(&note.id, &right.id).unwrap();

    let embed = state
        .thought_branch(&note.id, &root_id, "![[Target#Section]]")
        .unwrap();
    let embeds = state.thought_embeds(&note.id).unwrap();
    assert_eq!(embeds.len(), 1);
    assert_eq!(embeds[0].status, ReferenceStatus::Resolved);
    assert_eq!(embeds[0].blocks.len(), 2);
    assert_eq!(
        embeds[0].source_note_id.as_deref(),
        Some(target.id.as_str())
    );
    let resolved = state.thought_resolve(&note.id, "Target#Section").unwrap();
    assert_eq!(resolved.status, ReferenceStatus::Resolved);
    assert_eq!(resolved.note_id.as_deref(), Some(target.id.as_str()));
    let suggestions = state.thought_suggest("Tar", 5).unwrap();
    assert_eq!(suggestions[0].target, "Target");

    state.thought_fold(&note.id, &root_id, true).unwrap();
    let folded = state.thought_tree(&note.id).unwrap();
    assert!(folded.folded.contains(&root_id));
    state.thought_fold(&note.id, &root_id, false).unwrap();

    let inserted = state.thought_insert(&note.id, 0, "Inserted root.").unwrap();
    assert_eq!(inserted.position, 0);
    let _ = embed;
}

#[test]
fn thought_layer_operations_update_fork_restore_and_crystallize_preview() {
    use aswattha_app::{CrystallizeOptions, ThoughtPatch};

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let target = state
        .create_note(NewNoteInput {
            title: "Rebuilding the planner".into(),
            body: "The planner should answer one question on open.".into(),
            ..Default::default()
        })
        .unwrap();
    let t = state.keep_thought("Maybe the list is the problem.").unwrap();

    // Tending operations: challenge, connect, about, set aside.
    let patched = state
        .update_thought(
            &t.id,
            ThoughtPatch {
                status: Some("set_aside".into()),
                about: Some(target.title.clone()),
                add_challenge: Some("Lists are cheap; trust is the scarce thing.".into()),
                add_link: Some(target.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(patched.status(), "set_aside");
    assert_eq!(patched.about.as_deref(), Some("Rebuilding the planner"));
    assert_eq!(patched.challenges.len(), 1);
    assert_eq!(patched.links.len(), 1);

    // Fork keeps a variant alongside the original.
    let fork = state.fork_thought(&t.id, Some("Maybe the list is the symptom.")).unwrap();
    assert_eq!(fork.fork_of.as_deref(), Some(t.id.as_str()));
    assert_eq!(fork.about.as_deref(), Some("Rebuilding the planner"));
    assert_eq!(state.list_thoughts().unwrap().len(), 2);

    // Throw away then put back.
    let before = state.list_thoughts().unwrap();
    assert!(state.delete_thought(&t.id).unwrap());
    assert_eq!(state.list_thoughts().unwrap().len(), 1);
    let restored = state.restore_thought(patched.clone()).unwrap();
    assert_eq!(restored.id, patched.id);
    assert_eq!(state.list_thoughts().unwrap().len(), 2);
    assert!(before.iter().any(|x| x.id == t.id));

    // Preview writes nothing, shows blocks + about link + state.
    let preview = state
        .crystallize_preview(
            &t.id,
            CrystallizeOptions {
                title: Some("The list is the problem".into()),
                state: Some("developing".into()),
                about: Some(target.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(preview.title, "The list is the problem");
    assert_eq!(preview.state, "developing");
    assert!(preview.blocks.iter().any(|b| b.contains("[[Rebuilding the planner]]")));
    assert_eq!(preview.links_to_add, vec!["Rebuilding the planner".to_string()]);
    assert_eq!(state.list_notes().unwrap().len(), 1);

    // Crystallize creates the note with blocks, state and about spine.
    let note = state
        .crystallize_thought_with(
            &t.id,
            CrystallizeOptions {
                title: Some("The list is the problem".into()),
                state: Some("developing".into()),
                about: Some(target.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(note.note_type.as_deref(), Some("developing"));
    let read = state.read_note(&note.id).unwrap();
    assert!(read.markdown.contains("Maybe the list is the problem."));
    assert!(read.markdown.contains("[[Rebuilding the planner]]"));
    assert_eq!(
        read.note.extra.get("about").and_then(|v| v.as_str()),
        Some("Rebuilding the planner")
    );
    assert_eq!(state.list_thoughts().unwrap().len(), 1);
}

#[test]
fn note_state_transitions_follow_rules_and_record_history() {
    use aswattha_app::FlowRelationInput;

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let loose = state
        .create_note(NewNoteInput {
            title: "Loose note".into(),
            body: "A few words in my own hand.".into(),
            note_type: Some("fleeting".into()),
            ..Default::default()
        })
        .unwrap();

    // Literature requires a source and own words.
    let err = state
        .set_note_state(&loose.id, "literature", None)
        .unwrap_err()
        .to_string();
    assert!(err.contains("source"), "{err}");
    state
        .set_note_extra(&loose.id, "source", Some(serde_json::json!("NCERT Calculus Ch. 13")))
        .unwrap();
    let lit = state.set_note_state(&loose.id, "literature", Some("read the chapter")).unwrap();
    assert_eq!(lit.note_type.as_deref(), Some("literature"));
    let read = state.read_note(&loose.id).unwrap();
    assert_eq!(read.note.extra["state_history"].as_array().unwrap().len(), 1);
    let hist = state.history(&loose.id).unwrap();
    assert!(hist
        .note_moments
        .iter()
        .any(|m| m.kind == MomentKind::Manual
            && m.label.as_deref().is_some_and(|l| l.contains("state: fleeting → literature"))));
    let disk = std::fs::read_to_string(root.join(&loose.path)).unwrap();
    assert!(disk.contains("type: literature"));
    assert!(disk.contains("state_history"));

    // Permanent requires a claim and a relation.
    let second = state
        .create_note(NewNoteInput {
            title: "Second note".into(),
            body: "Second body.".into(),
            ..Default::default()
        })
        .unwrap();
    let claim = state
        .create_note(NewNoteInput {
            title: "A claim".into(),
            body: "A derivative is the limit of a chord's gradient.".into(),
            note_type: Some("developing".into()),
            ..Default::default()
        })
        .unwrap();
    let err = state
        .set_note_state(&claim.id, "permanent", None)
        .unwrap_err()
        .to_string();
    assert!(err.contains("claim"), "{err}");
    state
        .set_note_extra(
            &claim.id,
            "claim",
            Some(serde_json::json!("A derivative is the limit of a chord's gradient.")),
        )
        .unwrap();
    let err = state
        .set_note_state(&claim.id, "permanent", None)
        .unwrap_err()
        .to_string();
    assert!(err.contains("relation"), "{err}");
    state
        .set_note_relations(
            &claim.id,
            vec![
                FlowRelationInput { kind: "prerequisite-of".into(), target: loose.title.clone() },
                FlowRelationInput { kind: "contrasts".into(), target: second.title.clone() },
            ],
        )
        .unwrap();
    let perm = state.set_note_state(&claim.id, "permanent", Some("cold test passed")).unwrap();
    assert_eq!(perm.note_type.as_deref(), Some("permanent"));

    // Evergreen requires a Return pass and reuse in two contexts.
    let err = state
        .set_note_state(&claim.id, "evergreen", None)
        .unwrap_err()
        .to_string();
    assert!(err.contains("Return"), "{err}");
    state
        .practice_record_attempt(aswattha_app::AttemptInput {
            kind: "claim_return".into(),
            note_id: Some(claim.id.clone()),
            note_title: Some(claim.title.clone()),
            grade: Some("confirmed".into()),
            answer: Some("A derivative is the limit of a chord.".into()),
            confidence: Some(4),
            ..Default::default()
        })
        .unwrap();
    let ever = state.set_note_state(&claim.id, "evergreen", Some("return passed")).unwrap();
    assert_eq!(ever.note_type.as_deref(), Some("evergreen"));

    // Demotion is always allowed; archived is not deletion.
    let demoted = state.set_note_state(&claim.id, "developing", Some("evidence withdrawn")).unwrap();
    assert_eq!(demoted.note_type.as_deref(), Some("developing"));
    let archived = state.set_note_state(&claim.id, "archived", None).unwrap();
    assert_eq!(archived.note_type.as_deref(), Some("archived"));
    assert!(state.read_note(&claim.id).unwrap().markdown.contains("derivative"));

    // Unknown state is rejected.
    assert!(state.set_note_state(&claim.id, "glowing", None).is_err());
}

#[test]
fn relations_written_to_frontmatter_and_graph() {
    use aswattha_app::FlowRelationInput;

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let a = state
        .create_note(NewNoteInput { title: "Alpha".into(), body: "Alpha body.".into(), ..Default::default() })
        .unwrap();
    let b = state
        .create_note(NewNoteInput { title: "Beta".into(), body: "Beta body.".into(), ..Default::default() })
        .unwrap();
    let updated = state
        .set_note_relations(
            &a.id,
            vec![
                FlowRelationInput { kind: "supports".into(), target: b.title.clone() },
                FlowRelationInput { kind: "contrasts".into(), target: b.title.clone() },
            ],
        )
        .unwrap();
    assert_eq!(updated.id, a.id);
    let read = state.read_note(&a.id).unwrap();
    assert_eq!(read.note.extra["relations"]["supports"][0], serde_json::json!("Beta"));
    let disk = std::fs::read_to_string(root.join(&a.path)).unwrap();
    assert!(disk.contains("relations:"));
    assert!(disk.contains("supports:"));
    assert!(disk.contains("- Beta"));
    let graph = state.graph().unwrap();
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == a.id && e.to == b.id && e.kind == "supports"));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == a.id && e.to == b.id && e.kind == "contrasts"));

    // Clearing removes the frontmatter key.
    state.set_note_relations(&a.id, vec![]).unwrap();
    let disk = std::fs::read_to_string(root.join(&a.path)).unwrap();
    assert!(!disk.contains("relations:"));
    assert!(!state.read_note(&a.id).unwrap().note.extra.contains_key("relations"));
}

#[test]
fn flow_drafts_are_resumable_and_commit_writes_note_with_state_and_relations() {
    use std::collections::BTreeMap;
    use aswattha_app::{FlowCommitInput, FlowDraft, FlowRelationInput};

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let target = state
        .create_note(NewNoteInput { title: "Target note".into(), body: "Target body.".into(), ..Default::default() })
        .unwrap();

    // Drafts never touch notes/.
    let mut answers = BTreeMap::new();
    answers.insert("gloss".to_string(), "My own words about the chapter.".to_string());
    let saved = state
        .flow_draft_save(FlowDraft {
            id: String::new(),
            template_id: "literature".into(),
            title: "Integration as accumulation".into(),
            step: 1,
            answers: answers.clone(),
            created_at: 0,
            updated_at: 0,
        })
        .unwrap();
    assert!(saved.id.starts_with("dft_"));
    assert_eq!(state.list_notes().unwrap().len(), 1);
    assert_eq!(state.flow_drafts().unwrap().len(), 1);

    // Resume: same id updates in place.
    let resumed = state
        .flow_draft_save(FlowDraft {
            id: saved.id.clone(),
            template_id: "literature".into(),
            title: "Integration as accumulation".into(),
            step: 2,
            answers,
            created_at: saved.created_at,
            updated_at: saved.updated_at,
        })
        .unwrap();
    assert_eq!(resumed.id, saved.id);
    assert_eq!(state.flow_drafts().unwrap().len(), 1);
    assert_eq!(state.flow_drafts().unwrap()[0].step, 2);

    // Commit creates the note with blocks, state and relations, removes the draft.
    let mut extra = BTreeMap::new();
    extra.insert("source".to_string(), serde_json::json!("NCERT Calculus Ch. 7"));
    let note = state
        .flow_commit(FlowCommitInput {
            title: "Integration as accumulation".into(),
            state: Some("literature".into()),
            tags: vec!["calculus".into()],
            blocks: vec![
                "Source: NCERT Calculus Ch. 7".into(),
                "An integral is a running total of tiny contributions.".into(),
            ],
            relations: vec![FlowRelationInput { kind: "supports".into(), target: target.title.clone() }],
            folder: Some("03 ANALYSIS".into()),
            extra,
            draft_id: Some(saved.id.clone()),
        })
        .unwrap();
    assert_eq!(note.note_type.as_deref(), Some("literature"));
    assert!(note.path.starts_with("notes/03 ANALYSIS/"), "{}", note.path);
    assert!(state.flow_drafts().unwrap().is_empty());
    let read = state.read_note(&note.id).unwrap();
    assert_eq!(read.note.blocks.len(), 2);
    assert_eq!(read.note.extra["source"], serde_json::json!("NCERT Calculus Ch. 7"));
    assert_eq!(read.note.extra["relations"]["supports"][0], serde_json::json!("Target note"));
    let disk = std::fs::read_to_string(root.join(&note.path)).unwrap();
    assert!(disk.contains("type: literature"));
    assert!(disk.contains("source: NCERT Calculus Ch. 7"));
    assert!(disk.contains("supports:"));

    // Draft delete works; empty title is rejected.
    let d2 = state
        .flow_draft_save(FlowDraft {
            id: String::new(),
            template_id: "fleeting".into(),
            title: String::new(),
            step: 0,
            answers: BTreeMap::new(),
            created_at: 0,
            updated_at: 0,
        })
        .unwrap();
    assert!(state.flow_draft_delete(&d2.id).unwrap());
    assert!(!state.flow_draft_delete(&d2.id).unwrap());
    let err = state
        .flow_commit(FlowCommitInput { title: "  ".into(), ..Default::default() })
        .unwrap_err()
        .to_string();
    assert!(err.contains("title"), "{err}");
}

#[test]
fn practice_loops_record_attempts_judgements_highlights_and_collisions() {
    use aswattha_app::{AttemptInput, JudgementInput};

    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), None).unwrap();
    let note = state
        .create_note(NewNoteInput { title: "Integration".into(), body: "An integral is a running total.".into(), ..Default::default() })
        .unwrap();
    let other = state
        .create_note(NewNoteInput { title: "Vectors".into(), body: "Adding displacements.".into(), ..Default::default() })
        .unwrap();

    let empty = state.practice_state().unwrap();
    assert!(empty.attempts.is_empty() && empty.highlights.is_empty());

    // Highlights: add, dedupe, return verdict.
    let h = state.practice_add_highlight(&note.id, "An integral is a running total.").unwrap();
    assert!(h.id.starts_with("hlt_"));
    let again = state.practice_add_highlight(&note.id, "An integral is a running total.").unwrap();
    assert_eq!(again.id, h.id);
    let att = state
        .practice_record_attempt(AttemptInput {
            kind: "highlight_return".into(),
            note_id: Some(note.id.clone()),
            highlight_id: Some(h.id.clone()),
            grade: Some("changed_mind".into()),
            answer: Some("It is also a limit of sums.".into()),
            confidence: Some(3),
            ..Default::default()
        })
        .unwrap();
    assert!(att.id.starts_with("att_"));
    let store = state.practice_state().unwrap();
    assert_eq!(store.highlights[0].verdict.as_deref(), Some("changed_mind"));
    assert!(store.highlights[0].last_return_at.is_some());
    assert!(state.practice_remove_highlight(&h.id).unwrap());
    assert!(!state.practice_remove_highlight(&h.id).unwrap());

    // Blind recall + which arrow attempts.
    state
        .practice_record_attempt(AttemptInput {
            kind: "blind_recall".into(),
            note_id: Some(note.id.clone()),
            note_title: Some(note.title.clone()),
            grade: Some("partial".into()),
            coverage: Some(0.6),
            confidence: Some(4),
            ..Default::default()
        })
        .unwrap();
    let arrow = state
        .practice_record_attempt(AttemptInput {
            kind: "which_arrow".into(),
            note_id: Some(note.id.clone()),
            arrow: Some("anchor".into()),
            answer: Some("I could not picture the area under the curve.".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(arrow.arrow.as_deref(), Some("anchor"));
    assert!(state
        .practice_record_attempt(AttemptInput { kind: "telepathy".into(), ..Default::default() })
        .is_err());

    // Judgements: proposal → verdict → record.
    let j = state
        .practice_record_judgement(JudgementInput {
            kind: "connect".into(),
            target: Some(note.id.clone()),
            proposal: "Connect Integration to Vectors (supports)".into(),
            verdict: "accepted".into(),
            note: Some("they share the accumulation idea".into()),
        })
        .unwrap();
    assert!(j.id.starts_with("jdg_"));
    assert!(state
        .practice_record_judgement(JudgementInput {
            kind: "connect".into(),
            proposal: "x".into(),
            verdict: "maybe".into(),
            ..Default::default()
        })
        .is_err());

    // Collisions dismissed once, order-independent.
    state.practice_dismiss_collision(&note.id, &other.id).unwrap();
    state.practice_dismiss_collision(&other.id, &note.id).unwrap();
    let store = state.practice_state().unwrap();
    assert_eq!(store.dismissed_collisions.len(), 1);
    assert_eq!(store.attempts.len(), 3);
    assert_eq!(store.judgements.len(), 1);

    // Persists across reopen.
    let state2 = AppState::new();
    state2.open(root.to_str().unwrap()).unwrap();
    let store2 = state2.practice_state().unwrap();
    assert_eq!(store2.attempts.len(), 3);
    assert_eq!(store2.judgements.len(), 1);
    assert_eq!(store2.dismissed_collisions.len(), 1);
}
