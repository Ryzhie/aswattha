//! W64 integration tests: the Quote thought form, its synthesis, and the
//! word-for-word guard against a vault's sources and transcripts.

use aswattha_core::model::{BlockKind, NewNote, SourceRef};
use aswattha_core::quote::NewQuote;
use aswattha_core::sources::{NewSource, TranscriptSegment};
use aswattha_core::{Vault, VaultOptions};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W64 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

fn add_note(vault: &mut Vault, title: &str, body: &str) -> String {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            ..Default::default()
        })
        .unwrap()
        .id
}

const PASSAGE: &str = "Good explanations are hard to vary. Every detail does work: change one part and the explanation stops reaching the thing it was meant to explain.";

#[test]
fn guard_names_the_source_and_the_matching_passage() {
    let (_dir, mut vault) = temp_vault();
    vault
        .create_source(NewSource {
            title: "The Beginning of Infinity".into(),
            author: Some("David Deutsch".into()),
            text: PASSAGE.into(),
            ..Default::default()
        })
        .unwrap();

    // Eight words in a row copied from the source: the guard speaks up.
    let typed = "Good explanations are hard to vary. Every detail does work:";
    let hit = vault.source_match(typed, None).unwrap().expect("a match");
    assert_eq!(hit.source_title, "The Beginning of Infinity");
    assert_eq!(hit.source_author.as_deref(), Some("David Deutsch"));
    assert!(hit.matched_words >= 8, "matched {} words", hit.matched_words);
    assert!(hit.passage.starts_with("Good explanations are hard to vary."));
    assert_eq!(hit.char_start, 0);
    assert_eq!(hit.char_end, hit.passage.len());

    // A shorter overlap stays quiet.
    let short = "Good explanations are hard to vary.";
    assert!(vault.source_match(short, None).unwrap().is_none());

    // Unrelated prose stays quiet too.
    let own = "The graph is the backbone of the whole system and grows as the vault grows.";
    assert!(vault.source_match(own, None).unwrap().is_none());
}

#[test]
fn guard_reads_transcripts_and_reports_the_timestamp() {
    let (_dir, mut vault) = temp_vault();
    let detail = vault
        .create_source(NewSource {
            title: "How explanations work".into(),
            kind: Some("video".into()),
            allow_empty_text: true,
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    vault
        .save_source_transcript(
            &source_id,
            vec![
                TranscriptSegment {
                    start_ms: 872_000,
                    end_ms: 890_000,
                    text: "A good explanation is hard to vary because every single detail in it does real work.".into(),
                },
                TranscriptSegment {
                    start_ms: 890_000,
                    end_ms: 910_000,
                    text: "When you can swap a detail out without noticing, the story was never explaining anything.".into(),
                },
            ],
        )
        .unwrap();

    let typed = "a good explanation is hard to vary because every single detail in it does real work";
    let hit = vault.source_match(typed, None).unwrap().expect("a transcript match");
    assert_eq!(hit.source_title, "How explanations work");
    assert_eq!(hit.start_ms, Some(872_000));
    assert_eq!(hit.locator_label, "14:32");
    assert_eq!(hit.block_id, "transcript:0");
    assert!(hit.matched_words >= 8);
}

#[test]
fn quote_thought_keeps_the_source_and_the_synthesis_apart() {
    let (_dir, mut vault) = temp_vault();
    let note_id = add_note(&mut vault, "Explanations", "");
    let source = SourceRef {
        source_id: "src_test".into(),
        page: Some(14),
        ..Default::default()
    };
    let block = vault
        .insert_quote(
            &note_id,
            NewQuote {
                text: PASSAGE.into(),
                source: Some(source.clone()),
                synthesis: None,
                after: None,
            },
        )
        .unwrap();
    assert_eq!(block.kind, BlockKind::Quote);
    assert_eq!(block.text, PASSAGE);
    assert_eq!(block.source_refs, vec![source.clone()]);
    assert!(block.synthesis.is_none());

    // The markdown projection keeps the quote sigil and the exact passage.
    let view = vault.read_note(&note_id).unwrap();
    let md = std::fs::read_to_string(vault.root().join(&view.note.path)).unwrap();
    assert!(md.contains(&format!("“ {PASSAGE}")), "projected markdown:\n{md}");

    // Synthesis is its own field, never merged into the quote.
    let with_synth = vault
        .set_synthesis(&note_id, &block.id, Some("An explanation earns trust when no detail can drift."))
        .unwrap();
    assert_eq!(with_synth.kind, BlockKind::Quote);
    assert_eq!(with_synth.text, PASSAGE);
    assert_eq!(
        with_synth.synthesis.as_deref(),
        Some("An explanation earns trust when no detail can drift.")
    );

    // Clearing it leaves the quote intact.
    let cleared = vault.set_synthesis(&note_id, &block.id, None).unwrap();
    assert!(cleared.synthesis.is_none());
    assert_eq!(cleared.text, PASSAGE);

    // Round-trip through the tree: the kind and the source survive a reload.
    let tree = vault.tree(&note_id).unwrap();
    let reloaded = &tree.roots[0].block;
    assert_eq!(reloaded.kind, BlockKind::Quote);
    assert_eq!(reloaded.source_refs, vec![source]);
}

#[test]
fn typed_text_converts_into_a_quote_with_the_source_attached() {
    let (_dir, mut vault) = temp_vault();
    vault
        .create_source(NewSource {
            title: "The Beginning of Infinity".into(),
            text: PASSAGE.into(),
            ..Default::default()
        })
        .unwrap();
    let note_id = add_note(
        &mut vault,
        "Reading notes",
        "Good explanations are hard to vary. Every detail does work.\n",
    );
    let block_id = vault.read_note(&note_id).unwrap().blocks[0].id.clone();
    let hit = vault
        .source_match("Good explanations are hard to vary. Every detail does work.", None)
        .unwrap()
        .unwrap();
    assert_eq!(hit.source_title, "The Beginning of Infinity");

    let converted = vault
        .quote_block(
            &note_id,
            &block_id,
            Some(SourceRef {
                source_id: hit.source_id.clone(),
                ..Default::default()
            }),
        )
        .unwrap();
    assert_eq!(converted.kind, BlockKind::Quote);
    assert_eq!(converted.text, "Good explanations are hard to vary. Every detail does work.");
    assert_eq!(converted.source_refs.len(), 1);
    assert_eq!(converted.source_refs[0].source_id, hit.source_id);

    // Once it is a quote the guard stays quiet about it.
    let tree = vault.tree(&note_id).unwrap();
    assert_eq!(tree.roots[0].block.kind, BlockKind::Quote);
}
