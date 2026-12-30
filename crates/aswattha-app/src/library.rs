//! Library / Sources app-service methods: paste, file import, metadata,
//! annotations, mirror, shelves.

use std::process::Command;

use aswattha_core::lexicon::GrowthPoint;
use aswattha_core::model::NoteSummary;
use aswattha_core::sources::{
    Annotation, LibraryView, MirrorView, NewAnnotation, NewSource, QuoteToNoteInput, Shelf, Source,
    SourceDetail, SourceDNA, SourcePatch,
};
use aswattha_core::ulid::new_prefixed;
use serde::{Deserialize, Serialize};

use crate::{AppError, AppResult, AppState};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SourceReadingInput {
    pub id: String,
    #[serde(default)]
    pub reading_state: Option<String>,
    #[serde(default)]
    pub progress: Option<f32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateAnnotationInput {
    pub source_id: String,
    pub annotation_id: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AnnotationRef {
    pub source_id: String,
    pub annotation_id: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ImportSourceInput {
    pub filename: String,
    #[serde(default)]
    pub data_base64: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub shelf_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub admitted_by: Option<String>,
}

fn strip_data_url(s: &str) -> &str {
    if let Some(idx) = s.find("base64,") {
        &s[idx + "base64,".len()..]
    } else {
        s
    }
}

/// Minimal base64 decoder (standard and URL-safe alphabets, padding optional).
pub fn decode_base64(input: &str) -> AppResult<Vec<u8>> {
    let cleaned: Vec<u8> = strip_data_url(input.trim())
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(cleaned.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for b in cleaned {
        if b == b'=' {
            continue;
        }
        let Some(v) = val(b) else {
            return Err(AppError::Invalid("invalid base64 data".into()));
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

fn strip_html(input: &str) -> String {
    let mut out = String::new();
    let mut chars = input.chars().peekable();
    let mut in_tag = false;
    let mut skip_until: Option<&'static str> = None;
    let mut tag_buf = String::new();
    while let Some(c) = chars.next() {
        if let Some(end) = skip_until {
            if c == '<' {
                let mut look = String::new();
                let it = chars.clone();
                for n in it {
                    look.push(n);
                    if n == '>' || look.len() > 12 {
                        break;
                    }
                }
                if look.to_lowercase().starts_with(end) {
                    skip_until = None;
                    in_tag = true;
                    tag_buf.clear();
                }
            }
            continue;
        }
        if in_tag {
            if c == '>' {
                in_tag = false;
                let lower = tag_buf.to_lowercase();
                let name = lower.split_whitespace().next().unwrap_or("").trim_start_matches('/');
                if name == "script" || name == "style" {
                    skip_until = Some(if name == "script" { "/script" } else { "/style" });
                } else if matches!(name, "p" | "div" | "br" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr" | "section" | "article" | "blockquote")
                    && !out.ends_with("\n\n")
                {
                    out.push('\n');
                }
                tag_buf.clear();
            } else {
                tag_buf.push(c);
            }
            continue;
        }
        if c == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        out.push(c);
    }
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&rsquo;", "’")
        .replace("&lsquo;", "‘")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&hellip;", "…");
    // Collapse runs of blank lines.
    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let l = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if l.is_empty() {
            if lines.last().is_some_and(|x| !x.is_empty()) {
                lines.push(String::new());
            }
        } else {
            lines.push(l);
        }
    }
    lines.join("\n").trim().to_string()
}

fn extract_pdf_text(bytes: &[u8]) -> AppResult<String> {
    let tmp = std::env::temp_dir().join(format!("{}.pdf", new_prefixed("aswattha-src_")));
    std::fs::write(&tmp, bytes)?;
    let mut result: Option<String> = None;
    let mut last_err = String::new();
    for args in [vec!["-layout", tmp.to_str().unwrap_or(""), "-"], vec![tmp.to_str().unwrap_or(""), "-"]] {
        match Command::new("pdftotext").args(&args).output() {
            Ok(out) if out.status.success() => {
                result = Some(String::from_utf8_lossy(&out.stdout).to_string());
                break;
            }
            Ok(out) => {
                last_err = String::from_utf8_lossy(&out.stderr).to_string();
            }
            Err(e) => {
                last_err = e.to_string();
                break;
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    match result {
        Some(text) if !text.trim().is_empty() => Ok(text),
        Some(_) => Err(AppError::Invalid(
            "no text layer in the PDF (scanned PDFs need OCR)".into(),
        )),
        None => Err(AppError::Invalid(format!(
            "could not extract PDF text (pdftotext): {last_err}"
        ))),
    }
}

pub fn extract_text_from_bytes(filename: &str, bytes: &[u8]) -> AppResult<String> {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "pdf" => extract_pdf_text(bytes),
        "epub" => Err(AppError::Invalid(
            "EPUB import isn't supported yet — paste the text or convert to PDF/text".into(),
        )),
        "html" | "htm" | "xhtml" => Ok(strip_html(&String::from_utf8_lossy(bytes))),
        _ => Ok(String::from_utf8_lossy(bytes).to_string()),
    }
}

fn title_from_filename(filename: &str) -> String {
    let base = filename.rsplit('/').next().unwrap_or(filename);
    let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or(base);
    let t = stem.replace(['_', '-'], " ").trim().to_string();
    if t.is_empty() {
        "Untitled source".to_string()
    } else {
        t
    }
}

impl AppState {
    pub fn library_overview(&self) -> AppResult<LibraryView> {
        self.with_vault(|v| Ok(v.library_overview()?))
    }

    pub fn source_create(&self, input: NewSource) -> AppResult<SourceDetail> {
        self.with_vault(|v| Ok(v.create_source(input)?))
    }

    pub fn source_import_file(&self, input: ImportSourceInput) -> AppResult<SourceDetail> {
        let text = match input.text.as_ref().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            Some(t) => t.to_string(),
            None => {
                let b64 = input
                    .data_base64
                    .as_deref()
                    .ok_or_else(|| AppError::Invalid("no file data or text was provided".into()))?;
                let bytes = decode_base64(b64)?;
                extract_text_from_bytes(&input.filename, &bytes)?
            }
        };
        if text.trim().is_empty() {
            return Err(AppError::Invalid("the imported file contained no text".into()));
        }
        let heading = text
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .and_then(|l| l.strip_prefix("# "))
            .map(|h| h.trim().trim_end_matches('#').trim().to_string())
            .filter(|h| !h.is_empty());
        let title = input
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .or(heading)
            .unwrap_or_else(|| title_from_filename(&input.filename));
        let kind = input.kind.clone().or_else(|| {
            let ext = input.filename.rsplit('.').next().unwrap_or("").to_lowercase();
            match ext.as_str() {
                "pdf" => Some("pdf".to_string()),
                "epub" => Some("epub".to_string()),
                _ => None,
            }
        });
        self.source_create(NewSource {
            title,
            author: input.author,
            kind,
            url: input.url,
            year: input.year,
            text,
            shelf_id: input.shelf_id,
            tags: input.tags,
            admitted_by: input.admitted_by,
            reading_state: None,
        })
    }

    pub fn source_get(&self, id: &str) -> AppResult<SourceDetail> {
        self.with_vault(|v| Ok(v.get_source(id)?))
    }

    pub fn source_update(&self, id: &str, patch: SourcePatch) -> AppResult<SourceDetail> {
        self.with_vault(|v| Ok(v.update_source(id, patch)?))
    }

    pub fn source_set_reading(&self, input: SourceReadingInput) -> AppResult<SourceDetail> {
        self.with_vault(|v| {
            Ok(v.update_source(
                &input.id,
                SourcePatch {
                    reading_state: input.reading_state,
                    progress: input.progress,
                    ..Default::default()
                },
            )?)
        })
    }

    pub fn source_delete(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(v.delete_source(id)?))
    }

    pub fn source_annotate(&self, input: NewAnnotation) -> AppResult<Annotation> {
        self.with_vault(|v| Ok(v.add_annotation(input)?))
    }

    pub fn source_update_annotation(
        &self,
        source_id: &str,
        annotation_id: &str,
        note: Option<String>,
        color: Option<String>,
    ) -> AppResult<Annotation> {
        self.with_vault(|v| Ok(v.update_annotation(source_id, annotation_id, note, color)?))
    }

    pub fn source_delete_annotation(&self, source_id: &str, annotation_id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(v.delete_annotation(source_id, annotation_id)?))
    }

    pub fn source_quote_to_note(&self, input: QuoteToNoteInput) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.source_quote_to_note(input)?))
    }

    pub fn source_mirror(&self, id: &str) -> AppResult<MirrorView> {
        self.with_vault(|v| Ok(v.source_mirror(id)?))
    }

    pub fn source_dna(&self, id: &str) -> AppResult<SourceDNA> {
        self.with_vault(|v| Ok(v.source_dna(id)?))
    }

    pub fn source_rebuild_dna(&self, id: &str) -> AppResult<SourceDetail> {
        self.with_vault(|v| Ok(v.source_rebuild_dna(id)?))
    }

    pub fn shelf_create(&self, name: &str) -> AppResult<Shelf> {
        self.with_vault(|v| Ok(v.create_shelf(name)?))
    }

    pub fn shelf_delete(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(v.delete_shelf(id)?))
    }

    pub fn vocabulary_growth(&self) -> AppResult<Vec<GrowthPoint>> {
        self.with_vault(|v| Ok(v.vocabulary_growth()?))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibrarySummary {
    pub total: usize,
    pub reading: usize,
    pub finished: usize,
    pub shelves: usize,
    pub source_words: usize,
}

impl From<&LibraryView> for LibrarySummary {
    fn from(v: &LibraryView) -> Self {
        Self {
            total: v.counts.total,
            reading: v.counts.reading,
            finished: v.counts.finished,
            shelves: v.shelves.len(),
            source_words: 0,
        }
    }
}

impl From<Source> for SourceSummaryLite {
    fn from(s: Source) -> Self {
        Self {
            id: s.id,
            title: s.title,
            kind: s.kind.as_str().to_string(),
            reading_state: s.reading_state.as_str().to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceSummaryLite {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub reading_state: String,
}
