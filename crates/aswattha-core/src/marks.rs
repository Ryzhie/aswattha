//! Inline marks: bold, italic, code, links, wiki-links/embeds, Notion-style
//! text colour and highlight.
//!
//! The block's Markdown text is canonical: marks are stored in the text as
//! inline syntax and parsed into byte-offset spans (`MarkSpan`) on write.
//!
//! * `**bold**`, `*italic*`, `***bold italic***`
//! * `~~strikethrough~~`
//! * `<u>underline</u>`
//! * `` `code` ``
//! * `[label](url)`
//! * `[[target]]`, `[[target|label]]`, `![[target]]`
//! * `==highlight==` or `==amber:highlight==` (named palette colour)
//! * `{red:coloured text}` (named palette colour)
//!
//! A backslash escapes the next character. Unknown colour names are left as
//! literal text so prose braces are never swallowed.

use crate::error::{AswatthaError, Result};

pub const PALETTE: &[&str] = &[
    "gray", "brown", "orange", "amber", "yellow", "green", "teal", "sky", "blue", "indigo",
    "violet", "purple", "pink", "red", "rose",
];

pub fn is_palette_color(name: &str) -> bool {
    PALETTE.contains(&name.trim().to_lowercase().as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkKind {
    Bold,
    Italic,
    Strikethrough,
    Underline,
    Code,
    Link,
    Wikilink,
    Embed,
    Highlight,
    Color,
}

impl MarkKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            MarkKind::Bold => "bold",
            MarkKind::Italic => "italic",
            MarkKind::Strikethrough => "strikethrough",
            MarkKind::Underline => "underline",
            MarkKind::Code => "code",
            MarkKind::Link => "link",
            MarkKind::Wikilink => "wikilink",
            MarkKind::Embed => "embed",
            MarkKind::Highlight => "highlight",
            MarkKind::Color => "color",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "bold" | "strong" => Some(MarkKind::Bold),
            "italic" | "italics" | "em" => Some(MarkKind::Italic),
            "strikethrough" | "strike" | "strike_through" | "strikeout" | "del" => {
                Some(MarkKind::Strikethrough)
            }
            "underline" | "under" | "u" => Some(MarkKind::Underline),
            "code" => Some(MarkKind::Code),
            "link" => Some(MarkKind::Link),
            "wikilink" | "wiki" => Some(MarkKind::Wikilink),
            "embed" | "transclude" => Some(MarkKind::Embed),
            "highlight" | "hl" => Some(MarkKind::Highlight),
            "color" | "colour" => Some(MarkKind::Color),
            _ => None,
        }
    }
}

/// One inline mark over a span of a block's text. `start..end` are byte
/// offsets of the mark's content (including nested mark syntax); `raw_start..
/// raw_end` cover the full syntax including delimiters. `text` is the plain
/// (mark-stripped) content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarkSpan {
    pub kind: MarkKind,
    pub start: usize,
    pub end: usize,
    pub raw_start: usize,
    pub raw_end: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default)]
    pub text: String,
}

use serde::{Deserialize, Serialize};

struct Scanner {
    chars: Vec<char>,
    offsets: Vec<usize>,
    len: usize,
}

impl Scanner {
    fn new(text: &str) -> Self {
        let mut chars = Vec::new();
        let mut offsets = Vec::new();
        for (i, c) in text.char_indices() {
            chars.push(c);
            offsets.push(i);
        }
        offsets.push(text.len());
        Scanner {
            chars,
            offsets,
            len: text.len(),
        }
    }

    fn bo(&self, char_idx: usize) -> usize {
        self.offsets
            .get(char_idx)
            .copied()
            .unwrap_or(self.len)
    }

    fn slice(&self, from: usize, to: usize) -> String {
        if from >= to || from >= self.chars.len() {
            return String::new();
        }
        let to = to.min(self.chars.len());
        self.chars[from..to].iter().collect()
    }
}

/// Parse all inline marks in `text`, including nested marks (parents before
/// their children).
pub fn parse_marks(text: &str) -> Vec<MarkSpan> {
    let sc = Scanner::new(text);
    let mut out = Vec::new();
    let _ = parse_segment(&sc, 0, sc.chars.len(), &mut out);
    out
}

/// Return the plain text of `text` with all mark syntax removed.
pub fn strip_marks(text: &str) -> String {
    let sc = Scanner::new(text);
    let mut out = Vec::new();
    parse_segment(&sc, 0, sc.chars.len(), &mut out)
}

