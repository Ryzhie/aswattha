mod common;

use std::path::Path;
use std::process::Command;

use aswattha_sync::*;
use common::*;
use tempfile::TempDir;

const PASSPHRASE: &str = "correct horse battery staple";

fn run_git(dir: &Path, args: &[&str]) -> (bool, Vec<u8>, Vec<u8>) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    (out.status.success(), out.stdout, out.stderr)
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let (ok, stdout, stderr) = run_git(dir, args);
    assert!(
        ok,
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&stderr)
    );
    String::from_utf8_lossy(&stdout).to_string()
}

fn git_bare_out(bare: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("--git-dir")
        .arg(bare)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git --git-dir {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn git_bare_bytes(bare: &Path, args: &[&str]) -> Vec<u8> {
    let out = Command::new("git")
        .arg("--git-dir")
        .arg(bare)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git --git-dir {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

fn git_bare_ok(bare: &Path, args: &[&str]) -> bool {
    Command::new("git")
        .arg("--git-dir")
        .arg(bare)
        .args(args)
        .output()
        .unwrap()
        .status
        .success()
}

fn configure_identity(dir: &Path) {
    git_out(dir, &["config", "user.name", "Aswattha Test"]);
    git_out(dir, &["config", "user.email", "test@aswattha.local"]);
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn bridge_push_pull_conflict_tombstone_and_index_on_bare_repo() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("remote.git");
    let dir_a = tmp.path().join("device-a");
    let dir_b = tmp.path().join("device-b");
    init_bare_repo(&bare, "main").unwrap();
    let bare_url = bare.to_string_lossy().to_string();

    // ----- device A: create vault, keys, notes, board, push -----
    let _ = init_vault(&dir_a, "Bridge Vault");
    let store_a = SyncStore::open(&dir_a).unwrap();
    let identity_a =
        DeviceIdentity::load_or_create(&store_a.local_dir(), "device-a", now_ms()).unwrap();
    let ring_a = init_vault_keys(&store_a, &identity_a, PASSPHRASE, now_ms(), Some(8)).unwrap();
    let key_a = ring_a.current_key().unwrap();
    let key_a_hex = key_a.to_hex();
    let phrase_beta = unique_phrase("beta");
    let phrase_a_new = unique_phrase("a-new");
    let phrase_b_new = unique_phrase("b-new");

    let note_x = create_note(&dir_a, "Alpha Note", "alpha body one\n\nalpha body two");
    let note_y = create_note(&dir_a, "Beta Note", &format!("beta body {phrase_beta}"));
    let beta_path = note_path(&dir_a, &note_y);
    let alpha_path = note_path(&dir_a, &note_x);
    let board = store_a.create_board("ideas", "Ideas", now_ms()).unwrap();
    board
        .upsert_item(
            "card-1",
            &serde_json::json!({"x": 10, "y": 20, "text": "board card"}),
            now_ms(),
        )
        .unwrap();
    store_a.save_board_doc(&board).unwrap();

    init_repo(&dir_a, &bare_url, "main").unwrap();
    configure_identity(&dir_a);
    let bridge_a = GitBridge::open(&dir_a, "origin", "main").unwrap();
    let push1 = bridge_a.push().unwrap();
    assert!(push1.pushed && !push1.up_to_date);
    assert_eq!(push1.attempts, 1);
    assert_eq!(push1.bundle_seq, Some(1));

    // Committed content: readable markdown + encrypted bundle + envelopes +
    // plaintext manifest; never machine state or sidecars.
    let tracked = git_out(&dir_a, &["ls-files"]);
    for expected in [
        "notes/",
        ".aswattha/manifest.json",
        ".aswattha/README.md",
        ".aswattha/sync/bundles/bundle-000001.age",
        ".aswattha/sync/keys/recovery.age",
        "boards/ideas.json",
        &format!(".aswattha/sync/keys/device-{}.age", identity_a.device_id),
    ] {
        assert!(
            tracked.contains(expected),
            "missing {expected} in tracked files:\n{tracked}"
        );
    }
    for forbidden in [
        ".aswattha/store/",
        ".aswattha/sync/local/",
        ".aswattha/vault.json",
        ".aswattha/tombstones.json",
        "index.sqlite",
        ".md.json",
        "vault.loro",
    ] {
        assert!(
            !tracked.contains(forbidden),
            "forbidden {forbidden} in tracked files:\n{tracked}"
        );
    }

    // Readable markdown contains the phrase; ciphertext and manifest do not.
    let beta_md = std::fs::read(dir_a.join(&beta_path)).unwrap();
    assert!(contains_bytes(&beta_md, phrase_beta.as_bytes()));
    let bundle1 = std::fs::read(dir_a.join(".aswattha/sync/bundles/bundle-000001.age")).unwrap();
    assert!(
        !contains_bytes(&bundle1, phrase_beta.as_bytes()),
        "bundle leaked note text"
    );
    assert!(
        !contains_bytes(&bundle1, key_a_hex.as_bytes()),
        "bundle leaked key"
    );
    let manifest_text = std::fs::read_to_string(dir_a.join(".aswattha/manifest.json")).unwrap();
    assert!(!manifest_text.contains(&key_a_hex));
    assert!(!manifest_text.contains(&phrase_beta));
    let manifest1 = Manifest::load(&dir_a.join(".aswattha/manifest.json"))
        .unwrap()
        .unwrap();
    assert_eq!(manifest1.vault_id, store_a.vault_id());
    assert_eq!(manifest1.key_epoch, 1);
    assert_eq!(manifest1.bundles.len(), 1);
    assert_eq!(manifest1.active_devices().len(), 1);
    let msg = git_out(&dir_a, &["log", "-1", "--pretty=%s"]);
    assert!(msg.trim().starts_with("aswattha sync ("), "{msg}");
    assert!(msg.contains(&identity_a.short_id()));

    // ----- device B: clone + bootstrap from passphrase alone -----
    clone_repo(&bare_url, &dir_b).unwrap();
    configure_identity(&dir_b);
    let bad_dir = tmp.path().join("device-bad");
    clone_repo(&bare_url, &bad_dir).unwrap();
    let bad = bootstrap_from_repo(&bad_dir, "wrong passphrase", "bad", now_ms());
    assert!(matches!(bad, Err(SyncError::Crypto(_))), "{bad:?}");

    let boot = bootstrap_from_repo(&dir_b, PASSPHRASE, "device-b", now_ms()).unwrap();
    assert_eq!(boot.imported_bundles, vec![1]);
    assert_eq!(boot.vault_id, store_a.vault_id());
    assert_eq!(boot.epoch, 1);
    assert_eq!(boot.vault_name, "Bridge Vault");
    assert_eq!(
        render_note_on_disk(&dir_b, &note_x),
        render_note_on_disk(&dir_a, &note_x)
    );
    assert_eq!(
        render_note_on_disk(&dir_b, &note_y),
        render_note_on_disk(&dir_a, &note_y)
    );
    let store_b = SyncStore::open(&dir_b).unwrap();
    assert_eq!(store_b.vault_id(), store_a.vault_id());
    assert_eq!(
        store_b.board_doc("ideas").unwrap().items()["card-1"]["text"],
        "board card"
    );
    let identity_b = DeviceIdentity::load(&store_b.local_dir()).unwrap().unwrap();
    let mut vault_b = open_vault(&dir_b);
    assert_eq!(vault_b.search(&phrase_beta, 5).unwrap().len(), 1);
    drop(vault_b);

    // ----- B edits and pushes (bundle 2) -----
    set_body(
        &dir_b,
        &note_x,
        "alpha body one\n\nalpha body two edited on B",
    );
    let note_b_new = create_note(
        &dir_b,
        "Gamma from B",
        &format!("gamma body {phrase_b_new}"),
    );
    let bridge_b = GitBridge::open(&dir_b, "origin", "main").unwrap();
    let push2 = bridge_b.push().unwrap();
    assert!(push2.pushed);
    assert_eq!(push2.attempts, 1);
    assert_eq!(push2.bundle_seq, Some(2));
    let sha_b = git_bare_out(&bare, &["rev-parse", "main"])
        .trim()
        .to_string();
    let tracked_b = git_bare_out(&bare, &["ls-tree", "-r", "--name-only", "main"]);
    assert!(tracked_b.contains(&format!(
        ".aswattha/sync/keys/device-{}.age",
        identity_b.device_id
    )));

    // ----- A edits concurrently offline and pushes (conflict -> CRDT merge) -----
    set_body(
        &dir_a,
        &note_x,
        "alpha body one edited on A\n\nalpha body two",
    );
    let note_a_new = create_note(
        &dir_a,
        "Delta from A",
        &format!("delta body {phrase_a_new}"),
    );
    let push3 = bridge_a.push().unwrap();
    assert!(push3.pushed);
    assert!(push3.merged_remote, "A had to merge B's remote commit");
    assert!(push3.imported_bundles.contains(&2));
    assert!(push3.attempts <= 2);
    assert_eq!(push3.bundle_seq, Some(3));

    // Never force-pushed: B's commit is an ancestor of the new tip and the
    // history contains a merge commit whose tree is the CRDT merge.
    assert!(git_bare_ok(
        &bare,
        &["merge-base", "--is-ancestor", &sha_b, "main"]
    ));
    let merges = git_bare_out(&bare, &["log", "--merges", "--format=%H", "main"]);
    assert!(!merges.trim().is_empty(), "expected a merge commit");
    let remote_alpha = git_bare_out(&bare, &["show", &format!("main:{alpha_path}")]);
    assert!(remote_alpha.contains("edited on A"), "{remote_alpha}");
    assert!(remote_alpha.contains("edited on B"), "{remote_alpha}");
    let manifest3: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    let seqs: Vec<u64> = manifest3.bundles.iter().map(|b| b.seq).collect();
    assert_eq!(seqs, vec![1, 2, 3]);
    assert_eq!(manifest3.active_devices().len(), 2);
    assert_eq!(manifest3.key_epoch, 1);

    // ----- B pulls: fast-forward + bundle import, byte-identical projection -----
    let pull_b = bridge_b.pull().unwrap();
    assert!(pull_b.fetched);
    assert!(pull_b.fast_forwarded);
    assert!(pull_b.imported_bundles.contains(&3));
    assert!(pull_b.skipped_bundles.is_empty());
    assert_eq!(
        render_note_on_disk(&dir_b, &note_x),
        render_note_on_disk(&dir_a, &note_x)
    );
    assert_eq!(
        note_markdown(&dir_b, &note_x),
        note_markdown(&dir_a, &note_x)
    );
    let store_b = SyncStore::open(&dir_b).unwrap();
    assert!(store_b.note_ids().unwrap().contains(&note_a_new));
    assert_eq!(
        render_note_on_disk(&dir_b, &note_b_new),
        render_note_on_disk(&dir_a, &note_b_new)
    );
    // Derived index rebuilt locally after wiping state dir matches.
    let mut vault_b = open_vault(&dir_b);
    let hits_before = vault_b.search(&phrase_a_new, 5).unwrap();
    assert_eq!(hits_before.len(), 1);
    let graph_before = vault_b.graph().unwrap();
    drop(vault_b);
    std::fs::remove_dir_all(dir_b.join(".aswattha/state")).unwrap();
    let mut vault_b = open_vault(&dir_b);
    assert_eq!(
        vault_b
            .search(&phrase_a_new, 5)
            .unwrap()
            .iter()
            .map(|h| h.note_id.clone())
            .collect::<Vec<_>>(),
        hits_before
            .iter()
            .map(|h| h.note_id.clone())
            .collect::<Vec<_>>()
    );
    assert_eq!(vault_b.graph().unwrap(), graph_before);
    drop(vault_b);

    // ----- sticky deletion propagates through the bridge -----
    let old_snapshot_y = SyncStore::open(&dir_b)
        .unwrap()
        .export_snapshot(&DocId::Note(note_y.clone()))
        .unwrap();
    {
        let mut vault_a = open_vault(&dir_a);
        vault_a.delete_note(&note_y).unwrap();
    }
    let push4 = bridge_a.push().unwrap();
    assert!(push4.pushed);
    assert_eq!(push4.bundle_seq, Some(4));
    let remote_files = git_bare_out(&bare, &["ls-tree", "-r", "--name-only", "main"]);
    assert!(
        !remote_files.contains(&beta_path),
        "deleted note still in repo tree"
    );
    let manifest4: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    assert_eq!(manifest4.bundles.len(), 4);

    let pull_b2 = bridge_b.pull().unwrap();
    assert!(pull_b2.fast_forwarded);
    assert!(pull_b2.imported_bundles.contains(&4));
    assert!(!dir_b.join(&beta_path).exists());
    let store_b = SyncStore::open(&dir_b).unwrap();
    assert!(store_b.vault_doc().unwrap().is_tombstoned(&note_y));
    assert!(store_b.core_tombstones().unwrap().contains_key(&note_y));
    assert!(!store_b.note_ids().unwrap().contains(&note_y));
    assert_eq!(
        store_b
            .import_bytes(&DocId::Note(note_y.clone()), &old_snapshot_y)
            .unwrap(),
        AckStatus::PermissionDenied
    );
    let vault_b_ids: Vec<String> = open_vault(&dir_b)
        .list_notes()
        .unwrap()
        .into_iter()
        .map(|n| n.id)
        .collect();
    assert!(!vault_b_ids.contains(&note_y));
    assert!(vault_b_ids.contains(&note_a_new));
}

#[test]
fn push_retries_after_rejection_without_force() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("remote.git");
    let dir_a = tmp.path().join("device-a");
    init_bare_repo(&bare, "main").unwrap();
    let bare_url = bare.to_string_lossy().to_string();

    let _ = init_vault(&dir_a, "Reject Vault");
    let store_a = SyncStore::open(&dir_a).unwrap();
    let identity_a =
        DeviceIdentity::load_or_create(&store_a.local_dir(), "device-a", now_ms()).unwrap();
    let _ = init_vault_keys(&store_a, &identity_a, PASSPHRASE, now_ms(), Some(8)).unwrap();
    let note_id = create_note(&dir_a, "Note", "retry me");
    init_repo(&dir_a, &bare_url, "main").unwrap();
    configure_identity(&dir_a);

    // A pre-receive hook rejects the first push attempt only, simulating a
    // non-fast-forward race without needing a second process.
    let counter = tmp.path().join("reject-once");
    let hook = bare.join("hooks/pre-receive");
    std::fs::write(
        &hook,
        format!(
            "#!/bin/sh\nif [ ! -f '{}' ]; then\n  echo 1 > '{}'\n  echo 'simulated non-fast-forward race' >&2\n  exit 1\nfi\nexit 0\n",
            counter.display(),
            counter.display()
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let bridge_a = GitBridge::open(&dir_a, "origin", "main").unwrap();
    let outcome = bridge_a.push().unwrap();
    assert!(outcome.pushed);
    assert_eq!(outcome.attempts, 2, "first push rejected, retry succeeded");
    assert_eq!(outcome.bundle_seq, Some(1));
    assert_eq!(outcome.commit, None, "retry only pushed the earlier commit");
    assert!(counter.exists());
    let manifest: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    assert_eq!(manifest.bundles.len(), 1);
    assert!(git_bare_ok(
        &bare,
        &["cat-file", "-e", "main:notes/note.md"]
    ));
    assert_eq!(
        render_note_on_disk(&dir_a, &note_id),
        git_bare_out(&bare, &["show", "main:notes/note.md"])
    );

    // A second push with nothing new is a no-op (no empty sync commits).
    let again = bridge_a.push().unwrap();
    assert!(!again.pushed);
    assert!(again.up_to_date);
    assert_eq!(again.attempts, 1);
    let log_count = git_bare_out(&bare, &["rev-list", "--count", "main"])
        .trim()
        .parse::<u32>()
        .unwrap();
    assert_eq!(log_count, 1);
}

#[test]
fn revocation_rotates_key_and_fresh_device_recovers() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("remote.git");
    let dir_a = tmp.path().join("device-a");
    let dir_b = tmp.path().join("device-b");
    let dir_c = tmp.path().join("device-c");
    init_bare_repo(&bare, "main").unwrap();
    let bare_url = bare.to_string_lossy().to_string();

    // ----- A: vault, keys, note, first push -----
    let _ = init_vault(&dir_a, "Rotate Vault");
    let store_a = SyncStore::open(&dir_a).unwrap();
    let identity_a =
        DeviceIdentity::load_or_create(&store_a.local_dir(), "device-a", now_ms()).unwrap();
    let ring_a1 = init_vault_keys(&store_a, &identity_a, PASSPHRASE, now_ms(), Some(8)).unwrap();
    let key_epoch1 = ring_a1.current_key().unwrap();
    let note_id = create_note(&dir_a, "Keep", "epoch one content");
    init_repo(&dir_a, &bare_url, "main").unwrap();
    configure_identity(&dir_a);
    let bridge_a = GitBridge::open(&dir_a, "origin", "main").unwrap();
    let push1 = bridge_a.push().unwrap();
    assert!(push1.pushed);
    assert_eq!(push1.bundle_seq, Some(1));

    // ----- B: clone + bootstrap, edit, push (bundle 2) -----
    clone_repo(&bare_url, &dir_b).unwrap();
    configure_identity(&dir_b);
    let boot_b = bootstrap_from_repo(&dir_b, PASSPHRASE, "device-b", now_ms()).unwrap();
    assert_eq!(boot_b.imported_bundles, vec![1]);
    let store_b = SyncStore::open(&dir_b).unwrap();
    let identity_b = DeviceIdentity::load(&store_b.local_dir()).unwrap().unwrap();
    let ring_b = KeyRing::load(&store_b.local_dir().join("keyring.json"))
        .unwrap()
        .unwrap();
    assert_eq!(ring_b.current_key().unwrap(), key_epoch1);
    set_body(&dir_b, &note_id, "epoch one content edited by B");
    let bridge_b = GitBridge::open(&dir_b, "origin", "main").unwrap();
    let push2 = bridge_b.push().unwrap();
    assert!(push2.pushed);
    assert_eq!(push2.bundle_seq, Some(2));

    // A pulls B's edit.
    let pull_a = bridge_a.pull().unwrap();
    assert!(pull_a.imported_bundles.contains(&2));
    assert!(render_note_on_disk(&dir_a, &note_id).contains("edited by B"));

    // ----- A revokes B: key rotation + snapshot bundle under epoch 2 -----
    let out_revoke = bridge_a
        .revoke_device_and_push(&identity_b.device_id, PASSPHRASE, now_ms(), Some(8))
        .unwrap();
    assert!(out_revoke.pushed);
    assert_eq!(out_revoke.bundle_seq, Some(3));

    let manifest_after: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    assert_eq!(manifest_after.key_epoch, 2);
    let rec_b = manifest_after
        .devices
        .iter()
        .find(|d| d.device_id == identity_b.device_id)
        .unwrap();
    assert!(rec_b.revoked_at_ms.is_some());
    assert!(manifest_after
        .active_devices()
        .iter()
        .all(|d| d.device_id != identity_b.device_id));
    let bundle3 = manifest_after.bundles.iter().find(|b| b.seq == 3).unwrap();
    assert_eq!(bundle3.epoch, 2);
    assert!(
        bundle3.docs.values().all(|d| d.kind == BatchKind::Snapshot),
        "rotation bundle must carry full snapshots"
    );
    let tracked = git_bare_out(&bare, &["ls-tree", "-r", "--name-only", "main"]);
    assert!(!tracked.contains(&format!("device-{}.age", identity_b.device_id)));
    assert!(tracked.contains(&format!("device-{}.age", identity_a.device_id)));
    assert!(tracked.contains("recovery.age"));
    assert!(!store_a
        .keys_dir()
        .join(format!("device-{}.age", identity_b.device_id))
        .exists());

    // Recovery copy now wraps the new epoch key, different from epoch 1.
    let recovery_bytes = std::fs::read(store_a.keys_dir().join("recovery.age")).unwrap();
    let recovery_payload = unwrap_recovery(PASSPHRASE, &recovery_bytes).unwrap();
    assert_eq!(recovery_payload.epoch, 2);
    let key_epoch2 = recovery_payload.key().unwrap();
    assert_ne!(key_epoch2, key_epoch1);

    // A edits after rotation and pushes a delta bundle under epoch 2.
    set_body(&dir_a, &note_id, "epoch two content after rotation");
    let push4 = bridge_a.push().unwrap();
    assert!(push4.pushed);
    assert_eq!(push4.bundle_seq, Some(4));
    let manifest_after2: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    let bundle4 = manifest_after2.bundles.iter().find(|b| b.seq == 4).unwrap();
    assert_eq!(bundle4.epoch, 2);

    // ----- revoked B cannot read new bundles; old data stays readable -----
    let pull_b = bridge_b.pull().unwrap();
    assert!(pull_b.skipped_bundles.contains(&3));
    assert!(pull_b.skipped_bundles.contains(&4));
    assert!(!pull_b.fast_forwarded);
    assert!(pull_b.imported_bundles.is_empty());
    assert!(render_note_on_disk(&dir_b, &note_id).contains("edited by B"));
    assert!(!render_note_on_disk(&dir_b, &note_id).contains("epoch two content after rotation"));
    // Direct decryption checks: epoch-1 key reads old bundle 1, not new bundle 4.
    let bundle1_ct = git_bare_bytes(
        &bare,
        &["show", "main:.aswattha/sync/bundles/bundle-000001.age"],
    );
    let old = decrypt_sync_bundle(
        &ring_b.key(1).unwrap(),
        &store_a.vault_id(),
        1,
        1,
        &bundle1_ct,
    )
    .unwrap();
    assert_eq!(old.seq, 1);
    let bundle4_ct = git_bare_bytes(
        &bare,
        &["show", "main:.aswattha/sync/bundles/bundle-000004.age"],
    );
    assert!(decrypt_sync_bundle(
        &ring_b.key(1).unwrap(),
        &store_a.vault_id(),
        2,
        4,
        &bundle4_ct,
    )
    .is_err());
    assert!(ring_b.key(2).is_err());

    // ----- fresh device C: clone + passphrase alone, epoch-2 state -----
    clone_repo(&bare_url, &dir_c).unwrap();
    configure_identity(&dir_c);
    let boot_c = bootstrap_from_repo(&dir_c, PASSPHRASE, "device-c", now_ms()).unwrap();
    assert_eq!(boot_c.epoch, 2);
    assert!(boot_c.skipped_bundles.contains(&1));
    assert!(boot_c.skipped_bundles.contains(&2));
    assert!(boot_c.imported_bundles.contains(&3));
    assert!(boot_c.imported_bundles.contains(&4));
    let render_c = render_note_on_disk(&dir_c, &note_id);
    assert!(
        render_c.contains("epoch two content after rotation"),
        "{render_c}"
    );
    let mut vault_c = open_vault(&dir_c);
    assert_eq!(vault_c.list_notes().unwrap().len(), 1);
    drop(vault_c);

    // C can push; A pulls and sees C registered + envelope published.
    let store_c = SyncStore::open(&dir_c).unwrap();
    let identity_c = DeviceIdentity::load(&store_c.local_dir()).unwrap().unwrap();
    let bridge_c = GitBridge::open(&dir_c, "origin", "main").unwrap();
    let push_c = bridge_c.push().unwrap();
    assert!(push_c.pushed);
    assert_eq!(push_c.bundle_seq, Some(5));
    let manifest5: Manifest = serde_json::from_str(&git_bare_out(
        &bare,
        &["show", "main:.aswattha/manifest.json"],
    ))
    .unwrap();
    assert!(manifest5
        .active_devices()
        .iter()
        .any(|d| d.device_id == identity_c.device_id));
    assert_eq!(manifest5.key_epoch, 2);
    let env_c = git_bare_bytes(
        &bare,
        &[
            "show",
            &format!(
                "main:.aswattha/sync/keys/device-{}.age",
                identity_c.device_id
            ),
        ],
    );
    let payload_c = unwrap_with_identity(&identity_c.pq_identity().unwrap(), &env_c).unwrap();
    assert_eq!(payload_c.epoch, 2);
    assert_eq!(payload_c.key().unwrap(), key_epoch2);

    let pull_a2 = bridge_a.pull().unwrap();
    assert!(pull_a2.imported_bundles.contains(&5));
    let vault_a = store_a.vault_doc().unwrap();
    assert!(vault_a.device(&identity_c.device_id).is_some());
    assert_eq!(vault_a.key_epoch(), 2);
}
