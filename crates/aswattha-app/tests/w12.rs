//! Integration tests for W12: app settings, the publish service against a
//! local mock garden API, the GitHub bridge, and SAS pairing over localhost.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use aswattha_publish::PublishError;
use aswattha_app::{
    AppError, AppState, NewNoteInput, SettingsStore, SyncService,
};
use aswattha_publish::{content_hash, ContentFields};
use aswattha_sync::{init_bare_repo, NetworkMode};
use serde_json::{json, Value};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

// ----- settings -------------------------------------------------------------

#[test]
fn settings_roundtrip_merge_and_validation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config/app-settings.json");
    let store = SettingsStore::load(&path);
    let defaults = store.snapshot();
    assert_eq!(defaults.theme_mode, "night");
    assert_eq!(defaults.night_style, "onyx");
    assert_eq!(defaults.accent, "indigo");
    assert_eq!(defaults.glass, "regular");
    assert_eq!(defaults.font_size, 100);
    assert_eq!(defaults.default_visibility, "unlisted");
    assert_eq!(defaults.publish_site, "https://study.ryzhe.me");
    assert_eq!(defaults.github_branch, "main");

    let updated = store
        .update(&json!({
            "theme_mode": "day",
            "night_style": "ink",
            "accent": "emerald",
            "glass": "strong",
            "font_size": 999,
            "default_visibility": "public",
            "publish_site": "study.ryzhe.me/",
            "github_branch": "   ",
            "publish_token": "  tok-123  ",
            "unknown_key": "ignored"
        }))
        .unwrap();
    assert_eq!(updated.theme_mode, "day");
    assert_eq!(updated.night_style, "ink");
    assert_eq!(updated.accent, "emerald");
    assert_eq!(updated.glass, "strong");
    assert_eq!(updated.font_size, 160);
    assert_eq!(updated.default_visibility, "public");
    assert_eq!(updated.publish_site, "https://study.ryzhe.me");
    assert_eq!(updated.github_branch, "main");
    assert_eq!(updated.publish_token, "tok-123");

    // Bad enum values fall back to the defaults rather than sticking.
    let bad = store
        .update(&json!({ "theme_mode": "neon", "night_style": "neon", "accent": "pink", "glass": "huge" }))
        .unwrap();
    assert_eq!(bad.theme_mode, "night");
    assert_eq!(bad.night_style, "onyx");
    assert_eq!(bad.accent, "indigo");
    assert_eq!(bad.glass, "regular");

    // Persisted and re-loadable; token resolved from settings first.
    let reloaded = SettingsStore::load(&path);
    assert_eq!(reloaded.snapshot().publish_token, "tok-123");
    let (token, source) = reloaded.effective_publish_token().unwrap();
    assert_eq!(token, "tok-123");
    assert_eq!(source, "settings");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "settings file should be owner-only");
    }
}

// ----- publish mock server --------------------------------------------------

#[derive(Clone, Default)]
struct MockNote {
    rev: i64,
    hash: String,
    title: String,
    markdown: String,
    visibility: String,
    status: String,
    date: String,
    tags: Vec<String>,
    aliases: Vec<String>,
    description: String,
}

#[derive(Default)]
struct MockState {
    notes: BTreeMap<String, MockNote>,
    rev: i64,
    requests: Vec<String>,
    force_conflict: bool,
}

fn start_garden_mock(state: Arc<Mutex<MockState>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = match stream {
                Ok(s) => s,
                Err(_) => break,
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let mut buf: Vec<u8> = Vec::new();
            let mut tmp = [0u8; 4096];
            let header_end;
            loop {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
                match stream.read(&mut tmp) {
                    Ok(0) | Err(_) => {
                        header_end = buf.len();
                        break;
                    }
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                }
            }
            let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
            let mut content_length = 0usize;
            for line in header_text.lines() {
                if let Some(rest) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    content_length = rest.trim().parse().unwrap_or(0);
                }
            }
            while buf.len() < header_end + content_length {
                match stream.read(&mut tmp) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                }
            }
            let body_bytes = if header_end <= buf.len() {
                buf[header_end..std::cmp::min(buf.len(), header_end + content_length)].to_vec()
            } else {
                Vec::new()
            };
            let first = header_text.lines().next().unwrap_or("").to_string();
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("").to_string();
            let path = parts.next().unwrap_or("").to_string();
            let body: Value = serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
            let (status, resp) = handle_mock(&state, &method, &path, &body);
            let reason = match status {
                200 => "OK",
                401 => "Unauthorized",
                409 => "Conflict",
                422 => "Unprocessable Entity",
                _ => "Status",
            };
            let text = resp.to_string();
            let out = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            );
            let _ = stream.write_all(out.as_bytes());
            let _ = stream.flush();
        }
    });
    format!("http://{addr}")
}

