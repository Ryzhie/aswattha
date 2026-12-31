//! W15 integration tests: Lexicon, Sources/Library, linguistic mirror, and
//! Field Sheets capture.

use aswattha_core::fields::{
    blocks_to_outline, parse_sheet_text, render_sheet_outline, render_template_svg, SheetPaper,
};
use aswattha_core::lexicon::{LexiconLookupInput, LexiconReviewInput};
use aswattha_core::model::{BlockKind, NewNote};
use aswattha_core::sources::{
    NewAnnotation, NewSource, QuoteToNoteInput, ReadingState, SourceKind, SourcePatch,
};
use aswattha_core::ulid::now_ms;
use aswattha_core::{Vault, VaultOptions};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W15 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

fn add_note(vault: &mut Vault, title: &str, note_type: Option<&str>, body: &str) -> String {
    vault
        .create_note(NewNote {
            title: title.to_string(),
            body: body.to_string(),
            note_type: note_type.map(str::to_string),
            ..Default::default()
        })
        .unwrap()
        .id
}

fn sample_source_text() -> &'static str {
    "First Principles\n\nDifferentiation from first principles is the core method. It shows how a derivative is built because a limit collapses two points. For example, the chord gradient becomes the tangent.\n\nIntegration is accumulation. Therefore an integral adds thin slices of a quantity. However, not every function is integrable. The invariant measure is the subtle part."
}

