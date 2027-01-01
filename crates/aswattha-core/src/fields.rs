//! Handwritten capture — Field Sheets (framework §12).
//!
//! A Field Sheet is a printable template whose layout maps one-to-one onto the
//! thought-stream syntax: a left gutter for one sigil per block (`> ? ! = + /
//! ~ \ 1–9`) and branch ticks, ruled main area (one block per three lines),
//! ID/date boxes, and a footer for the source reference and thread mark.
//!
//! The OCR pipeline is local and deterministic: Tesseract TSV (or pasted text)
//! → lines → blocks with kinds, depth and confidence → a preview that is never
//! written to a note until the user accepts it. Low-confidence blocks become
//! editable facsimiles (the sheet image stays in `.aswattha/attachments/`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::markdown::{render_outline_blocks, OutlineBlock};
use crate::model::{BlockKind, NoteSummary};
use crate::projector::write_atomic;
use crate::store::meta_dir;
use crate::ulid::{new_prefixed, now_ms};
use crate::vault::Vault;

// ----- template ------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetPaper {
    A6,
    A5,
    A4,
}

impl SheetPaper {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "a6" | "card" => SheetPaper::A6,
            "a5" => SheetPaper::A5,
            _ => SheetPaper::A4,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            SheetPaper::A6 => "a6",
            SheetPaper::A5 => "a5",
            SheetPaper::A4 => "a4",
        }
    }

    pub fn width_mm(&self) -> f32 {
        match self {
            SheetPaper::A6 => 105.0,
            SheetPaper::A5 => 148.0,
            SheetPaper::A4 => 210.0,
        }
    }

    pub fn height_mm(&self) -> f32 {
        match self {
            SheetPaper::A6 => 148.0,
            SheetPaper::A5 => 210.0,
            SheetPaper::A4 => 297.0,
        }
    }
}

/// Layout constants shared by the printable SVG and the OCR parser.
pub const SHEET_MARGIN_MM: f32 = 8.0;
pub const SHEET_GUTTER_MM: f32 = 12.0;
pub const SHEET_INDENT_MM: f32 = 6.0;
pub const SHEET_LINE_MM: f32 = 8.0;
pub const SHEET_LINES_PER_BLOCK: usize = 3;

/// Render the printable Field Sheet template as a standalone SVG (mm units).
pub fn render_template_svg(paper: SheetPaper) -> String {
    let w = paper.width_mm();
    let h = paper.height_mm();
    let m = SHEET_MARGIN_MM;
    let gutter = SHEET_GUTTER_MM;
    let header_h = 19.0;
    let header_top = m;
    let header_bottom = m + header_h;
    let footer_h = 14.0;
    let footer_top = h - m - footer_h;
    let main_x = m + gutter + 4.0;
    let main_right = w - m;
    let box_w = 44.0_f32.min((w - 2.0 * m - 12.0) / 2.0);
    let box_h = 12.0;

    let mut s = String::new();
    s.push_str(&format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}mm" height="{h}mm" viewBox="0 0 {w} {h}">
  <rect x="0" y="0" width="{w}" height="{h}" fill="#ffffff"/>
  <g fill="none" stroke="#1b1c24" stroke-width="0.35" font-family="Archivo, Helvetica, Arial, sans-serif">
    <rect x="{m}" y="{m}" width="{}" height="{}" rx="1.2"/>
"##, w - 2.0 * m, h - 2.0 * m));

    // ID and date boxes.
    s.push_str(&format!(
        r##"    <rect x="{m}" y="{header_top}" width="{box_w}" height="{box_h}" rx="1.2"/>
    <rect x="{}" y="{header_top}" width="{box_w}" height="{box_h}" rx="1.2"/>
    <text x="{}" y="{}" font-size="2.3" fill="#6b6f7d" stroke="none" letter-spacing=".4">ID / ADDRESS</text>
    <text x="{}" y="{}" font-size="2.3" fill="#6b6f7d" stroke="none" letter-spacing=".4">DATE</text>
    <text x="{}" y="{header_top}" text-anchor="middle" font-size="2.6" fill="#1b1c24" stroke="none" letter-spacing=".9" font-weight="600">ASWATTHA · FIELD SHEET</text>
"##,
        w - m - box_w,
        m + 2.4,
        header_top + 3.2,
        w - m - box_w + 2.4,
        header_top + 3.2,
        w / 2.0,
    ));

    // Sigil legend under the header.
    let legend = "> branch   ? question   ! claim   = definition   + evidence   / contrast   ~ fleeting   \\ aside   1–9 step";
    s.push_str(&format!(
        r##"    <text x="{m}" y="{}" font-size="2.15" fill="#7b7f8c" stroke="none">{legend}</text>
"##,
        header_bottom + 3.4
    ));

    // Gutter and main area separators.
    let body_top = header_bottom + 6.0;
    let body_bottom = footer_top - 2.0;
    s.push_str(&format!(
        r##"    <line x1="{m}" y1="{body_top}" x2="{m}" y2="{body_bottom}"/>
    <line x1="{}" y1="{body_top}" x2="{}" y2="{body_bottom}"/>
    <line x1="{main_right}" y1="{body_top}" x2="{main_right}" y2="{body_bottom}"/>
"##,
        m + gutter,
        m + gutter
    ));

    // Branch tick columns inside the gutter (levels 1–3).
    for (i, level) in [1.0_f32, 2.0, 3.0].iter().enumerate() {
        let x = m + 3.0 + i as f32 * 3.0;
        s.push_str(&format!(
            r##"    <line x1="{x}" y1="{body_top}" x2="{x}" y2="{body_bottom}" stroke="#c9ccd6" stroke-width="0.18" stroke-dasharray="1.1 1.6"/>
"##
        ));
        let _ = level;
    }
    s.push_str(&format!(
        r##"    <text x="{}" y="{}" font-size="1.8" fill="#a5a8b4" stroke="none" letter-spacing=".3">1 2 3</text>
"##,
        m + 2.2,
        body_top + 3.0
    ));

    // Ruled main area: every line light, every third line darker (block boundary).
    let mut y = body_top + 4.0;
    let mut line_idx = 0usize;
    while y <= body_bottom - 1.0 {
        let block_boundary = line_idx.is_multiple_of(SHEET_LINES_PER_BLOCK);
        let stroke = if block_boundary { "#9ea2b0" } else { "#d9dce4" };
        let width = if block_boundary { "0.22" } else { "0.16" };
        s.push_str(&format!(
            r##"    <line x1="{main_x}" y1="{y}" x2="{main_right}" y2="{y}" stroke="{stroke}" stroke-width="{width}"/>
"##
        ));
        y += SHEET_LINE_MM;
        line_idx += 1;
    }

    // Indent guides for branch depth (6 mm per level).
    for level in 1..=3 {
        let gx = main_x + SHEET_INDENT_MM * level as f32;
        if gx < main_right - 6.0 {
            s.push_str(&format!(
                r##"    <line x1="{gx}" y1="{body_top}" x2="{gx}" y2="{body_bottom}" stroke="#e4e7ee" stroke-width="0.14" stroke-dasharray="0.5 1.8"/>
"##
            ));
        }
    }

    // Footer: source reference and thread mark.
    let footer_mid = m + (w - 2.0 * m) * 0.62;
    s.push_str(&format!(
        r##"    <rect x="{m}" y="{footer_top}" width="{}" height="{footer_h}" rx="1.2"/>
    <line x1="{footer_mid}" y1="{footer_top}" x2="{footer_mid}" y2="{}"/>
    <text x="{}" y="{}" font-size="2.3" fill="#6b6f7d" stroke="none" letter-spacing=".4">SOURCE · book / page / URL</text>
    <text x="{}" y="{}" font-size="2.3" fill="#6b6f7d" stroke="none" letter-spacing=".4">THREAD →</text>
    <line x1="{}" y1="{}" x2="{}" y2="{}" stroke="#c9ccd6" stroke-width="0.18"/>
    <line x1="{}" y1="{}" x2="{}" y2="{}" stroke="#c9ccd6" stroke-width="0.18"/>
  </g>
</svg>
"##,
        w - 2.0 * m,
        footer_top + footer_h,
        m + 2.4,
        footer_top + 3.4,
        footer_mid + 2.4,
        footer_top + 3.4,
        m + 2.4,
        footer_top + 10.2,
        footer_mid - 2.4,
        footer_top + 10.2,
        footer_mid + 2.4,
        footer_top + 10.2,
        w - m - 2.4,
        footer_top + 10.2,
    ));

    s
}

