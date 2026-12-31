//! W32 tag tests: canonical frontmatter rewrite, inline `#hashtag`
//! extraction, set/rename/delete across notes, and the SQLite tag index.

use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::frontmatter::{parse_note_file, split_frontmatter};
use aswattha_core::index::{Index, IndexedNote};
use aswattha_core::model::*;
use aswattha_core::tags::{extract_inline_tags, normalize_tag, rewrite_tag_in_text};
use aswattha_core::{AswatthaError, Vault, VaultOptions};

struct TestVault {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl TestVault {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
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
        TestVault {
            _dir: dir,
            root,
            state,
        }
    }

    fn open(&self) -> Vault {
        Vault::open_with_options(
            &self.root,
            VaultOptions {
                state_dir: Some(self.state.clone()),
                auto_reconcile: true,
            },
        )
        .unwrap()
    }
}

fn new_note(vault: &mut Vault, title: &str, body: &str, tags: &[&str]) -> NoteSummary {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            tags: tags.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        })
        .unwrap()
}

fn count_for<'a>(counts: &'a [TagCount], tag: &str) -> Option<&'a TagCount> {
    counts.iter().find(|c| c.tag == tag)
}

#[test]
fn inline_tag_extraction_matches_the_ts_rules() {
    assert_eq!(normalize_tag("#Maths").as_deref(), Some("maths"));
    assert_eq!(
        extract_inline_tags("A #maths note about #calculus, see `#code` and https://x/#frag and [[n#anchor]]."),
        vec!["maths", "calculus"]
    );
    assert_eq!(
        extract_inline_tags("```\n#fenced\n```\n\n#real"),
        vec!["real"]
    );
    assert_eq!(
        rewrite_tag_in_text("one #maths two #maths", "maths", Some("math")),
        "one #math two #math"
    );
    assert_eq!(
        rewrite_tag_in_text("one #maths two", "maths", None),
        "one two"
    );
}

#[test]
fn set_note_tags_rewrites_frontmatter_in_canonical_order_and_updates_index() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Derivatives", "A note about #limits.", &["maths"]);
    assert_eq!(note.tags, vec!["maths"]);

    let updated = v
        .set_note_tags(
            &note.id,
            &[
                "Physics".to_string(),
                "#maths".to_string(),
                "physics".to_string(),
                "  Machine Learning ".to_string(),
            ],
        )
        .unwrap();
    assert_eq!(updated.tags, vec!["physics", "maths", "machine-learning"]);

    // The on-disk projection is canonical: tags sit after title/type and
    // before aliases/created/updated, and the body is untouched.
    let path = tv.root.join(&updated.path);
    let raw = fs::read_to_string(&path).unwrap();
    let (yaml, body) = split_frontmatter(&raw);
    let yaml = yaml.expect("frontmatter present");
    let pos = |key: &str| yaml.find(&format!("{key}:")).unwrap_or_else(|| panic!("missing {key}"));
    assert!(pos("id") < pos("title"));
    assert!(pos("title") < pos("tags"));
    assert!(pos("tags") < pos("created"));
    assert!(pos("created") < pos("updated"));
    let parsed = parse_note_file(&raw).unwrap().0.unwrap();
    assert_eq!(parsed.tags, vec!["physics", "maths", "machine-learning"]);
    assert_eq!(body, "A note about #limits.\n");

    // Reading the note returns explicit tags plus derived inline tags.
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.note.tags, vec!["physics", "maths", "machine-learning"]);
    assert_eq!(view.inline_tags, vec!["limits"]);

    // Tag index: counts, sources and ordering.
    let counts = v.tag_counts().unwrap();
    let maths = count_for(&counts, "maths").unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 0));
    let limits = count_for(&counts, "limits").unwrap();
    assert_eq!((limits.count, limits.frontmatter_count, limits.inline_count), (1, 0, 1));
    assert_eq!(counts.len(), 4);

    // Graph nodes carry the merged tags (frontmatter + inline).
    let graph = v.graph().unwrap();
    let node = graph.nodes.iter().find(|n| n.id == note.id).unwrap();
    assert_eq!(node.tags, vec!["physics", "maths", "machine-learning", "limits"]);

    // FTS search finds the note by a newly set tag.
    let hits = v.search("machine", 10).unwrap();
    assert!(hits.iter().any(|h| h.note_id == note.id));
}

#[test]
fn inline_tags_are_derived_and_removed_by_editing_text() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Calculus", "Thinking about #calculus and #maths.", &["maths"]);

    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.inline_tags, vec!["calculus", "maths"]);
    let counts = v.tag_counts().unwrap();
    let maths = count_for(&counts, "maths").unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 1));
    let calc = count_for(&counts, "calculus").unwrap();
    assert_eq!((calc.count, calc.frontmatter_count, calc.inline_count), (1, 0, 1));

    // Edit the text: #calculus goes away, #maths stays.
    v.set_body(&note.id, "Thinking about #maths only.").unwrap();
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.inline_tags, vec!["maths"]);
    assert!(count_for(&v.tag_counts().unwrap(), "calculus").is_none());
    let maths = count_for(&v.tag_counts().unwrap(), "maths").cloned().unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 1));

    // Removing #maths from the text leaves the explicit frontmatter tag.
    v.set_body(&note.id, "No hashtags any more.").unwrap();
    let view = v.read_note(&note.id).unwrap();
    assert!(view.inline_tags.is_empty());
    let counts = v.tag_counts().unwrap();
    let maths = count_for(&counts, "maths").unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 0));
}

