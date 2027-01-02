//! W43 integration tests: block links + inference, annotation schema v2,
//! source locators/formats and relation suggestion.

use aswattha_core::formats;
use aswattha_core::model::{
    BlockKind, Edge, EdgeKind, LinkOrigin, NewNote, SourceRef,
};
use aswattha_core::sources::{
    AnnotationPatch, AnnotationRelation, Locator, NewAnnotation, NewSource, QuoteToNoteInput,
    SourceFormat, SourceFormatKind, SpineChapter, TranscriptSegment,
};
use aswattha_core::{links, Vault, VaultOptions};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W43 test"),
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

fn note_markdown(vault: &mut Vault, note_id: &str) -> String {
    let meta = vault.read_note(note_id).unwrap().note;
    std::fs::read_to_string(vault.root().join(&meta.path)).unwrap()
}

fn minimal_pdf_bytes() -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
        "<< /Length 44 >>\nstream\nBT /F1 24 Tf 72 700 Td (Hello world) Tj ET\nendstream".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, obj));
    }
    let xref = out.len();
    out.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1));
    for off in offsets {
        out.push_str(&format!("{off:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

/// Stored (uncompressed) ZIP archive builder for EPUB fixtures.
fn stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn sample_epub() -> Vec<u8> {
    let container = br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Garden</dc:title></metadata>
  <manifest>
    <item id="ch1" href="ch01.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch02.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>"#;
    let ch1 = br#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Rooted above</h1><p>The first chapter text.</p></body></html>"#;
    let ch2 = br#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h2>Pruning</h2><p>The second chapter text.</p></body></html>"#;
    stored_zip(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", container),
        ("OEBPS/content.opf", opf),
        ("OEBPS/ch01.xhtml", ch1),
        ("OEBPS/ch02.xhtml", ch2),
        ("OEBPS/style.css", b"body{}"),
    ])
}

fn wav_bytes(duration_ms: u64) -> Vec<u8> {
    let byte_rate: u32 = 16000;
    let data_size = (byte_rate as u64 * duration_ms / 1000) as u32;
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_size).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&8000u32.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_size.to_le_bytes());
    out.resize(out.len() + data_size as usize, 0);
    out
}

#[test]
fn inferred_links_confirm_and_explicit_precedence() {
    let (_dir, mut vault) = temp_vault();
    let id = add_note(
        &mut vault,
        "What a block has to show",
        "! A note is finished when its blocks are clear.\n\n/ But a note isn't finished when its blocks are vague.\n\n? Why do notes die in folders?\n\n  ! Because links are missing.\n",
    );
    let view = vault.read_note(&id).unwrap();
    assert_eq!(view.blocks.len(), 4);
    let b1 = view.blocks[0].id.clone();
    let b2 = view.blocks[1].id.clone();
    let b3 = view.blocks[2].id.clone();
    let b4 = view.blocks[3].id.clone();
    assert_eq!(view.blocks[1].kind, BlockKind::Contrast);
    assert_eq!(view.blocks[2].kind, BlockKind::Question);
    assert_eq!(view.blocks[3].depth, 1);

    let links = vault.block_links(&id).unwrap();
    let opposes = links
        .iter()
        .find(|l| l.kind == EdgeKind::Opposes)
        .expect("contrast infers an opposes link");
    assert_eq!(opposes.from, b2);
    assert_eq!(opposes.to, b1);
    assert_eq!(opposes.origin, LinkOrigin::Inferred);
    assert!(opposes.confidence.unwrap_or(0.0) > 0.5);
    assert!(opposes.reason.as_deref().unwrap_or("").contains("opposes"));
    assert!(!opposes.stale);

    let questions = links
        .iter()
        .find(|l| l.kind == EdgeKind::Questions)
        .expect("question infers a questions link");
    assert_eq!(questions.from, b3);
    assert!(questions.to == b1 || questions.to == b2);
    assert_eq!(questions.origin, LinkOrigin::Inferred);

    let answers = links
        .iter()
        .find(|l| l.kind == EdgeKind::Answers)
        .expect("claim under a question infers answers");
    assert_eq!(answers.from, b4);
    assert_eq!(answers.to, b3);
    assert!(answers.confidence.unwrap_or(0.0) >= 0.9);
    assert!(answers.reason.as_deref().unwrap_or("").contains("answers"));

    // BlockView carries incident links (outgoing and incoming).
    let view = vault.read_note(&id).unwrap();
    assert!(view.blocks[1].links.iter().any(|l| l.id == opposes.id));
    assert!(view.blocks[0].links.iter().any(|l| l.id == opposes.id));

    // Confirming flips the origin to explicit and persists it.
    let confirmed = vault.confirm_block_link(&id, &opposes.id).unwrap();
    assert_eq!(confirmed.origin, LinkOrigin::Explicit);
    assert!(confirmed.confidence.is_none());
    let md = note_markdown(&mut vault, &id);
    assert!(md.contains("block_links:"), "md:\n{md}");
    assert!(md.contains("type: opposes"), "md:\n{md}");
    assert!(!md.contains("type: questions"), "inferred links are never written:\n{md}");
    assert!(!md.contains("type: answers"), "inferred links are never written:\n{md}");

    // Re-inference keeps the explicit edge and its id; idempotent.
    let first = vault.infer_block_links(&id).unwrap();
    let second = vault.infer_block_links(&id).unwrap();
    assert_eq!(first, second);
    let explicit = first.iter().find(|l| l.id == confirmed.id).unwrap();
    assert_eq!(explicit.origin, LinkOrigin::Explicit);
    assert_eq!(first.iter().filter(|l| l.from == b2 && l.kind == EdgeKind::Opposes).count(), 1);

    // An inferred set never overwrites an explicit link.
    let err = vault.set_block_link(&id, &b2, &b3, EdgeKind::Opposes, LinkOrigin::Inferred);
    assert!(err.is_err());
    let still = vault.block_links(&id).unwrap();
    assert!(still
        .iter()
        .any(|l| l.from == b2 && l.kind == EdgeKind::Opposes && l.origin == LinkOrigin::Explicit));

    // An explicit set replaces the previous link of (from, kind) and stays explicit.
    let replaced = vault
        .set_block_link(&id, &b2, &b3, EdgeKind::Opposes, LinkOrigin::Explicit)
        .unwrap();
    assert_eq!(replaced.to, b3);
    assert_eq!(replaced.origin, LinkOrigin::Explicit);
    let after = vault.block_links(&id).unwrap();
    assert_eq!(
        after.iter().filter(|l| l.from == b2 && l.kind == EdgeKind::Opposes).count(),
        1
    );
    assert_eq!(
        after.iter().find(|l| l.from == b2 && l.kind == EdgeKind::Opposes).unwrap().to,
        b3
    );

    // Clearing removes the link; inference may propose it again on the next open.
    assert!(vault.clear_block_link(&id, &b2, EdgeKind::Opposes).unwrap());
    assert!(!vault.clear_block_link(&id, &b2, EdgeKind::Answers).unwrap());
}

