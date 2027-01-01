//! W63 — thoughts first-class: stream sections, the thought library, and
//! transcending a thought into a stream of its own (with the link kept).

use std::path::PathBuf;

use tempfile::TempDir;

use aswattha_core::{NewNote, Vault, VaultOptions};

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
            Some("thoughts-test"),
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

fn note(vault: &mut Vault, title: &str, body: &str, tags: &[&str]) -> String {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            note_type: None,
            tags: tags.iter().map(|t| t.to_string()).collect(),
            aliases: Vec::new(),
            extra: Default::default(),
            path: None,
        })
        .unwrap()
        .id
}

fn tree_block_ids(vault: &mut Vault, note_id: &str) -> Vec<String> {
    let tree = vault.tree(note_id).unwrap();
    tree.roots.iter().map(|r| r.block.id.clone()).collect()
}

#[test]
fn section_from_selection_groups_thoughts_and_projects_a_heading() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let id = note(
        &mut v,
        "Stream of thought",
        "First thought here.\n\nSecond thought here.\n\nThird thought here.\n\nFourth thought here.",
        &["thinking"],
    );
    let ids = tree_block_ids(&mut v, &id);
    assert_eq!(ids.len(), 4);

    let tree = v
        .section_create(&id, Some("Middle ideas"), None, &ids[1..3].to_vec())
        .unwrap();
    assert_eq!(tree.sections.len(), 1);
    assert_eq!(tree.sections[0].name, "Middle ideas");
    assert_eq!(tree.sections[0].count, 2);
    // The two selected thoughts moved together directly after the first.
    assert_eq!(tree.roots[0].block.id, ids[0]);
    assert_eq!(tree.roots[1].block.id, ids[1]);
    assert_eq!(tree.roots[2].block.id, ids[2]);
    assert!(tree.roots[1].block.section.is_some());
    assert_eq!(tree.roots[1].block.section, tree.roots[2].block.section);
    assert!(tree.roots[0].block.section.is_none());

    // The markdown projection stays readable: a heading before the section.
    let md = std::fs::read_to_string(tv.root.join("notes/stream-of-thought.md")).unwrap();
    assert!(md.contains("## Middle ideas"), "markdown missing heading:\n{md}");
    let heading_at = md.find("## Middle ideas").unwrap();
    let first_at = md.find("First thought here.").unwrap();
    let second_at = md.find("Second thought here.").unwrap();
    assert!(first_at < heading_at && heading_at < second_at);
    // Frontmatter carries the section list.
    assert!(md.contains("sections:"));
}

#[test]
fn assigning_a_thought_moves_it_between_sections() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let id = note(
        &mut v,
        "Two parts",
        "Alpha.\n\nBeta.\n\nGamma.\n\nDelta.",
        &[],
    );
    let ids = tree_block_ids(&mut v, &id);
    let tree = v
        .section_create(&id, Some("Part one"), None, &ids[0..1].to_vec())
        .unwrap();
    let one = tree.sections[0].id.clone();
    let tree = v
        .section_create(&id, Some("Part two"), None, &ids[2..3].to_vec())
        .unwrap();
    assert_eq!(tree.sections.len(), 2);
    let two = tree
        .sections
        .iter()
        .find(|s| s.name == "Part two")
        .unwrap()
        .id
        .clone();

    // Move Gamma into Part one: it lands after Alpha with that section.
    let tree = v.section_assign(&id, &ids[2], Some(&one)).unwrap();
    let gamma = tree
        .roots
        .iter()
        .find(|r| r.block.id == ids[2])
        .unwrap()
        .block
        .clone();
    assert_eq!(gamma.section.as_deref(), Some(one.as_str()));
    let order: Vec<String> = tree.roots.iter().map(|r| r.block.id.clone()).collect();
    assert_eq!(order, vec![ids[0].clone(), ids[2].clone(), ids[1].clone(), ids[3].clone()]);

    // Out of every section: it lands at the end, ungrouped.
    let tree = v.section_assign(&id, &ids[2], None).unwrap();
    let gamma = tree
        .roots
        .iter()
        .find(|r| r.block.id == ids[2])
        .unwrap()
        .block
        .clone();
    assert!(gamma.section.is_none());
    // A section with no thoughts left is no longer listed (its thoughts stay).
    assert!(tree.sections.iter().all(|s| s.id != two));
    assert_eq!(tree.sections.len(), 1);
    assert_eq!(tree.sections[0].id, one);
    assert_eq!(tree.sections[0].count, 1);

    // Rename + delete leave the thoughts alone.
    let tree = v.section_rename(&id, &one, Some("Renamed part"), Some("what it holds")).unwrap();
    let renamed = tree.sections.iter().find(|s| s.id == one).unwrap();
    assert_eq!(renamed.name, "Renamed part");
    assert_eq!(renamed.summary.as_deref(), Some("what it holds"));
    let tree = v.section_delete(&id, &one).unwrap();
    assert!(tree.sections.iter().all(|s| s.id != one));
    assert_eq!(tree.roots.len(), 4);
}