// ----- OCR / sheet parsing -------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SheetLine {
    pub text: String,
    pub y: f32,
    pub x: f32,
    pub width: f32,
    pub confidence: f32,
    #[serde(default)]
    pub sigil: Option<String>,
    #[serde(default)]
    pub depth: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SheetBlock {
    pub kind: BlockKind,
    #[serde(default)]
    pub step: Option<u8>,
    #[serde(default)]
    pub depth: usize,
    pub text: String,
    #[serde(default)]
    pub sigil: Option<String>,
    #[serde(default)]
    pub confidence: f32,
    #[serde(default)]
    pub low_confidence: bool,
    #[serde(default)]
    pub facsimile: bool,
    #[serde(default)]
    pub line_start: usize,
    #[serde(default)]
    pub line_end: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedSheet {
    #[serde(default)]
    pub blocks: Vec<SheetBlock>,
    #[serde(default)]
    pub lines: Vec<SheetLine>,
    #[serde(default)]
    pub raw_text: String,
    #[serde(default)]
    pub source_ref: Option<String>,
    #[serde(default)]
    pub sheet_code: Option<String>,
    #[serde(default)]
    pub date_text: Option<String>,
    #[serde(default)]
    pub confidence: f32,
    #[serde(default)]
    pub low_confidence_blocks: usize,
    #[serde(default)]
    pub warnings: Vec<String>,
}

pub const LOW_CONFIDENCE_THRESHOLD: f32 = 62.0;

fn parse_sigil_text(raw: &str) -> Option<(BlockKind, Option<u8>, String)> {
    let t = raw.trim();
    if let Some(rest) = t.strip_prefix(">> ") {
        return Some((BlockKind::BranchSpan, None, rest.trim().to_string()));
    }
    if let Some(rest) = t.strip_prefix("> ") {
        return Some((BlockKind::Branch, None, rest.trim().to_string()));
    }
    for (pat, kind) in [
        ("? ", BlockKind::Question),
        ("! ", BlockKind::Claim),
        ("= ", BlockKind::Definition),
        ("+ ", BlockKind::Evidence),
        ("/ ", BlockKind::Contrast),
        ("~ ", BlockKind::Fleeting),
        ("\\ ", BlockKind::Aside),
    ] {
        if let Some(rest) = t.strip_prefix(pat) {
            return Some((kind, None, rest.trim().to_string()));
        }
    }
    let bytes = t.as_bytes();
    if bytes.len() >= 3 && (b'1'..=b'9').contains(&bytes[0]) && (bytes[1] == b'.' || bytes[1] == b')') && bytes[2] == b' ' {
        return Some((BlockKind::Step, Some(bytes[0] - b'0'), t[3..].trim().to_string()));
    }
    None
}

/// Parse a single OCR word as a gutter sigil. Accepts common Tesseract
/// misreads of `>` (`»`, `›`, `≥`).
fn parse_ocr_sigil(word: &str) -> Option<(BlockKind, Option<u8>, String)> {
    let t = word.trim();
    let norm: &str = match t {
        ">" | "»" | "›" | "≥" => ">",
        ">>" | "»»" | "››" => ">>",
        "?" => "?",
        "!" | "|" => "!",
        "=" => "=",
        "+" => "+",
        "/" => "/",
        "~" | "≈" => "~",
        "\\" => "\\",
        _ => t,
    };
    let bytes = norm.as_bytes();
    if bytes.len() == 1 && (b'1'..=b'9').contains(&bytes[0]) {
        return Some((BlockKind::Step, Some(bytes[0] - b'0'), String::new()));
    }
    if bytes.len() == 2 && (b'1'..=b'9').contains(&bytes[0]) && (bytes[1] == b'.' || bytes[1] == b')') {
        return Some((BlockKind::Step, Some(bytes[0] - b'0'), String::new()));
    }
    BlockKind::from_sigil(norm).map(|k| (k, None, String::new()))
}

fn join_words(words: &[String]) -> String {
    let mut out = String::new();
    for w in words {
        let w = w.trim();
        if w.is_empty() {
            continue;
        }
        let glue = out.is_empty()
            || matches!(w, "," | "." | ";" | ":" | "!" | "?" | ")" | "]" | "’" | "'" | "%")
            || out.ends_with('(')
            || out.ends_with('[')
            || out.ends_with('“');
        if !glue {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

fn median_gap(lines: &[SheetLine]) -> f32 {
    let mut gaps: Vec<f32> = Vec::new();
    for w in lines.windows(2) {
        let g = w[1].y - w[0].y;
        if g > 0.5 {
            gaps.push(g);
        }
    }
    if gaps.is_empty() {
        return 28.0;
    }
    gaps.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    gaps[gaps.len() / 2]
}

fn blocks_from_lines(lines: &[SheetLine]) -> Vec<SheetBlock> {
    if lines.is_empty() {
        return Vec::new();
    }
    let mut sorted = lines.to_vec();
    sorted.sort_by(|a, b| a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal)));
    let line_h = median_gap(&sorted).max(8.0);
    let mut blocks: Vec<SheetBlock> = Vec::new();
    for (i, line) in sorted.iter().enumerate() {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        let gap = if i == 0 { f32::INFINITY } else { line.y - sorted[i - 1].y };
        let new_by_gap = i > 0 && gap > line_h * 1.75;
        let start_new = line.sigil.is_some() || blocks.is_empty() || new_by_gap;
        if start_new {
            let (kind, step) = if let Some(sig) = &line.sigil {
                let norm = match sig.as_str() {
                    "»" | "›" | "≥" => ">",
                    "»»" | "››" => ">>",
                    other => other,
                };
                if let Some(k) = BlockKind::from_sigil(norm) {
                    (k, None)
                } else if let Some(step) = parse_ocr_sigil(sig).and_then(|(_, s, _)| s) {
                    (BlockKind::Step, Some(step))
                } else {
                    (BlockKind::Plain, None)
                }
            } else {
                (BlockKind::Plain, None)
            };
            let depth = if matches!(kind, BlockKind::Branch | BlockKind::BranchSpan) && line.depth == 0 {
                blocks.last().map(|b| (b.depth + 1).min(6)).unwrap_or(1)
            } else {
                line.depth
            };
            blocks.push(SheetBlock {
                kind,
                step,
                depth,
                text: text.to_string(),
                sigil: line.sigil.clone(),
                confidence: line.confidence,
                low_confidence: false,
                facsimile: false,
                line_start: i,
                line_end: i,
            });
        } else if let Some(last) = blocks.last_mut() {
            last.text.push(' ');
            last.text.push_str(text);
            let prev_len = last.text.len().max(1) as f32;
            last.confidence = ((last.confidence * (prev_len - text.len() as f32 - 1.0).max(0.0)) + line.confidence * text.len() as f32)
                / prev_len.max(1.0);
            last.line_end = i;
        }
    }
    for b in &mut blocks {
        b.text = b.text.split_whitespace().collect::<Vec<_>>().join(" ");
        b.low_confidence = b.confidence < LOW_CONFIDENCE_THRESHOLD;
        b.facsimile = b.low_confidence;
    }
    blocks.retain(|b| !b.text.trim().is_empty());
    blocks
}

fn parse_header_footer(lines: &[SheetLine], image_height: f32) -> (Option<String>, Option<String>, Option<String>) {
    let mut source_ref = None;
    let mut sheet_code = None;
    let mut date_text = None;
    for l in lines {
        let lower = l.text.to_lowercase();
        if l.y > image_height * 0.84 || lower.contains("source") {
            if let Some(idx) = lower.find("source") {
                let after = l.text[idx + "source".len()..].trim_start_matches([':', '-', ' ', '·']);
                let after = after.trim();
                if !after.is_empty() && source_ref.is_none() {
                    source_ref = Some(after.to_string());
                }
            }
        }
        if l.y < image_height * 0.16 {
            if lower.starts_with("id") || lower.contains(" id ") {
                if let Some(idx) = l.text.find(':') {
                    let after = l.text[idx + 1..].trim();
                    if !after.is_empty() && sheet_code.is_none() {
                        sheet_code = Some(after.to_string());
                    }
                }
            }
            if lower.contains("date") {
                if let Some(idx) = l.text.find(':') {
                    let after = l.text[idx + 1..].trim();
                    if !after.is_empty() && date_text.is_none() {
                        date_text = Some(after.to_string());
                    }
                }
            }
        }
    }
    (source_ref, sheet_code, date_text)
}

/// Parse Tesseract TSV output (`tesseract img stdout --psm 6 tsv`) into lines
/// and blocks. Gutter words (far left) become sigils; x-indentation becomes
/// branch depth; vertical gaps start new blocks.
pub fn parse_ocr_tsv(tsv: &str, image_width: f32, image_height: f32) -> ParsedSheet {
    #[derive(Clone)]
    struct Word {
        left: f32,
        top: f32,
        width: f32,
        height: f32,
        conf: f32,
        text: String,
        line_key: (i64, i64, i64),
    }
    let mut words: Vec<Word> = Vec::new();
    for line in tsv.lines() {
        if line.starts_with("level") || line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        if cols[0].trim() != "5" {
            continue;
        }
        let text = cols[11].trim();
        if text.is_empty() {
            continue;
        }
        let left: f32 = cols[6].trim().parse().unwrap_or(0.0);
        let top: f32 = cols[7].trim().parse().unwrap_or(0.0);
        let width: f32 = cols[8].trim().parse().unwrap_or(0.0);
        let height: f32 = cols[9].trim().parse().unwrap_or(0.0);
        let conf: f32 = cols[10].trim().parse().unwrap_or(0.0);
        let key = (
            cols[2].trim().parse().unwrap_or(0),
            cols[3].trim().parse().unwrap_or(0),
            cols[4].trim().parse().unwrap_or(0),
        );
        words.push(Word {
            left,
            top,
            width,
            height,
            conf: conf.max(0.0),
            text: text.to_string(),
            line_key: key,
        });
    }
    let width = if image_width > 1.0 {
        image_width
    } else {
        words.iter().map(|w| w.left + w.width).fold(1.0_f32, f32::max) * 1.15
    };
    let height = if image_height > 1.0 {
        image_height
    } else {
        words.iter().map(|w| w.top + w.height).fold(1.0_f32, f32::max) * 1.1
    };

    // Group by (block, paragraph, line) then merge lines whose vertical
    // extents overlap (Tesseract occasionally splits a visual line).
    let mut groups: BTreeMap<(i64, i64, i64), Vec<Word>> = BTreeMap::new();
    for w in words {
        groups.entry(w.line_key).or_default().push(w);
    }
    let mut raw_lines: Vec<Vec<Word>> = groups.into_values().collect();
    for g in &mut raw_lines {
        g.sort_by(|a, b| a.left.partial_cmp(&b.left).unwrap_or(std::cmp::Ordering::Equal));
    }
    raw_lines.sort_by(|a, b| {
        let ay = a.first().map(|w| w.top).unwrap_or(0.0);
        let by = b.first().map(|w| w.top).unwrap_or(0.0);
        ay.partial_cmp(&by).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut lines: Vec<SheetLine> = Vec::new();
    let mut raw_text_lines: Vec<String> = Vec::new();
    let mut header_footer_lines: Vec<SheetLine> = Vec::new();
    let gutter_limit = width * 0.17;
    for group in raw_lines {
        if group.is_empty() {
            continue;
        }
        let line_top = group.iter().map(|w| w.top).fold(f32::INFINITY, f32::min);
        let line_bottom = group.iter().map(|w| w.top + w.height).fold(0.0_f32, f32::max);
        let mut texts: Vec<String> = group.iter().map(|w| w.text.clone()).collect();
        let full_line = join_words(&texts);
        raw_text_lines.push(full_line.clone());

        // Header / footer regions (ID, date, title, legend, source, thread).
        if line_top < height * 0.135 || line_top > height * 0.845 {
            let conf: f32 = group.iter().map(|w| w.conf).sum::<f32>() / group.len() as f32;
            header_footer_lines.push(SheetLine {
                text: full_line,
                y: line_top,
                x: group[0].left,
                width: group.iter().map(|w| w.left + w.width).fold(0.0_f32, f32::max) - group[0].left,
                confidence: conf,
                sigil: None,
                depth: 0,
            });
            continue;
        }

        let mut sigil: Option<String> = None;
        let mut depth_hint = 0usize;
        let first = &group[0];
        if group.len() >= 2 && first.left < gutter_limit {
            if let Some((_kind, _step, _)) = parse_ocr_sigil(&first.text) {
                sigil = Some(first.text.clone());
                texts.remove(0);
            }
        }
        if sigil.is_none() && group.len() == 1 {
            // A lone sigil word with no content is not a block.
            if first.left < gutter_limit && parse_ocr_sigil(&first.text).is_some() {
                continue;
            }
        }
        let main: Vec<&Word> = if sigil.is_some() { group.iter().skip(1).collect() } else { group.iter().collect() };
        if main.is_empty() {
            continue;
        }
        let main_texts: Vec<String> = main.iter().map(|w| w.text.clone()).collect();
        let text = join_words(&main_texts);
        if text.trim().is_empty() {
            continue;
        }
        let main_x = main[0].left;
        let char_weight: f32 = main.iter().map(|w| w.text.chars().count().max(1) as f32).sum();
        let conf = main.iter().map(|w| w.conf * w.text.chars().count().max(1) as f32).sum::<f32>() / char_weight.max(1.0);
        let line_w = main.iter().map(|w| w.left + w.width).fold(0.0_f32, f32::max) - main_x;
        let _ = line_bottom;
        lines.push(SheetLine {
            text,
            y: line_top,
            x: main_x,
            width: line_w,
            confidence: conf,
            sigil,
            depth: depth_hint,
        });
        let _ = &mut depth_hint;
    }

    // Depth from x-indentation relative to the leftmost main column.
    if !lines.is_empty() {
        let base_x = lines.iter().map(|l| l.x).fold(f32::INFINITY, f32::min);
        let step = (width * 0.035).max(4.0);
        for l in &mut lines {
            let d = ((l.x - base_x) / step).round();
            l.depth = d.clamp(0.0, 6.0) as usize;
        }
    }

    let blocks = blocks_from_lines(&lines);
    let (source_ref, sheet_code, date_text) = parse_header_footer(&header_footer_lines, height);
    if blocks.is_empty() && lines.is_empty() {
        // Header/footer lines only: still surface them as lines for debug.
    }
    let total_chars: f32 = blocks.iter().map(|b| b.text.chars().count().max(1) as f32).sum();
    let confidence = if total_chars > 0.0 {
        blocks
            .iter()
            .map(|b| b.confidence * b.text.chars().count().max(1) as f32)
            .sum::<f32>()
            / total_chars
    } else {
        0.0
    };
    let low = blocks.iter().filter(|b| b.low_confidence).count();
    let mut warnings = Vec::new();
    if blocks.is_empty() {
        warnings.push("No blocks were recognised on the sheet.".to_string());
    }
    if low > 0 {
        warnings.push(format!(
            "{low} block{} low confidence — kept as editable facsimile.",
            if low == 1 { " is" } else { "s are" }
        ));
    }
    ParsedSheet {
        blocks,
        lines,
        raw_text: raw_text_lines.join("\n"),
        source_ref,
        sheet_code,
        date_text,
        confidence: (confidence * 10.0).round() / 10.0,
        low_confidence_blocks: low,
        warnings,
    }
}

/// Parse plain text (typed transcription or pasted OCR text) using the Field
/// Sheet conventions: a blank line or a sigil starts a block; two-space
/// indentation continues the previous block (and sets branch depth).
pub fn parse_sheet_text(text: &str) -> ParsedSheet {
    let raw = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<SheetLine> = Vec::new();
    let mut blocks: Vec<SheetBlock> = Vec::new();
    let mut source_ref: Option<String> = None;
    let mut sheet_code: Option<String> = None;
    let mut date_text: Option<String> = None;

    let mut current: Option<SheetBlock> = None;
    let mut prev_blank = true;
    let mut prev_ended = true;

    let flush = |current: &mut Option<SheetBlock>, blocks: &mut Vec<SheetBlock>| {
        if let Some(mut b) = current.take() {
            b.text = b.text.split_whitespace().collect::<Vec<_>>().join(" ");
            if !b.text.trim().is_empty() {
                blocks.push(b);
            }
        }
    };

    for (idx, raw_line) in raw.lines().enumerate() {
        let trimmed_end = raw_line.trim_end();
        let trimmed = trimmed_end.trim();
        if trimmed.is_empty() {
            flush(&mut current, &mut blocks);
            prev_blank = true;
            prev_ended = true;
            continue;
        }
        let lower = trimmed.to_lowercase();
        if lower.starts_with("source:") || lower.starts_with("source ·") || lower.starts_with("src:") {
            let after = trimmed
                .split_once(':')
                .map(|(_, r)| r.trim().to_string())
                .unwrap_or_else(|| trimmed.trim_start_matches("source").trim().to_string());
            if !after.is_empty() && source_ref.is_none() {
                source_ref = Some(after);
            }
            prev_blank = false;
            continue;
        }
        if lower.starts_with("id:") || lower.starts_with("id / address:") {
            if let Some((_, r)) = trimmed.split_once(':') {
                let r = r.trim();
                if !r.is_empty() && sheet_code.is_none() {
                    sheet_code = Some(r.to_string());
                }
            }
            prev_blank = false;
            continue;
        }
        if lower.starts_with("date:") {
            if let Some((_, r)) = trimmed.split_once(':') {
                let r = r.trim();
                if !r.is_empty() && date_text.is_none() {
                    date_text = Some(r.to_string());
                }
            }
            prev_blank = false;
            continue;
        }
        let spaces = trimmed_end.bytes().take_while(|b| *b == b' ').count();
        let depth = (spaces / 2).min(6);

        // Indented continuation of the current block (no sigil needed).
        if depth > 0 && current.is_some() {
            if let Some(sig) = parse_sigil_text(trimmed) {
                let (kind, step, content) = sig;
                let (parent_depth, _) = current.as_ref().map(|b| (b.depth, b.kind)).unwrap_or((0, BlockKind::Plain));
                let eff_depth = if matches!(kind, BlockKind::Branch | BlockKind::BranchSpan) {
                    if depth > 0 { depth } else { parent_depth + 1 }
                } else {
                    depth
                };
                flush(&mut current, &mut blocks);
                current = Some(SheetBlock {
                    kind,
                    step,
                    depth: eff_depth.min(6),
                    text: content.clone(),
                    sigil: Some(trimmed.split_whitespace().next().unwrap_or("").to_string()),
                    confidence: 100.0,
                    low_confidence: false,
                    facsimile: false,
                    line_start: idx,
                    line_end: idx,
                });
                lines.push(SheetLine {
                    text: content.clone(),
                    y: idx as f32,
                    x: (spaces as f32) * 8.0,
                    width: 0.0,
                    confidence: 100.0,
                    sigil: current.as_ref().and_then(|b| b.sigil.clone()),
                    depth: eff_depth.min(6),
                });
                prev_blank = false;
                prev_ended = content.trim_end().chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | ':' | ';'));
                continue;
            }
            if let Some(cur) = current.as_mut() {
                cur.text.push(' ');
                cur.text.push_str(trimmed);
                cur.line_end = idx;
            }
            prev_blank = false;
            prev_ended = trimmed.chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | ':' | ';'));
            continue;
        }

        if let Some((kind, step, content)) = parse_sigil_text(trimmed) {
            flush(&mut current, &mut blocks);
            let prev_depth = blocks.last().map(|b| b.depth).unwrap_or(0);
            let eff_depth = if matches!(kind, BlockKind::Branch | BlockKind::BranchSpan) {
                if depth > 0 { depth } else { (prev_depth + 1).min(6) }
            } else {
                depth
            };
            current = Some(SheetBlock {
                kind,
                step,
                depth: eff_depth.min(6),
                text: content.clone(),
                sigil: Some(trimmed.split_whitespace().next().unwrap_or("").to_string()),
                confidence: 100.0,
                low_confidence: false,
                facsimile: false,
                line_start: idx,
                line_end: idx,
            });
            lines.push(SheetLine {
                text: content.clone(),
                y: idx as f32,
                x: (spaces as f32) * 8.0,
                width: 0.0,
                confidence: 100.0,
                sigil: current.as_ref().and_then(|b| b.sigil.clone()),
                depth: eff_depth.min(6),
            });
            prev_blank = false;
            prev_ended = content.trim_end().chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | ':' | ';'));
            continue;
        }

        // Plain line: continuation only if the previous line was mid-sentence
        // and there was no blank line; otherwise a new plain block.
        let starts_new = current.is_none() || prev_blank || prev_ended;
        if starts_new {
            flush(&mut current, &mut blocks);
            current = Some(SheetBlock {
                kind: BlockKind::Plain,
                step: None,
                depth: 0,
                text: trimmed.to_string(),
                sigil: None,
                confidence: 100.0,
                low_confidence: false,
                facsimile: false,
                line_start: idx,
                line_end: idx,
            });
        } else if let Some(cur) = current.as_mut() {
            cur.text.push(' ');
            cur.text.push_str(trimmed);
            cur.line_end = idx;
        }
        lines.push(SheetLine {
            text: trimmed.to_string(),
            y: idx as f32,
            x: (spaces as f32) * 8.0,
            width: 0.0,
            confidence: 100.0,
            sigil: None,
            depth,
        });
        prev_blank = false;
        prev_ended = trimmed.chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | ':' | ';'));
    }
    flush(&mut current, &mut blocks);

    let mut warnings = Vec::new();
    if blocks.is_empty() {
        warnings.push("No blocks were recognised in the text.".to_string());
    }
    let confidence = if blocks.is_empty() { 0.0 } else { 100.0 };
    ParsedSheet {
        blocks,
        lines,
        raw_text: raw,
        source_ref,
        sheet_code,
        date_text,
        confidence,
        low_confidence_blocks: 0,
        warnings,
    }
}