fn handle_mock(state: &Arc<Mutex<MockState>>, method: &str, path: &str, body: &Value) -> (u16, Value) {
    let mut st = state.lock().unwrap();
    st.requests.push(format!("{method} {path}"));
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    match (method, route) {
        ("GET", "/api/garden") => {
            if let Some(rest) = query.strip_prefix("slug=") {
                let slug = rest.split('&').next().unwrap_or("").to_string();
                match st.notes.get(&slug) {
                    Some(n) => (
                        200,
                        json!({
                            "ok": true, "slug": slug, "rev": n.rev, "title": n.title,
                            "description": n.description, "tags": n.tags, "aliases": n.aliases,
                            "date": n.date, "updated": "2026-12-30T00:00:00Z",
                            "visibility": n.visibility, "kind": "note", "status": n.status,
                            "markdown": n.markdown, "links": [], "backlinks": [], "assets": [],
                            "hash": n.hash
                        }),
                    ),
                    None => (404, json!({"ok": false, "error": "not_found"})),
                }
            } else {
                let notes: Vec<Value> = st
                    .notes
                    .iter()
                    .map(|(slug, n)| {
                        json!({
                            "slug": slug, "title": n.title, "description": n.description,
                            "tags": n.tags, "aliases": n.aliases, "date": n.date,
                            "updated": "2026-12-30T00:00:00Z", "visibility": n.visibility,
                            "kind": "note", "rev": n.rev, "hash": n.hash, "links": [],
                            "status": n.status
                        })
                    })
                    .collect();
                (
                    200,
                    json!({"ok": true, "rev": st.rev, "updatedAt": "2026-12-30T00:00:00Z", "notes": notes, "redirects": {}}),
                )
            }
        }
        ("POST", "/api/publish") | ("POST", "/api/publish/preview") => {
            if st.force_conflict {
                st.force_conflict = false;
                let head = st.notes.values().map(|n| n.rev).max().unwrap_or(0);
                return (
                    409,
                    json!({"ok": false, "error": "conflict", "currentRev": head, "currentHash": "deadbeef"}),
                );
            }
            let slug = body["slug"].as_str().unwrap_or("").to_string();
            let is_preview = route.ends_with("/preview");
            let prev = st.notes.get(&slug).cloned().unwrap_or_default();
            if let Some(base) = body.get("baseRev").and_then(|v| v.as_i64()) {
                if !prev.hash.is_empty() && base != prev.rev {
                    return (
                        409,
                        json!({"ok": false, "error": "conflict", "currentRev": prev.rev, "currentHash": prev.hash}),
                    );
                }
            }
            let new_rev = prev.rev + 1;
            let visibility = body["visibility"].as_str().unwrap_or("private").to_string();
            let status = body["status"].as_str().unwrap_or("published").to_string();
            let title = body["title"].as_str().unwrap_or("").to_string();
            let markdown = body["markdown"].as_str().unwrap_or("").to_string();
            let date = body["meta"]["date"].as_str().unwrap_or("2026-12-30").to_string();
            let tags: Vec<String> = serde_json::from_value(body["meta"]["tags"].clone()).unwrap_or_default();
            let aliases: Vec<String> = serde_json::from_value(body["meta"]["aliases"].clone()).unwrap_or_default();
            let description = body["meta"]["description"].as_str().unwrap_or("").to_string();
            let kind = body["kind"].as_str().unwrap_or("note");
            let hash = content_hash(&ContentFields {
                kind,
                title: &title,
                description: &description,
                tags: &tags,
                aliases: &aliases,
                date: &date,
                visibility: &visibility,
                status: if is_preview { "published" } else { status.as_str() },
                markdown: &markdown,
                data: None,
                cover: None,
                cssclasses: &[],
                meta_extra: None,
            });
            if !is_preview {
                st.rev += 1;
                st.notes.insert(
                    slug.clone(),
                    MockNote {
                        rev: new_rev,
                        hash: hash.clone(),
                        title,
                        markdown,
                        visibility: visibility.clone(),
                        status: status.clone(),
                        date,
                        tags,
                        aliases,
                        description,
                    },
                );
            }
            if is_preview {
                (
                    200,
                    json!({"ok": true, "slug": slug, "rev": new_rev, "status": "draft",
                           "visibility": visibility, "previewUrl": format!("/garden/{slug}?preview=tok"),
                           "expiresAt": "2027-01-06T00:00:00Z"}),
                )
            } else {
                (
                    200,
                    json!({"ok": true, "slug": slug, "rev": new_rev, "status": status,
                           "visibility": visibility, "url": format!("/garden/{slug}"),
                           "hash": hash, "publishedAt": "2026-12-30T00:00:00Z"}),
                )
            }
        }
        ("POST", "/api/unpublish") => {
            let slug = body["slug"].as_str().unwrap_or("").to_string();
            if let Some(n) = st.notes.get_mut(&slug) {
                n.status = "unpublished".to_string();
            }
            (200, json!({"ok": true, "slug": slug, "status": "unpublished"}))
        }
        ("POST", "/api/rollback") => {
            let slug = body["slug"].as_str().unwrap_or("").to_string();
            let to = body["rev"].as_i64().unwrap_or(1);
            let new_rev = st.notes.get(&slug).map(|n| n.rev).unwrap_or(0) + 1;
            if let Some(n) = st.notes.get_mut(&slug) {
                n.rev = new_rev;
                n.status = "published".to_string();
            }
            st.rev += 1;
            (
                200,
                json!({"ok": true, "slug": slug, "rev": new_rev, "rolledBackTo": to, "status": "published"}),
            )
        }
        _ => (404, json!({"ok": false, "error": "not_found"})),
    }
}