#[test]
fn rename_tag_rewrites_frontmatter_and_inline_across_notes() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let a = new_note(&mut v, "A", "Intro #maths and `#maths` in code.", &["maths"]);
    let b = new_note(&mut v, "B", "See #maths here.", &["system"]);
    let c = new_note(&mut v, "C", "No inline tag.", &["maths", "other"]);
    let untouched = new_note(&mut v, "D", "Nothing to see #physics.", &["physics"]);

    let res = v.rename_tag("#maths", "Mathematics").unwrap();
    assert_eq!(res.from, "maths");
    assert_eq!(res.to, "mathematics");
    assert_eq!(res.notes_changed, 3);
    let mut ids = res.note_ids.clone();
    ids.sort();
    let mut expected = vec![a.id.clone(), b.id.clone(), c.id.clone()];
    expected.sort();
    assert_eq!(ids, expected);

    let va = v.read_note(&a.id).unwrap();
    assert_eq!(va.note.tags, vec!["mathematics"]);
    assert_eq!(va.inline_tags, vec!["mathematics"]);
    assert!(va.blocks[0].text.contains("#mathematics and `#maths` in code."));

    let vb = v.read_note(&b.id).unwrap();
    assert_eq!(vb.note.tags, vec!["system"]);
    assert_eq!(vb.inline_tags, vec!["mathematics"]);
    assert!(vb.blocks[0].text.contains("See #mathematics here."));

    let vc = v.read_note(&c.id).unwrap();
    assert_eq!(vc.note.tags, vec!["mathematics", "other"]);

    let vd = v.read_note(&untouched.id).unwrap();
    assert_eq!(vd.note.tags, vec!["physics"]);
    assert_eq!(vd.inline_tags, vec!["physics"]);

    let counts = v.tag_counts().unwrap();
    assert!(count_for(&counts, "maths").is_none());
    let m = count_for(&counts, "mathematics").unwrap();
    // A and C carry it in frontmatter; A and B carry inline #mathematics.
    assert_eq!((m.count, m.frontmatter_count, m.inline_count), (3, 2, 2));
    assert_eq!(count_for(&counts, "system").unwrap().count, 1);
    assert_eq!(count_for(&counts, "other").unwrap().count, 1);

    // On disk the frontmatter was rewritten too.
    let raw = fs::read_to_string(tv.root.join(&va.note.path)).unwrap();
    let parsed = parse_note_file(&raw).unwrap().0.unwrap();
    assert_eq!(parsed.tags, vec!["mathematics"]);

    // Renaming to the same name is a no-op.
    let same = v.rename_tag("mathematics", "#mathematics").unwrap();
    assert_eq!(same.notes_changed, 0);

    // Renaming into an existing tag merges and de-duplicates.
    let merged = v.rename_tag("other", "mathematics").unwrap();
    assert_eq!(merged.notes_changed, 1);
    assert_eq!(v.read_note(&c.id).unwrap().note.tags, vec!["mathematics"]);
    let counts = v.tag_counts().unwrap();
    assert!(count_for(&counts, "other").is_none());
    assert_eq!(count_for(&counts, "mathematics").unwrap().count, 3);

    // Invalid targets are rejected.
    let err = v.rename_tag("mathematics", "###").unwrap_err();
    assert!(matches!(err, AswatthaError::InvalidArgument(_)));
}

#[test]
fn delete_tag_removes_frontmatter_and_inline_across_notes() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let a = new_note(&mut v, "A", "Hello #maths world.", &["maths", "keep"]);
    let b = new_note(&mut v, "B", "Start #maths and more.", &["other"]);
    let c = new_note(&mut v, "C", "Kept `#maths` in code.", &[]);

    let res = v.delete_tag("#maths").unwrap();
    assert_eq!(res.tag, "maths");
    // C only mentions `#maths` inside a code span, so it is untouched.
    assert_eq!(res.notes_changed, 2);
    let mut changed_ids = res.note_ids.clone();
    changed_ids.sort();
    let mut expect_ids = vec![a.id.clone(), b.id.clone()];
    expect_ids.sort();
    assert_eq!(changed_ids, expect_ids);

    let va = v.read_note(&a.id).unwrap();
    assert_eq!(va.note.tags, vec!["keep"]);
    assert!(va.inline_tags.is_empty());
    assert_eq!(va.blocks[0].text, "Hello world.");

    let vb = v.read_note(&b.id).unwrap();
    assert_eq!(vb.note.tags, vec!["other"]);
    assert_eq!(vb.blocks[0].text, "Start and more.");

    let vc = v.read_note(&c.id).unwrap();
    assert_eq!(vc.blocks[0].text, "Kept `#maths` in code.");

    let counts = v.tag_counts().unwrap();
    assert!(count_for(&counts, "maths").is_none());
    assert_eq!(count_for(&counts, "keep").unwrap().count, 1);
    assert_eq!(count_for(&counts, "other").unwrap().count, 1);

    // Deleting a tag that does not exist changes nothing.
    let none = v.delete_tag("ghost").unwrap();
    assert_eq!(none.notes_changed, 0);
}

