//! The `.asw` seam: a note projects to an asw stream, the stream parses with
//! the `asw` crate, and reading it back preserves content and structure.

use std::fs;
use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::asw_format::{note_from_stream, note_to_stream};
use aswattha_core::{
    BlockKind, EdgeKind, ImportStatus, LinkOrigin, NewNote, Vault, VaultOptions,
};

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

fn new_note(vault: &mut Vault, title: &str, body: &str, tags: &[&str]) -> aswattha_core::NoteSummary {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        })
        .unwrap()
}

const BODY: &str = "\
! A wave carries *energy* through the medium, not **matter**.

  > Its amplitude sets the ~~rate~~ of energy, the <u>intensity</u>.

    ? Does the definition hold for a standing wave?

  + A rope moves up and down; there is no net drift.

\u{201c} A wave is a disturbance that travels through a medium.

/ A pulse is not a wave.

= A wave is a disturbance that travels through a medium.
";

#[test]
fn note_roundtrips_through_asw_with_structure_intact() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let note = new_note(&mut v, "Progressive waves", BODY, &["physics", "waves"]);
    let view = v.read_note(&note.id).unwrap();
    assert_eq!(view.blocks.len(), 7);

    // A relation: the claim supports the question below it.
    let claim_id = view.blocks[0].id.clone();
    let question_id = view.blocks[2].id.clone();
    v.set_block_link(
        &note.id,
        &claim_id,
        &question_id,
        EdgeKind::Supports,
        LinkOrigin::Explicit,
    )
    .unwrap();

    let before = v.read_note(&note.id).unwrap();
    let stream = note_to_stream(&before);
    let text = stream.render();

    // The written .asw is valid per the asw crate's own parser and canonical.
    let parsed = asw::parse(&text).expect("written .asw must parse");
    assert_eq!(parsed.render(), text);
    assert_eq!(parsed.thoughts().count(), before.blocks.len());
    assert_eq!(parsed.header.title.as_deref(), Some("Progressive waves"));
    assert_eq!(parsed.header.tags, vec!["physics", "waves"]);

    // Kinds, depth, marks, id and relation all show in the text.
    assert!(text.contains("claim: A wave carries *energy* through the medium, not **matter**."));
    assert!(text.contains("  branch: Its amplitude sets the ~~rate~~ of energy, the __intensity__."));
    assert!(text.contains("    question: Does the definition hold for a standing wave?"));
    let claim_line = parsed
        .thoughts()
        .find(|t| t.id.as_ref().map(|i| i.as_str()) == Some(claim_id.as_str()))
        .expect("claim line carries its block id");
    let relation = claim_line.relation.as_ref().expect("claim line carries a relation");
    assert_eq!(relation.kind, "supports");
    assert_eq!(relation.target, question_id);

    // Read it back into a new note and compare.
    let outcome = v.import_asw(None, &text).unwrap();
    assert_eq!(outcome.status, ImportStatus::Created);
    let after = v.read_note(&outcome.note_id).unwrap();
    assert_eq!(after.note.title, before.note.title);
    assert_eq!(after.note.tags, before.note.tags);
    assert_eq!(after.blocks.len(), before.blocks.len());
    for (a, b) in before.blocks.iter().zip(after.blocks.iter()) {
        assert_eq!(a.text, b.text, "block text preserved");
        assert_eq!(a.kind, b.kind, "block kind preserved");
        assert_eq!(a.depth, b.depth, "branch depth preserved");
        assert_eq!(a.parent, b.parent, "parent link preserved");
        assert_eq!(a.id, b.id, "block id carried by the asw line id");
    }
    let before_links: Vec<_> = before
        .edges
        .iter()
        .filter(|e| e.kind.is_block_link() && e.origin == LinkOrigin::Explicit)
        .map(|e| (e.from.clone(), e.to.clone(), e.kind))
        .collect();
    let after_links: Vec<_> = after
        .edges
        .iter()
        .filter(|e| e.kind.is_block_link() && e.origin == LinkOrigin::Explicit)
        .map(|e| (e.from.clone(), e.to.clone(), e.kind))
        .collect();
    assert_eq!(before_links.len(), 1);
    assert_eq!(before_links, after_links, "block link survives the trip");
}

