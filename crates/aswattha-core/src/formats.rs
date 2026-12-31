//! Source format extraction helpers (W34 §5.3 / §10.3).
//!
//! PDF page count + normalised word boxes (`pdfinfo` / `pdftotext
//! -bbox-layout`), EPUB spine chapter list and text, image dimensions from
//! file headers, and audio duration + transcript segments.
//!
//! Pure parsers are separated from the process/temp-file wrappers so tests
//! can feed in-memory fixtures.

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::library::extract::{
    dirname_of, find_opf_path, parse_xml, resolve_href, strip_html, xml_unescape, ZipArchive,
};
use crate::sources::SpineChapter;
use crate::ulid::new_prefixed;

// ----- PDF ------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PdfWordBox {
    pub text: String,
    /// Normalised `[x0, y0, x1, y1]` in 0..1 page coordinates.
    pub rect: [f32; 4],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PdfPageLayout {
    /// 1-based page number (matches `Locator::Pdf.page`).
    pub page: u32,
    pub width: f32,
    pub height: f32,
    pub words: Vec<PdfWordBox>,
}

/// Parse the `Pages:` line from `pdfinfo` output.
pub fn parse_pdfinfo_pages(output: &str) -> Option<u32> {
    for line in output.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("Pages:") {
            if let Ok(n) = rest.trim().parse::<u32>() {
                return Some(n);
            }
        }
    }
    None
}

fn tag_attr_f32(tag: &str, name: &str) -> Option<f32> {
    let needle = format!("{name}=\"");
    let idx = tag.find(&needle)?;
    let rest = &tag[idx + needle.len()..];
    let end = rest.find('"')?;
    rest[..end].trim().parse::<f32>().ok()
}

/// Parse `pdftotext -bbox-layout` XHTML into per-page normalised word boxes.
pub fn parse_pdftotext_bbox(xhtml: &str) -> Vec<PdfPageLayout> {
    let mut pages = Vec::new();
    let mut rest = xhtml;
    let mut page_no = 0u32;
    while let Some(start) = rest.find("<page") {
        let after = &rest[start..];
        let Some(tag_end) = after.find('>') else {
            break;
        };
        let page_tag = &after[..tag_end];
        let width = tag_attr_f32(page_tag, "width").unwrap_or(0.0);
        let height = tag_attr_f32(page_tag, "height").unwrap_or(0.0);
        let body_start = tag_end + 1;
        let body_end = after[body_start..]
            .find("</page>")
            .map(|i| body_start + i)
            .unwrap_or(after.len());
        let body = &after[body_start..body_end];
        page_no += 1;
        let mut words = Vec::new();
        let mut wrest = body;
        while let Some(ws) = wrest.find("<word") {
            let wafter = &wrest[ws..];
            let Some(wtag_end) = wafter.find('>') else {
                break;
            };
            let wtag = &wafter[..wtag_end];
            let self_closing = wtag.trim_end().ends_with('/');
            let mut consumed = wtag_end + 1;
            let mut text = String::new();
            if !self_closing {
                if let Some(wend) = wafter[wtag_end + 1..].find("</word>") {
                    let inner = &wafter[wtag_end + 1..wtag_end + 1 + wend];
                    text = xml_unescape(inner).trim().to_string();
                    consumed = wtag_end + 1 + wend + "</word>".len();
                } else {
                    consumed = wafter.len();
                }
            }
            let (xmin, ymin, xmax, ymax) = (
                tag_attr_f32(wtag, "xMin").unwrap_or(0.0),
                tag_attr_f32(wtag, "yMin").unwrap_or(0.0),
                tag_attr_f32(wtag, "xMax").unwrap_or(0.0),
                tag_attr_f32(wtag, "yMax").unwrap_or(0.0),
            );
            if width > 0.0 && height > 0.0 && !text.is_empty() {
                let rect = [
                    (xmin / width).clamp(0.0, 1.0),
                    (ymin / height).clamp(0.0, 1.0),
                    (xmax / width).clamp(0.0, 1.0),
                    (ymax / height).clamp(0.0, 1.0),
                ];
                words.push(PdfWordBox { text, rect });
            }
            if consumed >= wafter.len() {
                break;
            }
            wrest = &wafter[consumed..];
        }
        pages.push(PdfPageLayout {
            page: page_no,
            width,
            height,
            words,
        });
        rest = &after[body_end.min(after.len())..];
        if rest.starts_with("</page>") {
            rest = &rest["</page>".len()..];
        }
    }
    pages
}

