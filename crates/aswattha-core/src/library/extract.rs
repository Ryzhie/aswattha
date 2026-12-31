//! Metadata, cover and fingerprint extraction for book files.
//!
//! Mirrors the import side of the Calibre / BookOrbit model: EPUB metadata is
//! read from the package OPF inside the container, PDF metadata from the Info
//! dictionary (or XMP as a fallback), covers from the embedded image (EPUB) or
//! the first page (PDF, when poppler's `pdftoppm` is available), and the file
//! fingerprint is KOReader's partial MD5 (the same hash BookOrbit stores).

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::Command;

use flate2::read::DeflateDecoder;

use crate::error::{AswatthaError, Result};

pub const CONTENT_FORMATS: &[&str] = &[
    "epub", "pdf", "mobi", "azw3", "azw", "fb2", "cbz", "cbr", "cb7",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoverImage {
    pub bytes: Vec<u8>,
    pub mime: String,
    pub ext: String,
}

#[derive(Debug, Clone, Default)]
pub struct ExtractedMeta {
    pub title: Option<String>,
    pub sort_title: Option<String>,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub author_sorts: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub tags: Vec<String>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub published_year: Option<i64>,
    pub description: Option<String>,
    pub page_count: Option<i64>,
    pub isbn10: Option<String>,
    pub isbn13: Option<String>,
    pub identifiers: Vec<(String, String)>,
    pub cover: Option<CoverImage>,
    pub source: String,
    pub warnings: Vec<String>,
}

pub fn extension_of(filename: &str) -> String {
    filename
        .rsplit('/')
        .next()
        .unwrap_or(filename)
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default()
}

pub fn is_content_format(ext: &str) -> bool {
    CONTENT_FORMATS.contains(&ext.to_lowercase().as_str())
}

/// KOReader's partial MD5, as used by BookOrbit: 1 KiB blocks read at byte
/// offsets 0, 1 KiB, 4 KiB, 16 KiB, … (1024 << 2n) up to 1 GiB.
pub fn partial_md5(bytes: &[u8]) -> String {
    let size = bytes.len() as u64;
    let mut ctx = md5::Context::new();
    for i in -1i32..=10 {
        let pos: u64 = if i < 0 { 0 } else { 1024u64 << (2 * i as u32) };
        if pos >= size {
            break;
        }
        let start = pos as usize;
        let end = (start + 1024).min(bytes.len());
        ctx.consume(&bytes[start..end]);
    }
    hex::encode(ctx.compute().0)
}

/// Path component for the Calibre-style folder and file names.
pub fn sanitize_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = false;
    for ch in input.chars() {
        let c = if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            ' '
        } else {
            ch
        };
        if c.is_whitespace() {
            if !last_space && !out.is_empty() {
                out.push(' ');
                last_space = true;
            }
        } else {
            out.push(c);
            last_space = false;
        }
    }
    let trimmed = out.trim().trim_end_matches('.').trim();
    let capped: String = trimmed.chars().take(80).collect();
    let capped = capped.trim().trim_end_matches('.').trim().to_string();
    if capped.is_empty() {
        "Unknown".to_string()
    } else {
        capped
    }
}

/// "Rishi Patel" → "Patel, Rishi"; an existing comma form is kept.
pub fn author_sort_name(name: &str) -> String {
    let name = name.trim();
    if name.contains(',') {
        return name.to_string();
    }
    let parts: Vec<&str> = name.split_whitespace().collect();
    if parts.len() < 2 {
        return name.to_string();
    }
    let last = parts[parts.len() - 1];
    let rest = parts[..parts.len() - 1].join(" ");
    format!("{last}, {rest}")
}

/// Library filing key: drop a leading article so "The Odyssey" files under O.
pub fn sort_title_for(title: &str) -> String {
    let t = title.trim();
    let lower = t.to_lowercase();
    for article in ["the ", "a ", "an "] {
        if lower.starts_with(article) && t.len() > article.len() {
            return t[article.len()..].trim().to_string();
        }
    }
    t.to_string()
}

/// BookOrbit's filename rule: derive a title and optional year, never guess an author.
pub fn parse_filename(filename: &str) -> (String, Option<i64>) {
    let base = filename.rsplit('/').next().unwrap_or(filename);
    let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or(base);
    let mut s = stem.replace('_', " ");
    let trimmed = s.trim().to_string();
    if let Some(rest) = strip_leading_index(&trimmed) {
        s = rest.to_string();
    }
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut year: Option<i64> = None;
    let mut title = collapsed.clone();
    if let Some((y, start, end)) = find_year(&title) {
        year = Some(y);
        title = format!("{} {}", &title[..start], &title[end..]);
        title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    loop {
        let prev = title.clone();
        let t = prev.trim_end();
        if t.ends_with(')') {
            if let Some(idx) = t.rfind('(') {
                title = t[..idx].trim().to_string();
            }
        } else if t.ends_with(']') {
            if let Some(idx) = t.rfind('[') {
                title = t[..idx].trim().to_string();
            }
        }
        if title == prev {
            break;
        }
    }
    let title = title.trim().trim_end_matches(['-', ':']).trim().to_string();
    let title = if title.is_empty() {
        stem.trim().to_string()
    } else {
        title
    };
    (title, year)
}

fn strip_leading_index(s: &str) -> Option<&str> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i > 4 {
        return None;
    }
    let rest = s[i..].trim_start();
    let rest = rest.strip_prefix('.').or_else(|| rest.strip_prefix('-')).or_else(|| rest.strip_prefix(')'))?;
    let rest = rest.trim_start();
    if rest.is_empty() {
        None
    } else {
        Some(rest)
    }
}

fn find_year(s: &str) -> Option<(i64, usize, usize)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i + 6 <= bytes.len() {
        let open = bytes[i];
        if open == b'(' || open == b'[' {
            let close = if open == b'(' { b')' } else { b']' };
            let digits = &bytes[i + 1..i + 5];
            if digits.iter().all(|b| b.is_ascii_digit()) && bytes[i + 5] == close {
                let y = s[i + 1..i + 5].parse::<i64>().ok()?;
                if (1000..=2200).contains(&y) {
                    return Some((y, i, i + 6));
                }
            }
        }
        i += 1;
    }
    None
}

