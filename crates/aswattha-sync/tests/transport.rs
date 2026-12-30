mod common;

use std::sync::Arc;
use std::time::Duration;

use aswattha_sync::*;
use common::*;
use iroh::Endpoint;
use tempfile::TempDir;

async fn bind(node: &Arc<SyncNode>) -> Endpoint {
    node.bind_endpoint(NetworkMode::Local).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_nodes_converge_over_localhost() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "Vault A");
    let note_id = create_note(&dir_a, "Shared", "alpha block\n\nbeta block");
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    // Offline edits on both devices: different blocks of the same note.
    set_body(&dir_a, &note_id, "ALPHA edited on A\n\nbeta block");
    set_body(&dir_b, &note_id, "alpha block\n\nBETA edited on B");

    let report = node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();
    assert!(report.sent_batches >= 1);
    assert!(report.received_batches >= 1);
    assert!(report.rejected.is_empty());
    assert_eq!(node_a.status().vault_status().state, SyncState::Synced);
    assert!(node_a.status().vault_status().last_synced_ms.is_some());

    let render_a = render_note_on_disk(&dir_a, &note_id);
    let render_b = render_note_on_disk(&dir_b, &note_id);
    assert_eq!(
        render_a, render_b,
        "both devices converge to identical markdown"
    );
    assert!(render_a.contains("ALPHA edited on A"), "{render_a}");
    assert!(render_b.contains("BETA edited on B"), "{render_b}");

    // A second sync round is a no-op: vectors already cover each other.
    let second = node_a.sync_with(&ep_a, addr_b).await.unwrap();
    assert_eq!(second.sent_batches, 0);
    assert_eq!(second.received_batches, 0);
    assert_eq!(second.applied_docs.len(), 0);

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn per_doc_deltas_and_boards_and_vault_doc_sync() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "Vault A");
    let note_one = create_note(&dir_a, "One", "first note body");
    let note_two = create_note(&dir_a, "Two", "second note body");
    let store_a = SyncStore::open(&dir_a).unwrap();
    let board = store_a.create_board("ideas", "Ideas", 100).unwrap();
    board
        .upsert_item(
            "card-1",
            &serde_json::json!({"x": 1, "y": 2, "text": "hello"}),
            101,
        )
        .unwrap();
    store_a.save_board_doc(&board).unwrap();
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    // First sync: note docs are shared by the copied store, the vault doc
    // merges both devices' creation ops, and the board doc (local CRDT state
    // not copied) arrives as a snapshot.
    let r1 = node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();
    assert_eq!(r1.sent_batches, 2, "vault doc update + board snapshot");
    assert!(r1.received_batches >= 1, "B sends its vault doc ops");

    // Edit one note only; the delta round must carry only that doc.
    set_body(&dir_a, &note_one, "first note body changed");
    let r2 = node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();
    assert_eq!(r2.sent_batches, 1);
    assert_eq!(r2.applied_docs.len(), 0);
    assert_eq!(
        render_note_on_disk(&dir_b, &note_one),
        render_note_on_disk(&dir_a, &note_one)
    );
    assert_eq!(
        render_note_on_disk(&dir_b, &note_two),
        render_note_on_disk(&dir_a, &note_two)
    );

    // Board edit on A syncs to B (one board doc batch).
    let store_b = SyncStore::open(&dir_b).unwrap();
    let board_a = store_a.board_doc("ideas").unwrap();
    board_a
        .upsert_item(
            "card-2",
            &serde_json::json!({"x": 5, "y": 6, "text": "second"}),
            102,
        )
        .unwrap();
    store_a.save_board_doc(&board_a).unwrap();
    let r3 = node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();
    assert_eq!(r3.sent_batches, 1);
    let board_b = store_b.board_doc("ideas").unwrap();
    assert_eq!(board_b.items().len(), 2);
    assert_eq!(board_b.items()["card-2"]["text"], "second");
    assert_eq!(
        std::fs::read_to_string(dir_b.join("boards/ideas.json")).unwrap(),
        std::fs::read_to_string(dir_a.join("boards/ideas.json")).unwrap()
    );

    // Delta for a fresh edit is smaller than the full snapshot.
    let vv_a = store_a.vv_summary(&DocId::Note(note_one.clone())).unwrap();
    let vv_b = store_b.vv_summary(&DocId::Note(note_one.clone())).unwrap();
    assert!(vv_b.covers(&vv_a));
    set_body(
        &dir_a,
        &note_one,
        "first note body changed again with more words",
    );
    let delta = store_a
        .export_updates(&DocId::Note(note_one.clone()), &vv_b.to_vv())
        .unwrap();
    let snapshot = store_a
        .export_snapshot(&DocId::Note(note_one.clone()))
        .unwrap();
    assert!(!delta.is_empty());
    assert!(delta.len() < snapshot.len());
    let r4 = node_a.sync_with(&ep_a, addr_b).await.unwrap();
    assert_eq!(r4.sent_batches, 1);
    assert_eq!(
        render_note_on_disk(&dir_b, &note_one),
        render_note_on_disk(&dir_a, &note_one)
    );

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn large_batches_fragment_and_ack_per_batch() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "Vault A");
    let big_body = random_token_block(7, 60_000);
    assert!(big_body.len() > 500_000);
    let note_id = create_note(&dir_a, "Big", &big_body);
    copy_vault_dir(&dir_a, &dir_b);

    let store_a = SyncStore::open(&dir_a).unwrap();
    let snapshot = store_a
        .export_snapshot(&DocId::Note(note_id.clone()))
        .unwrap();
    assert!(
        snapshot.len() > MAX_FRAME_BYTES,
        "snapshot {} bytes should exceed one frame",
        snapshot.len()
    );

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    let report = node_a.sync_with(&ep_a, addr_b).await.unwrap();
    assert!(report.sent_batches >= 1);
    assert!(report.received_batches >= 1);
    // One batch for the big note, acked once even though fragmented.
    assert_eq!(report.acked, report.sent_batches);
    let render_a = render_note_on_disk(&dir_a, &note_id);
    let render_b = render_note_on_disk(&dir_b, &note_id);
    assert_eq!(render_a, render_b);
    assert!(render_b.contains(&big_body));

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn clock_skew_plus_minus_one_year_still_converges() {
    const YEAR_MS: i64 = 365 * 24 * 60 * 60 * 1000;
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "Vault A");
    let note_id = create_note(&dir_a, "Skew", "block one\n\nblock two");
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    // Base sync.
    node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();

    // Offline edits with wall clocks skewed one year in opposite directions.
    set_body(&dir_a, &note_id, "block one edited in future\n\nblock two");
    set_body(&dir_b, &note_id, "block one\n\nblock two edited in past");

    // Also skew metadata timestamps and force a concurrent title edit through
    // the Loro metadata map on each side.
    for (dir, skew, title) in [
        (&dir_a, YEAR_MS, "Future Title"),
        (&dir_b, -YEAR_MS, "Past Title"),
    ] {
        let store = SyncStore::open(dir).unwrap();
        let doc = store.load_note_doc(&note_id).unwrap();
        let mut meta = doc.meta().unwrap();
        meta.title = title.to_string();
        meta.updated_ms = now_ms() + skew;
        meta.updated = format!("skewed-{skew}");
        doc.write_meta(&meta).unwrap();
        store.save_note_doc(&doc).unwrap();
        store.refresh_projections().unwrap();
    }

    // One bidirectional catch-up session: both sides send and receive their
    // skewed edits in the same round.
    node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();

    let render_a = render_note_on_disk(&dir_a, &note_id);
    let render_b = render_note_on_disk(&dir_b, &note_id);
    assert_eq!(render_a, render_b, "clock skew must not split convergence");
    assert!(
        render_a.contains("block one edited in future"),
        "{render_a}"
    );
    assert!(render_a.contains("block two edited in past"), "{render_a}");
    // The concurrent title writes converge to one deterministic value on both.
    let store_a = SyncStore::open(&dir_a).unwrap();
    let store_b = SyncStore::open(&dir_b).unwrap();
    let title_a = store_a
        .load_note_doc(&note_id)
        .unwrap()
        .meta()
        .unwrap()
        .title;
    let title_b = store_b
        .load_note_doc(&note_id)
        .unwrap()
        .meta()
        .unwrap()
        .title;
    assert_eq!(title_a, title_b);
    assert!(title_a == "Future Title" || title_a == "Past Title");
    // Version vectors agree after the second round.
    let vv_a = store_a.vv_summary(&DocId::Note(note_id.clone())).unwrap();
    let vv_b = store_b.vv_summary(&DocId::Note(note_id.clone())).unwrap();
    assert!(vv_a.covers(&vv_b) && vv_b.covers(&vv_a));

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn status_state_machine_offline_error_synced() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let dir_c = tmp.path().join("c");
    let _ = init_vault(&dir_a, "A");
    create_note(&dir_a, "Note", "body");
    copy_vault_dir(&dir_a, &dir_b);
    let _ = init_vault(&dir_c, "Other Vault");
    create_note(&dir_c, "Other", "other body");

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let node_c = make_node(&dir_c);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let ep_c = bind(&node_c).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let addr_c = SyncNode::local_endpoint_addr(&ep_c);
    let server_b = node_b.spawn_server(&ep_b);
    let server_c = node_c.spawn_server(&ep_c);

    assert_eq!(node_a.status().vault_status().state, SyncState::Offline);

    // Unreachable peer -> offline with error message.
    let dir_dead = tmp.path().join("unused");
    let _ = init_vault(&dir_dead, "Dead");
    let dead_ep = bind(&make_node(&dir_dead)).await;
    let dead_addr = SyncNode::local_endpoint_addr(&dead_ep);
    dead_ep.close().await;
    let err = node_a.sync_with(&ep_a, dead_addr).await.unwrap_err();
    assert!(matches!(err, SyncError::Transport(_)), "{err:?}");
    let st = node_a.status().vault_status();
    assert_eq!(st.state, SyncState::Offline);
    assert!(st.last_error.is_some());

    // Different vault -> protocol error state.
    let err = node_a.sync_with(&ep_a, addr_c).await.unwrap_err();
    assert!(matches!(err, SyncError::Protocol(_)), "{err:?}");
    let st = node_a.status().vault_status();
    assert_eq!(st.state, SyncState::Error);
    assert!(st
        .last_error
        .as_deref()
        .unwrap_or("")
        .contains("vault mismatch"));

    // Valid peer recovers to synced.
    node_a.sync_with(&ep_a, addr_b).await.unwrap();
    let st = node_a.status().vault_status();
    assert_eq!(st.state, SyncState::Synced);
    assert!(st.last_synced_ms.is_some());
    assert_eq!(st.last_error, None);
    let doc_status = node_a.status().doc_status(&DocId::Vault);
    assert_eq!(doc_status.state, SyncState::Synced);

    ep_a.close().await;
    dead_ep.close().await;
    ep_b.close().await;
    ep_c.close().await;
    server_b.abort();
    server_c.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn live_updates_stream_and_catchup_heals() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "A");
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    // Live session from A to B in the background.
    let node_a_live = Arc::clone(&node_a);
    let ep_a_live = ep_a.clone();
    let addr_b_live = addr_b.clone();
    let live_task = tokio::spawn(async move {
        node_a_live
            .live_sync(&ep_a_live, addr_b_live, Duration::from_millis(1500))
            .await
    });

    tokio::time::sleep(Duration::from_millis(250)).await;
    let streamed = create_note(&dir_a, "Streamed", "arrived during live session");

    // B should receive the new note without any catch-up round from A.
    let mut received = false;
    for _ in 0..80 {
        if SyncStore::open(&dir_b)
            .ok()
            .and_then(|s| s.load_note_doc(&streamed).ok())
            .is_some()
        {
            received = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(received, "live session should stream the new note to B");
    assert_eq!(
        render_note_on_disk(&dir_b, &streamed),
        render_note_on_disk(&dir_a, &streamed)
    );

    let live_report = live_task.await.unwrap().unwrap();
    assert!(live_report.live);
    assert!(live_report.sent_batches >= 1);

    // Simulate a lost update after the live window closed: both sides edit
    // offline, then one catch-up round heals without user action.
    set_body(&dir_a, &streamed, "edited on A after live window");
    create_note(&dir_b, "B Note", "created on B offline");
    let heal = node_a.sync_with(&ep_a, addr_b).await.unwrap();
    assert!(heal.sent_batches >= 1);
    assert!(heal.received_batches >= 1);
    let notes_a: Vec<String> = open_vault(&dir_a)
        .list_notes()
        .unwrap()
        .into_iter()
        .map(|n| n.title)
        .collect();
    let notes_b: Vec<String> = open_vault(&dir_b)
        .list_notes()
        .unwrap()
        .into_iter()
        .map(|n| n.title)
        .collect();
    assert_eq!(notes_a, notes_b);
    assert!(notes_a.contains(&"B Note".to_string()));
    assert_eq!(
        render_note_on_disk(&dir_a, &streamed),
        render_note_on_disk(&dir_b, &streamed)
    );

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn catchup_loop_heals_automatically() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "A");
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);

    let shutdown = std::sync::Arc::new(tokio::sync::Notify::new());
    let loop_handle = {
        let node = Arc::clone(&node_a);
        let ep = ep_a.clone();
        let addr = addr_b.clone();
        let sd = Arc::clone(&shutdown);
        tokio::spawn(async move {
            node.run_catchup_loop(&ep, vec![addr], Duration::from_millis(80), sd)
                .await;
        })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    let note_id = create_note(&dir_a, "Loop Note", "arrives via the catch-up loop");
    let mut received = false;
    for _ in 0..200 {
        if SyncStore::open(&dir_b)
            .ok()
            .and_then(|s| s.load_note_doc(&note_id).ok())
            .is_some()
        {
            received = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        received,
        "periodic catch-up round should replicate the note"
    );
    assert_eq!(
        render_note_on_disk(&dir_b, &note_id),
        render_note_on_disk(&dir_a, &note_id)
    );

    // Stop the loop before reading the vault status: the loop only breaks
    // between rounds, so any round in flight (which leaves the vault Syncing)
    // finishes and marks the vault Synced before the handle returns.
    shutdown.notify_one();
    tokio::time::timeout(Duration::from_secs(10), loop_handle)
        .await
        .expect("catch-up loop should stop")
        .expect("catch-up loop task should not panic");
    let status = node_a.status().vault_status();
    assert_eq!(status.state, SyncState::Synced);
    assert!(status.last_synced_ms.is_some());
    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tombstones_are_sticky_and_late_writes_lose() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "A");
    let note_id = create_note(&dir_a, "Doomed", "will be deleted");
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_a = SyncNode::local_endpoint_addr(&ep_a);
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_a = node_a.spawn_server(&ep_a);
    let server_b = node_b.spawn_server(&ep_b);

    node_a.sync_with(&ep_a, addr_b.clone()).await.unwrap();

    // A deletes through the app (sticky tombstone); B edits the same note
    // while offline, unaware of the deletion.
    {
        let mut vault = open_vault(&dir_a);
        vault.delete_note(&note_id).unwrap();
    }
    let store_a = SyncStore::open(&dir_a).unwrap();
    assert_eq!(store_a.ingest_local_tombstones().unwrap(), 1);
    assert!(store_a.vault_doc().unwrap().is_tombstoned(&note_id));

    set_body(&dir_b, &note_id, "late edit on B");
    let old_snapshot_b = SyncStore::open(&dir_b)
        .unwrap()
        .export_snapshot(&DocId::Note(note_id.clone()))
        .unwrap();

    // B dials A: B sends its late note update, A sends the vault tombstone.
    let report = node_b.sync_with(&ep_b, addr_a.clone()).await.unwrap();
    assert!(report
        .permission_denied
        .contains(&DocId::Note(note_id.clone())));

    // Both sides converge on absence + tombstone.
    for dir in [&dir_a, &dir_b] {
        let store = SyncStore::open(dir).unwrap();
        assert!(store.vault_doc().unwrap().is_tombstoned(&note_id));
        assert!(store.core_tombstones().unwrap().contains_key(&note_id));
        assert!(!store.note_ids().unwrap().contains(&note_id));
        assert!(store.load_note_doc(&note_id).is_err());
        let notes: Vec<String> = open_vault(dir)
            .list_notes()
            .unwrap()
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert!(!notes.contains(&note_id));
    }

    // Sticky: a resurrected late write is rejected even when applied directly.
    let store_b = SyncStore::open(&dir_b).unwrap();
    let status = store_b
        .import_bytes(&DocId::Note(note_id.clone()), &old_snapshot_b)
        .unwrap();
    assert_eq!(status, AckStatus::PermissionDenied);
    assert!(store_b.load_note_doc(&note_id).is_err());

    // Tombstone survives further sync rounds.
    node_a.sync_with(&ep_a, addr_b).await.unwrap();
    assert!(SyncStore::open(&dir_b)
        .unwrap()
        .vault_doc()
        .unwrap()
        .is_tombstoned(&note_id));

    ep_a.close().await;
    ep_b.close().await;
    server_a.abort();
    server_b.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn search_and_graph_index_are_derived_and_rebuildable() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "A");
    let target = create_note(&dir_a, "Target Note", "contains zebra-quartz marker");
    let source = create_note(
        &dir_a,
        "Source Note",
        "links to [[Target Note]] for context",
    );
    copy_vault_dir(&dir_a, &dir_b);

    let node_a = make_node(&dir_a);
    let node_b = make_node(&dir_b);
    let ep_a = bind(&node_a).await;
    let ep_b = bind(&node_b).await;
    let addr_b = SyncNode::local_endpoint_addr(&ep_b);
    let server_b = node_b.spawn_server(&ep_b);
    node_a.sync_with(&ep_a, addr_b).await.unwrap();

    let mut vault_b = open_vault(&dir_b);
    let hits_before = vault_b.search("zebra-quartz", 10).unwrap();
    assert_eq!(hits_before.len(), 1);
    assert_eq!(hits_before[0].note_id, target);
    let graph_before = vault_b.graph().unwrap();
    assert_eq!(graph_before.nodes.len(), 2);
    assert!(graph_before
        .edges
        .iter()
        .any(|e| e.from == source && e.to == target));
    drop(vault_b);

    // The derived index lives outside the vault and is never synced: wipe it
    // and rebuild from the synced documents.
    let state_dir = dir_b.join(".aswattha/state");
    std::fs::remove_dir_all(&state_dir).unwrap();
    let mut vault_b = open_vault(&dir_b);
    let hits_after = vault_b.search("zebra-quartz", 10).unwrap();
    assert_eq!(
        hits_after.iter().map(|h| &h.note_id).collect::<Vec<_>>(),
        hits_before.iter().map(|h| &h.note_id).collect::<Vec<_>>()
    );
    assert_eq!(vault_b.graph().unwrap(), graph_before);

    // Docs synced are exactly vault + notes + boards, never an index doc.
    let doc_ids = SyncStore::open(&dir_a).unwrap().doc_ids().unwrap();
    assert!(doc_ids.iter().all(|d| !d.key().contains("index")));
    assert_eq!(doc_ids.len(), 3);

    ep_a.close().await;
    ep_b.close().await;
    server_b.abort();
}