fn run_pdftotext_bbox(tmp: &Path) -> Result<String> {
    let tmp_str = tmp.to_str().unwrap_or("");
    let out = Command::new("pdftotext")
        .args(["-bbox-layout", tmp_str, "-"])
        .output()
        .map_err(|e| AswatthaError::InvalidArgument(format!("pdftotext failed to start: {e}")))?;
    if !out.status.success() {
        return Err(AswatthaError::InvalidArgument(format!(
            "pdftotext -bbox-layout failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Extract per-page word boxes from PDF bytes via `pdftotext -bbox-layout`.
pub fn extract_pdf_layout(bytes: &[u8]) -> Result<Vec<PdfPageLayout>> {
    let tmp = std::env::temp_dir().join(format!("{}.pdf", new_prefixed("aswattha-bbox_")));
    std::fs::write(&tmp, bytes)?;
    let result = run_pdftotext_bbox(&tmp);
    let _ = std::fs::remove_file(&tmp);
    let xhtml = result?;
    let pages = parse_pdftotext_bbox(&xhtml);
    if pages.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "pdftotext returned no pages".into(),
        ));
    }
    Ok(pages)
}

/// Page count from `pdfinfo` (falls back to `pdftotext` page count).
pub fn pdf_page_count(bytes: &[u8]) -> Result<u32> {
    let tmp = std::env::temp_dir().join(format!("{}.pdf", new_prefixed("aswattha-info_")));
    std::fs::write(&tmp, bytes)?;
    let tmp_str = tmp.to_str().unwrap_or("");
    let info = Command::new("pdfinfo").arg(tmp_str).output();
    let mut count = None;
    if let Ok(out) = &info {
        if out.status.success() {
            count = parse_pdfinfo_pages(&String::from_utf8_lossy(&out.stdout));
        }
    }
    if count.is_none() {
        if let Ok(xhtml) = run_pdftotext_bbox(&tmp) {
            let n = parse_pdftotext_bbox(&xhtml).len() as u32;
            if n > 0 {
                count = Some(n);
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    count.ok_or_else(|| {
        AswatthaError::InvalidArgument(format!(
            "could not determine PDF page count: {}",
            info.err()
                .map(|e| e.to_string())
                .unwrap_or_else(|| "pdfinfo unavailable".into())
        ))
    })
}

fn norm_word(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Find the normalised rects covering `quote` on a PDF page. Matching words
/// are grouped into lines; each line yields one bounding rect.
pub fn find_pdf_rects(layout: &[PdfPageLayout], page: u32, quote: &str) -> Vec<[f32; 4]> {
    let Some(p) = layout.iter().find(|p| p.page == page) else {
        return Vec::new();
    };
    let want: Vec<String> = quote
        .split_whitespace()
        .map(norm_word)
        .filter(|w| !w.is_empty())
        .collect();
    if want.is_empty() || p.words.is_empty() {
        return Vec::new();
    }
    let words: Vec<(String, [f32; 4])> = p
        .words
        .iter()
        .map(|w| (norm_word(&w.text), w.rect))
        .collect();
    let mut start = None;
    for i in 0..=words.len().saturating_sub(want.len()) {
        let mut ok = true;
        for (j, w) in want.iter().enumerate() {
            if words[i + j].0 != *w {
                ok = false;
                break;
            }
        }
        if ok {
            start = Some(i);
            break;
        }
    }
    let Some(start) = start else {
        return Vec::new();
    };
    let matched = &words[start..start + want.len()];
    let mut rects: Vec<[f32; 4]> = Vec::new();
    let mut cur: Option<[f32; 4]> = None;
    let mut cur_y: f32 = 0.0;
    for (_, r) in matched {
        let yc = (r[1] + r[3]) * 0.5;
        let h = (r[3] - r[1]).max(0.005);
        match &mut cur {
            Some(rect) if (yc - cur_y).abs() <= h * 0.75 => {
                rect[0] = rect[0].min(r[0]);
                rect[1] = rect[1].min(r[1]);
                rect[2] = rect[2].max(r[2]);
                rect[3] = rect[3].max(r[3]);
                cur_y = (cur_y + yc) * 0.5;
            }
            _ => {
                if let Some(done) = cur.take() {
                    rects.push(done);
                }
                cur = Some(*r);
                cur_y = yc;
            }
        }
    }
    if let Some(done) = cur {
        rects.push(done);
    }
    rects
}

// ----- EPUB -----------------------------------------------------------------

fn chapter_title(xhtml: &str) -> String {
    let dom = parse_xml(xhtml);
    for tag in ["h1", "h2", "h3"] {
        let mut found = Vec::new();
        dom.find_all(tag, &mut found);
        if let Some(node) = found.first() {
            let t = node.trimmed_text();
            if !t.is_empty() {
                return t;
            }
        }
    }
    if let Some(title) = dom.first_child("head").and_then(|h| h.first_child("title")) {
        let t = title.trimmed_text();
        if !t.is_empty() {
            return t;
        }
    }
    let mut titles = Vec::new();
    dom.find_all("title", &mut titles);
    if let Some(node) = titles.first() {
        let t = node.trimmed_text();
        if !t.is_empty() {
            return t;
        }
    }
    String::new()
}

/// Unzip an EPUB in Rust and read `container.xml` → OPF → spine chapter list.
pub fn extract_epub_spine(bytes: &[u8]) -> Result<Vec<SpineChapter>> {
    let zip = ZipArchive::open(bytes)?;
    let opf_path = find_opf_path(&zip)?;
    let opf_raw = zip.read(&opf_path)?;
    let opf_text = String::from_utf8_lossy(&opf_raw).to_string();
    let opf = parse_xml(&opf_text);
    let opf_dir = dirname_of(&opf_path);
    let mut manifest: HashMap<String, (String, Option<String>)> = HashMap::new();
    if let Some(m) = opf.first_child("manifest") {
        for item in m.children_named("item") {
            if let (Some(id), Some(href)) = (item.attr("id"), item.attr("href")) {
                manifest.insert(
                    id.to_string(),
                    (href.to_string(), item.attr("media-type").map(str::to_string)),
                );
            }
        }
    }
    let mut chapters = Vec::new();
    let mut index = 1u32;
    if let Some(spine) = opf.first_child("spine") {
        for itemref in spine.children_named("itemref") {
            let Some(idref) = itemref.attr("idref") else {
                continue;
            };
            let Some((href, media)) = manifest.get(idref) else {
                continue;
            };
            if let Some(mt) = media {
                if !mt.contains("html") && !mt.contains("xml") {
                    continue;
                }
            }
            let full = resolve_href(&opf_dir, href);
            let mut title = String::new();
            if let Ok(raw) = zip.read(&full) {
                let xhtml = String::from_utf8_lossy(&raw).to_string();
                title = chapter_title(&xhtml);
            }
            if title.is_empty() {
                title = format!("Chapter {index}");
            }
            chapters.push(SpineChapter {
                index,
                href: full,
                title,
                idref: Some(idref.to_string()),
            });
            index += 1;
        }
    }
    if chapters.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "EPUB spine is empty or missing".into(),
        ));
    }
    Ok(chapters)
}

/// Extract the plain text of an EPUB in spine order.
pub fn extract_epub_text(bytes: &[u8]) -> Result<String> {
    let zip = ZipArchive::open(bytes)?;
    let mut parts: Vec<String> = Vec::new();
    if let Ok(chapters) = extract_epub_spine(bytes) {
        for ch in chapters {
            if let Ok(raw) = zip.read(&ch.href) {
                let text = strip_html(&String::from_utf8_lossy(&raw));
                if !text.trim().is_empty() {
                    parts.push(text);
                }
            }
        }
    }
    if parts.is_empty() {
        let mut names: Vec<String> = zip
            .entries
            .iter()
            .map(|e| e.name.clone())
            .filter(|n| {
                let l = n.to_lowercase();
                l.ends_with(".xhtml") || l.ends_with(".html") || l.ends_with(".htm")
            })
            .collect();
        names.sort();
        for name in names {
            if let Ok(raw) = zip.read(&name) {
                let text = strip_html(&String::from_utf8_lossy(&raw));
                if !text.trim().is_empty() {
                    parts.push(text);
                }
            }
        }
    }
    if parts.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "EPUB contained no readable text".into(),
        ));
    }
    Ok(parts.join("\n\n"))
}