/// Convert parsed sheet blocks into thought-stream outline blocks, resolving
/// implied branches (`>` at depth 0 branches off the previous block).
pub fn blocks_to_outline(blocks: &[SheetBlock]) -> Vec<OutlineBlock> {
    let mut out: Vec<OutlineBlock> = Vec::with_capacity(blocks.len());
    let mut prev_depth = 0usize;
    for b in blocks {
        let mut depth = b.depth;
        if matches!(b.kind, BlockKind::Branch | BlockKind::BranchSpan) && depth == 0 {
            depth = (prev_depth + 1).min(6);
        }
        if matches!(b.kind, BlockKind::Branch | BlockKind::BranchSpan) && depth == 0 {
            depth = 1;
        }
        let text = b.text.split_whitespace().collect::<Vec<_>>().join(" ");
        out.push(OutlineBlock {
            text,
            depth,
            kind: b.kind,
            step: b.step,
            branch_marker: if matches!(b.kind, BlockKind::Branch | BlockKind::BranchSpan) {
                Some(b.kind)
            } else {
                None
            },
        });
        prev_depth = depth;
    }
    out
}

/// Render parsed sheet blocks as thought-stream Markdown (used by the
/// preview and by the Think target).
pub fn render_sheet_outline(blocks: &[SheetBlock]) -> String {
    render_outline_blocks(&blocks_to_outline(blocks))
}