/// Normalize an ISBN to (isbn10, isbn13) when derivable.
pub fn normalize_isbn(raw: &str) -> (Option<String>, Option<String>) {
    let cleaned: String = raw
        .trim()
        .trim_start_matches("urn:isbn:")
        .trim_start_matches("ISBN:")
        .trim_start_matches("isbn:")
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == 'X' || *c == 'x')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    match cleaned.len() {
        10 => {
            let isbn10 = cleaned.clone();
            let isbn13 = isbn10_to_13(&cleaned);
            (Some(isbn10), isbn13)
        }
        13 if cleaned.starts_with("978") || cleaned.starts_with("979") => {
            let isbn10 = if cleaned.starts_with("978") { isbn13_to_10(&cleaned) } else { None };
            (isbn10, Some(cleaned))
        }
        _ => (None, None),
    }
}

fn isbn10_to_13(isbn10: &str) -> Option<String> {
    if isbn10.len() != 10 {
        return None;
    }
    let core = format!("978{}", &isbn10[..9]);
    let mut sum = 0u32;
    for (i, ch) in core.chars().enumerate() {
        let d = ch.to_digit(10)?;
        sum += d * if i % 2 == 0 { 1 } else { 3 };
    }
    let check = (10 - (sum % 10)) % 10;
    Some(format!("{core}{check}"))
}

fn isbn13_to_10(isbn13: &str) -> Option<String> {
    if isbn13.len() != 13 {
        return None;
    }
    let core = &isbn13[3..12];
    let mut sum = 0u32;
    for (i, ch) in core.chars().enumerate() {
        let d = ch.to_digit(10)?;
        sum += d * (10 - i as u32);
    }
    let rem = (11 - (sum % 11)) % 11;
    let check = if rem == 10 { 'X' } else { char::from_digit(rem, 10)? };
    Some(format!("{core}{check}"))
}

pub fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut tag = String::new();
    for ch in input.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let lower = tag.to_lowercase();
                let name = lower.split_whitespace().next().unwrap_or("").trim_start_matches('/');
                if matches!(
                    name,
                    "p" | "div" | "br" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr" | "section" | "article" | "blockquote"
                ) && !out.ends_with('\n')
                {
                    out.push('\n');
                }
                tag.clear();
            } else {
                tag.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag.clear();
        } else {
            out.push(ch);
        }
    }
    let decoded = xml_unescape(&out);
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

pub fn xml_unescape(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi) = input[i..].find(';').filter(|p| *p <= 12) {
                let ent = &input[i + 1..i + semi];
                let replacement: Option<String> = match ent {
                    "amp" => Some("&".into()),
                    "lt" => Some("<".into()),
                    "gt" => Some(">".into()),
                    "quot" => Some("\"".into()),
                    "apos" => Some("'".into()),
                    "nbsp" => Some(" ".into()),
                    "mdash" => Some("—".into()),
                    "ndash" => Some("–".into()),
                    "hellip" => Some("…".into()),
                    "rsquo" => Some("’".into()),
                    "lsquo" => Some("‘".into()),
                    "ldquo" => Some("“".into()),
                    "rdquo" => Some("”".into()),
                    _ => {
                        if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
                            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32).map(|c| c.to_string())
                        } else if let Some(dec) = ent.strip_prefix('#') {
                            dec.parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string())
                        } else {
                            None
                        }
                    }
                };
                if let Some(rep) = replacement {
                    out.push_str(&rep);
                    i += semi + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

// ----- minimal XML DOM -----------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct XmlNode {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlNode>,
    pub text: String,
}

impl XmlNode {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .or_else(|| {
                let want = name.rsplit(':').next().unwrap_or(name);
                self.attrs
                    .iter()
                    .find(|(k, _)| k.rsplit(':').next() == Some(want))
            })
            .map(|(_, v)| v.as_str())
    }

    pub fn children_named<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a XmlNode> + 'a {
        self.children.iter().filter(move |c| c.local_name() == local)
    }

    pub fn first_child(&self, local: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.local_name() == local)
    }

    pub fn find_all<'a>(&'a self, local: &str, out: &mut Vec<&'a XmlNode>) {
        if self.local_name() == local {
            out.push(self);
        }
        for c in &self.children {
            c.find_all(local, out);
        }
    }

    pub fn local_name(&self) -> &str {
        self.name.rsplit(':').next().unwrap_or(&self.name)
    }

    pub fn text_content(&self) -> String {
        let mut out = String::new();
        if !self.text.is_empty() {
            out.push_str(&self.text);
        }
        for c in &self.children {
            out.push_str(&c.text_content());
        }
        out
    }

    pub fn trimmed_text(&self) -> String {
        self.text_content().split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

pub fn parse_xml(input: &str) -> XmlNode {
    let mut stack: Vec<XmlNode> = vec![XmlNode::default()];
    let bytes = input.as_bytes();
    let mut i = 0usize;
    let mut text_buf = String::new();
    let flush_text = |stack: &mut Vec<XmlNode>, buf: &mut String| {
        if !buf.is_empty() {
            if let Some(top) = stack.last_mut() {
                top.text.push_str(&xml_unescape(buf));
            }
            buf.clear();
        }
    };
    while i < bytes.len() {
        if bytes[i] == b'<' {
            flush_text(&mut stack, &mut text_buf);
            if input[i..].starts_with("<!--") {
                if let Some(end) = input[i + 4..].find("-->") {
                    i += 4 + end + 3;
                    continue;
                }
                break;
            }
            if input[i..].starts_with("<![CDATA[") {
                if let Some(end) = input[i + 9..].find("]]>") {
                    if let Some(top) = stack.last_mut() {
                        top.text.push_str(&input[i + 9..i + 9 + end]);
                    }
                    i += 9 + end + 3;
                    continue;
                }
                break;
            }
            if input[i..].starts_with("<?") {
                if let Some(end) = input[i + 2..].find("?>") {
                    i += 2 + end + 2;
                    continue;
                }
                break;
            }
            if input[i..].starts_with("<!") {
                if let Some(end) = input[i + 2..].find('>') {
                    i += 2 + end + 1;
                    continue;
                }
                break;
            }
            if let Some(end_rel) = input[i..].find('>') {
                let inner = &input[i + 1..i + end_rel];
                i += end_rel + 1;
                if let Some(rest) = inner.strip_prefix('/') {
                    let name = rest.trim();
                    if let Some(pos) = stack.iter().rposition(|n| n.name == name) {
                        while stack.len() > pos + 1 {
                            let node = stack.pop().unwrap();
                            if let Some(parent) = stack.last_mut() {
                                parent.children.push(node);
                            }
                        }
                        if stack.len() > 1 {
                            let node = stack.pop().unwrap();
                            if let Some(parent) = stack.last_mut() {
                                parent.children.push(node);
                            }
                        }
                    }
                    continue;
                }
                let self_closing = inner.trim_end().ends_with('/');
                let body = inner.trim_end().trim_end_matches('/').trim();
                let (name, attr_src) = split_tag_name(body);
                if name.is_empty() {
                    continue;
                }
                let attrs = parse_attrs(attr_src);
                let node = XmlNode {
                    name: name.to_string(),
                    attrs,
                    children: Vec::new(),
                    text: String::new(),
                };
                if self_closing {
                    if let Some(top) = stack.last_mut() {
                        top.children.push(node);
                    }
                } else {
                    stack.push(node);
                }
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        text_buf.push(ch);
        i += ch.len_utf8();
    }
    flush_text(&mut stack, &mut text_buf);
    while stack.len() > 1 {
        let node = stack.pop().unwrap();
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        }
    }
    let root = stack.remove(0);
    root.children.into_iter().next().unwrap_or_default()
}

fn split_tag_name(body: &str) -> (&str, &str) {
    let end = body.find(|c: char| c.is_whitespace()).unwrap_or(body.len());
    (&body[..end], &body[end..])
}

fn parse_attrs(src: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let bytes = src.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        while i < bytes.len() && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let key = src[start..i].trim().to_string();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        let value;
        if quote == b'"' || quote == b'\'' {
            i += 1;
            let vstart = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            value = xml_unescape(&src[vstart..i]);
            if i < bytes.len() {
                i += 1;
            }
        } else {
            let vstart = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            value = xml_unescape(&src[vstart..i]);
        }
        if !key.is_empty() {
            out.push((key, value));
        }
    }
    out
}

// ----- minimal ZIP reader (stored + deflate) --------------------------------

pub(crate) struct ZipEntry {
    pub(crate) name: String,
    method: u16,
    comp_size: u32,
    uncomp_size: u32,
    local_offset: u32,
}

pub(crate) struct ZipArchive<'a> {
    data: &'a [u8],
    pub(crate) entries: Vec<ZipEntry>,
}