#[test]
fn index_tag_tables_track_counts_distinct_notes_and_removal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    let mut index = Index::open(&path).unwrap();
    let note = |id: &str, fm: &[&str], inline: &[&str]| IndexedNote {
        id: id.to_string(),
        path: format!("notes/{id}.md"),
        title: id.to_string(),
        body: String::new(),
        tags: fm.iter().map(|s| s.to_string()).collect(),
        inline_tags: inline.iter().map(|s| s.to_string()).collect(),
        aliases: vec![],
        note_type: None,
        created: "2026-01-01T00:00:00Z".into(),
        updated: "2026-01-01T00:00:00Z".into(),
        created_ms: 1,
        updated_ms: 1,
        extra: Default::default(),
        moment_ms: vec![],
        note_moment_ms: vec![],
        content_hash: "h".into(),
        links: vec![],
        blocks: vec![],
        tokens: vec![],
        block_texts: vec![],
    };
    index.upsert_note(&note("a", &["maths", "shared"], &["shared", "inline-only"])).unwrap();
    index.upsert_note(&note("b", &["shared"], &[])).unwrap();
    index.upsert_note(&note("c", &["maths"], &["inline-only"])).unwrap();

    let counts = index.tag_counts().unwrap();
    // Sorted by count desc, then tag asc: maths(2) / shared(2) / inline-only(2)
    assert_eq!(counts.len(), 3);
    assert!(counts.iter().all(|c| c.count == 2));
    let maths = count_for(&counts, "maths").unwrap();
    assert_eq!((maths.frontmatter_count, maths.inline_count), (2, 0));
    let shared = count_for(&counts, "shared").unwrap();
    assert_eq!((shared.frontmatter_count, shared.inline_count), (2, 1));
    let inline = count_for(&counts, "inline-only").unwrap();
    assert_eq!((inline.frontmatter_count, inline.inline_count), (0, 2));

    assert_eq!(index.notes_with_tag("maths").unwrap(), vec!["a", "c"]);
    assert_eq!(index.notes_with_tag("#shared").unwrap(), vec!["a", "b"]);
    assert_eq!(index.tags_for_note("a").unwrap(), vec!["inline-only", "maths", "shared"]);

    // Updating a note drops the rows it no longer carries; tags still held
    // by other notes stay, with their counts reduced.
    index.upsert_note(&note("a", &["maths"], &[])).unwrap();
    let counts = index.tag_counts().unwrap();
    let shared = count_for(&counts, "shared").unwrap();
    assert_eq!((shared.count, shared.frontmatter_count, shared.inline_count), (1, 1, 0));
    let inline = count_for(&counts, "inline-only").unwrap();
    assert_eq!((inline.count, inline.frontmatter_count, inline.inline_count), (1, 0, 1));
    assert_eq!(count_for(&counts, "maths").unwrap().count, 2);

    // Removing a note drops tags only that note carried.
    index.remove_note("c").unwrap();
    let counts = index.tag_counts().unwrap();
    assert!(count_for(&counts, "inline-only").is_none());
    assert_eq!(count_for(&counts, "maths").unwrap().count, 1);
    assert_eq!(count_for(&counts, "shared").unwrap().count, 1);
    index.remove_note("a").unwrap();
    index.remove_note("b").unwrap();
    assert!(index.tag_counts().unwrap().is_empty());
}

#[test]
fn old_schema_index_self_heals_and_rebuilds_tags() {
    let tv = TestVault::new();
    let (note_id, tag_counts_before) = {
        let mut v = tv.open();
        let note = new_note(&mut v, "Tagged", "Body #inline.", &["maths"]);
        let counts = v.tag_counts().unwrap();
        (note.id, counts)
    };
    assert_eq!(tag_counts_before.len(), 2);

    // Simulate an index written by the previous schema (version 3, no tag
    // tables): on reopen the vault must drop/recreate and rebuild tags.
    let index_path = tv.state.join("index.sqlite");
    {
        let idx = Index::open(&index_path).unwrap();
        idx.set_meta("schema_version", "3").unwrap();
    }
    let mut v = tv.open();
    let counts = v.tag_counts().unwrap();
    assert_eq!(counts.len(), 2);
    let maths = count_for(&counts, "maths").unwrap();
    assert_eq!((maths.count, maths.frontmatter_count, maths.inline_count), (1, 1, 0));
    let inline = count_for(&counts, "inline").unwrap();
    assert_eq!((inline.count, inline.frontmatter_count, inline.inline_count), (1, 0, 1));
    assert_eq!(v.notes_with_tag("maths").unwrap(), vec![note_id]);
}