// ----- capture store -------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureSheet {
    pub id: String,
    #[serde(default)]
    pub image_path: Option<String>,
    #[serde(default)]
    pub ocr_json: Option<String>,
    pub confidence: f32,
    /// `preview` | `committed` | `discarded`
    pub status: String,
    #[serde(default)]
    pub target_kind: Option<String>,
    #[serde(default)]
    pub target_note_id: Option<String>,
    #[serde(default)]
    pub target_thought_id: Option<String>,
    #[serde(default)]
    pub source_ref: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub committed_at: Option<i64>,
    #[serde(default)]
    pub blocks_added: usize,
    #[serde(default)]
    pub facsimile: bool,
    #[serde(default)]
    pub parsed: Option<ParsedSheet>,
}

pub fn captures_path(root: &Path) -> PathBuf {
    meta_dir(root).join("captures.json")
}

pub fn attachments_dir(root: &Path) -> PathBuf {
    meta_dir(root).join("attachments")
}

fn load_captures(root: &Path) -> Vec<CaptureSheet> {
    let Ok(raw) = std::fs::read_to_string(captures_path(root)) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_captures(root: &Path, captures: &[CaptureSheet]) -> Result<()> {
    let path = captures_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(captures)?;
    write_atomic(&path, json.as_bytes())?;
    Ok(())
}

impl Vault {
    pub fn captures(&self) -> Vec<CaptureSheet> {
        let mut list = load_captures(self.root());
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        list
    }

    pub fn capture_get(&self, id: &str) -> Option<CaptureSheet> {
        load_captures(self.root()).into_iter().find(|c| c.id == id)
    }

    pub fn capture_create(
        &mut self,
        parsed: ParsedSheet,
        raw_ocr: Option<String>,
        image_ext: Option<&str>,
        image_bytes: Option<&[u8]>,
    ) -> Result<CaptureSheet> {
        let now = now_ms();
        let id = new_prefixed("cap_");
        let image_path = if let (Some(ext), Some(bytes)) = (image_ext, image_bytes) {
            let ext = ext.trim_start_matches('.').to_lowercase();
            let ext = if ext.is_empty() || ext.len() > 6 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                "png".to_string()
            } else {
                ext
            };
            let dir = attachments_dir(self.root());
            std::fs::create_dir_all(&dir)?;
            let rel = format!(".aswattha/attachments/{id}.{ext}");
            let path = self.root().join(&rel);
            write_atomic(&path, bytes)?;
            Some(rel)
        } else {
            None
        };
        let facsimile = parsed.low_confidence_blocks > 0;
        let sheet = CaptureSheet {
            id,
            image_path,
            ocr_json: raw_ocr,
            confidence: parsed.confidence,
            status: "preview".to_string(),
            target_kind: None,
            target_note_id: None,
            target_thought_id: None,
            source_ref: parsed.source_ref.clone(),
            created_at: now,
            committed_at: None,
            blocks_added: 0,
            facsimile,
            parsed: Some(parsed),
        };
        let mut list = load_captures(self.root());
        list.push(sheet.clone());
        save_captures(self.root(), &list)?;
        Ok(sheet)
    }

    pub fn capture_update_blocks(&mut self, id: &str, blocks: Vec<SheetBlock>) -> Result<CaptureSheet> {
        let mut list = load_captures(self.root());
        let Some(sheet) = list.iter_mut().find(|c| c.id == id) else {
            return Err(AswatthaError::InvalidArgument(format!("capture not found: {id}")));
        };
        if let Some(parsed) = sheet.parsed.as_mut() {
            parsed.blocks = blocks;
            let total: f32 = parsed.blocks.iter().map(|b| b.text.chars().count().max(1) as f32).sum();
            parsed.confidence = if total > 0.0 {
                parsed
                    .blocks
                    .iter()
                    .map(|b| b.confidence * b.text.chars().count().max(1) as f32)
                    .sum::<f32>()
                    / total
            } else {
                0.0
            };
            parsed.low_confidence_blocks = parsed.blocks.iter().filter(|b| b.low_confidence).count();
            sheet.confidence = parsed.confidence;
            sheet.facsimile = parsed.low_confidence_blocks > 0;
        }
        let out = sheet.clone();
        save_captures(self.root(), &list)?;
        Ok(out)
    }

    pub fn capture_discard(&mut self, id: &str) -> Result<bool> {
        let mut list = load_captures(self.root());
        let Some(sheet) = list.iter_mut().find(|c| c.id == id) else {
            return Ok(false);
        };
        if sheet.status == "committed" {
            return Err(AswatthaError::InvalidArgument("capture is already committed".into()));
        }
        sheet.status = "discarded".to_string();
        save_captures(self.root(), &list)?;
        Ok(true)
    }

    pub fn capture_mark_committed(
        &mut self,
        id: &str,
        target_kind: &str,
        target_id: Option<&str>,
        blocks_added: usize,
    ) -> Result<CaptureSheet> {
        let mut list = load_captures(self.root());
        let Some(sheet) = list.iter_mut().find(|c| c.id == id) else {
            return Err(AswatthaError::InvalidArgument(format!("capture not found: {id}")));
        };
        sheet.status = "committed".to_string();
        sheet.target_kind = Some(target_kind.to_string());
        sheet.committed_at = Some(now_ms());
        sheet.blocks_added = blocks_added;
        match target_kind {
            "think" => sheet.target_thought_id = target_id.map(str::to_string),
            _ => sheet.target_note_id = target_id.map(str::to_string),
        }
        let out = sheet.clone();
        save_captures(self.root(), &list)?;
        Ok(out)
    }

    /// Append outline blocks to the end of an existing note, preserving block
    /// identity for the existing content (alignment by text).
    pub fn append_outline_blocks(
        &mut self,
        note_query: &str,
        new_blocks: &[OutlineBlock],
    ) -> Result<NoteSummary> {
        if new_blocks.is_empty() {
            return Err(AswatthaError::InvalidArgument("no blocks to append".into()));
        }
        let id = self.resolve_note_id(note_query)?;
        let view = self.read_note(&id)?;
        let mut outline: Vec<OutlineBlock> = view
            .blocks
            .iter()
            .map(|b| OutlineBlock {
                text: b.text.clone(),
                depth: b.depth,
                kind: b.kind,
                step: b.step,
                branch_marker: None,
            })
            .collect();
        outline.extend(new_blocks.iter().cloned());
        let body = render_outline_blocks(&outline);
        self.set_body(&id, &body)?;
        let summary = self.resolve_note(&id)?;
        Ok(summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_svg_has_the_field_sheet_regions() {
        let svg = render_template_svg(SheetPaper::A5);
        assert!(svg.contains("width=\"148mm\""));
        assert!(svg.contains("height=\"210mm\""));
        assert!(svg.contains("ID / ADDRESS"));
        assert!(svg.contains("DATE"));
        assert!(svg.contains("SOURCE"));
        assert!(svg.contains("THREAD"));
        assert!(svg.contains("ASWATTHA · FIELD SHEET"));
        assert!(svg.contains("branch"));
    }

    #[test]
    fn parses_sheet_text_into_kinded_blocks() {
        let text = "ID: FS-014\nDate: 2026-12-30\n? abstraction is the way of removing the unnecessary details\n\n> this is something that i am thinking\n\n    ~ oh this is better\n\n! another root\n\n1. first step\n2. second step\n\nSource: Godel, Escher, Bach p. 42";
        let parsed = parse_sheet_text(text);
        assert_eq!(parsed.sheet_code.as_deref(), Some("FS-014"));
        assert_eq!(parsed.date_text.as_deref(), Some("2026-12-30"));
        assert_eq!(parsed.source_ref.as_deref(), Some("Godel, Escher, Bach p. 42"));
        let kinds: Vec<BlockKind> = parsed.blocks.iter().map(|b| b.kind).collect();
        assert_eq!(
            kinds,
            vec![
                BlockKind::Question,
                BlockKind::Branch,
                BlockKind::Fleeting,
                BlockKind::Claim,
                BlockKind::Step,
                BlockKind::Step
            ]
        );
        assert_eq!(parsed.blocks[0].depth, 0);
        assert_eq!(parsed.blocks[1].depth, 1);
        assert_eq!(parsed.blocks[2].depth, 2);
        assert_eq!(parsed.blocks[4].step, Some(1));
        assert_eq!(parsed.blocks[5].step, Some(2));
        let outline = blocks_to_outline(&parsed.blocks);
        let md = render_outline_blocks(&outline);
        assert!(md.contains("? abstraction"));
        assert!(md.contains("  > this is something"));
        assert!(md.contains("    ~ oh this is better"));
        assert!(md.contains("1. first step"));
    }

    #[test]
    fn parses_tesseract_tsv_with_gutter_sigils_and_confidence() {
        // 1000x1400 synthetic page: gutter at x<170, main at x=240, indent step 35.
        let header = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
        let mut rows = vec![header.to_string()];
        let mut add = |block: i32, line: i32, word: i32, left: f32, top: f32, conf: f32, text: &str| {
            rows.push(format!(
                "5\t1\t{block}\t1\t{line}\t{word}\t{left}\t{top}\t80\t30\t{conf}\t{text}"
            ));
        };
        // header
        add(1, 1, 1, 80.0, 60.0, 92.0, "ID:");
        add(1, 1, 2, 140.0, 60.0, 92.0, "FS-14");
        // block 1: question
        add(2, 1, 1, 95.0, 260.0, 90.0, "?");
        add(2, 1, 2, 240.0, 260.0, 88.0, "abstraction");
        add(2, 1, 3, 360.0, 260.0, 86.0, "removes");
        add(2, 1, 4, 480.0, 260.0, 84.0, "detail");
        // continuation line
        add(2, 2, 1, 240.0, 320.0, 85.0, "and");
        add(2, 2, 2, 300.0, 320.0, 85.0, "noise");
        // block 2: branch (indented at 310)
        add(3, 1, 1, 95.0, 420.0, 70.0, ">");
        add(3, 1, 2, 310.0, 420.0, 30.0, "low");
        add(3, 1, 3, 380.0, 420.0, 28.0, "confidence");
        // block 3: claim
        add(4, 1, 1, 95.0, 560.0, 91.0, "!");
        add(4, 1, 2, 240.0, 560.0, 90.0, "a");
        add(4, 1, 3, 280.0, 560.0, 90.0, "claim");
        // footer
        add(5, 1, 1, 80.0, 1230.0, 88.0, "Source:");
        add(5, 1, 2, 190.0, 1230.0, 88.0, "GEB");
        add(5, 1, 3, 280.0, 1230.0, 88.0, "p.42");
        let tsv = rows.join("\n");
        let parsed = parse_ocr_tsv(&tsv, 1000.0, 1400.0);
        assert_eq!(parsed.blocks.len(), 3, "blocks: {:?}", parsed.blocks);
        assert_eq!(parsed.blocks[0].kind, BlockKind::Question);
        assert_eq!(parsed.blocks[0].depth, 0);
        assert!(parsed.blocks[0].text.starts_with("abstraction removes detail"));
        assert_eq!(parsed.blocks[1].kind, BlockKind::Branch);
        assert_eq!(parsed.blocks[1].depth, 2);
        assert!(parsed.blocks[1].low_confidence);
        assert!(parsed.blocks[1].facsimile);
        assert_eq!(parsed.blocks[2].kind, BlockKind::Claim);
        assert!(!parsed.blocks[2].low_confidence);
        assert_eq!(parsed.source_ref.as_deref(), Some("GEB p.42"));
        assert!(parsed.confidence > 0.0);
    }
}