const MAX_ENTRY_BYTES: u32 = 64 * 1024 * 1024;

impl<'a> ZipArchive<'a> {
    pub(crate) fn open(data: &'a [u8]) -> Result<Self> {
        let len = data.len();
        if len < 22 {
            return Err(AswatthaError::InvalidArgument("not a zip archive (too short)".into()));
        }
        let search_start = len.saturating_sub(65557);
        let mut eocd = None;
        let mut i = len - 22;
        loop {
            if data[i..i + 4] == [0x50, 0x4b, 0x05, 0x06] {
                eocd = Some(i);
                break;
            }
            if i == search_start {
                break;
            }
            i -= 1;
        }
        let eocd = eocd.ok_or_else(|| AswatthaError::InvalidArgument("not a zip archive (no end of central directory)".into()))?;
        let entries_total = u16::from_le_bytes([data[eocd + 10], data[eocd + 11]]) as usize;
        let cd_offset = u32::from_le_bytes([data[eocd + 16], data[eocd + 17], data[eocd + 18], data[eocd + 19]]) as usize;
        if entries_total == 0xFFFF || cd_offset == 0xFFFF_FFFF {
            return Err(AswatthaError::InvalidArgument("zip64 archives are not supported".into()));
        }
        let mut entries = Vec::with_capacity(entries_total);
        let mut pos = cd_offset;
        for _ in 0..entries_total {
            if pos + 46 > len || data[pos..pos + 4] != [0x50, 0x4b, 0x01, 0x02] {
                break;
            }
            let method = u16::from_le_bytes([data[pos + 10], data[pos + 11]]);
            let comp_size = u32::from_le_bytes([data[pos + 20], data[pos + 21], data[pos + 22], data[pos + 23]]);
            let uncomp_size = u32::from_le_bytes([data[pos + 24], data[pos + 25], data[pos + 26], data[pos + 27]]);
            let name_len = u16::from_le_bytes([data[pos + 28], data[pos + 29]]) as usize;
            let extra_len = u16::from_le_bytes([data[pos + 30], data[pos + 31]]) as usize;
            let comment_len = u16::from_le_bytes([data[pos + 32], data[pos + 33]]) as usize;
            let local_offset = u32::from_le_bytes([data[pos + 42], data[pos + 43], data[pos + 44], data[pos + 45]]);
            if pos + 46 + name_len > len {
                break;
            }
            let name = String::from_utf8_lossy(&data[pos + 46..pos + 46 + name_len]).to_string();
            entries.push(ZipEntry {
                name,
                method,
                comp_size,
                uncomp_size,
                local_offset,
            });
            pos += 46 + name_len + extra_len + comment_len;
        }
        Ok(Self { data, entries })
    }

    pub(crate) fn find(&self, name: &str) -> Option<&ZipEntry> {
        let wanted = name.trim_start_matches('/');
        self.entries
            .iter()
            .find(|e| e.name == wanted)
            .or_else(|| self.entries.iter().find(|e| e.name.eq_ignore_ascii_case(wanted)))
    }

    pub(crate) fn read(&self, name: &str) -> Result<Vec<u8>> {
        let entry = self
            .find(name)
            .ok_or_else(|| AswatthaError::InvalidArgument(format!("missing zip entry: {name}")))?;
        if entry.uncomp_size > MAX_ENTRY_BYTES {
            return Err(AswatthaError::InvalidArgument(format!("zip entry too large: {name}")));
        }
        let off = entry.local_offset as usize;
        if off + 30 > self.data.len() || self.data[off..off + 4] != [0x50, 0x4b, 0x03, 0x04] {
            return Err(AswatthaError::InvalidArgument(format!("bad local header: {name}")));
        }
        let name_len = u16::from_le_bytes([self.data[off + 26], self.data[off + 27]]) as usize;
        let extra_len = u16::from_le_bytes([self.data[off + 28], self.data[off + 29]]) as usize;
        let start = off + 30 + name_len + extra_len;
        if start > self.data.len() {
            return Err(AswatthaError::InvalidArgument(format!("truncated zip entry: {name}")));
        }
        let end = (start + entry.comp_size as usize).min(self.data.len());
        let raw = &self.data[start..end];
        match entry.method {
            0 => Ok(raw.to_vec()),
            8 => {
                let mut out = Vec::with_capacity(entry.uncomp_size as usize);
                let mut dec = DeflateDecoder::new(raw);
                let mut buf = [0u8; 8192];
                loop {
                    let n = dec.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    out.extend_from_slice(&buf[..n]);
                    if out.len() > MAX_ENTRY_BYTES as usize {
                        return Err(AswatthaError::InvalidArgument(format!("zip entry expands too large: {name}")));
                    }
                }
                Ok(out)
            }
            other => Err(AswatthaError::InvalidArgument(format!(
                "unsupported zip compression method {other} for {name}"
            ))),
        }
    }
}