#[test]
fn reconcile_removes_stale_inferred_and_flags_stale_explicit() {
    let (_dir, mut vault) = temp_vault();
    let id = add_note(
        &mut vault,
        "Stale links",
        "! Claim one is the anchor.\n\n/ But claim two opposes it.\n\n! Claim three is another anchor.\n",
    );
    let view = vault.read_note(&id).unwrap();
    let b1 = view.blocks[0].id.clone();
    let b2 = view.blocks[1].id.clone();
    let b3 = view.blocks[2].id.clone();
    let inferred = vault
        .block_links(&id)
        .unwrap()
        .into_iter()
        .find(|l| l.kind == EdgeKind::Opposes && l.origin == LinkOrigin::Inferred)
        .expect("inferred opposes");
    assert_eq!(inferred.from, b2);
    assert_eq!(inferred.to, b1);

    // An explicit link from block 3 to block 2.
    let explicit = vault
        .set_block_link(&id, &b3, &b2, EdgeKind::Supports, LinkOrigin::Explicit)
        .unwrap();
    assert_eq!(explicit.origin, LinkOrigin::Explicit);

    // Remove blocks 2 and 3 by replacing the body with block 1 only.
    let outcome = vault.set_body(&id, "! Claim one is the anchor.\n").unwrap();
    assert_eq!(outcome.blocks_removed, 2);
    let links = vault.block_links(&id).unwrap();
    assert!(
        !links.iter().any(|l| l.id == inferred.id),
        "stale inferred link must be removed: {links:?}"
    );
    let stale_explicit = links
        .iter()
        .find(|l| l.id == explicit.id)
        .expect("explicit links are kept even when the text changes");
    assert!(stale_explicit.stale);
    assert_eq!(stale_explicit.to, b2);

    // The stale explicit edge is still written to frontmatter.
    let md = note_markdown(&mut vault, &id);
    assert!(md.contains(&explicit.id) || md.contains("type: supports"), "md:\n{md}");
}