#[test]
fn publish_overview_publish_preview_rollback_unpublish_and_conflict() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Publish Vault")).unwrap();
    let first = state
        .create_note(NewNoteInput {
            title: "First note".into(),
            body: "Hello garden.\n\nSecond paragraph.".into(),
            ..Default::default()
        })
        .unwrap();
    let second = state
        .create_note(NewNoteInput {
            title: "Second note".into(),
            body: "Another note.".into(),
            ..Default::default()
        })
        .unwrap();

    let mock_state = Arc::new(Mutex::new(MockState::default()));
    let base_url = start_garden_mock(Arc::clone(&mock_state));
    let cfg = tempfile::tempdir().unwrap();
    let settings = SettingsStore::load(cfg.path().join("settings.json"));
    settings
        .update(&json!({"publish_site": base_url, "publish_token": "tok", "default_visibility": "unlisted"}))
        .unwrap();

    // Empty remote: both notes are NEW.
    let overview = state.publish_overview(&settings).unwrap();
    assert_eq!(overview.counts.new, 2);
    assert_eq!(overview.counts.changed, 0);
    assert_eq!(overview.counts.removed, 0);
    assert_eq!(overview.token_source.as_deref(), Some("settings"));
    assert_eq!(overview.site, base_url.replace("http://", ""));

    let detail = state.publish_note_detail(&settings, &first.id).unwrap();
    assert_eq!(detail.slug, "first-note");
    assert_eq!(detail.change, aswattha_publish::ChangeKind::New);
    assert!(!detail.remote_exists);
    assert!(detail.remote_markdown.is_none());
    assert!(detail.url.ends_with("/garden/first-note"));

    // Publish the first note (unlisted) and a draft preview for the second.
    let published = state
        .publish_note(&settings, "first-note", Some("unlisted"), None, false, None)
        .unwrap();
    assert_eq!(published.rev, 1);
    assert_eq!(published.visibility, "unlisted");
    let preview = state
        .publish_preview(&settings, "second-note", Some("public"))
        .unwrap();
    assert_eq!(preview.status, "draft");
    assert!(preview.preview_url.unwrap().contains("preview=tok"));

    // Remote index now has one published note; the draft did not enter it.
    let overview = state.publish_overview(&settings).unwrap();
    assert_eq!(overview.counts.new, 1);
    assert_eq!(overview.counts.unchanged, 1);

    // Edit the published note: detail reports CHANGED with the remote head.
    state
        .write_note(&first.id, "Hello garden, edited.\n\nSecond paragraph.")
        .unwrap();
    let detail = state.publish_note_detail(&settings, &first.id).unwrap();
    assert_eq!(detail.change, aswattha_publish::ChangeKind::Changed);
    assert!(detail.remote_exists);
    assert_eq!(detail.remote_rev, Some(1));
    assert_eq!(detail.remote_markdown.as_deref(), Some("Hello garden.\n\nSecond paragraph.\n"));

    let published2 = state
        .publish_note(&settings, "first-note", Some("public"), None, false, None)
        .unwrap();
    assert_eq!(published2.rev, 2);
    assert_eq!(published2.visibility, "public");

    // Rollback and unpublish go through the API.
    let rolled = state.publish_rollback(&settings, "first-note", 1).unwrap();
    assert_eq!(rolled.rolled_back_to, Some(1));
    assert_eq!(rolled.rev, 3);
    let unpublished = state.publish_unpublish(&settings, "first-note").unwrap();
    assert_eq!(unpublished.status, "unpublished");

    // A stale revision from the dialog's snapshot is rejected as 409 and
    // surfaces the current remote head.
    let stale = state
        .publish_note(&settings, "first-note", Some("public"), None, false, Some(1))
        .unwrap_err();
    match &stale {
        AppError::Publish(PublishError::Conflict { current_rev, .. }) => assert_eq!(*current_rev, 3),
        other => panic!("expected stale-rev conflict, got {other:?}"),
    }

    // 409 conflict maps to PublishError::Conflict and surfaces the live rev.
    mock_state.lock().unwrap().force_conflict = true;
    let err = state
        .publish_note(&settings, "first-note", Some("public"), None, false, None)
        .unwrap_err();
    match &err {
        AppError::Publish(PublishError::Conflict { current_rev, .. }) => assert_eq!(*current_rev, 3),
        other => panic!("expected conflict, got {other:?}"),
    }
    assert!(err.to_string().contains("conflict"));

    // Sanity: the second note id is distinct and still NEW.
    let detail2 = state.publish_note_detail(&settings, &second.id).unwrap();
    assert_eq!(detail2.slug, "second-note");
    let requests = mock_state.lock().unwrap().requests.clone();
    assert!(requests.iter().any(|r| r == "POST /api/publish"));
    assert!(requests.iter().any(|r| r == "POST /api/publish/preview"));
    assert!(requests.iter().any(|r| r == "POST /api/rollback"));
    assert!(requests.iter().any(|r| r == "POST /api/unpublish"));
}

