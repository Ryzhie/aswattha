//! Shelf Spin: a bookshelf photo → spine lines (local Tesseract, three passes:
//! upright, turned 90° and 270° so vertical spines read too) → matched books →
//! saved into the Library with `source = "shelf"`. Nothing leaves the machine.

use std::path::{Path, PathBuf};
use std::process::Command;

use aswattha_core::shelf::{merge_lines, parse_tsv_lines, ShelfLine, ShelfMatch};
use aswattha_core::ulid::new_prefixed;
use serde::{Deserialize, Serialize};

use crate::capture::{image_tool, which};
use crate::library::decode_base64;
use crate::{AppError, AppResult, AppState};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ShelfOcrInput {
    #[serde(default)]
    pub image_base64: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    /// Optional plain lines (skips OCR — used by tests and the paste path).
    #[serde(default)]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShelfRead {
    pub lines: Vec<ShelfLine>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ShelfBookInput {
    pub title: String,
    #[serde(default)]
    pub author: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShelfSavedBook {
    pub id: i64,
    pub title: String,
    pub author: String,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShelfSaveReport {
    pub saved: Vec<ShelfSavedBook>,
    pub created: usize,
    pub existing: usize,
}

struct TempFiles(Vec<PathBuf>);
impl Drop for TempFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn tesseract_lines(img: &Path, angle: i32) -> AppResult<Vec<ShelfLine>> {
    let output = Command::new("tesseract")
        .arg(img)
        .args(["stdout", "--psm", "11", "-l", "eng", "tsv"])
        .output()
        .map_err(|e| AppError::Invalid(format!("could not run tesseract: {e}")))?;
    if !output.status.success() {
        return Err(AppError::Invalid(format!(
            "tesseract failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let tsv = String::from_utf8_lossy(&output.stdout);
    Ok(parse_tsv_lines(&tsv, angle))
}

/// OCR a shelf photo: one grayscale pass, then read it upright and both ways
/// up the side (spines stand on their ends).
fn read_shelf_image(bytes: &[u8], filename: &str) -> AppResult<ShelfRead> {
    if !which("tesseract") {
        return Err(AppError::Invalid(
            "tesseract is not installed — install it (e.g. `pacman -S tesseract tesseract-data-eng`) or type the titles in".into(),
        ));
    }
    let ext = filename.rsplit('.').next().unwrap_or("png").to_lowercase();
    let ext = if ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        ext
    } else {
        "png".to_string()
    };
    let mut temps = TempFiles(Vec::new());
    let tmp = std::env::temp_dir().join(format!("{}.{}", new_prefixed("aswattha-shelf_"), ext));
    std::fs::write(&tmp, bytes)?;
    temps.0.push(tmp.clone());

    let mut warnings: Vec<String> = Vec::new();
    let mut base = tmp.clone();
    if let Some(tool) = image_tool() {
        let out = std::env::temp_dir().join(format!("{}.png", new_prefixed("aswattha-shelf-base_")));
        temps.0.push(out.clone());
        let status = Command::new(tool)
            .arg(&tmp)
            .args([
                "-auto-orient",
                "-colorspace",
                "Gray",
                "-resize",
                "2000x2000>",
                "-sharpen",
                "0x1",
                "-contrast-stretch",
                "0.5%x0.5%",
            ])
            .arg(&out)
            .output();
        match status {
            Ok(o) if o.status.success() && out.exists() => base = out,
            _ => warnings.push("ImageMagick was not available — the photo was sent to OCR as it is".into()),
        }
    } else {
        warnings.push("ImageMagick was not available — the photo was sent to OCR as it is".into());
    }

    let mut all: Vec<ShelfLine> = Vec::new();
    let upright = tesseract_lines(&base, 0)?;
    all.extend(upright);

    for angle in [90, 270] {
        let rotated = std::env::temp_dir().join(format!("{}.png", new_prefixed("aswattha-shelf-rot_")));
        temps.0.push(rotated.clone());
        let tool = image_tool().unwrap_or("convert");
        let args: Vec<String> = vec![base.display().to_string(), "-rotate".into(), angle.to_string(), rotated.display().to_string()];
        let ok = Command::new(tool)
            .args(&args)
            .output()
            .map(|o| o.status.success() && rotated.exists())
            .unwrap_or(false);
        if !ok {
            warnings.push("could not turn the photo for the sideways pass".into());
            continue;
        }
        if let Ok(lines) = tesseract_lines(&rotated, angle) {
            all.extend(lines);
        }
    }

    let mut lines = merge_lines(all);
    lines.sort_by(|a, b| b.confidence.partial_cmp(&a.confidence).unwrap_or(std::cmp::Ordering::Equal));
    lines.truncate(40);
    if lines.is_empty() {
        warnings.push("nothing legible on the spines — type the titles in below".into());
    }
    Ok(ShelfRead { lines, warnings })
}

fn lines_from_text(text: &str) -> Vec<ShelfLine> {
    text.lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| ShelfLine {
            text: l.to_string(),
            confidence: 100.0,
            angle: 0,
        })
        .collect()
}

impl AppState {
    pub fn shelf_ocr(&self, input: ShelfOcrInput) -> AppResult<ShelfRead> {
        if let Some(text) = input.text.as_deref().filter(|t| !t.trim().is_empty()) {
            return Ok(ShelfRead {
                lines: lines_from_text(text),
                warnings: Vec::new(),
            });
        }
        let b64 = input
            .image_base64
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| AppError::Invalid("provide a shelf photo".into()))?;
        let bytes = decode_base64(b64)?;
        if bytes.is_empty() {
            return Err(AppError::Invalid("the photo was empty".into()));
        }
        read_shelf_image(&bytes, input.filename.as_deref().unwrap_or("shelf.jpg"))
    }

    pub fn shelf_match(&self, lines: Vec<ShelfLine>) -> AppResult<Vec<ShelfMatch>> {
        let root = self.vault_root()?;
        let lib = aswattha_core::library::BookLibrary::open(&root)?;
        let candidates = lib.shelf_candidates()?;
        Ok(aswattha_core::shelf::match_lines(&lines, &candidates))
    }

    pub fn shelf_save_books(&self, books: Vec<ShelfBookInput>) -> AppResult<ShelfSaveReport> {
        let root = self.vault_root()?;
        let lib = aswattha_core::library::BookLibrary::open(&root)?;
        let mut saved = Vec::new();
        let mut created = 0usize;
        for b in books {
            let title = b.title.trim();
            if title.is_empty() {
                continue;
            }
            let author = b.author.trim();
            let (id, made) = lib.add_shelf_book(title, author)?;
            if made {
                created += 1;
            }
            saved.push(ShelfSavedBook {
                id,
                title: title.to_string(),
                author: author.to_string(),
                created: made,
            });
        }
        Ok(ShelfSaveReport {
            existing: saved.len() - created,
            created,
            saved,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_lines_skip_ocr() {
        let read = read_lines("THE JOY OF X\nHow to Solve It\n\n");
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].text, "THE JOY OF X");
    }

    fn read_lines(text: &str) -> Vec<ShelfLine> {
        lines_from_text(text)
    }
}
