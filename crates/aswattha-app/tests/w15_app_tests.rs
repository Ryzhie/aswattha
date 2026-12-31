//! W15 app-layer tests: Library / Sources / mirror / Lexicon / capture flow,
//! plus a real local OCR run on a synthetic Field Sheet (skipped if the local
//! OCR toolchain is unavailable).

use std::path::{Path, PathBuf};
use std::process::Command;

use aswattha_app::capture::{CaptureCommitInput, CaptureOcrInput};
use aswattha_app::library::{ImportSourceInput, SourceReadingInput};
use aswattha_app::{AppState, NewNoteInput};
use aswattha_core::fields::{parse_sheet_text, SheetBlock};
use aswattha_core::lexicon::{LexiconLookupInput, LexiconReviewInput};
use aswattha_core::model::BlockKind;
use aswattha_core::sources::{NewAnnotation, NewSource, QuoteToNoteInput};
use tempfile::TempDir;

fn temp_root() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

fn open_state(root: &Path) -> AppState {
    let state = AppState::new();
    state.create(root.to_str().unwrap(), Some("W15 app test")).unwrap();
    state
}

fn b64(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

const SAMPLE_SOURCE: &str = "First Principles\n\nDifferentiation from first principles is the core method. It shows how a derivative is built because a limit collapses two points. For example, the chord gradient becomes the tangent.\n\nIntegration is accumulation. Therefore an integral adds thin slices of a quantity. However, not every function is integrable. The invariant measure is the subtle part.";

#[test]
fn app_library_lexicon_mirror_flow() {
    let (_dir, root) = temp_root();
    let state = open_state(&root);
    state
        .create_note(NewNoteInput {
            title: "Derivatives".into(),
            body: "Differentiation from first principles gives the derivative.".into(),
            ..Default::default()
        })
        .unwrap();
    state
        .create_note(NewNoteInput {
            title: "Integrals".into(),
            body: "Integration is accumulation of thin slices.".into(),
            ..Default::default()
        })
        .unwrap();

    let shelf = state.shelf_create("Maths").unwrap();
    let detail = state
        .source_create(NewSource {
            title: "First Principles".into(),
            author: Some("A. Thinker".into()),
            kind: Some("book".into()),
            year: Some(2024),
            text: SAMPLE_SOURCE.into(),
            shelf_id: Some(shelf.id.clone()),
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    assert_eq!(detail.blocks.len(), 3);
    assert!(!detail.dna.key_phrases.is_empty());

    // Library overview includes the source and the shelf.
    let lib = state.library_overview().unwrap();
    assert_eq!(lib.counts.total, 1);
    assert_eq!(lib.shelves.len(), 1);

    // Reading state.
    let reading = state
        .source_set_reading(SourceReadingInput {
            id: source_id.clone(),
            reading_state: Some("reading".into()),
            progress: Some(0.4),
        })
        .unwrap();
    assert_eq!(reading.source.reading_state.as_str(), "reading");
    assert!((reading.source.progress - 0.4).abs() < 0.001);

    // Annotation on a block range.
    let block = &detail.blocks[1];
    let start = block.text.find("a derivative is built").unwrap();
    let ann = state
        .source_annotate(NewAnnotation {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end: start + "a derivative is built".len(),
            kind: Some("highlight".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(ann.quote, "a derivative is built");

    // Quote to note.
    let quoted = state
        .source_quote_to_note(QuoteToNoteInput {
            source_id: source_id.clone(),
            block_id: block.id.clone(),
            start,
            end: start + "a derivative is built".len(),
            note: None,
            relation: None,
            locator: None,
        })
        .unwrap();
    assert_eq!(quoted.note_type.as_deref(), Some("literature"));

    // Mirror: own writing uses first principles / derivative; integration /
    // accumulation appear in own writing too; invariant is only in the source.
    let mirror = state.source_mirror(&source_id).unwrap();
    assert!(mirror.phrase_metabolised > 0);
    assert!(mirror.coverage > 0.0);
    assert!(!mirror.nudge.is_empty());
    assert!(!mirror.vocabulary_growth.is_empty());

    // Lexicon overview, lookup and review.
    let lex = state.lexicon_overview().unwrap();
    assert!(lex.stats.total_words > 5);
    assert!(lex.stats.total_families > 1);
    let invariant = lex.words.iter().find(|w| w.lemma == "invariant").expect("invariant word");
    assert!(invariant.due);
    let card = state
        .lexicon_lookup(LexiconLookupInput {
            word: "integrable".into(),
            snippet: Some("not every function is integrable".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(card.word.looked_up);
    let reviewed = state
        .lexicon_review(LexiconReviewInput {
            word_id: invariant.id.clone(),
            grade: "good".into(),
            now_ms: None,
        })
        .unwrap();
    assert!(reviewed.word.recalled);
    let word_card = state.lexicon_word("differentiation").unwrap();
    assert!(word_card.occurrences.iter().any(|o| o.note_kind == "own"));
    assert!(word_card.occurrences.iter().any(|o| o.note_kind == "source"));

    // Import a markdown file through the file path (base64).
    let md = "# Imported Essay\n\nA claim about invariants and measure. The invariant measure recurs here.\n\nAnother paragraph about geometry.";
    let imported = state
        .source_import_file(ImportSourceInput {
            filename: "imported-essay.md".into(),
            data_base64: Some(b64(md.as_bytes())),
            kind: Some("essay".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(imported.source.title, "Imported Essay");
    assert_eq!(imported.source.kind.as_str(), "essay");
    assert!(imported.blocks.len() >= 2);

    // Import HTML strips tags.
    let html = "<html><body><h1>Web Article</h1><p>First paragraph about <b>invariants</b>.</p><p>Second &amp; last paragraph.</p></body></html>";
    let web = state
        .source_import_file(ImportSourceInput {
            filename: "article.html".into(),
            data_base64: Some(b64(html.as_bytes())),
            title: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(web.source.title, "article");
    assert!(web.blocks.iter().any(|b| b.text.contains("First paragraph about invariants.")));
    assert!(web.blocks.iter().any(|b| b.text.contains("Second & last paragraph.")));

    // Shelf deletion keeps sources; source deletion removes it.
    assert!(state.shelf_delete(&shelf.id).unwrap());
    assert_eq!(state.library_overview().unwrap().counts.total, 3);
    assert!(state.source_delete(&source_id).unwrap());
    assert_eq!(state.library_overview().unwrap().counts.total, 2);
}

#[test]
fn app_capture_text_commits_to_new_note_note_and_think() {
    let (_dir, root) = temp_root();
    let state = open_state(&root);
    let text = "ID: FS-014\nDate: 2026-12-30\n? abstraction removes detail\n\n> this is something i am thinking\n\n    ~ oh this is better\n\n! a claim to test\n\nSource: GEB p. 42";

    // Template SVG is available without needing a vault path.
    let svg = state.sheet_template("a5");
    assert!(svg.contains("ASWATTHA · FIELD SHEET"));
    assert!(svg.contains("SOURCE"));

    // Preview via pasted OCR text.
    let preview = state
        .capture_ocr(CaptureOcrInput {
            text: Some(text.into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(preview.status, "preview");
    assert_eq!(preview.source_ref.as_deref(), Some("GEB p. 42"));
    assert_eq!(preview.parsed.as_ref().unwrap().blocks.len(), 4);
    assert_eq!(state.capture_list().unwrap().len(), 1);

    // Commit into a new note.
    let res = state
        .capture_commit(CaptureCommitInput {
            capture_id: preview.id.clone(),
            target: "new_note".into(),
            note_id: None,
            title: Some("Field sheet — GEB".into()),
            blocks: None,
        })
        .unwrap();
    assert_eq!(res.target_kind, "new_note");
    assert_eq!(res.blocks_added, 4);
    let note_id = res.note_id.unwrap();
    let note = state.read_note(&note_id).unwrap();
    assert_eq!(note.note.blocks.len(), 4);
    assert_eq!(note.note.blocks[0].kind, BlockKind::Question);
    assert_eq!(note.note.blocks[1].kind, BlockKind::Branch);
    assert_eq!(note.note.blocks[1].depth, 1);
    assert_eq!(note.note.blocks[2].kind, BlockKind::Fleeting);
    assert_eq!(note.note.blocks[2].depth, 2);
    assert_eq!(note.note.blocks[3].kind, BlockKind::Claim);
    let on_disk = std::fs::read_to_string(root.join(&note.note.note.path)).unwrap();
    assert!(on_disk.contains("sheet_capture"), "note frontmatter records the capture: {on_disk}");
    assert_eq!(state.capture_get(&preview.id).unwrap().unwrap().status, "committed");

    // A committed capture cannot be committed twice.
    assert!(state
        .capture_commit(CaptureCommitInput {
            capture_id: preview.id.clone(),
            target: "think".into(),
            note_id: None,
            title: None,
            blocks: None,
        })
        .is_err());

    // Commit into Think (kept as sigil Markdown so it can be crystallised later).
    let preview2 = state
        .capture_ocr(CaptureOcrInput {
            text: Some(text.into()),
            ..Default::default()
        })
        .unwrap();
    let res2 = state
        .capture_commit(CaptureCommitInput {
            capture_id: preview2.id.clone(),
            target: "think".into(),
            note_id: None,
            title: None,
            blocks: None,
        })
        .unwrap();
    assert_eq!(res2.target_kind, "think");
    assert!(res2.thought_id.is_some());
    let thoughts = state.list_thoughts().unwrap();
    assert!(thoughts[0].text.contains("? abstraction removes detail"));
    assert!(thoughts[0].text.contains("  > this is something i am thinking"));

    // Commit into an existing note, with an edited block (facsimile correction).
    let existing = state
        .create_note(NewNoteInput {
            title: "Existing".into(),
            body: "A first block.".into(),
            ..Default::default()
        })
        .unwrap();
    let preview3 = state
        .capture_ocr(CaptureOcrInput {
            text: Some("? original question\n\n! claim".into()),
            ..Default::default()
        })
        .unwrap();
    let mut blocks: Vec<SheetBlock> = preview3.parsed.clone().unwrap().blocks;
    blocks[0].text = "corrected question".into();
    let res3 = state
        .capture_commit(CaptureCommitInput {
            capture_id: preview3.id.clone(),
            target: "note".into(),
            note_id: Some(existing.id.clone()),
            title: None,
            blocks: Some(blocks),
        })
        .unwrap();
    assert_eq!(res3.target_kind, "note");
    assert_eq!(res3.note_id.as_deref(), Some(existing.id.as_str()));
    let read = state.read_note(&existing.id).unwrap();
    assert_eq!(read.note.blocks.len(), 3);
    assert_eq!(read.note.blocks[0].text, "A first block.");
    assert_eq!(read.note.blocks[1].text, "corrected question");
    assert_eq!(read.note.blocks[1].kind, BlockKind::Question);
    assert_eq!(read.note.blocks[2].kind, BlockKind::Claim);

    // Discard a preview.
    let preview4 = state
        .capture_ocr(CaptureOcrInput {
            text: Some("? discard me".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(state.capture_discard(&preview4.id).unwrap());
    assert_eq!(state.capture_get(&preview4.id).unwrap().unwrap().status, "discarded");
}

#[test]
fn app_ocr_pipeline_reads_a_synthetic_field_sheet() {
    // Skip cleanly when the local OCR toolchain or PIL is unavailable.
    let has = |bin: &str| {
        Command::new("sh")
            .arg("-c")
            .arg(format!("command -v {bin} >/dev/null 2>&1"))
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    if !has("tesseract") || !has("python3") {
        eprintln!("skipping OCR integration test: tesseract or python3 missing");
        return;
    }
    let pil = Command::new("python3").arg("-c").arg("import PIL").output();
    if !pil.map(|o| o.status.success()).unwrap_or(false) {
        eprintln!("skipping OCR integration test: PIL missing");
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    let image_path = dir.path().join("sheet.png");
    let script = r#"
import sys, os
from PIL import Image, ImageDraw, ImageFont
out = sys.argv[1]
font_path = None
for p in ["/usr/share/fonts/TTF/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/noto/NotoSans-Regular.ttf", "/usr/share/fonts/TTF/LiberationSans-Regular.ttf"]:
    if os.path.exists(p):
        font_path = p
        break
if font_path is None:
    sys.exit(3)
W, H = 874, 1240
img = Image.new("RGB", (W, H), "white")
d = ImageDraw.Draw(img)
f = ImageFont.truetype(font_path, 30)
fs = ImageFont.truetype(font_path, 22)
d.text((47, 45), "ID: FS-014", fill="black", font=fs)
d.text((620, 45), "Date: 2026-12-30", fill="black", font=fs)
d.text((65, 220), "?", fill="black", font=f)
d.text((140, 220), "abstraction removes detail", fill="black", font=f)
d.text((65, 340), ">", fill="black", font=f)
d.text((140, 340), "this is something i am thinking", fill="black", font=f)
d.text((65, 460), "~", fill="black", font=f)
d.text((210, 460), "oh this is better", fill="black", font=f)
d.text((65, 580), "!", fill="black", font=f)
d.text((140, 580), "another root claim", fill="black", font=f)
d.text((47, 1150), "Source: GEB p. 42", fill="black", font=fs)
img.save(out)
"#;
    let status = Command::new("python3")
        .arg("-c")
        .arg(script)
        .arg(image_path.to_str().unwrap())
        .status()
        .unwrap();
    if !status.success() {
        eprintln!("skipping OCR integration test: could not render the synthetic sheet");
        return;
    }
    let bytes = std::fs::read(&image_path).unwrap();
    let state = open_state(&dir.path().join("vault"));
    let sheet = state
        .capture_ocr(CaptureOcrInput {
            image_base64: Some(b64(&bytes)),
            filename: Some("sheet.png".into()),
            ..Default::default()
        })
        .unwrap();
    let parsed = sheet.parsed.as_ref().unwrap();
    assert!(sheet.image_path.is_some(), "sheet image is kept as an attachment");
    let blocks = &parsed.blocks;
    assert_eq!(blocks.len(), 4, "expected four blocks, got {:?}", blocks);
    assert_eq!(blocks[0].kind, BlockKind::Question);
    assert!(blocks[0].text.to_lowercase().contains("abstraction"), "{:?}", blocks[0]);
    assert_eq!(blocks[1].kind, BlockKind::Branch);
    assert_eq!(blocks[1].depth, 1, "branch implied at depth 1: {:?}", blocks[1]);
    assert!(blocks[1].text.to_lowercase().contains("thinking"), "{:?}", blocks[1]);
    assert_eq!(blocks[2].kind, BlockKind::Fleeting);
    assert_eq!(blocks[2].depth, 2, "indented text is depth 2: {:?}", blocks[2]);
    assert!(blocks[2].text.to_lowercase().contains("better"), "{:?}", blocks[2]);
    assert_eq!(blocks[3].kind, BlockKind::Claim);
    assert!(blocks[3].text.to_lowercase().contains("claim"), "{:?}", blocks[3]);
    assert!(
        parsed.source_ref.as_deref().unwrap_or("").to_lowercase().contains("geb"),
        "footer source ref: {:?}",
        parsed.source_ref
    );
    assert!(parsed.confidence > 50.0, "confidence {}", parsed.confidence);

    // Accept the OCR preview into a new note.
    let res = state
        .capture_commit(CaptureCommitInput {
            capture_id: sheet.id.clone(),
            target: "new_note".into(),
            note_id: None,
            title: Some("OCR field sheet".into()),
            blocks: None,
        })
        .unwrap();
    let note = state.read_note(res.note_id.as_deref().unwrap()).unwrap();
    assert_eq!(note.note.blocks.len(), 4);
    assert_eq!(note.note.blocks[1].kind, BlockKind::Branch);
    assert_eq!(note.note.blocks[2].kind, BlockKind::Fleeting);
    assert_eq!(note.note.blocks[3].kind, BlockKind::Claim);
    let _ = parse_sheet_text("? sanity");
}