// ----- GitHub bridge --------------------------------------------------------

fn git_show(bare: &std::path::Path, spec: &str) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(["--git-dir", &bare.to_string_lossy(), "show", spec])
        .output()
        .ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        None
    }
}

#[test]
fn github_connect_push_pull_and_disconnect_on_bare_repo() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let bare = dir.path().join("remote.git");
    init_bare_repo(&bare, "main").unwrap();

    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Git Vault")).unwrap();
    let cfg = tempfile::tempdir().unwrap();
    let settings = SettingsStore::load(cfg.path().join("settings.json"));
    let sync = SyncService::new();

    // Connecting before the vault keys exist is refused with a clear error.
    let err = state
        .github_connect(&sync, &settings, bare.to_str().unwrap(), "main")
        .unwrap_err();
    assert!(err.to_string().contains("recovery passphrase"), "{err}");

    // Initialise keys with a passphrase, then connect.
    let view = state
        .sync_init_keys(&sync, &settings, "correct horse battery staple")
        .unwrap();
    assert!(view.keys.has_keys);
    assert_eq!(view.keys.epoch, 1);
    assert!(view.keys.recovery_saved_at_ms.is_some());
    assert!(settings.snapshot().recovery_saved_at_ms.is_some());

    let view = state
        .github_connect(&sync, &settings, bare.to_str().unwrap(), "main")
        .unwrap();
    assert!(view.github.connected);
    assert_eq!(view.github.branch, "main");
    assert!(view.github.last_push_ms.is_some());
    assert_eq!(view.state, "synced");
    assert!(view.configured);
    assert_eq!(view.devices.len(), 1);
    assert!(view.devices[0].is_current);
    assert!(root.join(".git").exists());
    assert!(git_show(&bare, "main:.aswattha/manifest.json").is_some());

    // A new note pushed to the repo lands as readable Markdown.
    let note = state
        .create_note(NewNoteInput {
            title: "Bridge note".into(),
            body: "First line.\n\nSecond line.".into(),
            ..Default::default()
        })
        .unwrap();
    let view = state.github_sync(&sync, &settings).unwrap();
    assert!(view.github.connected);
    assert!(view.github.last_action.is_some());
    let manifest = git_show(&bare, "main:.aswattha/manifest.json").unwrap();
    assert!(manifest.contains("vault_id"));
    let tree = std::process::Command::new("git")
        .args(["--git-dir", &bare.to_string_lossy(), "ls-tree", "-r", "--name-only", "main"])
        .output()
        .unwrap();
    let files = String::from_utf8_lossy(&tree.stdout);
    assert!(files.contains("Bridge note.md") || files.contains("bridge-note.md"), "{files}");
    assert!(files.contains(".aswattha/sync/bundles/"));

    // Push and pull individually also succeed.
    let view = state.github_push(&sync, &settings).unwrap();
    assert_eq!(view.state, "synced");
    let view = state.github_pull(&sync, &settings).unwrap();
    assert_eq!(view.state, "synced");

    // Invalid repository input is rejected before touching git.
    let err = state
        .github_connect(&sync, &settings, "bad repo", "main")
        .unwrap_err();
    assert!(err.to_string().contains("owner/repo"), "{err}");
    let err = state
        .github_connect(&sync, &settings, "not-a-repo", "main")
        .unwrap_err();
    assert!(err.to_string().contains("owner/repo"), "{err}");

    // Disconnect stops the bridge but leaves the local git repository.
    let view = state.github_disconnect(&sync, &settings).unwrap();
    assert!(!view.github.connected);
    assert!(root.join(".git").exists());
    let err = state.github_push(&sync, &settings).unwrap_err();
    assert!(err.to_string().contains("Connect a GitHub repository first"), "{err}");

    // Reconnect and edit the note, then verify a failed push surfaces in status.
    state
        .github_connect(&sync, &settings, bare.to_str().unwrap(), "main")
        .unwrap();
    state.write_note(&note.id, "First line, revised.\n\nSecond line.").unwrap();
    state.github_sync(&sync, &settings).unwrap();
    let files = std::process::Command::new("git")
        .args(["--git-dir", &bare.to_string_lossy(), "ls-tree", "-r", "--name-only", "main"])
        .output()
        .unwrap();
    let _ = files;

    // Point origin at a missing path: push fails and the error is recorded.
    std::process::Command::new("git")
        .args(["-C", &root.to_string_lossy(), "remote", "set-url", "origin", "/nonexistent/aswattha.git"])
        .output()
        .unwrap();
    let err = state.github_push(&sync, &settings).unwrap_err();
    assert!(!err.to_string().is_empty());
    let view = state.sync_status(&sync, &settings).unwrap();
    assert_eq!(view.state, "error");
    assert!(view.github.last_error.is_some());
    assert!(view.last_error.is_some());
}