#[test]
fn frontmatter_block_links_round_trip_and_invalid_entries_drop_with_warning() {
    let (_dir, mut vault) = temp_vault();
    let id = add_note(
        &mut vault,
        "Round trip",
        "! Claim one is the anchor.\n\n/ But claim two opposes it.\n\n? Is claim three true?\n",
    );
    vault.set_extra(&id, "custom", Some(serde_json::json!("keep me"))).unwrap();
    let view = vault.read_note(&id).unwrap();
    let b1 = view.blocks[0].id.clone();
    let b2 = view.blocks[1].id.clone();
    let explicit = vault
        .set_block_link(&id, &b2, &b1, EdgeKind::Opposes, LinkOrigin::Explicit)
        .unwrap();
    let links_before = vault.block_links(&id).unwrap();
    assert!(links_before.iter().any(|l| l.kind == EdgeKind::Questions && l.origin == LinkOrigin::Inferred));

    let md = note_markdown(&mut vault, &id);
    assert!(md.contains("block_links:"), "md:\n{md}");
    assert!(md.contains(&format!("from: {b2}")), "md:\n{md}");
    assert!(md.contains(&format!("to: {b1}")), "md:\n{md}");
    assert!(md.contains("type: opposes"), "md:\n{md}");
    assert!(md.contains("custom: keep me"), "unknown frontmatter is preserved:\n{md}");
    assert!(!md.contains("type: questions"), "inferred links are never written:\n{md}");

    // Re-importing the projected markdown (with a body change) restores the
    // explicit edge and keeps unknown frontmatter.
    let path = vault.read_note(&id).unwrap().note.path;
    let modified = format!("{}\n! A new block arrives.\n", md.trim_end());
    let outcome = vault.import_markdown(Some(&path), &modified).unwrap();
    assert!(outcome.warnings.is_empty(), "warnings: {:?}", outcome.warnings);
    let after = vault.block_links(&id).unwrap();
    let restored = after
        .iter()
        .find(|l| l.from == b2 && l.to == b1 && l.kind == EdgeKind::Opposes)
        .expect("explicit link restored from frontmatter");
    assert_eq!(restored.origin, LinkOrigin::Explicit);
    let _ = &explicit;
    let extra = vault.read_note(&id).unwrap().extra;
    assert_eq!(extra.get("custom"), Some(&serde_json::json!("keep me")));
    assert!(!extra.contains_key("block_links"));

    // An entry whose to block is missing is dropped with a warning.
    let broken = md.replace(&format!("to: {b1}"), "to: 01MISSINGBLOCKID0000000000");
    let outcome = vault.import_markdown(Some(&path), &broken).unwrap();
    assert!(
        outcome.warnings.iter().any(|w| w.contains("dropped")),
        "warnings: {:?}",
        outcome.warnings
    );
    let after = vault.block_links(&id).unwrap();
    assert!(!after
        .iter()
        .any(|l| l.from == b2 && l.kind == EdgeKind::Opposes && l.origin == LinkOrigin::Explicit));

    // Malformed entries (missing from/to, unknown type) are dropped too.
    let malformed = md
        .replace("from: ", "from_missing: ")
        .replace("type: opposes", "type: nonsense");
    let outcome = vault.import_markdown(Some(&path), &malformed).unwrap();
    assert!(!outcome.warnings.is_empty(), "warnings: {:?}", outcome.warnings);

    // New-note import with unknown block ids warns as well.
    let fresh = "---\nid: 01NEWNOTE00000000000000000\ntitle: Fresh import\nblock_links:\n  - from: 01A\n    to: 01B\n    type: opposes\n---\n! One block.\n";
    let out = vault.import_markdown(Some("notes/fresh-import.md"), fresh).unwrap();
    assert!(out.warnings.iter().any(|w| w.contains("not found")), "warnings: {:?}", out.warnings);
}

#[test]
fn inline_shorthand_creates_explicit_edge_and_strips_brackets() {
    let (_dir, mut vault) = temp_vault();
    let id = add_note(&mut vault, "Shorthand", "! Placeholder block.\n");
    let body = "! A note is finished when its blocks are clear.\n\nThe sigil is a shortcut, not the form — opposes [[A note is finished when its blocks are clear.]]\n";
    let outcome = vault.set_body(&id, body).unwrap();
    assert!(outcome.warnings.is_empty(), "warnings: {:?}", outcome.warnings);
    let view = vault.read_note(&id).unwrap();
    let b1 = view.blocks[0].id.clone();
    let b2 = view.blocks[1].id.clone();
    assert_eq!(view.blocks[1].text, "The sigil is a shortcut, not the form");
    let link = vault
        .block_links(&id)
        .unwrap()
        .into_iter()
        .find(|l| l.from == b2 && l.kind == EdgeKind::Opposes)
        .expect("inline shorthand creates an explicit edge");
    assert_eq!(link.to, b1);
    assert_eq!(link.origin, LinkOrigin::Explicit);
    let md = note_markdown(&mut vault, &id);
    assert!(md.contains("block_links:"), "md:\n{md}");
    assert!(md.contains("type: opposes"), "md:\n{md}");
    assert!(!md.contains("[[A note is finished"), "brackets removed from projection:\n{md}");
    assert!(md.contains("The sigil is a shortcut, not the form"), "sentence kept:\n{md}");

    // An unresolved shorthand stays in the text and warns.
    let unresolved_id = add_note(
        &mut vault,
        "Unresolved shorthand",
        "! A note is finished when its blocks are clear.\n\nA thought — opposes [[No such block here]]\n",
    );
    let outcome = vault.set_body(
        &unresolved_id,
        "! A note is finished when its blocks are clear.\n\nA thought — opposes [[No such block here]]\n",
    )
    .unwrap();
    assert!(
        outcome.warnings.iter().any(|w| w.contains("inline link target not found")),
        "warnings: {:?}",
        outcome.warnings
    );
    let view = vault.read_note(&unresolved_id).unwrap();
    assert!(view.blocks[1].text.contains("[[No such block here]]"));
    assert!(vault
        .block_links(&unresolved_id)
        .unwrap()
        .iter()
        .all(|l| !(l.kind == EdgeKind::Opposes && l.origin == LinkOrigin::Explicit)));
}