fn parse_segment(sc: &Scanner, from: usize, to: usize, out: &mut Vec<MarkSpan>) -> String {
    let mut plain = String::new();
    let to = to.min(sc.chars.len());
    let mut i = from;
    while i < to {
        let c = sc.chars[i];
        // Escaped character.
        if c == '\\' && i + 1 < to {
            plain.push(sc.chars[i + 1]);
            i += 2;
            continue;
        }
        // Code span.
        if c == '`' {
            let n = run_len(sc, i, to, '`');
            if let Some(close) = find_code_close(sc, i + n, to, n) {
                let content = sc.slice(i + n, close);
                out.push(MarkSpan {
                    kind: MarkKind::Code,
                    start: sc.bo(i + n),
                    end: sc.bo(close),
                    raw_start: sc.bo(i),
                    raw_end: sc.bo(close + n),
                    color: None,
                    target: None,
                    text: content.clone(),
                });
                plain.push_str(&content);
                i = close + n;
                continue;
            }
            plain.push_str(&sc.slice(i, i + n));
            i += n;
            continue;
        }
        // Embeds and wiki-links.
        if c == '!' && i + 2 < to && sc.chars[i + 1] == '[' && sc.chars[i + 2] == '[' {
            if let Some(close) = find_double_close(sc, i + 3, to) {
                let inner = sc.slice(i + 3, close);
                let (target, label) = split_wikilink(&inner);
                out.push(MarkSpan {
                    kind: MarkKind::Embed,
                    start: sc.bo(i + 3),
                    end: sc.bo(close),
                    raw_start: sc.bo(i),
                    raw_end: sc.bo(close + 2),
                    color: None,
                    target: Some(target),
                    text: label.clone(),
                });
                plain.push_str(&label);
                i = close + 2;
                continue;
            }
        }
        if c == '[' && i + 1 < to && sc.chars[i + 1] == '[' {
            if let Some(close) = find_double_close(sc, i + 2, to) {
                let inner = sc.slice(i + 2, close);
                let (target, label) = split_wikilink(&inner);
                out.push(MarkSpan {
                    kind: MarkKind::Wikilink,
                    start: sc.bo(i + 2),
                    end: sc.bo(close),
                    raw_start: sc.bo(i),
                    raw_end: sc.bo(close + 2),
                    color: None,
                    target: Some(target),
                    text: label.clone(),
                });
                plain.push_str(&label);
                i = close + 2;
                continue;
            }
        }
        // Markdown link.
        if c == '[' {
            if let Some((label_close, paren_close, url)) = scan_link(sc, i, to) {
                let mut nested = Vec::new();
                let label_plain = parse_segment(sc, i + 1, label_close, &mut nested);
                out.push(MarkSpan {
                    kind: MarkKind::Link,
                    start: sc.bo(i + 1),
                    end: sc.bo(label_close),
                    raw_start: sc.bo(i),
                    raw_end: sc.bo(paren_close + 1),
                    color: None,
                    target: Some(url),
                    text: label_plain.clone(),
                });
                out.extend(nested);
                plain.push_str(&label_plain);
                i = paren_close + 1;
                continue;
            }
        }
        // Bold italic.
        if c == '*' && i + 2 < to && sc.chars[i + 1] == '*' && sc.chars[i + 2] == '*' {
            if let Some(close) = find_sequence(sc, i + 3, to, "***") {
                if close > i + 3 {
                    let mut nested = Vec::new();
                    let inner_plain = parse_segment(sc, i + 3, close, &mut nested);
                    out.push(MarkSpan {
                        kind: MarkKind::Bold,
                        start: sc.bo(i + 3),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 3),
                        color: None,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.push(MarkSpan {
                        kind: MarkKind::Italic,
                        start: sc.bo(i + 3),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 3),
                        color: None,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.extend(nested);
                    plain.push_str(&inner_plain);
                    i = close + 3;
                    continue;
                }
            }
        }
        // Bold.
        if c == '*' && i + 1 < to && sc.chars[i + 1] == '*' {
            if let Some(close) = find_sequence(sc, i + 2, to, "**") {
                if close > i + 2 {
                    let mut nested = Vec::new();
                    let inner_plain = parse_segment(sc, i + 2, close, &mut nested);
                    out.push(MarkSpan {
                        kind: MarkKind::Bold,
                        start: sc.bo(i + 2),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 2),
                        color: None,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.extend(nested);
                    plain.push_str(&inner_plain);
                    i = close + 2;
                    continue;
                }
            }
            // Not a valid bold span: fall through and treat the first `*` as
            // literal text.
            plain.push('*');
            i += 1;
            continue;
        }
        // Italic.
        if c == '*' {
            if let Some(close) = find_italic_close(sc, i + 1, to) {
                if close > i + 1 {
                    let mut nested = Vec::new();
                    let inner_plain = parse_segment(sc, i + 1, close, &mut nested);
                    out.push(MarkSpan {
                        kind: MarkKind::Italic,
                        start: sc.bo(i + 1),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 1),
                        color: None,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.extend(nested);
                    plain.push_str(&inner_plain);
                    i = close + 1;
                    continue;
                }
            }
            plain.push('*');
            i += 1;
            continue;
        }
        // Strikethrough ~~...~~ (exactly two tildes; `~~~` stays literal).
        if c == '~' {
            let run = run_len(sc, i, to, '~');
            if run == 2 {
                if let Some(close) = find_double_tilde_close(sc, i + 2, to) {
                    if close > i + 2 {
                        let mut nested = Vec::new();
                        let inner_plain = parse_segment(sc, i + 2, close, &mut nested);
                        out.push(MarkSpan {
                            kind: MarkKind::Strikethrough,
                            start: sc.bo(i + 2),
                            end: sc.bo(close),
                            raw_start: sc.bo(i),
                            raw_end: sc.bo(close + 2),
                            color: None,
                            target: None,
                            text: inner_plain.clone(),
                        });
                        out.extend(nested);
                        plain.push_str(&inner_plain);
                        i = close + 2;
                        continue;
                    }
                }
            }
            for _ in 0..run {
                plain.push('~');
            }
            i += run;
            continue;
        }
        // Underline <u>...</u>.
        if c == '<' && i + 2 < to && sc.chars[i + 1] == 'u' && sc.chars[i + 2] == '>' {
            if let Some(close) = find_sequence(sc, i + 3, to, "</u>") {
                if close > i + 3 {
                    let mut nested = Vec::new();
                    let inner_plain = parse_segment(sc, i + 3, close, &mut nested);
                    out.push(MarkSpan {
                        kind: MarkKind::Underline,
                        start: sc.bo(i + 3),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 4),
                        color: None,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.extend(nested);
                    plain.push_str(&inner_plain);
                    i = close + 4;
                    continue;
                }
            }
        }
        // Highlight ==...==
        if c == '=' && i + 1 < to && sc.chars[i + 1] == '=' {
            if let Some(close) = find_sequence(sc, i + 2, to, "==") {
                if close > i + 2 {
                    let inner = sc.slice(i + 2, close);
                    let (color, content_offset) = split_color_prefix(&inner);
                    let content_start = i + 2 + content_offset;
                    let mut nested = Vec::new();
                    let inner_plain = parse_segment(sc, content_start, close, &mut nested);
                    out.push(MarkSpan {
                        kind: MarkKind::Highlight,
                        start: sc.bo(content_start),
                        end: sc.bo(close),
                        raw_start: sc.bo(i),
                        raw_end: sc.bo(close + 2),
                        color,
                        target: None,
                        text: inner_plain.clone(),
                    });
                    out.extend(nested);
                    plain.push_str(&inner_plain);
                    i = close + 2;
                    continue;
                }
            }
            plain.push('=');
            i += 1;
            continue;
        }
        // Colour {name:text}
        if c == '{' {
            if let Some((color, content_start, close)) = scan_color(sc, i, to) {
                let mut nested = Vec::new();
                let inner_plain = parse_segment(sc, content_start, close, &mut nested);
                out.push(MarkSpan {
                    kind: MarkKind::Color,
                    start: sc.bo(content_start),
                    end: sc.bo(close),
                    raw_start: sc.bo(i),
                    raw_end: sc.bo(close + 1),
                    color: Some(color),
                    target: None,
                    text: inner_plain.clone(),
                });
                out.extend(nested);
                plain.push_str(&inner_plain);
                i = close + 1;
                continue;
            }
        }
        plain.push(c);
        i += 1;
    }
    plain
}

fn run_len(sc: &Scanner, i: usize, to: usize, ch: char) -> usize {
    let mut n = 0;
    while i + n < to && sc.chars[i + n] == ch {
        n += 1;
    }
    n
}

fn find_code_close(sc: &Scanner, from: usize, to: usize, n: usize) -> Option<usize> {
    let mut j = from;
    while j < to {
        if sc.chars[j] == '`' {
            let m = run_len(sc, j, to, '`');
            if m == n {
                return Some(j);
            }
            j += m;
        } else {
            j += 1;
        }
    }
    None
}

fn find_double_close(sc: &Scanner, from: usize, to: usize) -> Option<usize> {
    let mut j = from;
    while j + 1 < to {
        if sc.chars[j] == '\n' {
            return None;
        }
        if sc.chars[j] == ']' && sc.chars[j + 1] == ']' {
            return Some(j);
        }
        j += 1;
    }
    None
}

fn split_wikilink(inner: &str) -> (String, String) {
    let (target, label) = match inner.split_once('|') {
        Some((t, l)) => (t.trim().to_string(), l.trim().to_string()),
        None => (inner.trim().to_string(), inner.trim().to_string()),
    };
    let label = if label.is_empty() { target.clone() } else { label };
    (target, label)
}

/// Find a literal delimiter sequence starting at `from`, skipping escapes.
fn find_sequence(sc: &Scanner, from: usize, to: usize, pat: &str) -> Option<usize> {
    let p: Vec<char> = pat.chars().collect();
    let mut j = from;
    while j + p.len() <= to {
        if sc.chars[j] == '\\' {
            j += 2;
            continue;
        }
        if sc.chars[j..j + p.len()] == p[..] {
            return Some(j);
        }
        j += 1;
    }
    None
}

fn find_italic_close(sc: &Scanner, from: usize, to: usize) -> Option<usize> {
    let mut j = from;
    while j < to {
        let c = sc.chars[j];
        if c == '\\' {
            j += 2;
            continue;
        }
        if c == '`' {
            let n = run_len(sc, j, to, '`');
            if let Some(close) = find_code_close(sc, j + n, to, n) {
                j = close + n;
                continue;
            }
            j += n;
            continue;
        }
        if c == '*' {
            if j + 1 < to && sc.chars[j + 1] == '*' {
                j += 2;
                continue;
            }
            return Some(j);
        }
        j += 1;
    }
    None
}

fn find_double_tilde_close(sc: &Scanner, from: usize, to: usize) -> Option<usize> {
    let mut j = from;
    while j < to {
        let c = sc.chars[j];
        if c == '\\' {
            j += 2;
            continue;
        }
        if c == '`' {
            let n = run_len(sc, j, to, '`');
            if let Some(close) = find_code_close(sc, j + n, to, n) {
                j = close + n;
                continue;
            }
            j += n;
            continue;
        }
        if c == '~' {
            let n = run_len(sc, j, to, '~');
            if n == 2 {
                return Some(j);
            }
            j += n;
            continue;
        }
        j += 1;
    }
    None
}

/// Split a `colour:` prefix (palette name only) off the start of `inner`,
/// returning the colour and the byte offset in `inner` where the content
/// starts.
fn split_color_prefix(inner: &str) -> (Option<String>, usize) {
    if let Some((name, rest)) = inner.split_once(':') {
        let n = name.trim().to_lowercase();
        if is_palette_color(&n) {
            let offset = name.len() + 1;
            let _ = rest;
            return (Some(n), offset);
        }
    }
    (None, 0)
}

/// Scan `{colour:content}` at char index `start`. Returns the colour name,
/// the char index where content starts, and the char index of the closing `}`.
fn scan_color(sc: &Scanner, start: usize, to: usize) -> Option<(String, usize, usize)> {
    let mut j = start + 1;
    let mut name = String::new();
    while j < to && sc.chars[j] != ':' && sc.chars[j] != '}' && sc.chars[j] != '\n' && name.len() < 16
    {
        name.push(sc.chars[j]);
        j += 1;
    }
    if j >= to || sc.chars[j] != ':' {
        return None;
    }
    let lower = name.trim().to_lowercase();
    if !is_palette_color(&lower) {
        return None;
    }
    let content_start = j + 1;
    let mut k = content_start;
    while k < to {
        if sc.chars[k] == '\\' {
            k += 2;
            continue;
        }
        if sc.chars[k] == '}' {
            return Some((lower, content_start, k));
        }
        k += 1;
    }
    None
}

/// If `chars[start] == '['` begins `[label](url)` within `to`, return
/// `(label_close_idx, paren_close_idx, url)`.
fn scan_link(sc: &Scanner, start: usize, to: usize) -> Option<(usize, usize, String)> {
    let mut i = start + 1;
    let mut depth = 0usize;
    while i < to {
        match sc.chars[i] {
            '\\' => i += 2,
            '[' => {
                depth += 1;
                i += 1;
            }
            ']' => {
                if depth == 0 {
                    if i + 1 >= to || sc.chars[i + 1] != '(' {
                        return None;
                    }
                    let label_close = i;
                    let mut j = i + 2;
                    let mut parens = 0usize;
                    while j < to {
                        match sc.chars[j] {
                            '\\' => j += 2,
                            '(' => {
                                parens += 1;
                                j += 1;
                            }
                            ')' => {
                                if parens == 0 {
                                    let url = sc.slice(i + 2, j);
                                    return Some((label_close, j, url));
                                }
                                parens -= 1;
                                j += 1;
                            }
                            '\n' => return None,
                            _ => j += 1,
                        }
                    }
                    return None;
                }
                depth -= 1;
                i += 1;
            }
            '\n' => return None,
            _ => i += 1,
        }
    }
    None
}

/// Wrap the byte range `start..end` of `text` in a mark's syntax.
pub fn apply_mark(
    text: &str,
    start: usize,
    end: usize,
    kind: MarkKind,
    color: Option<&str>,
) -> Result<String> {
    validate_range(text, start, end)?;
    let sel = &text[start..end];
    let wrapped = match kind {
        MarkKind::Bold => format!("**{sel}**"),
        MarkKind::Italic => format!("*{sel}*"),
        MarkKind::Strikethrough => format!("~~{sel}~~"),
        MarkKind::Underline => format!("<u>{sel}</u>"),
        MarkKind::Code => {
            let max_run = sel
                .chars()
                .fold((0usize, 0usize), |(best, cur), c| {
                    if c == '`' {
                        (best.max(cur + 1), cur + 1)
                    } else {
                        (best, 0)
                    }
                })
                .0;
            let ticks = "`".repeat(max_run + 1);
            if sel.starts_with('`') || sel.ends_with('`') {
                format!("{ticks} {sel} {ticks}")
            } else {
                format!("{ticks}{sel}{ticks}")
            }
        }
        MarkKind::Highlight => match color {
            Some(c) => {
                let c = normalize_color(c)?;
                format!("=={c}:{sel}==")
            }
            None => format!("=={sel}=="),
        },
        MarkKind::Color => {
            let c = normalize_color(color.ok_or_else(|| {
                AswatthaError::InvalidArgument("color mark requires a palette colour".into())
            })?)?;
            format!("{{{c}:{sel}}}")
        }
        MarkKind::Link => {
            return Err(AswatthaError::InvalidArgument(
                "use link_range for a markdown link".into(),
            ))
        }
        MarkKind::Wikilink | MarkKind::Embed => {
            return Err(AswatthaError::InvalidArgument(
                "use wikilink_range for wiki-links".into(),
            ))
        }
    };
    Ok(format!("{}{}{}", &text[..start], wrapped, &text[end..]))
}

/// Wrap `start..end` in `[label](url)`.
pub fn apply_link(text: &str, start: usize, end: usize, url: &str) -> Result<String> {
    validate_range(text, start, end)?;
    let sel = &text[start..end];
    if url.trim().is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "link target cannot be empty".into(),
        ));
    }
    Ok(format!("{}[{sel}]({}){}", &text[..start], url.trim(), &text[end..]))
}

/// Wrap `start..end` in `[[target]]` or `[[target|label]]`.
pub fn apply_wikilink(text: &str, start: usize, end: usize, target: &str) -> Result<String> {
    validate_range(text, start, end)?;
    let target = target.trim();
    if target.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "wiki-link target cannot be empty".into(),
        ));
    }
    let sel = &text[start..end];
    let wrapped = if sel.trim() == target {
        format!("[[{target}]]")
    } else {
        format!("[[{target}|{sel}]]")
    };
    Ok(format!("{}{}{}", &text[..start], wrapped, &text[end..]))
}

