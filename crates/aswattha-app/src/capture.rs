//! Field Sheet capture: local OCR (Tesseract + ImageMagick, no network) and
//! the preview → verdict commit flow into a note, a new note, or Think.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use aswattha_core::fields::{
    blocks_to_outline, parse_ocr_tsv, parse_sheet_text, render_sheet_outline, render_template_svg,
    CaptureSheet, ParsedSheet, SheetBlock, SheetPaper,
};
use aswattha_core::model::NewNote;
use aswattha_core::ulid::new_prefixed;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::library::decode_base64;
use crate::{thoughts, AppError, AppResult, AppState};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CaptureOcrInput {
    #[serde(default)]
    pub image_base64: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub source_ref: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CaptureCommitInput {
    pub capture_id: String,
    /// `new_note` | `note` | `think`
    pub target: String,
    #[serde(default)]
    pub note_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub blocks: Option<Vec<SheetBlock>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CaptureUpdateInput {
    pub id: String,
    pub blocks: Vec<SheetBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureCommitResult {
    pub capture_id: String,
    pub target_kind: String,
    pub note_id: Option<String>,
    pub note_title: Option<String>,
    pub thought_id: Option<String>,
    pub blocks_added: usize,
}

#[cfg(unix)]
pub(crate) fn which(bin: &str) -> bool {
    Command::new("sh")
        .arg("-c")
        .arg(format!("command -v {bin} >/dev/null 2>&1"))
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Windows has no `sh -c`, so the PATH is walked directly:
/// `<dir>\<bin>` and `<dir>\<bin>.EXE` (and the other `PATHEXT` suffixes).
#[cfg(windows)]
pub(crate) fn which(bin: &str) -> bool {
    let Some(path) = std::env::var_os("PATH") else {
        return false;
    };
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    for dir in std::env::split_paths(&path) {
        if dir.join(bin).is_file() {
            return true;
        }
        for ext in exts.split(';').filter(|e| !e.is_empty()) {
            if dir.join(format!("{bin}{ext}")).is_file() {
                return true;
            }
        }
    }
    false
}

pub(crate) fn image_tool() -> Option<&'static str> {
    if which("magick") {
        Some("magick")
    } else if which("convert") {
        Some("convert")
    } else {
        None
    }
}

fn identify_size(path: &Path) -> (f32, f32) {
    for tool in ["magick", "identify"] {
        let args: Vec<&str> = if tool == "magick" {
            vec!["identify", "-format", "%w %h", path.to_str().unwrap_or("")]
        } else {
            vec!["-format", "%w %h", path.to_str().unwrap_or("")]
        };
        if let Ok(out) = Command::new(tool).args(&args).output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                let mut parts = s.split_whitespace();
                if let (Some(w), Some(h)) = (parts.next(), parts.next()) {
                    if let (Ok(w), Ok(h)) = (w.parse::<f32>(), h.parse::<f32>()) {
                        return (w, h);
                    }
                }
            }
        }
    }
    // PNG header fallback: width/height are big-endian u32 at bytes 16..24.
    if let Ok(bytes) = std::fs::read(path) {
        if bytes.len() >= 24 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
            let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as f32;
            let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]) as f32;
            return (w, h);
        }
    }
    (0.0, 0.0)
}