// ----- image ----------------------------------------------------------------

/// Read pixel dimensions from PNG, GIF, JPEG, WebP or BMP headers.
pub fn image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() >= 24 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 4 <= bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if len < 2 || i + len > bytes.len() {
                break;
            }
            if (0xC0..=0xCF).contains(&marker)
                && marker != 0xC4
                && marker != 0xC8
                && marker != 0xCC
                && i + 7 <= bytes.len()
            {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += len;
        }
    }
    if bytes.len() >= 30 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1 + (bytes[24] as u32
                    | ((bytes[25] as u32) << 8)
                    | ((bytes[26] as u32) << 16));
                let h = 1 + (bytes[27] as u32
                    | ((bytes[28] as u32) << 8)
                    | ((bytes[29] as u32) << 16));
                return Some((w, h));
            }
            b"VP8 " => {
                if bytes.len() >= 30
                    && bytes[23] == 0x9D
                    && bytes[24] == 0x01
                    && bytes[25] == 0x2A
                {
                    let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
                    let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
                    return Some((w, h));
                }
            }
            b"VP8L" if bytes.len() >= 25 && bytes[20] == 0x2F => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                return Some((w, h));
            }
            _ => {}
        }
    }
    if bytes.len() >= 26 && &bytes[..2] == b"BM" {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).abs();
        if w > 0 && h > 0 {
            return Some((w as u32, h as u32));
        }
    }
    None
}