fn validate_range(text: &str, start: usize, end: usize) -> Result<()> {
    if start >= end || end > text.len() {
        return Err(AswatthaError::InvalidArgument(format!(
            "invalid mark range {start}..{end} for text of length {}",
            text.len()
        )));
    }
    if !text.is_char_boundary(start) || !text.is_char_boundary(end) {
        return Err(AswatthaError::InvalidArgument(
            "mark range must lie on character boundaries".into(),
        ));
    }
    Ok(())
}

fn normalize_color(c: &str) -> Result<String> {
    let lower = c.trim().to_lowercase();
    if is_palette_color(&lower) {
        Ok(lower)
    } else {
        Err(AswatthaError::InvalidArgument(format!(
            "unknown colour '{c}' (palette: {})",
            PALETTE.join(", ")
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_mark_kind() {
        let text = "**bold** *ital* ~~gone~~ <u>under</u> `code` [label](https://x.test) [[Alpha#H|al]] ==hl== ==amber:hot== {red:red text} ![[B#^blk_1]]";
        let marks = parse_marks(text);
        let kinds: Vec<(MarkKind, Option<&str>)> = marks
            .iter()
            .map(|m| (m.kind, m.color.as_deref()))
            .collect();
        assert_eq!(
            kinds,
            vec![
                (MarkKind::Bold, None),
                (MarkKind::Italic, None),
                (MarkKind::Strikethrough, None),
                (MarkKind::Underline, None),
                (MarkKind::Code, None),
                (MarkKind::Link, None),
                (MarkKind::Wikilink, None),
                (MarkKind::Highlight, None),
                (MarkKind::Highlight, Some("amber")),
                (MarkKind::Color, Some("red")),
                (MarkKind::Embed, None),
            ]
        );
        let strike = marks.iter().find(|m| m.kind == MarkKind::Strikethrough).unwrap();
        assert_eq!(strike.text, "gone");
        assert_eq!(&text[strike.start..strike.end], "gone");
        assert_eq!(&text[strike.raw_start..strike.raw_end], "~~gone~~");
        let under = marks.iter().find(|m| m.kind == MarkKind::Underline).unwrap();
        assert_eq!(under.text, "under");
        assert_eq!(&text[under.start..under.end], "under");
        assert_eq!(&text[under.raw_start..under.raw_end], "<u>under</u>");
        let bold = &marks[0];
        assert_eq!(bold.text, "bold");
        assert_eq!(&text[bold.start..bold.end], "bold");
        assert_eq!(&text[bold.raw_start..bold.raw_end], "**bold**");
        let link = marks.iter().find(|m| m.kind == MarkKind::Link).unwrap();
        assert_eq!(link.target.as_deref(), Some("https://x.test"));
        assert_eq!(link.text, "label");
        let wiki = marks.iter().find(|m| m.kind == MarkKind::Wikilink).unwrap();
        assert_eq!(wiki.target.as_deref(), Some("Alpha#H"));
        assert_eq!(wiki.text, "al");
        let hl = marks
            .iter()
            .find(|m| m.kind == MarkKind::Highlight && m.color.is_some())
            .unwrap();
        assert_eq!(hl.text, "hot");
        assert_eq!(&text[hl.start..hl.end], "hot");
        let color = marks.iter().find(|m| m.kind == MarkKind::Color).unwrap();
        assert_eq!(color.text, "red text");
        assert_eq!(&text[color.start..color.end], "red text");
        let embed = marks.iter().find(|m| m.kind == MarkKind::Embed).unwrap();
        assert_eq!(embed.target.as_deref(), Some("B#^blk_1"));
    }

    #[test]
    fn strip_marks_returns_plain_text() {
        let text = "A **bold** and *it* with ~~strike~~ <u>under</u> `code` [link](u) [[N|lab]] ==hl== {blue:blue} end.";
        assert_eq!(
            strip_marks(text),
            "A bold and it with strike under code link lab hl blue end."
        );
        assert_eq!(strip_marks("no marks here"), "no marks here");
        assert_eq!(strip_marks("5 * 3 = 15"), "5 * 3 = 15");
    }

    #[test]
    fn nested_marks_and_escapes() {
        let marks = parse_marks("**bold ==and hl==** and \\*literal\\*");
        assert!(marks.iter().any(|m| m.kind == MarkKind::Bold && m.text == "bold and hl"));
        assert!(marks.iter().any(|m| m.kind == MarkKind::Highlight && m.text == "and hl"));
        assert_eq!(strip_marks("**bold ==and hl==** and \\*literal\\*"), "bold and hl and *literal*");
        let bi = parse_marks("***both***");
        assert!(bi.iter().any(|m| m.kind == MarkKind::Bold));
        assert!(bi.iter().any(|m| m.kind == MarkKind::Italic));
    }

    #[test]
    fn unknown_colour_stays_literal() {
        let text = "{chartreuse:not a colour} and ==teal:ok==";
        let marks = parse_marks(text);
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].kind, MarkKind::Highlight);
        assert_eq!(marks[0].color.as_deref(), Some("teal"));
        assert_eq!(strip_marks(text), "{chartreuse:not a colour} and ok");
    }

    #[test]
    fn apply_mark_wraps_and_reparses() {
        let text = "make this bright";
        let out = apply_mark(text, 5, 9, MarkKind::Highlight, Some("amber")).unwrap();
        assert_eq!(out, "make ==amber:this== bright");
        let marks = parse_marks(&out);
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].kind, MarkKind::Highlight);
        assert_eq!(marks[0].color.as_deref(), Some("amber"));
        assert_eq!(marks[0].text, "this");

        let out = apply_mark(text, 0, 4, MarkKind::Color, Some("red")).unwrap();
        assert_eq!(out, "{red:make} this bright");
        assert_eq!(strip_marks(&out), text);

        let out = apply_link("click here", 6, 10, "https://x.test").unwrap();
        assert_eq!(out, "click [here](https://x.test)");
        let marks = parse_marks(&out);
        assert_eq!(marks[0].kind, MarkKind::Link);
        assert_eq!(marks[0].text, "here");

        assert!(apply_mark(text, 5, 9, MarkKind::Color, None).is_err());
        assert!(apply_mark(text, 5, 9, MarkKind::Highlight, Some("nope")).is_err());
        assert!(apply_mark(text, 9, 5, MarkKind::Bold, None).is_err());
        assert!(apply_mark("éx", 1, 2, MarkKind::Bold, None).is_err());
    }

    #[test]
    fn strike_and_underline_round_trip() {
        let text = "make this quiet";
        let struck = apply_mark(text, 5, 9, MarkKind::Strikethrough, None).unwrap();
        assert_eq!(struck, "make ~~this~~ quiet");
        let marks = parse_marks(&struck);
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].kind, MarkKind::Strikethrough);
        assert_eq!(marks[0].text, "this");
        assert_eq!(strip_marks(&struck), text);

        let underlined = apply_mark(text, 5, 9, MarkKind::Underline, None).unwrap();
        assert_eq!(underlined, "make <u>this</u> quiet");
        let marks = parse_marks(&underlined);
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].kind, MarkKind::Underline);
        assert_eq!(marks[0].text, "this");
        assert_eq!(strip_marks(&underlined), text);

        let both = apply_mark(&struck, 5, 13, MarkKind::Underline, None).unwrap();
        assert_eq!(both, "make <u>~~this~~</u> quiet");
        let kinds: Vec<MarkKind> = parse_marks(&both).iter().map(|m| m.kind).collect();
        assert_eq!(kinds, vec![MarkKind::Underline, MarkKind::Strikethrough]);
        assert_eq!(strip_marks(&both), text);
    }

    #[test]
    fn mark_kind_aliases_and_literal_tildes() {
        assert_eq!(MarkKind::parse("strike"), Some(MarkKind::Strikethrough));
        assert_eq!(MarkKind::parse("strike-through"), Some(MarkKind::Strikethrough));
        assert_eq!(MarkKind::parse("strikethrough"), Some(MarkKind::Strikethrough));
        assert_eq!(MarkKind::parse("u"), Some(MarkKind::Underline));
        assert_eq!(MarkKind::parse("underline"), Some(MarkKind::Underline));
        assert_eq!(MarkKind::Strikethrough.as_str(), "strikethrough");
        assert_eq!(MarkKind::Underline.as_str(), "underline");
        // Fences and unclosed tags stay literal.
        assert!(parse_marks("~~~\ncode\n~~~").is_empty());
        assert!(parse_marks("a ~~b").is_empty());
        assert!(parse_marks("a <u>b").is_empty());
        assert_eq!(strip_marks("~~~\ncode\n~~~"), "~~~\ncode\n~~~");
        assert_eq!(strip_marks("a ~single~ tilde"), "a ~single~ tilde");
    }
}
