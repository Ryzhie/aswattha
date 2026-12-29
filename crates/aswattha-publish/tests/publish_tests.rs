//! Integration tests for aswattha-publish: HTTP client behaviour against a
//! local mock server, content hash parity with the site, the publish-dialog
//! diff, local vault collection, and the CLI.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::thread::{self, JoinHandle};

use serde_json::{json, Value};
use tempfile::TempDir;

use aswattha_core::model::NewNote;
use aswattha_core::{Vault, VaultOptions};
use aswattha_publish::{
    collect_all_local_notes, collect_local_notes, compute_diff, resolve_token, should_auto_publish,
    ChangeKind, GardenIndex, IndexNote, LocalNote, PublishClient, PublishError, PublishRequest,
    RetryPolicy,
};

// ----- mock HTTP server ----------------------------------------------------

enum Step {
    Reply(u16, String),
    Drop,
}

#[derive(Debug, Clone)]
struct Recorded {
    line: String,
    headers: String,
    body: String,
}

fn start_mock(steps: Vec<Step>) -> (String, JoinHandle<Vec<Recorded>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock");
    let addr = listener.local_addr().expect("local addr");
    let handle = thread::spawn(move || {
        let mut recorded = Vec::new();
        for step in steps {
            let (mut stream, _) = match listener.accept() {
                Ok(x) => x,
                Err(_) => break,
            };
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
            let mut buf: Vec<u8> = Vec::new();
            let mut tmp = [0u8; 4096];
            let header_end;
            loop {
                if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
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
                let lower = line.to_ascii_lowercase();
                if let Some(rest) = lower.strip_prefix("content-length:") {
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
                &buf[header_end..std::cmp::min(buf.len(), header_end + content_length)]
            } else {
                &[][..]
            };
            let first_line = header_text.lines().next().unwrap_or("").to_string();
            recorded.push(Recorded {
                line: first_line,
                headers: header_text.clone(),
                body: String::from_utf8_lossy(body_bytes).to_string(),
            });
            match step {
                Step::Drop => {
                    drop(stream);
                }
                Step::Reply(status, body) => {
                    let reason = match status {
                        200 => "OK",
                        401 => "Unauthorized",
                        403 => "Forbidden",
                        404 => "Not Found",
                        409 => "Conflict",
                        422 => "Unprocessable Entity",
                        429 => "Too Many Requests",
                        500 => "Internal Server Error",
                        503 => "Service Unavailable",
                        _ => "Status",
                    };
                    let resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                }
            }
        }
        recorded
    });
    (format!("http://{addr}"), handle)
}

fn find_subslice(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

fn header_has(headers: &str, needle: &str) -> bool {
    headers.to_ascii_lowercase().contains(&needle.to_ascii_lowercase())
}

const OK_PUBLISH: &str = r#"{"ok":true,"slug":"alpha","rev":1,"status":"published","visibility":"private","url":"/garden/alpha","previewUrl":"/garden/alpha?preview=1.2.sig","hash":"abc123","publishedAt":"2026-12-29T00:00:00Z"}"#;

// ----- client tests --------------------------------------------------------

#[test]
fn publish_sends_bearer_and_generated_idempotency_key() {
    let (url, handle) = start_mock(vec![Step::Reply(200, OK_PUBLISH.to_string())]);
    let client = PublishClient::new(url, "tok-123").with_retry(RetryPolicy::none());
    let mut req = PublishRequest::new("alpha", "Alpha", "Hello **world**");
    req.base_rev = Some(0);
    req.meta.tags = vec!["essay".into()];
    let resp = client.publish(&req).expect("publish ok");
    assert_eq!(resp.rev, 1);
    assert_eq!(resp.slug, "alpha");
    assert_eq!(resp.hash.as_deref(), Some("abc123"));
    assert_eq!(resp.preview_url.as_deref(), Some("/garden/alpha?preview=1.2.sig"));

    let recorded = handle.join().unwrap();
    assert_eq!(recorded.len(), 1);
    assert!(recorded[0].line.starts_with("POST /api/publish HTTP/1.1"), "{}", recorded[0].line);
    assert!(header_has(&recorded[0].headers, "authorization: Bearer tok-123"), "{}", recorded[0].headers);
    let body: Value = serde_json::from_str(&recorded[0].body).unwrap();
    assert_eq!(body["slug"], "alpha");
    assert_eq!(body["title"], "Alpha");
    assert_eq!(body["markdown"], "Hello **world**");
    assert_eq!(body["baseRev"], 0);
    assert_eq!(body["visibility"], "private");
    assert_eq!(body["status"], "published");
    assert_eq!(body["meta"]["tags"][0], "essay");
    let key = body["idempotencyKey"].as_str().expect("idempotency key");
    assert!(key.starts_with("pub-"), "{key}");
}

#[test]
fn retries_5xx_reusing_the_same_idempotency_key() {
    let (url, handle) = start_mock(vec![
        Step::Reply(503, "{}".into()),
        Step::Reply(500, "{}".into()),
        Step::Reply(200, OK_PUBLISH.to_string()),
    ]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy {
        max_attempts: 4,
        base_delay_ms: 0,
    });
    let resp = client
        .publish(&PublishRequest::new("alpha", "Alpha", "body"))
        .expect("third attempt succeeds");
    assert_eq!(resp.rev, 1);
    let recorded = handle.join().unwrap();
    assert_eq!(recorded.len(), 3);
    let keys: Vec<String> = recorded
        .iter()
        .map(|r| {
            let v: Value = serde_json::from_str(&r.body).unwrap();
            v["idempotencyKey"].as_str().unwrap().to_string()
        })
        .collect();
    assert_eq!(keys[0], keys[1]);
    assert_eq!(keys[1], keys[2]);
}

#[test]
fn retries_network_error_then_succeeds() {
    let (url, handle) = start_mock(vec![Step::Drop, Step::Reply(200, OK_PUBLISH.to_string())]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy {
        max_attempts: 3,
        base_delay_ms: 0,
    });
    let resp = client
        .publish(&PublishRequest::new("alpha", "Alpha", "body"))
        .expect("retry after dropped connection");
    assert_eq!(resp.rev, 1);
    let recorded = handle.join().unwrap();
    assert_eq!(recorded.len(), 2);
}

#[test]
fn conflict_maps_to_conflict_error_with_current_rev_and_hash() {
    let (url, handle) = start_mock(vec![Step::Reply(
        409,
        r#"{"ok":false,"error":"conflict","currentRev":4,"currentHash":"deadbeef"}"#.into(),
    )]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let err = client
        .publish(&PublishRequest::new("alpha", "Alpha", "body"))
        .expect_err("409 must be an error");
    assert!(err.is_conflict(), "{err:?}");
    match err {
        PublishError::Conflict {
            current_rev,
            current_hash,
        } => {
            assert_eq!(current_rev, 4);
            assert_eq!(current_hash.as_deref(), Some("deadbeef"));
        }
        other => panic!("unexpected error: {other:?}"),
    }
    let _ = handle.join();
}

#[test]
fn validation_and_auth_errors_map() {
    let (url, handle) = start_mock(vec![
        Step::Reply(
            422,
            r#"{"ok":false,"error":"validation","detail":"slug must match"}"#.into(),
        ),
        Step::Reply(401, r#"{"ok":false,"error":"auth"}"#.into()),
    ]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let err = client
        .publish(&PublishRequest::new("bad", "Bad", "body"))
        .expect_err("422");
    match err {
        PublishError::Validation(msg) => assert!(msg.contains("slug must match"), "{msg}"),
        other => panic!("unexpected: {other:?}"),
    }
    let err = client.fetch_index().expect_err("401");
    assert!(matches!(err, PublishError::Auth(_)), "{err:?}");
    let _ = handle.join();
}

#[test]
fn preview_forces_draft_and_hits_preview_path() {
    let (url, handle) = start_mock(vec![Step::Reply(
        200,
        r#"{"ok":true,"slug":"draft-note","rev":2,"status":"draft","visibility":"private","previewUrl":"/garden/draft-note?preview=2.99.sig","expiresAt":"2027-01-05T00:00:00Z"}"#.into(),
    )]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let req = PublishRequest::new("draft-note", "Draft Note", "draft body");
    let resp = client.preview(&req).expect("preview ok");
    assert_eq!(resp.status, "draft");
    assert_eq!(resp.rev, 2);
    assert_eq!(resp.expires_at.as_deref(), Some("2027-01-05T00:00:00Z"));
    let recorded = handle.join().unwrap();
    assert!(recorded[0].line.starts_with("POST /api/publish/preview HTTP/1.1"), "{}", recorded[0].line);
    let body: Value = serde_json::from_str(&recorded[0].body).unwrap();
    assert_eq!(body["status"], "draft");
    assert!(body["idempotencyKey"].as_str().unwrap().starts_with("prv-"));
}

#[test]
fn delete_uses_admin_token_override() {
    let (url, handle) = start_mock(vec![Step::Reply(
        200,
        r#"{"ok":true,"slug":"x","deleted":5}"#.into(),
    )]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let resp = client.delete("x", Some("admin-tok")).expect("delete ok");
    assert_eq!(resp.deleted, 5);
    let recorded = handle.join().unwrap();
    assert!(recorded[0].line.starts_with("DELETE /api/publish?slug=x HTTP/1.1"), "{}", recorded[0].line);
    assert!(header_has(&recorded[0].headers, "authorization: Bearer admin-tok"));
}

#[test]
fn upload_asset_sends_base64_and_content_type() {
    let (url, handle) = start_mock(vec![Step::Reply(
        200,
        r#"{"ok":true,"sha256":"aa","path":"garden/assets/aa.png","contentType":"image/png","size":3,"url":"/api/garden/asset?sha=aa"}"#.into(),
    )]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let resp = client.upload_asset("fig1.png", "image/png", &[1, 2, 3]).expect("upload ok");
    assert_eq!(resp.path, "garden/assets/aa.png");
    let recorded = handle.join().unwrap();
    assert!(recorded[0].line.starts_with("POST /api/publish/asset HTTP/1.1"), "{}", recorded[0].line);
    let body: Value = serde_json::from_str(&recorded[0].body).unwrap();
    assert_eq!(body["filename"], "fig1.png");
    assert_eq!(body["contentType"], "image/png");
    assert_eq!(body["dataBase64"], "AQID");
}

#[test]
fn fetch_note_encodes_query_and_parses_note() {
    let (url, handle) = start_mock(vec![Step::Reply(
        200,
        r#"{"ok":true,"slug":"alpha-note","rev":3,"title":"Alpha","markdown":"Hi [[Beta]]","links":["beta"],"backlinks":["gamma"],"status":"draft","visibility":"private","assets":[]}"#.into(),
    )]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let note = client
        .fetch_note("alpha-note", Some(3), Some("3.99.sig_x-y"))
        .expect("note ok");
    assert_eq!(note.title, "Alpha");
    assert_eq!(note.links, vec!["beta".to_string()]);
    assert_eq!(note.backlinks, vec!["gamma".to_string()]);
    let recorded = handle.join().unwrap();
    assert!(
        recorded[0]
            .line
            .starts_with("GET /api/garden?slug=alpha-note&rev=3&preview=3.99.sig_x-y HTTP/1.1"),
        "{}",
        recorded[0].line
    );
    assert!(header_has(&recorded[0].headers, "authorization: Bearer tok"));
}

#[test]
fn unpublish_and_rollback_post_json_bodies() {
    let (url, handle) = start_mock(vec![
        Step::Reply(200, r#"{"ok":true,"slug":"alpha","status":"unpublished"}"#.into()),
        Step::Reply(
            200,
            r#"{"ok":true,"slug":"alpha","rev":5,"rolledBackTo":2,"status":"published","visibility":"public"}"#.into(),
        ),
    ]);
    let client = PublishClient::new(url, "tok").with_retry(RetryPolicy::none());
    let u = client.unpublish("alpha").expect("unpublish ok");
    assert_eq!(u.status, "unpublished");
    let r = client.rollback("alpha", 2).expect("rollback ok");
    assert_eq!(r.rev, 5);
    assert_eq!(r.rolled_back_to, Some(2));
    let recorded = handle.join().unwrap();
    assert!(recorded[0].line.starts_with("POST /api/unpublish HTTP/1.1"), "{}", recorded[0].line);
    let b0: Value = serde_json::from_str(&recorded[0].body).unwrap();
    assert_eq!(b0["slug"], "alpha");
    assert!(recorded[1].line.starts_with("POST /api/rollback HTTP/1.1"), "{}", recorded[1].line);
    let b1: Value = serde_json::from_str(&recorded[1].body).unwrap();
    assert_eq!(b1["slug"], "alpha");
    assert_eq!(b1["rev"], 2);
}

#[test]
fn token_resolution_prefers_explicit_then_file() {
    let dir = TempDir::new().unwrap();
    let file = dir.path().join("token.txt");
    std::fs::write(&file, "  file-token\n").unwrap();
    assert_eq!(resolve_token(Some("explicit"), Some(&file)).unwrap(), "explicit");
    assert_eq!(resolve_token(None, Some(&file)).unwrap(), "file-token");
    let missing = dir.path().join("nope.txt");
    assert!(matches!(resolve_token(None, Some(&missing)), Err(PublishError::Auth(_))));
}

// ----- local note + diff tests --------------------------------------------

fn sample_note(slug: &str, title: &str, body: &str, visibility: &str) -> LocalNote {
    let md = format!(
        "---\nid: 01TEST\ntitle: {title}\ntags: [essay]\naliases: [{title} Alias]\ncreated: 2026-12-29T00:00:00Z\nupdated: 2026-12-29T00:00:00Z\ndescription: desc\nvisibility: {visibility}\n---\n{body}"
    );
    let mut n = LocalNote::from_markdown(&md, Some(format!("notes/{slug}.md"))).unwrap();
    n.slug = slug.to_string();
    n.date = "2026-12-29".to_string();
    n
}

#[test]
fn local_note_frontmatter_and_auto_publish_gate() {
    let cover = format!("garden/assets/{}.png", "a".repeat(64));
    let md = format!(
        "---\nid: 01X\ntitle: Garden Note\ntags: [essay, macbeth]\naliases: [Garden - Alias]\ncreated: 2026-12-20T10:00:00Z\nupdated: 2026-12-20T10:00:00Z\npublish: true\nvisibility: public\ndescription: How ambition turns to ruin.\ndate: 2026-12-29\nslug: the-weight-of-ambition\ncover: {cover}\ncssclasses: [essay]\ncustom: 7\n---\n## Intro\n\nBody [[Other Note]].\n"
    );
    let note = LocalNote::from_markdown(&md, Some("notes/garden/the-weight.md".into())).unwrap();
    assert_eq!(note.title, "Garden Note");
    assert_eq!(note.slug, "the-weight-of-ambition");
    assert_eq!(note.description, "How ambition turns to ruin.");
    assert_eq!(note.tags, vec!["essay".to_string(), "macbeth".to_string()]);
    assert_eq!(note.aliases, vec!["Garden - Alias".to_string()]);
    assert_eq!(note.date, "2026-12-29");
    assert_eq!(note.visibility, "public");
    assert_eq!(note.status, "published");
    assert_eq!(note.cover.as_deref(), Some(cover.as_str()));
    assert_eq!(note.cssclasses, vec!["essay".to_string()]);
    assert_eq!(note.meta_extra.get("custom"), Some(&json!(7)));
    assert!(note.publish_flag);
    assert!(!note.draft_flag);
    assert!(note.auto_publish_eligible());
    assert!(should_auto_publish(true, &note));
    assert!(!should_auto_publish(false, &note));
    assert!(note.matches_folder("garden"));
    assert!(note.matches_folder("notes/garden"));
    assert!(!note.matches_folder("other"));
    assert!(note.markdown.contains("Body [[Other Note]]."));

    let req = note.to_publish_request(Some(3));
    assert_eq!(req.base_rev, Some(3));
    assert_eq!(req.slug, "the-weight-of-ambition");
    assert_eq!(req.meta.description.as_deref(), Some("How ambition turns to ruin."));
    assert_eq!(req.meta.extra.get("custom"), Some(&json!(7)));
    let wire = serde_json::to_value(&req).unwrap();
    assert_eq!(wire["meta"]["custom"], 7);
    assert_eq!(wire["visibility"], "public");
    assert_eq!(wire["baseRev"], 3);

    // draft: true never auto-publishes
    let draft_md = md.replace("publish: true", "publish: true\ndraft: true");
    let draft = LocalNote::from_markdown(&draft_md, None).unwrap();
    assert!(draft.draft_flag);
    assert_eq!(draft.status, "draft");
    assert!(!draft.auto_publish_eligible());
    assert!(!should_auto_publish(true, &draft));

    // visibility: private never auto-publishes
    let private_md = md.replace("visibility: public", "visibility: private");
    let private = LocalNote::from_markdown(&private_md, None).unwrap();
    assert_eq!(private.visibility, "private");
    assert!(!private.auto_publish_eligible());

    // no publish flag -> not eligible
    let noflag_md = md.replace("publish: true\n", "");
    let noflag = LocalNote::from_markdown(&noflag_md, None).unwrap();
    assert!(!noflag.publish_flag);
    assert!(!noflag.auto_publish_eligible());

    // default visibility when omitted is private (safe default)
    let novis_md = md.replace("visibility: public\n", "");
    let novis = LocalNote::from_markdown(&novis_md, None).unwrap();
    assert_eq!(novis.visibility, "private");
    assert!(!novis.auto_publish_eligible());
}

#[test]
fn slugify_and_slug_validation() {
    assert_eq!(aswattha_publish::slug_for_title("The Weight of Ambition in Macbeth"), "the-weight-of-ambition-in-macbeth");
    assert_eq!(aswattha_publish::slug_for_title("  Café — Notes!! "), "cafe-notes");
    assert!(aswattha_publish::is_valid_slug("a-b-c"));
    assert!(!aswattha_publish::is_valid_slug("Bad"));
    assert!(!aswattha_publish::is_valid_slug("a--b"));
    assert!(!aswattha_publish::is_valid_slug("-ab"));
    assert!(!aswattha_publish::is_valid_slug("ab-"));
    assert!(!aswattha_publish::is_valid_slug("a/b"));
    assert!(!aswattha_publish::is_valid_slug(&"a".repeat(81)));
}

#[test]
fn diff_classifies_new_changed_unchanged_removed() {
    let a = sample_note("alpha", "Alpha", "same body", "public");
    let b = sample_note("beta", "Beta", "new body", "public");
    let c = sample_note("gamma", "Gamma", "brand new", "private");
    let local = vec![a.clone(), b.clone(), c.clone()];

    let remote = GardenIndex {
        ok: true,
        rev: 9,
        updated_at: Some("2026-12-29T00:00:00Z".into()),
        notes: vec![
            IndexNote {
                slug: "alpha".into(),
                title: "Alpha".into(),
                visibility: "public".into(),
                status: "published".into(),
                rev: 2,
                hash: a.content_hash(),
                ..Default::default()
            },
            IndexNote {
                slug: "beta".into(),
                title: "Beta".into(),
                visibility: "public".into(),
                status: "published".into(),
                rev: 1,
                hash: "old-hash".into(),
                ..Default::default()
            },
            IndexNote {
                slug: "delta".into(),
                title: "Delta".into(),
                visibility: "public".into(),
                status: "published".into(),
                rev: 5,
                hash: "delta-hash".into(),
                ..Default::default()
            },
            IndexNote {
                slug: "epsilon-draft".into(),
                title: "Epsilon".into(),
                visibility: "private".into(),
                status: "draft".into(),
                rev: 1,
                hash: "draft-hash".into(),
                ..Default::default()
            },
        ],
        redirects: BTreeMap::new(),
        unchanged: false,
    };
    let diff = compute_diff(&local, &remote);
    assert_eq!(diff.new.len(), 1);
    assert_eq!(diff.new[0].slug, "gamma");
    assert_eq!(diff.new[0].kind, ChangeKind::New);
    assert_eq!(diff.new[0].local_hash.as_deref(), Some(c.content_hash().as_str()));

    assert_eq!(diff.changed.len(), 1);
    assert_eq!(diff.changed[0].slug, "beta");
    assert_eq!(diff.changed[0].remote_rev, Some(1));
    assert_eq!(diff.changed[0].remote_hash.as_deref(), Some("old-hash"));

    assert_eq!(diff.unchanged.len(), 1);
    assert_eq!(diff.unchanged[0].slug, "alpha");
    assert_eq!(diff.unchanged[0].remote_rev, Some(2));

    // only live remote notes without a local counterpart are REMOVED; drafts
    // are not deletions.
    assert_eq!(diff.removed.len(), 1);
    assert_eq!(diff.removed[0].slug, "delta");
    assert_eq!(diff.removed[0].remote_rev, Some(5));

    assert_eq!(diff.counts(), (1, 1, 1, 1));
    assert_eq!(diff.summary(), "NEW 1 · CHANGED 1 · UNCHANGED 1 · REMOVED 1");
    assert!(!diff.is_empty());
    assert_eq!(diff.default_selection(false), vec!["gamma".to_string(), "beta".to_string()]);
    assert_eq!(
        diff.default_selection(true),
        vec!["gamma".to_string(), "beta".to_string(), "delta".to_string()]
    );
}

#[test]
fn diff_marks_remote_draft_as_changed_even_with_same_hash() {
    let a = sample_note("alpha", "Alpha", "body", "public");
    let remote = GardenIndex {
        notes: vec![IndexNote {
            slug: "alpha".into(),
            title: "Alpha".into(),
            visibility: "public".into(),
            status: "draft".into(),
            rev: 3,
            hash: a.content_hash(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let diff = compute_diff(&[a], &remote);
    assert_eq!(diff.changed.len(), 1);
    assert!(diff.unchanged.is_empty());
    assert_eq!(diff.changed[0].remote_rev, Some(3));
}

#[test]
fn add_linked_expands_transitively() {
    let mut a = sample_note("a", "A", "x", "public");
    let mut b = sample_note("b", "B", "x", "public");
    let c = sample_note("c", "C", "x", "public");
    let d = sample_note("d", "D", "x", "public");
    a.links = vec!["b".into()];
    b.links = vec!["c".into()];
    let local = vec![a, b, c, d];
    let diff = compute_diff(&local, &GardenIndex::default());
    assert_eq!(
        diff.add_linked(&["a".to_string()], &local),
        vec!["a".to_string(), "b".to_string(), "c".to_string()]
    );
    assert_eq!(diff.add_linked(&["d".to_string()], &local), vec!["d".to_string()]);
    assert_eq!(
        diff.add_linked(&["a".to_string(), "d".to_string()], &local),
        vec!["a".to_string(), "d".to_string(), "b".to_string(), "c".to_string()]
    );
}

// ----- vault + CLI tests ---------------------------------------------------

fn make_vault() -> (TempDir, std::path::PathBuf, std::path::PathBuf) {
    let dir = TempDir::new().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("test"),
        VaultOptions {
            state_dir: Some(state.clone()),
            auto_reconcile: true,
        },
    )
    .unwrap();
    drop(vault);
    (dir, root, state)
}

fn open_vault(root: &std::path::Path, state: &std::path::Path) -> Vault {
    Vault::open_with_options(
        root,
        VaultOptions {
            state_dir: Some(state.to_path_buf()),
            auto_reconcile: true,
        },
    )
    .unwrap()
}

fn extra(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
    pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn vault_collection_reads_frontmatter_and_resolves_links() {
    let (_dir, root, state) = make_vault();
    {
        let mut v = open_vault(&root, &state);
        v.create_note(NewNote {
            title: "Alpha".into(),
            body: "Links [[Beta]] and [[Gamma]].\n".into(),
            path: Some("garden/alpha.md".into()),
            tags: vec!["essay".into()],
            extra: extra(&[
                ("publish", json!(true)),
                ("visibility", json!("public")),
                ("slug", json!("alpha-note")),
                ("description", json!("first")),
                ("date", json!("2026-12-29")),
            ]),
            ..Default::default()
        })
        .unwrap();
        v.create_note(NewNote {
            title: "Beta".into(),
            body: "Beta body.\n".into(),
            path: Some("notes/beta.md".into()),
            extra: extra(&[("publish", json!(true)), ("visibility", json!("unlisted"))]),
            ..Default::default()
        })
        .unwrap();
        v.create_note(NewNote {
            title: "Gamma".into(),
            body: "Gamma body.\n".into(),
            path: Some("notes/gamma.md".into()),
            ..Default::default()
        })
        .unwrap();
    }
    let mut v = open_vault(&root, &state);
    let all = collect_all_local_notes(&mut v).unwrap();
    assert_eq!(all.len(), 3);
    let alpha = all.iter().find(|n| n.title == "Alpha").expect("alpha");
    assert_eq!(alpha.slug, "alpha-note");
    assert_eq!(alpha.description, "first");
    assert_eq!(alpha.date, "2026-12-29");
    assert_eq!(alpha.visibility, "public");
    assert!(alpha.publish_flag);
    assert!(alpha.auto_publish_eligible());
    assert_eq!(alpha.source_path.as_deref(), Some("notes/garden/alpha.md"));
    assert!(alpha.links.contains(&"beta".to_string()), "{:?}", alpha.links);
    assert!(alpha.links.contains(&"gamma".to_string()), "{:?}", alpha.links);

    let garden = collect_local_notes(&mut v, Some("garden")).unwrap();
    assert_eq!(garden.len(), 1);
    assert_eq!(garden[0].slug, "alpha-note");
    assert!(garden[0].links.contains(&"beta".to_string()));

    let none = collect_local_notes(&mut v, Some("nope")).unwrap();
    assert!(none.is_empty());
}

fn write_vault_note(root: &std::path::Path, state: &std::path::Path, title: &str, body: &str, path: &str) {
    let mut v = open_vault(root, state);
    v.create_note(NewNote {
        title: title.into(),
        body: body.into(),
        path: Some(path.into()),
        extra: extra(&[
            ("publish", json!(true)),
            ("visibility", json!("public")),
            ("date", json!("2026-12-29")),
        ]),
        ..Default::default()
    })
    .unwrap();
}

#[test]
fn cli_dry_run_prints_request_without_network_or_token() {
    let (_dir, root, state) = make_vault();
    write_vault_note(&root, &state, "Alpha", "Hello body.\n", "alpha.md");
    let out = Command::new(env!("CARGO_BIN_EXE_aswattha-publish"))
        .args([
            "publish",
            "Alpha",
            "--vault",
            root.to_str().unwrap(),
            "--dry-run",
            "--json",
        ])
        .env_remove("ASWATTHA_PUBLISH_TOKEN")
        .env_remove("ASWATTHA_PUBLISH_TOKEN_FILE")
        .output()
        .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["slug"], "alpha");
    assert_eq!(v["title"], "Alpha");
    assert_eq!(v["visibility"], "public");
    assert_eq!(v["baseRev"], Value::Null);
    assert_eq!(v["idempotencyKey"], "<generated on send>");
    assert!(v["markdown"].as_str().unwrap().contains("Hello body."));
}

#[test]
fn cli_status_json_against_mock_index() {
    let (_dir, root, state) = make_vault();
    write_vault_note(&root, &state, "Alpha", "Hello body.\n", "alpha.md");

    // Compute the expected local hash via the library.
    let mut v = open_vault(&root, &state);
    let local = collect_all_local_notes(&mut v).unwrap();
    let alpha_hash = local[0].content_hash();
    let index = json!({
        "ok": true,
        "rev": 4,
        "updatedAt": "2026-12-29T00:00:00Z",
        "notes": [
            { "slug": "alpha", "title": "Alpha", "visibility": "public", "status": "published", "rev": 1, "hash": alpha_hash },
            { "slug": "zeta", "title": "Zeta", "visibility": "public", "status": "published", "rev": 2, "hash": "zzz" }
        ],
        "redirects": {}
    });
    let (url, handle) = start_mock(vec![Step::Reply(200, index.to_string())]);
    let out = Command::new(env!("CARGO_BIN_EXE_aswattha-publish"))
        .args([
            "status",
            "--vault",
            root.to_str().unwrap(),
            "--json",
            "--base-url",
            &url,
            "--token",
            "cli-token",
        ])
        .env_remove("ASWATTHA_PUBLISH_TOKEN")
        .env_remove("ASWATTHA_PUBLISH_TOKEN_FILE")
        .output()
        .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let diff: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(diff["unchanged"][0]["slug"], "alpha");
    assert_eq!(diff["removed"][0]["slug"], "zeta");
    assert_eq!(diff["new"].as_array().unwrap().len(), 0);
    assert_eq!(diff["changed"].as_array().unwrap().len(), 0);
    let recorded = handle.join().unwrap();
    assert_eq!(recorded.len(), 1);
    assert!(recorded[0].line.starts_with("GET /api/garden HTTP/1.1"));
    assert!(header_has(&recorded[0].headers, "authorization: Bearer cli-token"));
}

#[test]
fn cli_publish_sends_base_rev_from_remote_index() {
    let (_dir, root, state) = make_vault();
    write_vault_note(&root, &state, "Alpha", "Hello body.\n", "alpha.md");
    let index = json!({
        "ok": true, "rev": 4, "notes": [
            { "slug": "alpha", "title": "Alpha", "visibility": "public", "status": "published", "rev": 3, "hash": "h3" }
        ], "redirects": {}
    });
    let ok = json!({"ok": true, "slug": "alpha", "rev": 4, "status": "published", "visibility": "public", "url": "/garden/alpha", "previewUrl": "/garden/alpha?preview=4.1.s", "hash": "h4", "publishedAt": "2026-12-29T01:00:00Z"});
    let (url, handle) = start_mock(vec![
        Step::Reply(200, index.to_string()),
        Step::Reply(200, ok.to_string()),
    ]);
    let out = Command::new(env!("CARGO_BIN_EXE_aswattha-publish"))
        .args([
            "publish",
            "Alpha",
            "--vault",
            root.to_str().unwrap(),
            "--base-url",
            &url,
            "--token",
            "cli-token",
            "--json",
        ])
        .env_remove("ASWATTHA_PUBLISH_TOKEN")
        .env_remove("ASWATTHA_PUBLISH_TOKEN_FILE")
        .output()
        .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let resp: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(resp["rev"], 4);
    let recorded = handle.join().unwrap();
    assert_eq!(recorded.len(), 2);
    assert!(recorded[0].line.starts_with("GET /api/garden HTTP/1.1"));
    assert!(recorded[1].line.starts_with("POST /api/publish HTTP/1.1"));
    let body: Value = serde_json::from_str(&recorded[1].body).unwrap();
    assert_eq!(body["baseRev"], 3, "CLI must send the remote rev as baseRev");
    assert_eq!(body["slug"], "alpha");
    assert_eq!(body["visibility"], "public");
}