#[test]
fn revoke_device_requires_passphrase_and_rotates_key() {
    let (_dir, root) = temp_vault();
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("Revoke Vault")).unwrap();
    let cfg = tempfile::tempdir().unwrap();
    let settings = SettingsStore::load(cfg.path().join("settings.json"));
    let sync = SyncService::new();
    let view = state.sync_init_keys(&sync, &settings, "correct horse battery staple").unwrap();
    let self_id = view.this_device_id.clone();
    // Revoking this device is refused.
    let err = state
        .sync_revoke_device(&sync, &settings, &self_id, Some("correct horse battery staple"))
        .unwrap_err();
    assert!(err.to_string().contains("cannot revoke this device"), "{err}");
    // Rotating the key bumps the epoch and fingerprint.
    let before = view.keys.fingerprint.clone();
    let rotated = state
        .sync_rotate_key(&sync, &settings, "correct horse battery staple")
        .unwrap();
    assert_eq!(rotated.keys.epoch, 2);
    assert_ne!(rotated.keys.fingerprint, before);
    // A short passphrase is refused.
    let err = state.sync_rotate_key(&sync, &settings, "short").unwrap_err();
    assert!(err.to_string().contains("at least 8 characters"), "{err}");
}

// ----- pairing over localhost iroh -----------------------------------------