#[test]
fn source_lifecycle_metadata_shelves_and_dna() {
    let (_dir, mut vault) = temp_vault();
    let shelf = vault.create_shelf("Philosophy").unwrap();
    assert_eq!(shelf.name, "Philosophy");
    assert!(vault.create_shelf("philosophy").is_err(), "shelf names are unique case-insensitively");

    let detail = vault
        .create_source(NewSource {
            title: "First Principles".into(),
            author: Some("A. Thinker".into()),
            kind: Some("book".into()),
            url: Some("https://example.org/first-principles".into()),
            year: Some(2024),
            text: sample_source_text().into(),
            shelf_id: Some(shelf.id.clone()),
            tags: vec!["maths".into()],
            admitted_by: Some("F1".into()),
            reading_state: Some("reading".into()),
            allow_empty_text: false,
        })
        .unwrap();
    let src = &detail.source;
    assert!(src.id.starts_with("src_"));
    assert_eq!(src.title, "First Principles");
    assert_eq!(src.author.as_deref(), Some("A. Thinker"));
    assert_eq!(src.kind, SourceKind::Book);
    assert_eq!(src.year, Some(2024));
    assert_eq!(src.reading_state, ReadingState::Reading);
    assert_eq!(src.shelf_id.as_deref(), Some(shelf.id.as_str()));
    assert_eq!(src.admitted_by.as_deref(), Some("F1"));
    assert!(src.hash.starts_with("sha256:"));
    assert_eq!(detail.blocks.len(), 3, "one block per paragraph: {:?}", detail.blocks);
    assert!(detail.blocks.iter().all(|b| b.kind == "plain"));
    assert!(detail.source.path.starts_with("notes/sources/"), "{}", detail.source.path);
    assert!(vault.root().join(&detail.source.path).exists());
    assert!(vault.root().join(".aswattha/sources").join(format!("{}.json", src.id)).exists());
    assert!(vault.root().join(".aswattha/sources").join(format!("{}.dna.json", src.id)).exists());

    // Source note is type=source and carries tokens in the index.
    let note = vault.read_note(&src.note_id).unwrap();
    assert_eq!(note.note.note_type.as_deref(), Some("source"));
    let tokens = vault.tokens(&src.note_id).unwrap();
    assert!(tokens.iter().any(|b| b.tokens.iter().any(|t| t.norm == "differentiation")));

    // DNA: key phrases, fingerprint, clusters, chains, chunks.
    let dna = &detail.dna;
    assert_eq!(dna.stats.paragraphs, 3);
    assert!(!dna.chunks.is_empty());
    assert!(dna.chunks.iter().all(|c| c.id.starts_with("src:p")));
    assert!(!dna.key_phrases.is_empty());
    assert!(dna.key_phrases.iter().any(|k| k.term == "first principles" || k.term == "differentiation" || k.term == "accumulation"));
    assert!(dna.fingerprint.total_words > 30);
    assert!(dna.fingerprint.type_token_ratio > 0.0 && dna.fingerprint.type_token_ratio <= 1.0);
    assert!(dna.fingerprint.avg_sentence_length > 3.0);
    assert!(dna.fingerprint.rare_words.iter().any(|r| r.word == "accumulation" || r.word == "differentiation" || r.word == "invariant"));
    assert!(dna.fingerprint.connectives.iter().any(|c| c.term == "because" || c.term == "therefore" || c.term == "however"));
    assert!(dna.fingerprint.person.first == 0);
    assert!(!dna.clusters.is_empty());
    assert!(!dna.chains.is_empty());
    assert!(dna.chains.iter().any(|c| c.steps.iter().any(|s| s.role == "conclusion")));
    assert!(dna.sections.iter().any(|s| s.name == "First Principles"));
    let stats = vault.source_dna(&src.id).unwrap();
    assert_eq!(stats.key_phrases.len(), dna.key_phrases.len());

    // Update reading state and progress.
    let updated = vault
        .update_source(
            &src.id,
            SourcePatch {
                reading_state: Some("done".into()),
                progress: Some(0.5),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(updated.source.reading_state, ReadingState::Finished);

    // Update metadata/title (renames the note).
    let renamed = vault
        .update_source(
            &src.id,
            SourcePatch {
                title: Some("First Principles, revised".into()),
                author: Some("B. Writer".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(renamed.source.title, "First Principles, revised");
    assert_eq!(vault.read_note(&src.note_id).unwrap().note.title, "First Principles, revised");

    // Library overview.
    let library = vault.library_overview().unwrap();
    assert_eq!(library.sources.len(), 1);
    assert_eq!(library.shelves.len(), 1);
    assert_eq!(library.counts.finished, 1);
    assert_eq!(library.counts.by_kind.get("book").copied(), Some(1));

    // Deleting the shelf keeps the source, clearing its shelf.
    assert!(vault.delete_shelf(&shelf.id).unwrap());
    let after = vault.get_source(&src.id).unwrap();
    assert!(after.source.shelf_id.is_none());
    assert_eq!(vault.library_overview().unwrap().sources.len(), 1);

    // Deleting the source removes the note and metadata files.
    assert!(vault.delete_source(&src.id).unwrap());
    assert!(vault.get_source(&src.id).is_err());
    assert!(vault.list_notes().unwrap().iter().all(|n| n.id != src.note_id));
    assert!(!vault.root().join(".aswattha/sources").join(format!("{}.json", src.id)).exists());
}

#[test]
fn annotations_anchor_to_source_text_and_quote_creates_literature_note() {
    let (_dir, mut vault) = temp_vault();
    let detail = vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: sample_source_text().into(),
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    let block = &detail.blocks[1];
    let needle = "a derivative is built";
    let start = block.text.find(needle).unwrap();
    let end = start + needle.len();

    // Invalid ranges are rejected.
    let bad = vault.add_annotation(NewAnnotation {
        source_id: source_id.clone(),
        block_id: block.id.clone(),
        start: 0,
        end: 99999,
        ..Default::default()
    });
    assert!(bad.is_err());

    let ann = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end,
            kind: Some("highlight".into()),
            color: Some("amber".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(ann.quote, needle);
    assert_eq!(ann.kind, aswattha_core::AnnotationKind::Highlight);
    assert_eq!(ann.color.as_deref(), Some("amber"));

    // A note annotation needs a note.
    assert!(vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: None,
            ..Default::default()
        })
        .is_err());

    let note_ann = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("This is the definition I keep forgetting.".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(note_ann.kind, aswattha_core::AnnotationKind::Note);

    let updated = vault
        .update_annotation(&source_id, &note_ann.id, Some("Tightened note.".into()), None)
        .unwrap();
    assert_eq!(updated.note.as_deref(), Some("Tightened note."));

    let loaded = vault.get_source(&source_id).unwrap();
    assert_eq!(loaded.annotations.len(), 2);

    // Quote to note creates a literature note linked to the source.
    let note = vault
        .source_quote_to_note(QuoteToNoteInput {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end,
            note: None,
            relation: None,
            locator: None,
        })
        .unwrap();
    assert_eq!(note.note_type.as_deref(), Some("literature"));
    let read = vault.read_note(&note.id).unwrap();
    assert!(read.blocks[0].text.contains("a derivative is built"));
    assert!(read.blocks[1].text.contains("[[First Principles]]"));
    let links = vault.links(&note.id).unwrap();
    assert!(links.iter().any(|l| l.to_id.as_deref() == Some(detail.source.note_id.as_str())));
    // An annotation records the quote.
    let after = vault.get_source(&source_id).unwrap();
    assert!(after.annotations.iter().any(|a| a.note.as_deref() == Some(format!("Quoted in [[{}]]", note.title).as_str())));

    assert!(vault.delete_annotation(&source_id, &ann.id).unwrap());
    assert!(!vault.delete_annotation(&source_id, &ann.id).unwrap());
}

#[test]
fn mirror_classifies_metabolised_encountered_and_unmetabolised_terms() {
    let (_dir, mut vault) = temp_vault();
    // Own writing uses "first principles" and "derivative" (one block) and
    // "integration" in a second note (so it becomes owned in the lexicon).
    add_note(
        &mut vault,
        "Derivatives",
        None,
        "Differentiation from first principles gives the derivative of a function.",
    );
    add_note(
        &mut vault,
        "Integrals",
        None,
        "Integration is accumulation of thin slices.",
    );
    // A literature note mentions "invariant measure" — encountered, not metabolised.
    add_note(
        &mut vault,
        "Reading notes",
        Some("literature"),
        "The invariant measure is the subtle part of the theorem.",
    );
    let detail = vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: sample_source_text().into(),
            ..Default::default()
        })
        .unwrap();
    let mirror = vault.source_mirror(&detail.source.id).unwrap();
    assert!(mirror.phrase_total > 0);
    assert!(mirror.phrase_metabolised > 0);
    assert!(mirror.coverage > 0.0 && mirror.coverage <= 1.0);
    assert_eq!(
        mirror.phrase_metabolised as f32 / mirror.phrase_total as f32,
        mirror.coverage,
        "coverage = metabolised key phrases / total key phrases"
    );

    let term = |t: &str| mirror.terms.iter().find(|m| m.term == t).cloned();
    if let Some(first) = term("first principles") {
        assert_eq!(first.status, "metabolised", "{first:?}");
        assert!(first.own_count >= 1);
        assert!(first.first_own_note_id.is_some());
        assert!(first.contexts.iter().any(|c| c.kind == "own"));
    }
    if let Some(inv) = term("invariant measure").or_else(|| term("invariant")) {
        assert_eq!(inv.status, "encountered", "{inv:?}");
        assert_eq!(inv.own_count, 0);
        assert!(inv.encountered_count >= 1);
        assert!(inv.contexts.iter().any(|c| c.kind == "literature"));
    }
    let unmetabolised: Vec<_> = mirror.terms.iter().filter(|t| t.status == "unmetabolised").collect();
    assert!(!unmetabolised.is_empty(), "some terms should still be unmetabolised");
    assert!(!mirror.nudge.is_empty());
    assert!(mirror.nudge.iter().all(|t| t.status == "unmetabolised"));
    assert!(!mirror.sections.is_empty());
    assert!(!mirror.vocabulary_growth.is_empty());
    assert!(mirror.vocabulary_growth.iter().any(|p| p.total_words > 0));

    // Writing "invariant measure" in an own note turns it metabolised and raises coverage.
    add_note(
        &mut vault,
        "Measure theory",
        None,
        "The invariant measure is preserved under the transformation.",
    );
    let after = vault.source_mirror(&detail.source.id).unwrap();
    assert!(after.coverage >= mirror.coverage);
    if let Some(inv) = after.terms.iter().find(|m| m.term == "invariant" || m.term == "invariant measure") {
        assert_eq!(inv.status, "metabolised");
    }
    let library = vault.library_overview().unwrap();
    assert!(library.sources[0].coverage >= mirror.coverage - 0.01);
}

#[test]
fn lexicon_builds_families_forms_occurrences_mastery_and_review() {
    let (_dir, mut vault) = temp_vault();
    add_note(
        &mut vault,
        "Calculus",
        None,
        "Differentiation from first principles gives a geometric derivative.\n\nGeometry and differentiation are linked.",
    );
    add_note(
        &mut vault,
        "More calculus",
        None,
        "We differentiate and the difference is geometric; analysis of accumulation matters.",
    );
    add_note(
        &mut vault,
        "Reading",
        Some("literature"),
        "An analysis of the invariant measure and differentiation.",
    );
    vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: sample_source_text().into(),
            ..Default::default()
        })
        .unwrap();

    let overview = vault.lexicon_overview().unwrap();
    assert!(overview.stats.total_words > 10);
    assert!(overview.stats.total_families > 3);
    assert!(!overview.families.is_empty());
    let word = |lemma: &str| overview.words.iter().find(|w| w.lemma == lemma).cloned();

    // Families: differentiation/differentiate/differential live together.
    let diff = word("differentiation").expect("differentiation in lexicon");
    assert_eq!(diff.family_root, "differ");
    let family = overview.families.iter().find(|f| f.id == diff.family_id).unwrap();
    assert!(family.members.iter().any(|m| m == "differentiation"));
    // Forms carry POS tags; derivational members share the family.
    assert!(diff.forms.iter().any(|f| f.form == "differentiation" && f.pos == aswattha_core::WordPos::Noun));
    assert!(family.members.iter().any(|m| m == "differentiate"), "{:?}", family.members);
    assert!(family.members.iter().any(|m| m == "difference"), "{:?}", family.members);
    let differentiate = word("differentiate").expect("differentiate in lexicon");
    assert!(differentiate.forms.iter().any(|f| f.form == "differentiate" && f.pos == aswattha_core::WordPos::Verb));

    // Geometry / geometric family.
    let geom = word("geometry").expect("geometry in lexicon");
    let geo_family = overview.families.iter().find(|f| f.id == geom.family_id).unwrap();
    assert!(geo_family.members.iter().any(|m| m == "geometric" || m == "geometrically"), "{:?}", geo_family.members);

    // Usage counts exclude source and literature notes; own usage across two
    // blocks makes "differentiation" owned.
    assert_eq!(diff.use_count, 2, "two own-writing occurrences: {diff:?}");
    assert!(diff.use_blocks >= 2);
    assert_eq!(diff.mastery, aswattha_core::Mastery::Owned);
    assert!(diff.source_count >= 1, "source also uses differentiation");

    // A source-only word is seen and sits in the review queue.
    let invariant = word("invariant").expect("invariant from source");
    assert_eq!(invariant.use_count, 0);
    assert_eq!(invariant.mastery, aswattha_core::Mastery::Seen);
    assert!(invariant.due, "source word should be due for review: {invariant:?}");
    assert!(overview.due.iter().any(|w| w.lemma == "invariant"));
    assert!(overview.stats.due_count >= 1);

    // Word card: occurrences (where used) distinguish own/literature/source.
    let card = vault.lexicon_word_card("differentiation").unwrap();
    assert_eq!(card.word.lemma, "differentiation");
    assert!(card.occurrences.iter().any(|o| o.note_kind == "own"));
    assert!(card.occurrences.iter().any(|o| o.note_kind == "literature"));
    assert!(card.occurrences.iter().any(|o| o.note_kind == "source"));
    assert!(card.occurrences.iter().all(|o| !o.snippet.is_empty()));
    assert!(card.family.members.len() >= 2);
    assert!(!card.encounters.is_empty(), "auto source encounter expected");
    assert!(card.encounters.iter().any(|e| e.ref_kind == "source"));

    // Lookup a word: looked_up flag, encounter, mastery.
    let looked = vault
        .lexicon_lookup(LexiconLookupInput {
            word: "integrable".into(),
            source_id: None,
            block_id: None,
            snippet: Some("not every function is integrable".into()),
        })
        .unwrap();
    assert_eq!(looked.word.lemma, "integrable");
    assert!(looked.word.looked_up);
    assert!(looked.word.mastery_index >= 1);
    assert!(looked.encounters.iter().any(|e| e.ref_kind == "lookup"));

    // Spaced review: "again" schedules 10 minutes out and keeps it unrecalled.
    let now = now_ms();
    let again = vault
        .lexicon_review(LexiconReviewInput {
            word_id: invariant.id.clone(),
            grade: "again".into(),
            now_ms: Some(now),
        })
        .unwrap();
    assert!(!again.word.recalled);
    assert_eq!(again.review.lapses, 1);
    assert!(again.review.due_at > now && again.review.due_at <= now + 11 * 60 * 1000);
    assert_eq!(again.word.mastery, aswattha_core::Mastery::Seen);

    // "good" promotes to recognised and pushes the due date days out.
    let good = vault
        .lexicon_review(LexiconReviewInput {
            word_id: invariant.id.clone(),
            grade: "good".into(),
            now_ms: Some(now),
        })
        .unwrap();
    assert!(good.word.recalled);
    assert_eq!(good.word.mastery, aswattha_core::Mastery::Recognised);
    assert!(good.review.due_at >= now + 24 * 60 * 60 * 1000);
    assert_eq!(good.review.reps, 1);

    // Add a manual word and a gloss.
    let manual = vault.lexicon_add("apophatic", Some("knowing by negation")).unwrap();
    assert_eq!(manual.word.lemma, "apophatic");
    assert!(manual.word.added_manually);
    assert_eq!(manual.word.gloss.as_deref(), Some("knowing by negation"));
    assert!(manual.word.due);
    let glossed = vault.lexicon_set_gloss(&manual.word.id, Some("via negativa")).unwrap();
    assert_eq!(glossed.word.gloss.as_deref(), Some("via negativa"));

    // Rebuilding preserves the manual word and review history.
    let rebuilt = vault.lexicon_overview().unwrap();
    let inv_again = rebuilt.words.iter().find(|w| w.lemma == "invariant").unwrap();
    assert_eq!(inv_again.mastery, aswattha_core::Mastery::Recognised);
    assert!(rebuilt.words.iter().any(|w| w.lemma == "apophatic"));

    // Growth series exists and is cumulative.
    assert!(!overview.growth.is_empty());
    let mut prev = 0;
    for p in &overview.growth {
        assert!(p.total_words >= prev);
        prev = p.total_words;
    }
}

#[test]
fn field_sheet_capture_roundtrip_and_append_preserves_block_ids() {
    let (_dir, mut vault) = temp_vault();
    let existing = add_note(&mut vault, "Field notes", None, "A first block.\n\nA second block.");
    let before = vault.read_note(&existing).unwrap();
    let first_id = before.blocks[0].id.clone();

    let text = "ID: FS-014\nDate: 2026-12-30\n? abstraction removes detail\n\n> this is something i am thinking\n\n    ~ oh this is better\n\n! a claim to test\n\nSource: GEB p. 42";
    let parsed = parse_sheet_text(text);
    assert_eq!(parsed.blocks.len(), 4);
    let outline = blocks_to_outline(&parsed.blocks);
    assert_eq!(outline[1].kind, BlockKind::Branch);
    assert_eq!(outline[1].depth, 1);
    assert_eq!(outline[2].kind, BlockKind::Fleeting);
    assert_eq!(outline[2].depth, 2);
    let rendered = render_sheet_outline(&parsed.blocks);
    assert!(rendered.contains("  > this is something i am thinking"));

    // Capture store: preview creates a pending record with parsed blocks.
    let sheet = vault
        .capture_create(parsed.clone(), Some(text.to_string()), Some("png"), Some(&[1u8, 2, 3]))
        .unwrap();
    assert_eq!(sheet.status, "preview");
    assert!(!sheet.facsimile);
    assert!(sheet.image_path.as_deref().unwrap().starts_with(".aswattha/attachments/"));
    assert!(vault.root().join(sheet.image_path.as_deref().unwrap()).exists());
    assert_eq!(vault.captures().len(), 1);
    assert!(vault.capture_get(&sheet.id).is_some());

    // Commit by appending the outline to an existing note.
    let summary = vault.append_outline_blocks(&existing, &outline).unwrap();
    assert_eq!(summary.id, existing);
    let after = vault.read_note(&existing).unwrap();
    assert_eq!(after.blocks.len(), 6);
    assert_eq!(after.blocks[0].id, first_id, "existing block ids are preserved");
    assert_eq!(after.blocks[2].kind, BlockKind::Question);
    assert_eq!(after.blocks[3].kind, BlockKind::Branch);
    assert_eq!(after.blocks[3].depth, 1);
    assert_eq!(after.blocks[4].kind, BlockKind::Fleeting);
    assert_eq!(after.blocks[4].depth, 2);
    assert_eq!(after.blocks[5].kind, BlockKind::Claim);
    // Markdown projection round-trips through parse_outline.
    let on_disk = std::fs::read_to_string(vault.root().join(&summary.path)).unwrap();
    assert!(on_disk.contains("? abstraction removes detail"));
    assert!(on_disk.contains("  > this is something i am thinking"));

    let committed = vault
        .capture_mark_committed(&sheet.id, "note", Some(&existing), 4)
        .unwrap();
    assert_eq!(committed.status, "committed");
    assert_eq!(committed.target_note_id.as_deref(), Some(existing.as_str()));
    assert_eq!(committed.blocks_added, 4);
    assert!(vault.capture_discard(&sheet.id).is_err(), "committed capture cannot be discarded");

    // A second preview can be discarded.
    let second = vault.capture_create(parsed, None, None, None).unwrap();
    assert!(vault.capture_discard(&second.id).unwrap());
    assert_eq!(vault.capture_get(&second.id).unwrap().status, "discarded");

    // Template SVG renders for every paper size.
    for paper in [SheetPaper::A6, SheetPaper::A5, SheetPaper::A4] {
        let svg = render_template_svg(paper);
        assert!(svg.contains("ASWATTHA · FIELD SHEET"));
    }
}