pub(crate) fn resolve_href(base_dir: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or(href);
    let decoded = percent_decode(href);
    if decoded.starts_with('/') {
        return decoded.trim_start_matches('/').to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|p| !p.is_empty() && *p != ".").collect();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

pub(crate) fn dirname_of(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((dir, _)) => dir.to_string(),
        None => String::new(),
    }
}

fn cover_mime_for(ext: &str) -> Option<(&'static str, &'static str)> {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" => Some(("image/jpeg", "jpg")),
        "png" => Some(("image/png", "png")),
        "webp" => Some(("image/webp", "webp")),
        "gif" => Some(("image/gif", "gif")),
        _ => None,
    }
}

// ----- EPUB ------------------------------------------------------------------

pub fn extract_epub(bytes: &[u8]) -> Result<ExtractedMeta> {
    let zip = ZipArchive::open(bytes)?;
    let opf_path = find_opf_path(&zip)?;
    let opf_raw = zip.read(&opf_path)?;
    let opf_text = String::from_utf8_lossy(&opf_raw).to_string();
    let opf = parse_xml(&opf_text);
    let opf_dir = dirname_of(&opf_path);

    let mut meta = ExtractedMeta {
        source: "epub".into(),
        ..Default::default()
    };

    let metadata = opf.first_child("metadata").cloned().unwrap_or_else(|| opf.clone());
    let manifest = opf.first_child("manifest");
    let guide = opf.first_child("guide");

    let mut title_main: Option<String> = None;
    let mut subtitle: Option<String> = None;
    let mut title_ids: HashMap<String, String> = HashMap::new();
    let mut creator_roles: HashMap<String, String> = HashMap::new();
    let mut creator_files_as: HashMap<String, String> = HashMap::new();
    let mut collections: Vec<(String, Option<f64>, Option<String>)> = Vec::new();
    let mut cover_item_id: Option<String> = None;
    let mut calibre_series: Option<String> = None;
    let mut calibre_series_index: Option<f64> = None;
    let mut raw_titles: Vec<(Option<String>, String)> = Vec::new();
    let mut creator_nodes: Vec<(Option<String>, String, Option<String>)> = Vec::new();

    for child in &metadata.children {
        let local = child.local_name();
        let text = child.trimmed_text();
        match local {
            "title" => {
                if !text.is_empty() && child.attr("refines").is_none() {
                    let id = child.attr("id").map(|s| s.to_string());
                    raw_titles.push((id.clone(), text.clone()));
                    if let Some(id) = id {
                        title_ids.insert(id, text);
                    } else if title_main.is_none() {
                        title_main = Some(text);
                    }
                }
            }
            "creator" => {
                if child.attr("refines").is_some() {
                    continue;
                }
                let name = text.trim();
                if !name.is_empty() {
                    let id = child.attr("id").map(|s| s.to_string());
                    let sort = child.attr("file-as").map(|s| s.to_string());
                    creator_nodes.push((id, name.to_string(), sort));
                }
            }
            "language" => {
                if meta.language.is_none() && !text.is_empty() {
                    meta.language = Some(text.clone());
                }
            }
            "publisher" => {
                if meta.publisher.is_none() && !text.is_empty() {
                    meta.publisher = Some(text.clone());
                }
            }
            "date" => {
                if !text.is_empty() {
                    if meta.published_date.is_none() {
                        meta.published_date = Some(text.clone());
                    }
                    if meta.published_year.is_none() {
                        meta.published_year = extract_year(&text);
                    }
                }
            }
            "description" => {
                if meta.description.is_none() && !text.is_empty() {
                    let stripped = strip_html(&child.text_content());
                    if !stripped.is_empty() {
                        meta.description = Some(stripped);
                    }
                }
            }
            "subject" => {
                if !text.is_empty() && !meta.tags.iter().any(|t| t.eq_ignore_ascii_case(&text)) && meta.tags.len() < 24 {
                    meta.tags.push(text.clone());
                }
            }
            "identifier" => {
                let scheme = child.attr("scheme").map(|s| s.to_string());
                let value = text.trim().to_string();
                if value.is_empty() {
                    continue;
                }
                let lower_scheme = scheme.as_deref().unwrap_or("").to_lowercase();
                if lower_scheme.contains("isbn") || value.to_lowercase().starts_with("urn:isbn:") {
                    let (i10, i13) = normalize_isbn(&value);
                    if meta.isbn10.is_none() {
                        meta.isbn10 = i10;
                    }
                    if meta.isbn13.is_none() {
                        meta.isbn13 = i13;
                    }
                } else if lower_scheme == "uuid" || value.to_lowercase().starts_with("urn:uuid:") {
                    meta.identifiers
                        .push(("uuid".into(), value.trim_start_matches("urn:uuid:").to_string()));
                } else if let Some(scheme) = scheme.filter(|s| !s.is_empty()) {
                    meta.identifiers.push((scheme.to_lowercase(), value));
                } else {
                    let (i10, i13) = normalize_isbn(&value);
                    if i10.is_some() || i13.is_some() {
                        if meta.isbn10.is_none() {
                            meta.isbn10 = i10;
                        }
                        if meta.isbn13.is_none() {
                            meta.isbn13 = i13;
                        }
                    }
                }
            }
            "meta" => {
                let name = child.attr("name").map(|s| s.to_string());
                let content = child.attr("content").map(|s| s.to_string());
                let property = child.attr("property").map(|s| s.to_string());
                let refines = child.attr("refines").map(|s| s.trim_start_matches('#').to_string());
                if let Some(n) = &name {
                    match n.as_str() {
                        "cover" => {
                            if let Some(c) = &content {
                                cover_item_id = Some(c.clone());
                            }
                        }
                        "calibre:series" => {
                            if let Some(c) = &content {
                                calibre_series = Some(c.clone());
                            }
                        }
                        "calibre:series_index" => {
                            if let Some(c) = &content {
                                calibre_series_index = c.trim().parse::<f64>().ok();
                            }
                        }
                        "calibre:title_sort" => {
                            if let Some(c) = &content {
                                meta.sort_title = Some(c.clone());
                            }
                        }
                        _ => {}
                    }
                }
                if let Some(p) = &property {
                    match p.as_str() {
                        "belongs-to-collection" => {
                            if !text.is_empty() {
                                collections.push((text.clone(), None, child.attr("id").map(|s| s.to_string())));
                            }
                        }
                        "group-position" => {
                            if let Some(r) = &refines {
                                if let Ok(pos) = text.replace(',', ".").parse::<f64>() {
                                    if let Some(c) = collections.iter_mut().find(|c| c.2.as_deref() == Some(r.as_str())) {
                                        c.1 = Some(pos);
                                    }
                                }
                            }
                        }
                        "file-as" => {
                            if let Some(r) = &refines {
                                if !text.is_empty() {
                                    creator_files_as.insert(r.clone(), text.clone());
                                }
                            }
                        }
                        "role" => {
                            if let Some(r) = &refines {
                                creator_roles.insert(r.clone(), text.clone());
                            }
                        }
                        "title-type" => {
                            if let Some(r) = &refines {
                                let kind = text.to_lowercase();
                                if kind == "main" {
                                    if let Some(t) = title_ids.get(r) {
                                        title_main = Some(t.clone());
                                    }
                                } else if kind == "subtitle" {
                                    if let Some(t) = title_ids.get(r) {
                                        subtitle = Some(t.clone());
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    for (id, name, sort) in creator_nodes {
        let role = id
            .as_ref()
            .and_then(|id| creator_roles.get(id).cloned())
            .unwrap_or_else(|| "aut".into());
        if matches!(role.to_lowercase().as_str(), "aut" | "author" | "") && !meta.authors.iter().any(|a| a.eq_ignore_ascii_case(&name)) {
            let sort = sort
                .or_else(|| id.as_ref().and_then(|id| creator_files_as.get(id).cloned()))
                .unwrap_or_else(|| author_sort_name(&name));
            meta.authors.push(name);
            meta.author_sorts.push(sort);
        }
    }

    if title_main.is_none() {
        title_main = raw_titles.into_iter().next().map(|(_, t)| t);
    }

    if let Some(s) = calibre_series {
        meta.series = Some(s);
        meta.series_index = calibre_series_index;
    } else if let Some((name, index, _)) = collections.into_iter().next() {
        meta.series = Some(name);
        meta.series_index = index;
    }
    if meta.series_index.is_none() && meta.series.is_some() {
        meta.series_index = Some(1.0);
    }

    let mut title = clean_title(&title_main.unwrap_or_default());
    if title.is_empty() {
        let (t, y) = parse_filename("");
        title = t;
        if meta.published_year.is_none() {
            meta.published_year = y;
        }
    }
    meta.title = Some(title.clone());
    meta.subtitle = subtitle.map(|s| clean_title(&s)).filter(|s| !s.is_empty());
    if meta.sort_title.is_none() {
        meta.sort_title = Some(sort_title_for(&title));
    }
    if meta.published_year.is_none() {
        if let Some(date) = &meta.published_date {
            meta.published_year = extract_year(date);
        }
    }

    // Cover: manifest properties, meta name="cover", heuristic, then guide.
    let mut cover_zip_path: Option<String> = None;
    let mut cover_media: Option<String> = None;
    if let Some(manifest) = manifest {
        let items: Vec<&XmlNode> = manifest.children_named("item").collect();
        let mut chosen: Option<&XmlNode> = None;
        if let Some(it) = items.iter().find(|it| {
            it.attr("properties")
                .is_some_and(|p| p.split_whitespace().any(|w| w == "cover-image"))
        }) {
            chosen = Some(it);
        }
        if chosen.is_none() {
            if let Some(id) = &cover_item_id {
                chosen = items.iter().find(|it| it.attr("id") == Some(id.as_str())).copied();
            }
        }
        if chosen.is_none() {
            chosen = items
                .iter()
                .find(|it| {
                    let media = it.attr("media-type").unwrap_or("");
                    if !media.starts_with("image/") {
                        return false;
                    }
                    let id = it.attr("id").unwrap_or("").to_lowercase();
                    let href = it.attr("href").unwrap_or("").to_lowercase();
                    let base = href.rsplit('/').next().unwrap_or(&href);
                    id == "cover" || id.contains("cover") || base.starts_with("cover")
                })
                .copied();
        }
        if let Some(it) = chosen {
            if let Some(href) = it.attr("href") {
                cover_zip_path = Some(resolve_href(&opf_dir, href));
                cover_media = it.attr("media-type").map(|s| s.to_string());
            }
        }
    }
    if cover_zip_path.is_none() {
        if let Some(guide) = guide {
            if let Some(reference) = guide.children_named("reference").find(|r| r.attr("type") == Some("cover")) {
                if let Some(href) = reference.attr("href") {
                    let target = resolve_href(&opf_dir, href);
                    let lower = target.to_lowercase();
                    if cover_mime_for(&extension_of(&lower)).is_some() {
                        cover_zip_path = Some(target);
                    } else if let Ok(page_bytes) = zip.read(&target) {
                        let page = String::from_utf8_lossy(&page_bytes).to_string();
                        let dom = parse_xml(&page);
                        let mut imgs = Vec::new();
                        dom.find_all("img", &mut imgs);
                        if let Some(img) = imgs.first() {
                            if let Some(src) = img.attr("src") {
                                let resolved = resolve_href(&dirname_of(&target), src);
                                if cover_mime_for(&extension_of(&resolved)).is_some() {
                                    cover_zip_path = Some(resolved);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(zip_path) = cover_zip_path {
        if let Some((mime, ext_norm)) = cover_mime_for(&extension_of(&zip_path)) {
            if let Ok(bytes) = zip.read(&zip_path) {
                if !bytes.is_empty() {
                    meta.cover = Some(CoverImage {
                        bytes,
                        mime: cover_media.unwrap_or_else(|| mime.to_string()),
                        ext: ext_norm.to_string(),
                    });
                }
            }
        }
    }

    Ok(meta)
}

pub(crate) fn find_opf_path(zip: &ZipArchive<'_>) -> Result<String> {
    if let Ok(container) = zip.read("META-INF/container.xml") {
        let text = String::from_utf8_lossy(&container).to_string();
        let dom = parse_xml(&text);
        let mut rootfiles = Vec::new();
        dom.find_all("rootfile", &mut rootfiles);
        if let Some(path) = rootfiles.iter().filter_map(|r| r.attr("full-path")).find(|p| !p.is_empty()) {
            return Ok(path.to_string());
        }
    }
    zip.entries
        .iter()
        .find(|e| e.name.to_lowercase().ends_with(".opf"))
        .map(|e| e.name.clone())
        .ok_or_else(|| AswatthaError::InvalidArgument("epub has no package document (OPF)".into()))
}

fn looks_like_path(title: &str) -> bool {
    let t = title.trim();
    if t.contains('\\') || t.contains('/') {
        return true;
    }
    let lower = t.to_lowercase();
    [".doc", ".docx", ".indd", ".pdf", ".epub", ".rtf", ".txt", ".html"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn clean_title(raw: &str) -> String {
    let t = raw.trim();
    if looks_like_path(t) {
        let base = t.rsplit(['/', '\\']).next().unwrap_or(t);
        let (parsed, _) = parse_filename(base);
        return parsed;
    }
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_year(s: &str) -> Option<i64> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i + 4 <= bytes.len() {
        if bytes[i..i + 4].iter().all(|b| b.is_ascii_digit())
            && (i == 0 || !bytes[i - 1].is_ascii_digit())
            && (i + 4 == bytes.len() || !bytes[i + 4].is_ascii_digit())
        {
            if let Ok(y) = s[i..i + 4].parse::<i64>() {
                if (1000..=2200).contains(&y) {
                    return Some(y);
                }
            }
        }
        i += 1;
    }
    None
}

// ----- PDF -------------------------------------------------------------------

pub fn extract_pdf(bytes: &[u8], filename: &str) -> ExtractedMeta {
    let mut meta = ExtractedMeta {
        source: "pdf".into(),
        ..Default::default()
    };
    let lossy = String::from_utf8_lossy(bytes);
    let mut info: HashMap<String, String> = HashMap::new();
    if let Some(dict) = find_pdf_info_dict(&lossy) {
        for (key, value) in parse_pdf_info(&dict) {
            info.insert(key, value);
        }
    }
    let xmp = extract_xmp(&lossy);
    let title = info
        .get("Title")
        .cloned()
        .filter(|t| is_useful_pdf_title(t, filename))
        .or_else(|| xmp.title.clone().filter(|t| is_useful_pdf_title(t, filename)))
        .unwrap_or_default();
    let mut authors: Vec<String> = Vec::new();
    for raw in [info.get("Author").cloned()].into_iter().flatten() {
        for part in raw.split(';').map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if !authors.iter().any(|a: &String| a.eq_ignore_ascii_case(part)) {
                authors.push(part.to_string());
            }
        }
    }
    if authors.is_empty() {
        authors = xmp.creators.clone();
    }
    for a in &authors {
        meta.author_sorts.push(author_sort_name(a));
    }
    meta.authors = authors;
    let subject = info.get("Subject").cloned().or(xmp.description.clone()).unwrap_or_default();
    if !subject.trim().is_empty() {
        meta.description = Some(subject.trim().to_string());
    }
    let keywords = info.get("Keywords").cloned().unwrap_or_default();
    let mut tags: Vec<String> = Vec::new();
    for raw in keywords.split([';', ',']).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !tags.iter().any(|t| t.eq_ignore_ascii_case(raw)) && tags.len() < 16 {
            tags.push(raw.to_string());
        }
    }
    for t in xmp.subjects {
        if !tags.iter().any(|x| x.eq_ignore_ascii_case(&t)) && tags.len() < 16 {
            tags.push(t);
        }
    }
    meta.tags = tags;
    if let Some(creator) = info.get("Creator").filter(|s| !s.trim().is_empty()) {
        meta.identifiers.push(("pdf:creator".into(), creator.trim().to_string()));
    }
    let date = info.get("CreationDate").cloned().or(xmp.create_date.clone());
    if let Some(d) = date {
        if let Some((iso, year)) = parse_pdf_date(&d) {
            meta.published_date = Some(iso);
            meta.published_year = Some(year);
        }
    }
    let (parsed_title, parsed_year) = parse_filename(filename);
    let final_title = if title.trim().is_empty() { parsed_title } else { clean_title(&title) };
    meta.title = Some(final_title.clone());
    if meta.published_year.is_none() {
        meta.published_year = parsed_year;
    }
    meta.sort_title = Some(sort_title_for(&final_title));
    meta.page_count = pdf_page_count(&lossy).or_else(|| pdfinfo_pages(bytes));
    meta.cover = pdf_first_page_cover(bytes);
    meta
}

fn is_useful_pdf_title(title: &str, filename: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return false;
    }
    let lower = t.to_lowercase();
    if matches!(lower.as_str(), "untitled" | "unknown" | "document" | "microsoft word") {
        return false;
    }
    if lower.ends_with(".doc") || lower.ends_with(".docx") || lower.ends_with(".indd") || lower.ends_with(".pdf") || lower.contains('\\') {
        return false;
    }
    let _ = filename;
    t.chars().any(|c| c.is_alphanumeric())
}

fn find_pdf_info_dict(text: &str) -> Option<String> {
    let idx = text.rfind("/Info")?;
    let after = text[idx + 5..].trim_start();
    let mut parts = after.split_whitespace();
    let num = parts.next()?;
    let gen = parts.next()?;
    let r = parts.next()?;
    if r != "R" || !num.chars().all(|c| c.is_ascii_digit()) || !gen.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let needle = format!("{num} {gen} obj");
    let start = text.find(&needle)?;
    let body = &text[start + needle.len()..];
    let end = body.find("endobj")?;
    let obj = &body[..end];
    let dstart = obj.find("<<")?;
    let dend = obj.rfind(">>")?;
    if dend <= dstart {
        return None;
    }
    Some(obj[dstart + 2..dend].to_string())
}

fn parse_pdf_info(dict: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let bytes = dict.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'/' {
            let start = i + 1;
            let mut j = start;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_' || bytes[j] == b'-') {
                j += 1;
            }
            let key = dict[start..j].to_string();
            let mut k = j;
            while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                k += 1;
            }
            if k < bytes.len() && bytes[k] == b'(' {
                let (value, next) = read_pdf_literal(dict, k);
                out.push((key, value));
                i = next;
                continue;
            }
            if k < bytes.len() && bytes[k] == b'<' && !dict[k..].starts_with("<<") {
                if let Some(end_rel) = dict[k + 1..].find('>') {
                    let hex_str: String = dict[k + 1..k + 1 + end_rel].chars().filter(|c| !c.is_whitespace()).collect();
                    out.push((key, decode_pdf_hex(&hex_str)));
                    i = k + 1 + end_rel + 1;
                    continue;
                }
            }
            i = j;
            continue;
        }
        i += 1;
    }
    out
}

fn read_pdf_literal(s: &str, open_idx: usize) -> (String, usize) {
    let bytes = s.as_bytes();
    let mut i = open_idx + 1;
    let mut depth = 1usize;
    let mut raw: Vec<u8> = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'\\' if i + 1 < bytes.len() => {
                let next = bytes[i + 1];
                match next {
                    b'n' => raw.push(b'\n'),
                    b'r' => raw.push(b'\r'),
                    b't' => raw.push(b'\t'),
                    b'b' => raw.push(0x08),
                    b'f' => raw.push(0x0c),
                    b'(' | b')' | b'\\' => raw.push(next),
                    b'\n' | b'\r' => {}
                    b'0'..=b'7' => {
                        let mut val = (next - b'0') as u32;
                        let mut n = 1;
                        while n < 3 && i + 1 + n < bytes.len() && (b'0'..=b'7').contains(&bytes[i + 1 + n]) {
                            val = val * 8 + (bytes[i + 1 + n] - b'0') as u32;
                            n += 1;
                        }
                        raw.push((val & 0xFF) as u8);
                        i += n;
                    }
                    _ => raw.push(next),
                }
                i += 2;
            }
            b'(' => {
                depth += 1;
                raw.push(b);
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    i += 1;
                    break;
                }
                raw.push(b);
                i += 1;
            }
            _ => {
                raw.push(b);
                i += 1;
            }
        }
    }
    (decode_pdf_bytes(&raw), i)
}

fn decode_pdf_bytes(raw: &[u8]) -> String {
    if raw.len() >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
        let units: Vec<u16> = raw[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes(*c))
            .collect();
        String::from_utf16_lossy(&units).trim_matches('\0').trim().to_string()
    } else if raw.len() >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
        String::from_utf8_lossy(&raw[3..]).trim().to_string()
    } else {
        String::from_utf8_lossy(raw).trim().to_string()
    }
}

fn decode_pdf_hex(hex_str: &str) -> String {
    let mut bytes = Vec::with_capacity(hex_str.len() / 2);
    let chars: Vec<char> = hex_str.chars().collect();
    let mut i = 0;
    while i + 1 < chars.len() {
        let hi = chars[i].to_digit(16);
        let lo = chars[i + 1].to_digit(16);
        if let (Some(h), Some(l)) = (hi, lo) {
            bytes.push(((h << 4) | l) as u8);
        }
        i += 2;
    }
    decode_pdf_bytes(&bytes)
}

fn parse_pdf_date(raw: &str) -> Option<(String, i64)> {
    let digits: String = raw
        .trim()
        .trim_start_matches("D:")
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.len() < 4 {
        return None;
    }
    let year: i64 = digits[..4].parse().ok()?;
    if !(1000..=2200).contains(&year) {
        return None;
    }
    if digits.len() >= 8 {
        let month: u32 = digits[4..6].parse().ok()?;
        let day: u32 = digits[6..8].parse().ok()?;
        if (1..=12).contains(&month) && (1..=31).contains(&day) {
            return Some((format!("{year:04}-{month:02}-{day:02}"), year));
        }
    }
    if digits.len() >= 6 {
        let month: u32 = digits[4..6].parse().ok()?;
        if (1..=12).contains(&month) {
            return Some((format!("{year:04}-{month:02}"), year));
        }
    }
    Some((format!("{year:04}"), year))
}

fn pdf_page_count(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let needle = b"/Type";
    let mut i = 0;
    let mut best: Option<i64> = None;
    let mut page_objs = 0i64;
    while i + needle.len() < bytes.len() {
        if &bytes[i..i + needle.len()] == needle {
            let mut j = i + needle.len();
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if text[j..].starts_with("/Pages") {
                let rest = &text[j..];
                if let Some(cidx) = rest.find("/Count") {
                    if cidx < 200 {
                        let after = rest[cidx + 6..].trim_start();
                        let num: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
                        if let Ok(n) = num.parse::<i64>() {
                            best = Some(best.map_or(n, |b| b.max(n)));
                        }
                    }
                }
            } else if text[j..].starts_with("/Page") && !text[j + 5..].starts_with(|c: char| c.is_ascii_alphanumeric()) {
                page_objs += 1;
            }
        }
        i += 1;
    }
    best.or(if page_objs > 0 { Some(page_objs) } else { None })
}

fn pdfinfo_pages(bytes: &[u8]) -> Option<i64> {
    let tmp = std::env::temp_dir().join(format!("aswattha-pdf-{}.pdf", crate::ulid::ulid()));
    std::fs::write(&tmp, bytes).ok()?;
    let output = Command::new("pdfinfo").arg(&tmp).output().ok();
    let _ = std::fs::remove_file(&tmp);
    let output = output?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("Pages:") {
            if let Ok(n) = rest.trim().parse::<i64>() {
                return Some(n);
            }
        }
    }
    None
}

fn pdf_first_page_cover(bytes: &[u8]) -> Option<CoverImage> {
    if Command::new("pdftoppm").arg("-v").output().is_err() {
        return None;
    }
    let base = std::env::temp_dir().join(format!("aswattha-cover-{}", crate::ulid::ulid()));
    let pdf_path = base.with_extension("pdf");
    let out_prefix = base.with_extension("page");
    std::fs::write(&pdf_path, bytes).ok()?;
    let status = Command::new("pdftoppm")
        .args(["-f", "1", "-l", "1", "-singlefile", "-jpeg", "-scale-to", "900", "-jpegopt", "quality=85"])
        .arg(&pdf_path)
        .arg(&out_prefix)
        .status();
    let _ = std::fs::remove_file(&pdf_path);
    let jpg_path = out_prefix.with_extension("page.jpg");
    let result = match status {
        Ok(s) if s.success() => std::fs::read(&jpg_path).ok().map(|b| CoverImage {
            bytes: b,
            mime: "image/jpeg".into(),
            ext: "jpg".into(),
        }),
        _ => None,
    };
    let _ = std::fs::remove_file(&jpg_path);
    result.filter(|c| !c.bytes.is_empty())
}

struct XmpMeta {
    title: Option<String>,
    creators: Vec<String>,
    description: Option<String>,
    subjects: Vec<String>,
    create_date: Option<String>,
}

fn extract_xmp(text: &str) -> XmpMeta {
    let mut meta = XmpMeta {
        title: None,
        creators: Vec::new(),
        description: None,
        subjects: Vec::new(),
        create_date: None,
    };
    let start = match text.find("<x:xmpmeta") {
        Some(i) => i,
        None => return meta,
    };
    let end = match text[start..].find("</x:xmpmeta>") {
        Some(e) => start + e + "</x:xmpmeta>".len(),
        None => return meta,
    };
    let dom = parse_xml(&text[start..end]);
    let mut titles = Vec::new();
    dom.find_all("title", &mut titles);
    if let Some(node) = titles.first() {
        meta.title = rdf_items(node).into_iter().find(|t| !t.trim().is_empty());
    }
    let mut creators = Vec::new();
    dom.find_all("creator", &mut creators);
    if let Some(node) = creators.first() {
        meta.creators = rdf_items(node).into_iter().filter(|s| !s.trim().is_empty()).collect();
    }
    let mut descs = Vec::new();
    dom.find_all("description", &mut descs);
    if let Some(node) = descs.iter().find(|n| !n.trimmed_text().is_empty() && n.children.iter().any(|c| c.local_name() == "li" || c.local_name() == "Alt" || c.local_name() == "Seq")) {
        meta.description = rdf_items(node).into_iter().find(|s| !s.trim().is_empty());
    }
    let mut subjects = Vec::new();
    dom.find_all("subject", &mut subjects);
    if let Some(node) = subjects.first() {
        meta.subjects = rdf_items(node);
    }
    let mut dates = Vec::new();
    dom.find_all("CreateDate", &mut dates);
    if let Some(node) = dates.first() {
        meta.create_date = Some(node.trimmed_text());
    }
    meta
}

fn rdf_items(node: &XmlNode) -> Vec<String> {
    let mut items = Vec::new();
    node.find_all("li", &mut items);
    if items.is_empty() {
        let t = node.trimmed_text();
        if t.is_empty() {
            Vec::new()
        } else {
            vec![t]
        }
    } else {
        items.into_iter().map(|n| n.trimmed_text()).collect()
    }
}

// ----- dispatcher ------------------------------------------------------------

pub fn extract_metadata(filename: &str, bytes: &[u8]) -> ExtractedMeta {
    let ext = extension_of(filename);
    let mut meta = match ext.as_str() {
        "epub" => extract_epub(bytes).unwrap_or_else(|e| {
            let mut m = filename_meta(filename);
            m.warnings.push(format!("epub metadata: {e}"));
            m
        }),
        "pdf" => extract_pdf(bytes, filename),
        _ => filename_meta(filename),
    };
    if meta.title.as_deref().map(|t| t.trim().is_empty()).unwrap_or(true) {
        let (title, year) = parse_filename(filename);
        meta.title = Some(title);
        if meta.published_year.is_none() {
            meta.published_year = year;
        }
    }
    if meta.sort_title.is_none() {
        meta.sort_title = meta.title.as_deref().map(sort_title_for);
    }
    meta
}

pub fn filename_meta(filename: &str) -> ExtractedMeta {
    let (title, year) = parse_filename(filename);
    ExtractedMeta {
        sort_title: Some(sort_title_for(&title)),
        title: Some(title),
        published_year: year,
        source: "filename".into(),
        ..Default::default()
    }
}

/// Write cover bytes to `dir/cover.<ext>`, normalising non-JPEG images to JPEG
/// with ImageMagick when it is installed. Returns the file name written.
pub fn write_cover(dir: &Path, cover: &CoverImage) -> Result<String> {
    if cover.ext == "jpg" {
        let name = "cover.jpg";
        std::fs::write(dir.join(name), &cover.bytes)?;
        return Ok(name.to_string());
    }
    let tmp_name = format!("cover.{}", cover.ext);
    let tmp_path = dir.join(&tmp_name);
    std::fs::write(&tmp_path, &cover.bytes)?;
    if let Ok(status) = Command::new("magick")
        .arg(&tmp_path)
        .args(["-resize", "900x1350>", "-quality", "86"])
        .arg(dir.join("cover.jpg"))
        .status()
    {
        if status.success() && dir.join("cover.jpg").exists() {
            let _ = std::fs::remove_file(&tmp_path);
            return Ok("cover.jpg".to_string());
        }
    }
    let _ = std::fs::remove_file(dir.join("cover.jpg"));
    Ok(tmp_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_md5_matches_koreader_block_positions() {
        let data: Vec<u8> = (0..40_000u32).map(|i| (i % 251) as u8).collect();
        let mut ctx = md5::Context::new();
        for pos in [0usize, 1024, 4096, 16384] {
            ctx.consume(&data[pos..(pos + 1024).min(data.len())]);
        }
        assert_eq!(partial_md5(&data), hex::encode(ctx.compute().0));
    }

    #[test]
    fn filename_parsing_strips_index_year_and_parentheticals() {
        assert_eq!(parse_filename("01. The_Odyssey_(2019)_(retail).epub"), ("The Odyssey".into(), Some(2019)));
        assert_eq!(parse_filename("Thinking, Fast and Slow.pdf"), ("Thinking, Fast and Slow".into(), None));
        assert_eq!(parse_filename("07 - Deep Work (2016).epub"), ("Deep Work".into(), Some(2016)));
    }

    #[test]
    fn isbn_conversion_round_trips() {
        let (i10, i13) = normalize_isbn("0-306-40615-2");
        assert_eq!(i10.as_deref(), Some("0306406152"));
        assert_eq!(i13.as_deref(), Some("9780306406157"));
        let (i10b, i13b) = normalize_isbn("9780306406157");
        assert_eq!(i10b, i10);
        assert_eq!(i13b, i13);
    }

    #[test]
    fn author_sort_and_sanitize() {
        assert_eq!(author_sort_name("Rishi Patel"), "Patel, Rishi");
        assert_eq!(author_sort_name("Plato"), "Plato");
        assert_eq!(author_sort_name("Patel, Rishi"), "Patel, Rishi");
        assert_eq!(sanitize_component("A/B: C? "), "A B C");
        assert_eq!(sort_title_for("The Odyssey"), "Odyssey");
    }

    #[test]
    fn xml_dom_parses_opf_shapes() {
        let xml = r#"<?xml version="1.0"?><package><metadata xmlns:dc="x"><dc:title id="t1">Main</dc:title><dc:creator opf:file-as="Patel, Rishi">Rishi Patel</dc:creator></metadata></package>"#;
        let dom = parse_xml(xml);
        let md = dom.first_child("metadata").unwrap();
        assert_eq!(md.first_child("title").unwrap().trimmed_text(), "Main");
        assert_eq!(md.first_child("creator").unwrap().attr("file-as"), Some("Patel, Rishi"));
    }

    #[test]
    fn pdf_info_and_xmp_parsing() {
        let pdf = b"%PDF-1.4\n1 0 obj\n<< /Title (Deep Work) /Author (Cal Newport) /Keywords (focus; work, craft) /CreationDate (D:20160105000000Z) >>\nendobj\ntrailer\n<< /Info 1 0 R >>\n%%EOF";
        let meta = extract_pdf(pdf, "deep_work.pdf");
        assert_eq!(meta.title.as_deref(), Some("Deep Work"));
        assert_eq!(meta.authors, vec!["Cal Newport".to_string()]);
        assert_eq!(meta.published_year, Some(2016));
        assert_eq!(meta.tags, vec!["focus".to_string(), "work".to_string(), "craft".to_string()]);
        let (iso, year) = parse_pdf_date("D:20160105").unwrap();
        assert_eq!(iso, "2016-01-05");
        assert_eq!(year, 2016);
    }
}