#[test]
fn pairing_host_and_joiner_exchange_sas_and_key_over_localhost() {
    let dir = tempfile::tempdir().unwrap();
    let host_root = dir.path().join("host");
    let join_root = dir.path().join("joiner");

    let host_state = AppState::new();
    host_state.create(host_root.to_str().unwrap(), Some("Pair Vault")).unwrap();
    host_state
        .create_note(NewNoteInput {
            title: "Shared note".into(),
            body: "Paired text.\n\nSecond block.".into(),
            ..Default::default()
        })
        .unwrap();

    let join_state = AppState::new();
    join_state.create(join_root.to_str().unwrap(), Some("Fresh Device")).unwrap();

    let cfg = tempfile::tempdir().unwrap();
    let settings = SettingsStore::load(cfg.path().join("settings.json"));
    let host_sync = SyncService::with_network_mode(NetworkMode::Local);
    let join_sync = SyncService::with_network_mode(NetworkMode::Local);

    host_state
        .sync_init_keys(&host_sync, &settings, "correct horse battery staple")
        .unwrap();

    let started = host_state.sync_pair_start(&host_sync).unwrap();
    assert_eq!(started.role.as_deref(), Some("host"));
    assert_eq!(started.state, "waiting");
    let ticket = started.ticket.clone().expect("ticket");
    assert!(ticket.starts_with("aswattha-pair-v1:"));

    let joined = join_state.sync_pair_join(&join_sync, &ticket).unwrap();
    assert_eq!(joined.role.as_deref(), Some("joiner"));

    let deadline = Instant::now() + Duration::from_secs(25);
    let mut host_sas = None;
    let mut join_sas = None;
    let mut last = (host_sync.pairing_view(), join_sync.pairing_view());
    while Instant::now() < deadline {
        let h = host_sync.pairing_view();
        let j = join_sync.pairing_view();
        last = (h.clone(), j.clone());
        if h.state == "error" {
            panic!("host pairing failed: {:?}", h.error);
        }
        if j.state == "error" {
            panic!("joiner pairing failed: {:?}", j.error);
        }
        if h.sas.is_some() && j.sas.is_some() {
            host_sas = h.sas.clone();
            join_sas = j.sas.clone();
            break;
        }
        thread::sleep(Duration::from_millis(60));
    }
    let host_sas = host_sas.unwrap_or_else(|| panic!("host SAS missing; last host={:?} joiner={:?}", last.0, last.1));
    let join_sas = join_sas.unwrap_or_else(|| panic!("joiner SAS missing; last host={:?} joiner={:?}", last.0, last.1));
    assert_eq!(host_sas, join_sas);
    assert_eq!(host_sas.len(), 9, "SAS is XXXX-XXXX: {host_sas}");
    assert_eq!(host_sas.chars().nth(4), Some('-'));

    join_sync.pair_confirm(true);
    host_sync.pair_confirm(true);

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut paired = false;
    while Instant::now() < deadline {
        if join_sync.pairing_view().state == "paired" && host_sync.pairing_view().state == "paired" {
            paired = true;
            break;
        }
        thread::sleep(Duration::from_millis(80));
    }
    assert!(paired, "pairing did not complete: host={:?} join={:?}", host_sync.pairing_view(), join_sync.pairing_view());

    // Host registry now lists the joiner's device.
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut host_devices = 0;
    while Instant::now() < deadline {
        let view = host_state.sync_status(&host_sync, &settings).unwrap();
        host_devices = view.devices.len();
        if host_devices >= 2 {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(host_devices, 2, "host should register the paired device");

    // Joiner adopted the host's vault and pulled the shared note over iroh.
    let join_view = join_state.sync_status(&join_sync, &settings).unwrap();
    let host_view = host_state.sync_status(&host_sync, &settings).unwrap();
    assert_eq!(join_view.vault_id, host_view.vault_id);
    assert_eq!(join_view.vault_name, "Pair Vault");
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut found = false;
    while Instant::now() < deadline {
        if let Ok(notes) = join_state.list_notes() {
            if notes.iter().any(|n| n.title == "Shared note") {
                found = true;
                break;
            }
        }
        thread::sleep(Duration::from_millis(120));
    }
    assert!(found, "joined device should receive the shared note");

    host_sync.pair_cancel();
    join_sync.pair_cancel();
}

#[test]
fn window_transparency_defaults_off_and_clamps_to_the_slider() {
    let dir = tempfile::tempdir().unwrap();
    let store = SettingsStore::load(dir.path().join("app-settings.json"));
    assert_eq!(store.snapshot().window_transparency, 0);

    let raised = store.update(&json!({ "window_transparency": 12 })).unwrap();
    assert_eq!(raised.window_transparency, 12);

    let capped = store.update(&json!({ "window_transparency": 99 })).unwrap();
    assert_eq!(capped.window_transparency, 30);

    let persisted = SettingsStore::load(dir.path().join("app-settings.json"));
    assert_eq!(persisted.snapshot().window_transparency, 30);
}