#[test]
fn suggest_target_covers_question_evidence_definition_answers() {
    let (_dir, mut vault) = temp_vault();
    let id = add_note(
        &mut vault,
        "Targets",
        "! The backbone is the graph that connects every note.\n\n? Why does the backbone matter?\n\n  ! Because every note sits in the graph.\n\n+ The backbone connects every note to its sources and its questions.\n\n= The backbone : the graph that connects every note.\n",
    );
    let view = vault.read_note(&id).unwrap();
    let claim = view.blocks[0].id.clone();
    let question = view.blocks[1].id.clone();
    let answer = view.blocks[2].id.clone();
    let evidence = view.blocks[3].id.clone();
    let definition = view.blocks[4].id.clone();
    assert_eq!(view.blocks[2].depth, 1);

    let q = vault.suggest_block_target(&id, &question, EdgeKind::Questions).unwrap().unwrap();
    assert_eq!(q.to, claim);
    assert!(q.reason.contains("backbone") || q.reason.contains("claim"));

    let e = vault.suggest_block_target(&id, &evidence, EdgeKind::Supports).unwrap().unwrap();
    assert_eq!(e.to, claim);
    assert!(e.reason.contains("backbone"), "reason: {}", e.reason);

    let d = vault.suggest_block_target(&id, &definition, EdgeKind::Defines).unwrap().unwrap();
    assert_eq!(d.to, claim);
    assert!(d.reason.contains("first uses the term"), "reason: {}", d.reason);

    let a = vault.suggest_block_target(&id, &answer, EdgeKind::Answers).unwrap().unwrap();
    assert_eq!(a.to, question);
    assert!(a.confidence >= 0.9);
    assert!(a.reason.contains("answers"));

    // The first block has nothing before it to point at.
    assert!(vault.suggest_block_target(&id, &claim, EdgeKind::Opposes).unwrap().is_none());

    // The definition block is inferred as Defines → claim via reconcile.
    let links = vault.block_links(&id).unwrap();
    let def_link = links
        .iter()
        .find(|l| l.kind == EdgeKind::Defines)
        .expect("definition infers a defines link");
    assert_eq!(def_link.from, definition);
    assert_eq!(def_link.to, claim);
    let ev_link = links
        .iter()
        .find(|l| l.kind == EdgeKind::Supports)
        .expect("evidence infers a supports link");
    assert_eq!(ev_link.from, evidence);
}