#[test]
fn asw_file_is_read_into_a_note() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let body = "\
@id 01JASWTESTNOTE
@title From asw
@created 2027-01-01T00:00:00Z
@tags physics, waves
@type idea

claim: A wave carries **energy**. | blk_01ASWA -> answers [[blk_01ASWB]]
  question: Does it fit a two-mark answer? | blk_01ASWB
  evidence: A rope moves up and down.
contrast(but): Useful in the end? | blk_01ASWC
";
    let out = v.import_asw(None, body).unwrap();
    assert_eq!(out.status, ImportStatus::Created);
    let view = v.read_note(&out.note_id).unwrap();
    assert_eq!(view.note.title, "From asw");
    assert_eq!(view.note.tags, vec!["physics", "waves"]);
    assert_eq!(view.note.note_type.as_deref(), Some("idea"));
    assert_eq!(view.blocks.len(), 4);
    assert_eq!(view.blocks[0].kind, BlockKind::Claim);
    assert_eq!(view.blocks[0].text, "A wave carries **energy**.");
    assert_eq!(view.blocks[0].id, "blk_01ASWA");
    assert_eq!(view.blocks[1].kind, BlockKind::Question);
    assert_eq!(view.blocks[1].depth, 1);
    assert_eq!(view.blocks[1].parent.as_deref(), Some("blk_01ASWA"));
    assert_eq!(view.blocks[2].kind, BlockKind::Evidence);
    assert_eq!(view.blocks[3].kind, BlockKind::Contrast);
    assert_eq!(view.blocks[3].depth, 0);
    let link = view
        .edges
        .iter()
        .find(|e| e.kind == EdgeKind::Answers)
        .expect("answers relation became a block link");
    assert_eq!(link.from, "blk_01ASWA");
    assert_eq!(link.to, "blk_01ASWB");

    // A .asw file dropped on disk imports through the same path.
    let path = tv.root.join("dropped.asw");
    fs::write(&path, body).unwrap();
    let again = v.import_file(&path).unwrap();
    assert_eq!(again.status, ImportStatus::Created);
    assert_eq!(again.blocks_added, 4);
}

#[test]
fn vault_exports_asw_files() {
    let tv = TestVault::new();
    let mut v = tv.open();
    new_note(&mut v, "Alpha", "! One thought.\n", &["a"]);
    new_note(&mut v, "Beta", "question: Two?\n", &[]);
    let out = tv.root.join("asw-out");
    let written = v.export_asw_dir(&out).unwrap();
    assert_eq!(written.len(), 2);
    for path in &written {
        let text = fs::read_to_string(path).unwrap();
        assert!(asw::parse(&text).is_ok(), "{path:?} must be valid .asw");
    }
    let alpha = fs::read_to_string(out.join("alpha.asw")).unwrap();
    assert!(alpha.contains("@title Alpha"));
    assert!(alpha.contains("claim: One thought."));
}

#[test]
fn marks_round_trip_through_asw_runs() {
    let text = "plain **bold** and *italic* and ~~strike~~ and <u>under</u> and [[Link]]";
    let marks = aswattha_core::asw_format::marks_from_markdown(text);
    let thought = asw::Thought {
        depth: 0,
        kind: asw::Kind::Text,
        arg: None,
        text: marks,
        id: None,
        relation: None,
    };
    let back = aswattha_core::asw_format::thought_to_markdown(&thought);
    assert_eq!(back, text);
    let stream = asw::Stream {
        header: asw::Header::default(),
        lines: vec![asw::Line::Thought(thought)],
    };
    let parsed = asw::parse(&stream.render()).unwrap();
    let note = note_from_stream(&parsed);
    assert_eq!(note.blocks[0].text, text);
}


