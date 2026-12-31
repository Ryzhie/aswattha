//! W43 app-layer tests: block link commands, block annotations projection,
//! relation suggestion, annotation v2 patches and source format imports.

use aswattha_app::library::{ImportSourceInput, UpdateAnnotationInput};
use aswattha_app::{infer_block_kind, AppState, NewNoteInput};
use aswattha_core::library::base64_encode;
use aswattha_core::model::{EdgeKind, LinkOrigin};
use aswattha_core::sources::{
    AnnotationRelation, Locator, NewAnnotation, NewSource, TranscriptSegment,
};
use tempfile::TempDir;

fn temp_root() -> (TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    (dir, root)
}

fn open_state(root: &std::path::Path) -> AppState {
    let state = AppState::new();
    state
        .create(root.to_str().unwrap(), Some("W43 app test"))
        .unwrap();
    state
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
  <manifest><item id="ch1" href="ch01.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch02.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>"#;
    let ch1 = br#"<html><body><h1>Rooted above</h1><p>The first chapter text.</p></body></html>"#;
    let ch2 = br#"<html><body><h2>Pruning</h2><p>The second chapter text.</p></body></html>"#;
    stored_zip(&[
        ("mimetype", b"application/epub+zip"),
        ("META-INF/container.xml", container),
        ("OEBPS/content.opf", opf),
        ("OEBPS/ch01.xhtml", ch1),
        ("OEBPS/ch02.xhtml", ch2),
    ])
}

#[test]
fn block_link_commands_and_annotations_projection() {
    let (_dir, root) = temp_root();
    let state = open_state(&root);
    let note = state
        .create_note(NewNoteInput {
            title: "Links".into(),
            body: "! A note is finished when its blocks are clear.\n\n/ But a note isn't finished when its blocks are vague.\n".into(),
            ..Default::default()
        })
        .unwrap();
    let view = state.read_note(&note.id).unwrap();
    let b1 = view.note.blocks[0].id.clone();
    let b2 = view.note.blocks[1].id.clone();

    let inferred = state.block_links(&note.id).unwrap();
    let opposes = inferred
        .iter()
        .find(|l| l.kind == EdgeKind::Opposes)
        .expect("inferred opposes");
    assert_eq!(opposes.origin, LinkOrigin::Inferred);
    assert_eq!(opposes.from, b2);
    assert_eq!(opposes.to, b1);
    // BlockView carries links.
    assert!(view.note.blocks[1].links.iter().any(|l| l.id == opposes.id));

    let confirmed = state.confirm_block_link(&note.id, &opposes.id).unwrap();
    assert_eq!(confirmed.origin, LinkOrigin::Explicit);

    let explicit = state
        .set_block_link(&note.id, &b2, &b1, EdgeKind::Opposes, LinkOrigin::Explicit)
        .unwrap();
    assert_eq!(explicit.origin, LinkOrigin::Explicit);
    assert_eq!(
        state
            .block_links(&note.id)
            .unwrap()
            .iter()
            .filter(|l| l.from == b2 && l.kind == EdgeKind::Opposes)
            .count(),
        1
    );
    assert!(state
        .set_block_link(&note.id, &b2, &b1, EdgeKind::Opposes, LinkOrigin::Inferred)
        .is_err());
    assert!(state.clear_block_link(&note.id, &b2, EdgeKind::Opposes).unwrap());

    let suggestion = state
        .suggest_block_target(&note.id, &b2, EdgeKind::Opposes)
        .unwrap()
        .expect("target suggestion");
    assert_eq!(suggestion.to, b1);

    // infer_block_kind free function.
    let inferred_kind = infer_block_kind("But a note isn't finished when its blocks are vague.");
    assert_eq!(inferred_kind.kind, "contrast");
    assert!(inferred_kind.confidence > 0.7);
    assert!(!inferred_kind.reason.is_empty());

    // Source + annotation target projection.
    let detail = state
        .source_create(NewSource {
            title: "First Principles".into(),
            text: "It shows how a derivative is built because a limit collapses two points.".into(),
            ..Default::default()
        })
        .unwrap();
    let source_id = detail.source.id.clone();
    let source_block = detail.blocks[0].id.clone();
    let block_text = detail.blocks[0].text.clone();
    let start = block_text.find("a derivative is built").unwrap();
    let end = start + "a derivative is built".len();
    let ann = state
        .source_annotate(NewAnnotation {
            source_id: source_id.clone(),
            block_id: source_block.clone(),
            start,
            end,
            kind: Some("note".into()),
            note: Some("Bears on the claim.".into()),
            relation: Some(AnnotationRelation::Challenges),
            target_block_id: Some(b1.clone()),
            locator: Some(Locator::Pdf {
                page: 3,
                rects: vec![[0.1, 0.2, 0.9, 0.3]],
                char_start: 0,
                char_end: 20,
            }),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(ann.schema, 2);
    let map = state.block_annotations(&note.id).unwrap();
    let views = map.get(&b1).expect("annotation projected onto block");
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].annotation.id, ann.id);
    assert_eq!(views[0].source_title, "First Principles");

    // Patch via the command input, then resolve.
    let patched = state
        .source_patch_annotation(UpdateAnnotationInput {
            source_id: source_id.clone(),
            annotation_id: ann.id.clone(),
            note: Some("Tightened.".into()),
            color: None,
            relation: Some(AnnotationRelation::Supports),
            target_block_id: None,
            locator: None,
            resolved: Some(true),
        })
        .unwrap();
    assert_eq!(patched.relation, Some(AnnotationRelation::Supports));
    assert!(patched.resolved);
    let resolved = state
        .source_resolve_annotation(&source_id, &ann.id, false)
        .unwrap();
    assert!(!resolved.resolved);

    // Relation suggestion.
    let other = state
        .create_note(NewNoteInput {
            title: "Sigils are enough".into(),
            body: "Sigils in the margin are enough — the words can stay uniform.".into(),
            ..Default::default()
        })
        .unwrap();
    let rel = state.suggest_relation_type(&note.id, &other.id).unwrap();
    assert!(!rel.type_id.is_empty());
    assert!(!rel.reason.is_empty());
}