#[test]
fn annotation_v1_migrates_to_v2_and_crud_cascades() {
    let (_dir, mut vault) = temp_vault();
    let detail = vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: "Differentiation from first principles is the core method. It shows how a derivative is built because a limit collapses two points.".into(),
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    let source_block = detail.blocks[0].id.clone();
    let text = detail.blocks[0].text.clone();
    let start = text.find("a derivative is built").unwrap();
    let end = start + "a derivative is built".len();

    // A bare v1 array on disk.
    let v1 = serde_json::json!([{
        "id": "ann_v1",
        "source_id": source_id,
        "block_id": source_block,
        "start": start,
        "end": end,
        "quote": "a derivative is built",
        "kind": "highlight",
        "created_at": 10,
        "updated_at": 10
    }]);
    let ann_path = vault
        .root()
        .join(format!(".aswattha/sources/{source_id}.annotations.json"));
    std::fs::write(&ann_path, serde_json::to_string_pretty(&v1).unwrap()).unwrap();

    let loaded = vault.get_source(&source_id).unwrap();
    assert_eq!(loaded.annotations.len(), 1);
    let legacy = &loaded.annotations[0];
    assert_eq!(legacy.id, "ann_v1");
    assert_eq!(legacy.schema, 1);
    assert!(legacy.relation.is_none());
    assert!(legacy.locator.is_none());
    assert!(legacy.target_block_id.is_none());
    assert!(legacy.parent_id.is_none());
    assert!(!legacy.resolved);

    // A note block to target.
    let note_id = add_note(
        &mut vault,
        "Derivative notes",
        "! It shows how a derivative is built because a limit collapses two points.\n",
    );
    let note_block = vault.read_note(&note_id).unwrap().blocks[0].id.clone();

    let locator = Locator::Pdf {
        page: 14,
        rects: vec![[0.12, 0.31, 0.86, 0.40]],
        char_start: 812,
        char_end: 897,
    };
    let ann = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("This is the definition I keep forgetting.".into()),
            relation: Some(AnnotationRelation::Supports),
            target_block_id: Some(note_block.clone()),
            locator: Some(locator.clone()),
            parent_id: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(ann.schema, 2);
    assert_eq!(ann.relation, Some(AnnotationRelation::Supports));
    assert_eq!(ann.target_block_id.as_deref(), Some(note_block.as_str()));
    assert_eq!(ann.locator, Some(locator.clone()));
    assert!(!ann.resolved);

    // Next save rewrote the file as a v2 wrapper and upgraded the v1 entry.
    let raw: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&ann_path).unwrap()).unwrap();
    assert_eq!(raw.get("schema").and_then(|v| v.as_u64()), Some(2));
    let arr = raw.get("annotations").and_then(|v| v.as_array()).unwrap();
    assert_eq!(arr.len(), 2);
    assert!(arr.iter().all(|a| a.get("schema").and_then(|v| v.as_u64()) == Some(2)));

    // Patch fields, resolve, and cascade-delete replies.
    let patched = vault
        .patch_annotation(
            &source_id,
            &ann.id,
            AnnotationPatch {
                note: Some("Tightened note.".into()),
                color: Some("amber".into()),
                relation: Some(AnnotationRelation::Contradicts),
                target_block_id: Some(String::new()),
                locator: Some(Locator::Pdf {
                    page: 15,
                    rects: vec![],
                    char_start: 0,
                    char_end: 0,
                }),
                resolved: Some(true),
            },
        )
        .unwrap();
    assert_eq!(patched.note.as_deref(), Some("Tightened note."));
    assert_eq!(patched.color.as_deref(), Some("amber"));
    assert_eq!(patched.relation, Some(AnnotationRelation::Contradicts));
    assert!(patched.target_block_id.is_none());
    assert!(patched.resolved);
    assert_eq!(patched.locator.as_ref().unwrap().format(), "pdf");

    let resolved = vault.resolve_annotation(&source_id, &ann.id, false).unwrap();
    assert!(!resolved.resolved);

    let reply = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("A reply in the thread.".into()),
            parent_id: Some(ann.id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(reply.parent_id.as_deref(), Some(ann.id.as_str()));
    let nested = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("A reply to the reply.".into()),
            parent_id: Some(reply.id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert!(vault.delete_annotation(&source_id, &ann.id).unwrap());
    let remaining = vault.get_source(&source_id).unwrap().annotations;
    assert!(remaining.iter().all(|a| a.id != ann.id && a.id != reply.id && a.id != nested.id));
    assert!(remaining.iter().any(|a| a.id == "ann_v1"));
    assert!(!vault.delete_annotation(&source_id, &ann.id).unwrap());

    // block_annotations projects annotations onto note blocks.
    let ann2 = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("Bears on this block.".into()),
            relation: Some(AnnotationRelation::Challenges),
            target_block_id: Some(note_block.clone()),
            ..Default::default()
        })
        .unwrap();
    let map = vault.block_annotations(&note_id).unwrap();
    let views = map.get(&note_block).expect("block has annotation views");
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].annotation.id, ann2.id);
    assert_eq!(views[0].source_title, "First Principles");
    assert_eq!(views[0].annotation.relation, Some(AnnotationRelation::Challenges));
}