struct TempFiles(Vec<PathBuf>);
impl Drop for TempFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Run local OCR on an image: optional ImageMagick deskew/grayscale, then
/// Tesseract TSV. Returns `(tsv, width, height)`.
pub fn run_ocr(image_path: &Path) -> AppResult<(String, f32, f32)> {
    if !which("tesseract") {
        return Err(AppError::Invalid(
            "tesseract is not installed — install it (e.g. `pacman -S tesseract tesseract-data-eng`) or paste the sheet text".into(),
        ));
    }
    let mut temps = TempFiles(Vec::new());
    let (w, h) = identify_size(image_path);
    let mut processed = image_path.to_path_buf();

    if let Some(tool) = image_tool() {
        let out = std::env::temp_dir().join(format!("{}.png", new_prefixed("aswattha-ocr_")));
        temps.0.push(out.clone());
        let mut cmd = Command::new(tool);
        cmd.arg(image_path);
        let status = cmd
            .args(["-auto-orient", "-colorspace", "Gray", "-deskew", "40%", "-contrast-stretch", "0.5%x0.5%"])
            .arg(&out)
            .output();
        if let Ok(o) = status {
            if o.status.success() && out.exists() {
                processed = out;
            }
        }
    }

    let output = Command::new("tesseract")
        .arg(&processed)
        .args(["stdout", "--psm", "6", "-l", "eng", "tsv"])
        .output()
        .map_err(|e| AppError::Invalid(format!("could not run tesseract: {e}")))?;
    if !output.status.success() {
        return Err(AppError::Invalid(format!(
            "tesseract failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let tsv = String::from_utf8_lossy(&output.stdout).to_string();
    Ok((tsv, w, h))
}

impl AppState {
    /// Printable Field Sheet template SVG (works without an open vault).
    pub fn sheet_template(&self, paper: &str) -> String {
        render_template_svg(SheetPaper::parse(paper))
    }

    pub fn capture_ocr(&self, input: CaptureOcrInput) -> AppResult<CaptureSheet> {
        self.with_vault(|v| {
            if let Some(text) = input.text.as_ref().filter(|t| !t.trim().is_empty()) {
                let mut parsed = parse_sheet_text(text);
                if let Some(sr) = input.source_ref.clone().filter(|s| !s.trim().is_empty()) {
                    parsed.source_ref = Some(sr);
                }
                return Ok(v.capture_create(parsed, Some(text.clone()), None, None)?);
            }
            let b64 = input
                .image_base64
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| AppError::Invalid("provide a sheet image or pasted text".into()))?;
            let bytes = decode_base64(b64)?;
            let filename = input.filename.clone().unwrap_or_else(|| "sheet.png".to_string());
            let ext = filename
                .rsplit('.')
                .next()
                .unwrap_or("png")
                .to_lowercase();
            let ext = if ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                ext
            } else {
                "png".to_string()
            };
            let tmp = std::env::temp_dir().join(format!("{}.{}", new_prefixed("aswattha-sheet_"), ext));
            std::fs::write(&tmp, &bytes)?;
            let result = run_ocr(&tmp);
            let _ = std::fs::remove_file(&tmp);
            let (tsv, w, h) = result?;
            let mut parsed: ParsedSheet = parse_ocr_tsv(&tsv, w, h);
            if let Some(sr) = input.source_ref.clone().filter(|s| !s.trim().is_empty()) {
                parsed.source_ref = Some(sr);
            }
            Ok(v.capture_create(parsed, Some(tsv), Some(&ext), Some(&bytes))?)
        })
    }

    pub fn capture_commit(&self, input: CaptureCommitInput) -> AppResult<CaptureCommitResult> {
        self.with_vault(|v| {
            let sheet = v
                .capture_get(&input.capture_id)
                .ok_or_else(|| AppError::Invalid(format!("capture not found: {}", input.capture_id)))?;
            if sheet.status == "committed" {
                return Err(AppError::Invalid("capture is already committed".into()));
            }
            let blocks = input
                .blocks
                .or_else(|| sheet.parsed.as_ref().map(|p| p.blocks.clone()))
                .unwrap_or_default();
            let blocks: Vec<SheetBlock> = blocks
                .into_iter()
                .filter(|b| !b.text.trim().is_empty())
                .collect();
            if blocks.is_empty() {
                return Err(AppError::Invalid("no blocks to import".into()));
            }
            let outline = blocks_to_outline(&blocks);
            let rendered = render_sheet_outline(&blocks);
            let count = outline.len();
            let target = input.target.trim().to_lowercase();
            match target.as_str() {
                "think" => {
                    let root = v.root().to_path_buf();
                    let thought = thoughts::keep(&root, rendered.trim())
                        .map_err(|e| AppError::Invalid(e.to_string()))?;
                    v.capture_mark_committed(&input.capture_id, "think", Some(&thought.id), count)?;
                    Ok(CaptureCommitResult {
                        capture_id: input.capture_id.clone(),
                        target_kind: "think".into(),
                        note_id: None,
                        note_title: None,
                        thought_id: Some(thought.id),
                        blocks_added: count,
                    })
                }
                "note" | "append" => {
                    let note_id = input
                        .note_id
                        .clone()
                        .filter(|n| !n.trim().is_empty())
                        .ok_or_else(|| AppError::Invalid("choose a note to append to".into()))?;
                    let summary = v.append_outline_blocks(&note_id, &outline)?;
                    v.capture_mark_committed(&input.capture_id, "note", Some(&summary.id), count)?;
                    Ok(CaptureCommitResult {
                        capture_id: input.capture_id.clone(),
                        target_kind: "note".into(),
                        note_id: Some(summary.id),
                        note_title: Some(summary.title),
                        thought_id: None,
                        blocks_added: count,
                    })
                }
                _ => {
                    let title = input
                        .title
                        .clone()
                        .map(|t| t.trim().to_string())
                        .filter(|t| !t.is_empty())
                        .or_else(|| sheet.source_ref.clone().filter(|s| !s.trim().is_empty()))
                        .unwrap_or_else(|| {
                            let first = blocks[0]
                                .text
                                .split_whitespace()
                                .take(6)
                                .collect::<Vec<_>>()
                                .join(" ");
                            let t = first.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
                            if t.is_empty() {
                                "Field sheet".to_string()
                            } else {
                                t
                            }
                        });
                    let mut extra: BTreeMap<String, serde_json::Value> = BTreeMap::new();
                    extra.insert("sheet_capture".into(), json!(input.capture_id));
                    if let Some(sr) = &sheet.source_ref {
                        extra.insert("source_ref".into(), json!(sr));
                    }
                    if let Some(img) = &sheet.image_path {
                        extra.insert("sheet_image".into(), json!(img));
                    }
                    let summary = v.create_note(NewNote {
                        title,
                        body: rendered,
                        note_type: None,
                        tags: vec!["field-sheet".to_string()],
                        aliases: Vec::new(),
                        extra,
                        path: None,
                    })?;
                    v.capture_mark_committed(&input.capture_id, "new_note", Some(&summary.id), count)?;
                    Ok(CaptureCommitResult {
                        capture_id: input.capture_id.clone(),
                        target_kind: "new_note".into(),
                        note_id: Some(summary.id),
                        note_title: Some(summary.title),
                        thought_id: None,
                        blocks_added: count,
                    })
                }
            }
        })
    }

    pub fn capture_discard(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(v.capture_discard(id)?))
    }

    pub fn capture_list(&self) -> AppResult<Vec<CaptureSheet>> {
        self.with_vault(|v| Ok(v.captures()))
    }

    pub fn capture_get(&self, id: &str) -> AppResult<Option<CaptureSheet>> {
        self.with_vault(|v| Ok(v.capture_get(id)))
    }

    pub fn capture_update_blocks(&self, input: CaptureUpdateInput) -> AppResult<CaptureSheet> {
        self.with_vault(|v| Ok(v.capture_update_blocks(&input.id, input.blocks)?))
    }
}