// ----- audio ----------------------------------------------------------------

/// Parse `ffprobe`'s seconds output into milliseconds.
pub fn parse_ffprobe_duration_ms(output: &str) -> Option<u64> {
    let s = output.trim();
    if s.is_empty() {
        return None;
    }
    let secs: f64 = s.parse().ok()?;
    if secs.is_finite() && secs >= 0.0 {
        Some((secs * 1000.0).round() as u64)
    } else {
        None
    }
}

/// Duration of a PCM WAV file from its RIFF header (no tools needed).
pub fn wav_duration_ms(bytes: &[u8]) -> Option<u64> {
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    let mut byte_rate: Option<u32> = None;
    let mut data_size: Option<u32> = None;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        if id == b"fmt " && pos + 20 <= bytes.len() {
            byte_rate = Some(u32::from_le_bytes([
                bytes[pos + 16],
                bytes[pos + 17],
                bytes[pos + 18],
                bytes[pos + 19],
            ]));
        } else if id == b"data" {
            let avail = bytes.len().saturating_sub(pos + 8);
            data_size = Some(size.min(avail) as u32);
        }
        pos = pos.saturating_add(8).saturating_add(size + (size % 2));
    }
    match (byte_rate, data_size) {
        (Some(rate), Some(size)) if rate > 0 => Some(((size as u64) * 1000) / (rate as u64)),
        _ => None,
    }
}

fn ffprobe_duration_ms_path(path: &Path) -> Option<u64> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_ffprobe_duration_ms(&String::from_utf8_lossy(&out.stdout))
}

/// Audio duration in milliseconds: WAV headers first, then `ffprobe`.
pub fn audio_duration_ms(bytes: &[u8]) -> Option<u64> {
    if let Some(ms) = wav_duration_ms(bytes) {
        return Some(ms);
    }
    let tmp = std::env::temp_dir().join(format!("{}.audio", new_prefixed("aswattha-audio_")));
    std::fs::write(&tmp, bytes).ok()?;
    let ms = ffprobe_duration_ms_path(&tmp);
    let _ = std::fs::remove_file(&tmp);
    ms
}

/// Audio duration of a file on disk.
pub fn audio_duration_from_path(path: &Path) -> Option<u64> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if ext == "wav" {
        if let Ok(bytes) = std::fs::read(path) {
            if let Some(ms) = wav_duration_ms(&bytes) {
                return Some(ms);
            }
        }
    }
    ffprobe_duration_ms_path(path)
}