#[test]
fn source_import_file_extracts_and_stores_every_format() {
    let (_dir, root) = temp_root();
    let state = open_state(&root);

    // PDF: stored original, page count, layout and quote rects.
    let pdf = minimal_pdf_bytes();
    let detail = state
        .source_import_file(ImportSourceInput {
            filename: "paper.pdf".into(),
            data_base64: Some(base64_encode(&pdf)),
            ..Default::default()
        })
        .unwrap();
    let pdf_id = detail.source.id.clone();
    assert_eq!(detail.formats.len(), 1);
    let fmt = &detail.formats[0];
    assert_eq!(fmt.kind.as_str(), "pdf");
    assert_eq!(fmt.path, format!(".aswattha/sources/{pdf_id}/original.pdf"));
    assert_eq!(fmt.pages, Some(1));
    assert_eq!(detail.page_count, Some(1));
    assert!(root.join(&fmt.path).exists());
    assert!(detail.blocks.iter().any(|b| b.text.contains("Hello world")));
    let layout = state.source_pdf_layout(&pdf_id).unwrap();
    assert_eq!(layout.len(), 1);
    assert!(layout[0].words.iter().any(|w| w.text == "Hello"));
    let rects = state.source_pdf_rects(&pdf_id, 1, "Hello world").unwrap();
    assert_eq!(rects.len(), 1);

    // EPUB: spine chapter list + text note.
    let epub = sample_epub();
    let detail = state
        .source_import_file(ImportSourceInput {
            filename: "garden.epub".into(),
            data_base64: Some(base64_encode(&epub)),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(detail.formats.len(), 1);
    assert_eq!(detail.formats[0].kind.as_str(), "epub");
    assert_eq!(detail.spine.len(), 2);
    assert_eq!(detail.spine[0].title, "Rooted above");
    assert_eq!(detail.spine[1].title, "Pruning");
    assert!(detail.blocks.iter().any(|b| b.text.contains("The first chapter text.")));
    assert!(detail.blocks.iter().any(|b| b.text.contains("The second chapter text.")));

    // Image: dimensions, empty text note allowed.
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&320u32.to_be_bytes());
    png.extend_from_slice(&200u32.to_be_bytes());
    png.extend_from_slice(&[8, 6, 0, 0, 0]);
    let detail = state
        .source_import_file(ImportSourceInput {
            filename: "figure.png".into(),
            data_base64: Some(base64_encode(&png)),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(detail.formats.len(), 1);
    assert_eq!(detail.formats[0].kind.as_str(), "image");
    assert_eq!(detail.formats[0].width, Some(320));
    assert_eq!(detail.formats[0].height, Some(200));

    // Audio: duration + transcript segments file.
    let wav = wav_bytes(2000);
    let segments = vec![
        TranscriptSegment {
            start_ms: 0,
            end_ms: 900,
            text: "A limit collapses".into(),
        },
        TranscriptSegment {
            start_ms: 900,
            end_ms: 2000,
            text: "two points.".into(),
        },
    ];
    let detail = state
        .source_import_file(ImportSourceInput {
            filename: "lecture.wav".into(),
            data_base64: Some(base64_encode(&wav)),
            transcript: Some(segments.clone()),
            ..Default::default()
        })
        .unwrap();
    let audio_id = detail.source.id.clone();
    assert_eq!(detail.formats.len(), 1);
    assert_eq!(detail.formats[0].kind.as_str(), "audio");
    assert_eq!(detail.duration_ms, Some(2000));
    assert!(detail.blocks.iter().any(|b| b.text.contains("A limit collapses")));
    let transcript = state.source_transcript(&audio_id).unwrap().expect("transcript");
    assert_eq!(transcript.segments, segments);
    assert!(root
        .join(format!(".aswattha/sources/{audio_id}.transcript.json"))
        .exists());

    let updated = state
        .source_save_transcript(
            &audio_id,
            vec![TranscriptSegment {
                start_ms: 0,
                end_ms: 2000,
                text: "One segment.".into(),
            }],
        )
        .unwrap();
    assert_eq!(updated.segments.len(), 1);
    let reloaded = state.source_transcript(&audio_id).unwrap().unwrap();
    assert_eq!(reloaded.segments[0].text, "One segment.");
}