#[test]
fn annotation_target_resolves_by_quote_and_by_source_refs() {
    let (_dir, mut vault) = temp_vault();
    let source_text = "Differentiation from first principles is the core method. It shows how a derivative is built because a limit collapses two points. Integration is accumulation.";
    let detail = vault
        .create_source(NewSource {
            title: "First Principles".into(),
            text: source_text.into(),
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    let source_block = detail.blocks[0].id.clone();
    let block_text = detail.blocks[0].text.clone();
    let quote = "a derivative is built";
    let q_start = block_text.find(quote).unwrap();
    let q_end = q_start + quote.len();

    // A user note quoting the passage.
    let note_id = add_note(
        &mut vault,
        "Quote notes",
        "! As the author says, a derivative is built because a limit collapses two points.\n",
    );
    let note_block = vault.read_note(&note_id).unwrap().blocks[0].id.clone();

    let inferred = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start: q_start,
            end: q_end,
            kind: Some("highlight".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(inferred.target_block_id.as_deref(), Some(note_block.as_str()));

    // Quote-to-note copies relation + locator and sets source_refs on the quote block.
    let locator = Locator::Pdf {
        page: 14,
        rects: vec![[0.12, 0.31, 0.86, 0.40]],
        char_start: 812,
        char_end: 897,
    };
    let quoted = vault
        .source_quote_to_note(QuoteToNoteInput {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start: q_start,
            end: q_end,
            note: None,
            relation: Some(AnnotationRelation::Supports),
            locator: Some(locator.clone()),
        })
        .unwrap();
    let quoted_view = vault.read_note(&quoted.id).unwrap();
    let quote_block = quoted_view.blocks[0].id.clone();
    assert_eq!(quoted_view.extra.get("source_relation"), Some(&serde_json::json!("supports")));
    assert!(quoted_view.extra.contains_key("source_locator"));
    assert_eq!(
        quoted_view.blocks[0].source_refs,
        vec![SourceRef {
            source_id: source_id.clone(),
            page: Some(14),
            spine_index: None,
            plate: None,
            start_ms: None,
            end_ms: None,
            book_id: None,
            highlight_id: None,
            location: None,
            label: None,
            video_id: None,
            title: None,
        }]
    );
    let anns = vault.get_source(&source_id).unwrap().annotations;
    let quote_ann = anns
        .iter()
        .find(|a| a.note.as_deref() == Some(format!("Quoted in [[{}]]", quoted.title).as_str()))
        .expect("quote annotation");
    assert_eq!(quote_ann.relation, Some(AnnotationRelation::Supports));
    assert_eq!(quote_ann.locator, Some(locator.clone()));
    assert_eq!(quote_ann.target_block_id.as_deref(), Some(quote_block.as_str()));

    // A passage not quoted in any note resolves via the quote block's source_refs.
    let quote2 = "the core method";
    let q2_start = block_text.find(quote2).unwrap();
    let q2_end = q2_start + quote2.len();
    let by_ref = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start: q2_start,
            end: q2_end,
            kind: Some("highlight".into()),
            locator: Some(Locator::Pdf {
                page: 14,
                rects: vec![],
                char_start: 0,
                char_end: 0,
            }),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(by_ref.target_block_id.as_deref(), Some(quote_block.as_str()));

    // A passage with no quote match and no source_refs leaves target empty.
    let quote3 = "Integration is accumulation";
    let q3_start = block_text.find(quote3).unwrap();
    let q3_end = q3_start + quote3.len();
    let none = vault
        .add_annotation(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start: q3_start,
            end: q3_end,
            kind: Some("highlight".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(none.target_block_id.is_none());
}

#[test]
fn locator_serialisation_and_back_compatible_deserialisation() {
    let pdf = Locator::Pdf {
        page: 14,
        rects: vec![[0.12, 0.31, 0.86, 0.40]],
        char_start: 812,
        char_end: 897,
    };
    let pdf_json = serde_json::to_value(&pdf).unwrap();
    assert_eq!(
        pdf_json,
        serde_json::json!({
            "format": "pdf",
            "page": 14,
            "rects": [[0.12, 0.31, 0.86, 0.40]],
            "char_start": 812,
            "char_end": 897
        })
    );
    assert_eq!(serde_json::from_value::<Locator>(pdf_json).unwrap(), pdf);

    let epub = Locator::Epub {
        spine_index: 2,
        href: "ch02.xhtml".into(),
        char_start: 104,
        char_end: 190,
    };
    assert_eq!(
        serde_json::to_value(&epub).unwrap(),
        serde_json::json!({
            "format": "epub",
            "spine_index": 2,
            "href": "ch02.xhtml",
            "char_start": 104,
            "char_end": 190
        })
    );
    assert_eq!(
        serde_json::from_value::<Locator>(serde_json::to_value(&epub).unwrap()).unwrap(),
        epub
    );

    let image = Locator::Image {
        plate: 3,
        region: vec![[0.30, 0.22], [0.62, 0.22], [0.62, 0.58], [0.30, 0.58]],
    };
    assert_eq!(
        serde_json::to_value(&image).unwrap(),
        serde_json::json!({
            "format": "image",
            "plate": 3,
            "region": [[0.30, 0.22], [0.62, 0.22], [0.62, 0.58], [0.30, 0.58]]
        })
    );
    let audio = Locator::Audio {
        start_ms: 134000,
        end_ms: 161000,
    };
    assert_eq!(
        serde_json::to_value(&audio).unwrap(),
        serde_json::json!({ "format": "audio", "start_ms": 134000, "end_ms": 161000 })
    );
    assert_eq!(audio.format(), "audio");
    assert_eq!(pdf.to_source_ref("src_1").page, Some(14));
    assert!(pdf.matches_ref(&pdf.to_source_ref("src_1")));
    assert!(!image.matches_ref(&pdf.to_source_ref("src_1")));

    // Old edges deserialize unchanged; new fields get defaults.
    let old_edge: Edge = serde_json::from_str(
        r#"{"id":"edg_1","from":"a","to":"b","type":"derived_from","created_at":5}"#,
    )
    .unwrap();
    assert_eq!(old_edge.kind, EdgeKind::DerivedFrom);
    assert_eq!(old_edge.origin, LinkOrigin::Explicit);
    assert!(old_edge.confidence.is_none());
    assert!(old_edge.reason.is_none());
    assert!(!old_edge.kind.is_block_link());
    for (name, kind) in [
        ("opposes", EdgeKind::Opposes),
        ("questions", EdgeKind::Questions),
        ("supports", EdgeKind::Supports),
        ("defines", EdgeKind::Defines),
        ("answers", EdgeKind::Answers),
    ] {
        assert_eq!(EdgeKind::parse(name), Some(kind));
        assert_eq!(kind.as_str(), name);
        assert!(kind.is_block_link());
    }
    assert_eq!(EdgeKind::parse("nonsense"), None);
    assert_eq!(LinkOrigin::parse("inferred"), Some(LinkOrigin::Inferred));
    assert_eq!(LinkOrigin::Inferred.as_str(), "inferred");
    assert_eq!(LinkOrigin::parse("explicit"), Some(LinkOrigin::Explicit));

    // A v1 annotation JSON object without the new fields deserializes with defaults.
    let old_ann: aswattha_core::Annotation = serde_json::from_str(
        r#"{"id":"ann_1","source_id":"src_1","block_id":"blk_1","start":0,"end":4,"quote":"word","kind":"highlight","created_at":1,"updated_at":2}"#,
    )
    .unwrap();
    assert_eq!(old_ann.schema, 0);
    assert!(old_ann.relation.is_none());
    assert!(old_ann.target_block_id.is_none());
    assert!(old_ann.locator.is_none());
    assert!(old_ann.parent_id.is_none());
    assert!(!old_ann.resolved);
}

#[test]
fn format_extraction_helpers() {
    // PDF: page count + normalised word boxes + quote rects.
    let pdf = minimal_pdf_bytes();
    assert_eq!(formats::pdf_page_count(&pdf).unwrap(), 1);
    let layout = formats::extract_pdf_layout(&pdf).unwrap();
    assert_eq!(layout.len(), 1);
    assert_eq!(layout[0].page, 1);
    assert!((layout[0].width - 612.0).abs() < 0.01);
    assert!((layout[0].height - 792.0).abs() < 0.01);
    let hello = layout[0]
        .words
        .iter()
        .find(|w| w.text == "Hello")
        .expect("Hello word box");
    assert!((0.0..=1.0).contains(&hello.rect[0]));
    assert!((0.0..=1.0).contains(&hello.rect[3]));
    assert!(hello.rect[2] > hello.rect[0]);
    assert!(hello.rect[3] > hello.rect[1]);
    let rects = formats::find_pdf_rects(&layout, 1, "Hello world");
    assert_eq!(rects.len(), 1);
    assert!(rects[0][0] <= hello.rect[0] + 0.001);
    assert!(rects[0][2] >= hello.rect[2] - 0.001);
    assert!(formats::find_pdf_rects(&layout, 1, "not on the page").is_empty());
    assert_eq!(formats::parse_pdfinfo_pages("Title: x\nPages:           7\nEncrypted: no\n"), Some(7));

    // Pure bbox parser with an in-memory fixture.
    let xhtml = r#"<doc><page width="100.0" height="200.0"><word xMin="10" yMin="20" xMax="30" yMax="40">Alpha</word><word xMin="35" yMin="20" xMax="60" yMax="40">beta</word></page><page width="100.0" height="200.0"><word xMin="50" yMin="100" xMax="80" yMax="120">Gamma</word></page></doc>"#;
    let parsed = formats::parse_pdftotext_bbox(xhtml);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].words.len(), 2);
    assert_eq!(parsed[0].words[0].text, "Alpha");
    assert!((parsed[0].words[0].rect[0] - 0.10).abs() < 1e-4);
    assert!((parsed[0].words[0].rect[3] - 0.20).abs() < 1e-4);
    assert_eq!(parsed[1].page, 2);

    // EPUB: spine chapters + text.
    let epub = sample_epub();
    let spine = formats::extract_epub_spine(&epub).unwrap();
    assert_eq!(spine.len(), 2);
    assert_eq!(spine[0].index, 1);
    assert_eq!(spine[0].href, "OEBPS/ch01.xhtml");
    assert_eq!(spine[0].title, "Rooted above");
    assert_eq!(spine[1].index, 2);
    assert_eq!(spine[1].href, "OEBPS/ch02.xhtml");
    assert_eq!(spine[1].title, "Pruning");
    let text = formats::extract_epub_text(&epub).unwrap();
    assert!(text.contains("The first chapter text."));
    assert!(text.contains("The second chapter text."));
    assert!(!text.contains("style"));

    // Image dimensions from headers.
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&320u32.to_be_bytes());
    png.extend_from_slice(&200u32.to_be_bytes());
    png.extend_from_slice(&[8, 6, 0, 0, 0]);
    assert_eq!(formats::image_dimensions(&png), Some((320, 200)));
    let gif = [b'G', b'I', b'F', b'8', b'9', b'a', 0x40, 0x01, 0xE0, 0x01];
    assert_eq!(formats::image_dimensions(&gif), Some((320, 480)));
    // JPEG: SOI, APP0-ish segment, SOF0 with height 120, width 160.
    let jpeg = [
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x78,
        0x00, 0xA0, 0x01, 0x01, 0x11, 0x00,
    ];
    assert_eq!(formats::image_dimensions(&jpeg), Some((160, 120)));
    let mut webp = Vec::new();
    webp.extend_from_slice(b"RIFF");
    webp.extend_from_slice(&30u32.to_le_bytes());
    webp.extend_from_slice(b"WEBPVP8X");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.extend_from_slice(&[0, 0, 0, 0]);
    let w_minus_1: [u8; 3] = [0x3F, 0x01, 0x00]; // 319
    let h_minus_1: [u8; 3] = [0xC7, 0x00, 0x00]; // 199
    webp.extend_from_slice(&w_minus_1);
    webp.extend_from_slice(&h_minus_1);
    assert_eq!(formats::image_dimensions(&webp), Some((320, 200)));

    // Audio: WAV header duration + ffprobe parse.
    let wav = wav_bytes(2000);
    assert_eq!(formats::wav_duration_ms(&wav), Some(2000));
    assert_eq!(formats::audio_duration_ms(&wav), Some(2000));
    assert_eq!(formats::parse_ffprobe_duration_ms("18.42\n"), Some(18420));
    assert_eq!(formats::parse_ffprobe_duration_ms("not a number"), None);
    let dir = tempfile::tempdir().unwrap();
    let wav_path = dir.path().join("clip.wav");
    std::fs::write(&wav_path, &wav).unwrap();
    assert_eq!(formats::audio_duration_from_path(&wav_path), Some(2000));
}

#[test]
fn source_formats_and_transcript_round_trip() {
    let (_dir, mut vault) = temp_vault();
    let detail = vault
        .create_source(NewSource {
            title: "Lecture on limits".into(),
            text: "A limit collapses two points.".into(),
            ..Default::default()
        })
        .unwrap();
    let id = detail.source.id.clone();
    let wav = wav_bytes(1500);
    let rel = vault.store_source_original(&id, "wav", &wav).unwrap();
    assert_eq!(rel, format!(".aswattha/sources/{id}/original.wav"));
    assert!(vault.root().join(&rel).exists());
    let format = SourceFormat {
        kind: SourceFormatKind::Audio,
        path: rel,
        pages: None,
        sha256: Some(aswattha_core::store::sha256_hex(&wav)),
        added_at: 123,
        width: None,
        height: None,
        duration_ms: Some(1500),
    };
    let updated = vault
        .add_source_format(&id, format.clone(), None, Vec::new(), Some(1500))
        .unwrap();
    assert_eq!(updated.formats, vec![format]);
    assert_eq!(updated.duration_ms, Some(1500));
    let bytes = vault.source_format_bytes(&id, SourceFormatKind::Audio).unwrap().unwrap();
    assert_eq!(bytes, wav);

    let segments = vec![
        TranscriptSegment {
            start_ms: 0,
            end_ms: 900,
            text: "A limit collapses".into(),
        },
        TranscriptSegment {
            start_ms: 900,
            end_ms: 1500,
            text: "two points.".into(),
        },
    ];
    let saved = vault.save_source_transcript(&id, segments.clone()).unwrap();
    assert_eq!(saved.source_id, id);
    assert_eq!(saved.segments, segments);
    assert!(vault.root().join(format!(".aswattha/sources/{id}.transcript.json")).exists());
    let loaded = vault.source_transcript(&id).unwrap().unwrap();
    assert_eq!(loaded.segments, segments);

    let detail = vault.get_source(&id).unwrap();
    assert_eq!(detail.formats.len(), 1);
    assert_eq!(detail.duration_ms, Some(1500));

    // EPUB format attaches the spine to the sidecar and detail.
    let epub = sample_epub();
    let rel = vault.store_source_original(&id, "epub", &epub).unwrap();
    let spine: Vec<SpineChapter> = formats::extract_epub_spine(&epub).unwrap();
    vault
        .add_source_format(
            &id,
            SourceFormat {
                kind: SourceFormatKind::Epub,
                path: rel,
                pages: None,
                sha256: None,
                added_at: 124,
                width: None,
                height: None,
                duration_ms: None,
            },
            None,
            spine.clone(),
            None,
        )
        .unwrap();
    let detail = vault.get_source(&id).unwrap();
    assert_eq!(detail.spine, spine);
    assert_eq!(detail.formats.len(), 2);

    // Deleting the source removes stored originals, transcript and sidecars.
    assert!(vault.delete_source(&id).unwrap());
    assert!(!vault.root().join(format!(".aswattha/sources/{id}")).exists());
    assert!(!vault.root().join(format!(".aswattha/sources/{id}.transcript.json")).exists());
}

#[test]
fn suggest_relation_type_through_vault() {
    let (_dir, mut vault) = temp_vault();
    let from = add_note(
        &mut vault,
        "The sigil is a shortcut",
        "! The sigil is a shortcut, not the form of a thought.\n",
    );
    let to = add_note(
        &mut vault,
        "Sigils are enough",
        "! Sigils in the margin are enough — the words can stay uniform.\n",
    );
    let (kind, reason) = vault.suggest_relation(&from, &to).unwrap();
    assert_eq!(kind, "contradicts");
    assert!(reason.contains("not"), "reason: {reason}");
    let pure = links::suggest_relation_type("for example, a tree", "the graph");
    assert_eq!(pure.0, "exemplifies");
}