#[test]
fn library_sees_every_thought_with_stream_kind_section_and_links() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let id = note(
        &mut v,
        "First stream",
        "? Why is the sky dark at night?\n\n! The dark sky is evidence of a beginning.",
        &["cosmology"],
    );
    note(&mut v, "Second stream", "~ A half-formed idea about light.", &[]);
    let ids = tree_block_ids(&mut v, &id);
    v.section_create(&id, Some("Openings"), None, &ids[0..1].to_vec())
        .unwrap();

    let library = v.thought_library().unwrap();
    assert!(library.len() >= 3);
    let question = library.iter().find(|e| e.id == ids[0]).unwrap();
    assert_eq!(question.stream_title, "First stream");
    assert_eq!(question.section.as_deref(), Some("Openings"));
    assert_eq!(question.kind, aswattha_core::BlockKind::Question);
    assert!(question.tags.contains(&"cosmology".to_string()));
    assert!(question.words > 0);
    let other = library.iter().find(|e| e.stream_title == "Second stream").unwrap();
    assert_eq!(other.kind, aswattha_core::BlockKind::Fleeting);
}

#[test]
fn promoting_a_thought_creates_a_stream_and_keeps_the_link_back() {
    let tv = TestVault::new();
    let mut v = tv.open();
    let id = note(
        &mut v,
        "Night sky",
        "Entropy sets the arrow of time.\n\nA beginning implies a cause.",
        &["cosmology"],
    );
    let ids = tree_block_ids(&mut v, &id);

    let created = v.promote_thought(&id, &ids[0], None).unwrap();
    assert!(!created.title.is_empty());
    let source = v.read_note(&id).unwrap();
    let new_view = v.read_note(&created.id).unwrap();
    // The new stream carries the thought and the link back to the block.
    let texts: Vec<String> = new_view.blocks.iter().map(|b| b.text.clone()).collect();
    assert!(texts.iter().any(|t| t.contains("Entropy sets the arrow of time.")));
    assert!(texts
        .iter()
        .any(|t| t.contains(&format!("[[Night sky#^{}]]", ids[0]))));

    // The origin thought now lists the new stream under its refs.
    let refs = v.thought_refs(&id).unwrap();
    let hit = refs
        .iter()
        .find(|r| r.block_id == ids[0] && r.from_note_id == created.id)
        .expect("the promoted stream should reference the origin thought");
    assert_eq!(hit.from_note_title, created.title);
    assert!(!source.blocks.is_empty());

    // Synthesising several thoughts drafts one stream from them.
    let synth = v
        .synthesize_thoughts(&id, &ids.clone(), Some("My synthesis"))
        .unwrap();
    assert_eq!(synth.title, "My synthesis");
    let synth_view = v.read_note(&synth.id).unwrap();
    assert!(synth_view.blocks.len() >= 4);
    let synth_refs = v.thought_refs(&id).unwrap();
    assert!(synth_refs.iter().any(|r| r.from_note_id == synth.id && r.block_id == ids[1]));

    // Folding a thought into another stream appends it with its link back.
    let into = note(&mut v, "Garden", "A place for grown thoughts.", &[]);
    v.promote_into(&id, &ids[1..2].to_vec(), &into).unwrap();
    let garden = v.read_note(&into).unwrap();
    let garden_texts: Vec<String> = garden.blocks.iter().map(|b| b.text.clone()).collect();
    assert!(garden_texts.iter().any(|t| t.contains("A beginning implies a cause.")));
    assert!(garden_texts
        .iter()
        .any(|t| t.contains(&format!("[[Night sky#^{}]]", ids[1]))));
}
