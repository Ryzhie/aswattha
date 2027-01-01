//! Reading a library book in its own format: EPUB spine reflow and PDF page
//! text + page renders (poppler, cached under `Library/.cache/pages/`).
//!
//! The library keeps the original files and the Calibre-style index; this
//! turns a book into chapters the reader can show and anchor highlights to.
//! EPUB chapters are sanitized XHTML (small tag allowlist, images inlined as
//! data URLs) plus their plain text; PDF pages are text per page and, on
//! demand, a rendered JPEG of the page.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};

use super::extract::{dirname_of, find_opf_path, parse_xml, resolve_href, strip_html, xml_unescape, ZipArchive};
use super::{base64_encode, BookLibrary};

const MAX_INLINE_IMAGE_BYTES: usize = 3 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookChapter {
    /// 0-based position in the reading order (spine index for EPUB, page index - 1 for PDF).
    pub index: usize,
    pub title: String,
    /// Reflow (EPUB) chapters carry sanitized HTML; page (PDF) chapters do not.
    pub html: Option<String>,
    /// Plain text of the chapter / page — the anchor space for highlights.
    pub text: String,
    /// 1-based page number for PDF chapters.
    pub page: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResumePoint {
    pub chapter: usize,
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookRead {
    pub book_id: i64,
    pub format: String,
    /// "reflow" (EPUB) or "pages" (PDF).
    pub mode: String,
    pub title: String,
    pub authors: Vec<String>,
    pub chapters: Vec<BookChapter>,
    pub total_pages: Option<i64>,
    pub resume: Option<ResumePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageImage {
    pub mime: String,
    pub data_base64: String,
}

/// The book's own file, so the reader can render its real pages (W96).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookFile {
    pub mime: String,
    pub data_base64: String,
    pub size_bytes: usize,
}

const ALLOWED_TAGS: &[&str] = &[
    "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "em", "i", "b", "strong", "blockquote", "ul", "ol", "li", "img", "a", "sup", "sub",
    "span", "div", "section", "small", "figure", "figcaption", "table", "thead", "tbody", "tr", "td", "th", "caption", "cite", "q",
];

fn is_allowed(tag: &str) -> bool {
    ALLOWED_TAGS.contains(&tag)
}

fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn attr_value(attrs: &str, name: &str) -> Option<String> {
    let lower = attrs.to_lowercase();
    let needle = format!("{name}=");
    let mut start = 0usize;
    while let Some(pos) = lower[start..].find(&needle) {
        let abs = start + pos;
        let boundary = abs == 0 || matches!(lower.as_bytes()[abs - 1], b' ' | b'\t' | b'\n' | b'\r');
        if boundary {
            let mut i = abs + needle.len();
            let bytes = attrs.as_bytes();
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let begin = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                return Some(xml_unescape(&attrs[begin..i]));
            }
        }
        start = abs + needle.len();
    }
    None
}

fn drop_tag_block(html: &str, tag: &str) -> String {
    let lower = html.to_lowercase();
    let open_prefix = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(&open_prefix) {
        let start = cursor + rel;
        let after = lower.as_bytes().get(start + open_prefix.len()).copied();
        if !matches!(after, None | Some(b' ' | b'>' | b'\t' | b'\n' | b'\r' | b'/')) {
            out.push_str(&html[cursor..start + open_prefix.len()]);
            cursor = start + open_prefix.len();
            continue;
        }
        out.push_str(&html[cursor..start]);
        match lower[start..].find(&close) {
            Some(close_rel) => cursor = start + close_rel + close.len(),
            None => match lower[start..].find("</") {
                Some(_) => cursor = html.len(),
                None => cursor = html.len(),
            },
        }
    }
    out.push_str(&html[cursor..]);
    out
}

fn extract_body(html: &str) -> &str {
    let lower = html.to_lowercase();
    let Some(start) = lower.find("<body") else { return html };
    let Some(open_end) = html[start..].find('>') else { return html };
    let from = start + open_end + 1;
    let to = lower[from..].rfind("</body").map(|p| from + p).unwrap_or(html.len());
    if to > from {
        &html[from..to]
    } else {
        html
    }
}

fn first_heading_text(html: &str) -> Option<String> {
    let lower = html.to_lowercase();
    for tag in ["h1", "h2", "h3"] {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        let Some(start) = lower.find(&open) else { continue };
        let Some(gt) = lower[start..].find('>') else { continue };
        let from = start + gt + 1;
        let Some(end_rel) = lower[from..].find(&close) else { continue };
        let text = strip_html(&html[from..from + end_rel]).trim().to_string();
        if !text.is_empty() && text.len() <= 120 {
            return Some(text);
        }
    }
    None
}

/// Keep a small, safe subset of chapter XHTML: allowed tags with no
/// attributes except link hrefs, images inlined as data URLs from the archive.
fn sanitize_chapter(raw: &str, zip: &ZipArchive<'_>, base_dir: &str) -> String {
    let mut html = raw.to_string();
    for block in ["script", "style", "head", "title", "noscript"] {
        html = drop_tag_block(&html, block);
    }
    let body = extract_body(&html).to_string();

    let mut out = String::with_capacity(body.len());
    let mut i = 0usize;
    let bytes = body.as_bytes();
    while i < bytes.len() {
        if bytes[i] != b'<' {
            let next = body[i..].find('<').map(|p| i + p).unwrap_or(body.len());
            out.push_str(&body[i..next]);
            i = next;
            continue;
        }
        let Some(end_rel) = body[i..].find('>') else { break };
        let inner = body[i + 1..i + end_rel].trim();
        i += end_rel + 1;
        if inner.is_empty() || inner.starts_with('!') || inner.starts_with('?') {
            continue;
        }
        if let Some(rest) = inner.strip_prefix('/') {
            let name = rest.trim().to_lowercase();
            if is_allowed(&name) && name != "br" && name != "hr" && name != "img" {
                out.push_str(&format!("</{name}>"));
            }
            continue;
        }
        let self_closing = inner.ends_with('/');
        let inner = inner.trim_end_matches('/').trim();
        let name_end = inner.find(|c: char| c.is_whitespace()).unwrap_or(inner.len());
        let name = inner[..name_end].to_lowercase();
        let attrs = if name_end < inner.len() { &inner[name_end..] } else { "" };
        if !is_allowed(&name) {
            continue;
        }
        match name.as_str() {
            "br" => out.push_str("<br/>"),
            "hr" => out.push_str("<hr/>"),
            "img" => {
                let Some(src) = attr_value(attrs, "src") else { continue };
                if src.starts_with("data:") {
                    continue;
                }
                let target = resolve_href(base_dir, &src);
                let Some(mime) = mime_for_ext(&target) else { continue };
                let Ok(data) = zip.read(&target) else { continue };
                if data.is_empty() || data.len() > MAX_INLINE_IMAGE_BYTES {
                    continue;
                }
                let alt = attr_value(attrs, "alt").unwrap_or_default();
                out.push_str(&format!(
                    "<img src=\"data:{mime};base64,{}\" alt=\"{}\"/>",
                    base64_encode(&data),
                    alt.replace('"', "")
                ));
            }
            "a" => {
                if let Some(href) = attr_value(attrs, "href") {
                    if href.starts_with('#') || href.starts_with("http://") || href.starts_with("https://") {
                        out.push_str(&format!("<a href=\"{}\">", href.replace('"', "")));
                        continue;
                    }
                }
                out.push_str("<a>");
            }
            _ => {
                out.push_str(&format!("<{name}>"));
                if !self_closing && matches!(name.as_str(), "p" | "div" | "section" | "blockquote" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
                    // fine — closing tag will arrive from the source
                }
            }
        }
    }
    out
}

fn read_epub_chapters(bytes: &[u8]) -> Result<Vec<BookChapter>> {
    let zip = ZipArchive::open(bytes)?;
    let opf_path = find_opf_path(&zip)?;
    let opf_raw = zip.read(&opf_path)?;
    let opf_text = String::from_utf8_lossy(&opf_raw).to_string();
    let opf = parse_xml(&opf_text);
    let opf_dir = dirname_of(&opf_path);
    let mut manifest: HashMap<String, String> = HashMap::new();
    if let Some(m) = opf.first_child("manifest") {
        for it in m.children_named("item") {
            if let (Some(id), Some(href)) = (it.attr("id"), it.attr("href")) {
                manifest.insert(id.to_string(), href.to_string());
            }
        }
    }
    let mut chapters: Vec<BookChapter> = Vec::new();
    if let Some(spine) = opf.first_child("spine") {
        for itemref in spine.children_named("itemref") {
            let Some(idref) = itemref.attr("idref") else { continue };
            let Some(href) = manifest.get(idref) else { continue };
            let path = resolve_href(&opf_dir, href);
            let Ok(raw) = zip.read(&path) else { continue };
            let xhtml = String::from_utf8_lossy(&raw).to_string();
            let html = sanitize_chapter(&xhtml, &zip, &dirname_of(&path));
            let text = strip_html(&html);
            if html.trim().is_empty() || text.trim().is_empty() {
                continue;
            }
            let chapter_no = chapters.len() + 1;
            let title = first_heading_text(&html).unwrap_or_else(|| format!("Chapter {chapter_no}"));
            chapters.push(BookChapter {
                index: chapters.len(),
                title,
                html: Some(html),
                text,
                page: None,
            });
        }
    }
    if chapters.is_empty() {
        return Err(AswatthaError::InvalidArgument("the EPUB has no readable chapters".into()));
    }
    Ok(chapters)
}

fn pdf_text_pages(path: &Path) -> Vec<String> {
    let Ok(output) = Command::new("pdftotext").args(["-enc", "UTF-8"]).arg(path).arg("-").output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&output.stdout).to_string();
    text.split('\u{000c}').map(|p| p.trim_matches('\n').to_string()).collect()
}

fn read_pdf_pages(path: &Path, page_count: Option<i64>) -> Result<(Vec<BookChapter>, i64)> {
    let pages = pdf_text_pages(path);
    let total = if !pages.is_empty() {
        pages.len() as i64
    } else {
        page_count.unwrap_or(0).max(0)
    };
    if total == 0 {
        return Err(AswatthaError::InvalidArgument("the PDF has no pages".into()));
    }
    let mut chapters = Vec::with_capacity(total as usize);
    for n in 0..total {
        let text = pages.get(n as usize).cloned().unwrap_or_default();
        chapters.push(BookChapter {
            index: n as usize,
            title: format!("Page {}", n + 1),
            html: None,
            text,
            page: Some(n + 1),
        });
    }
    Ok((chapters, total))
}

impl BookLibrary {
    /// Pick the book's readable file: EPUB first, then PDF.
    fn readable_file(&self, book_id: i64) -> Result<(PathBuf, String)> {
        let detail = self.detail(book_id)?;
        for want in ["epub", "pdf"] {
            if let Some(f) = detail.files.iter().find(|f| f.format.eq_ignore_ascii_case(want)) {
                let path = self.root.join(&detail.book.path).join(&f.file_path);
                if !path.exists() {
                    return Err(AswatthaError::InvalidArgument("the book's file is missing from the library folder".into()));
                }
                return Ok((path, want.to_string()));
            }
        }
        Err(AswatthaError::InvalidArgument(
            "this book is not in a readable format yet (EPUB and PDF open in the reader)".into(),
        ))
    }

    pub fn read_book(&self, book_id: i64) -> Result<BookRead> {
        let detail = self.detail(book_id)?;
        let (path, format) = self.readable_file(book_id)?;
        let (chapters, mode, total_pages) = if format == "epub" {
            let bytes = fs::read(&path)?;
            let chapters = read_epub_chapters(&bytes)?;
            (chapters, "reflow".to_string(), None)
        } else {
            let (chapters, total) = read_pdf_pages(&path, detail.book.page_count)?;
            (chapters, "pages".to_string(), Some(total))
        };
        let resume = resume_point(&detail.progress.location, detail.progress.percent, chapters.len());
        Ok(BookRead {
            book_id,
            format,
            mode,
            title: detail.book.title.clone(),
            authors: detail.book.authors.clone(),
            chapters,
            total_pages,
            resume,
        })
    }

    /// The book's original file bytes (base64) — PDF pages render in the reader.
    pub fn book_file(&self, book_id: i64) -> Result<BookFile> {
        let (path, format) = self.readable_file(book_id)?;
        let bytes = fs::read(&path)?;
        let mime = if format == "pdf" { "application/pdf" } else { "application/epub+zip" };
        Ok(BookFile {
            mime: mime.into(),
            size_bytes: bytes.len(),
            data_base64: base64_encode(&bytes),
        })
    }

    pub fn page_image(&self, book_id: i64, page: i64, dpi: u32) -> Result<PageImage> {
        if page < 1 {
            return Err(AswatthaError::InvalidArgument("page numbers start at 1".into()));
        }
        let (path, format) = self.readable_file(book_id)?;
        if format != "pdf" {
            return Err(AswatthaError::InvalidArgument("only PDF books render page images".into()));
        }
        let dpi = dpi.clamp(72, 200);
        let cache_dir = self.root.join(super::LIBRARY_DIR).join(".cache").join("pages");
        fs::create_dir_all(&cache_dir)?;
        let stem = format!("{book_id}-{page}-{dpi}");
        let out_file = cache_dir.join(format!("{stem}.jpg"));
        if !out_file.exists() {
            let prefix = cache_dir.join(&stem);
            let status = Command::new("pdftoppm")
                .args(["-f", &page.to_string(), "-l", &page.to_string(), "-r", &dpi.to_string(), "-jpeg", "-singlefile"])
                .arg(&path)
                .arg(&prefix)
                .status()?;
            if !status.success() || !out_file.exists() {
                return Err(AswatthaError::InvalidArgument(format!("could not render page {page} of this PDF")));
            }
        }
        let bytes = fs::read(&out_file)?;
        Ok(PageImage {
            mime: "image/jpeg".into(),
            data_base64: base64_encode(&bytes),
        })
    }
}

fn resume_point(location: &Option<String>, percent: f64, chapter_count: usize) -> Option<ResumePoint> {
    let loc = location.as_deref().unwrap_or("");
    let chapter = if let Some(rest) = loc.strip_prefix('c') {
        rest.parse::<usize>().ok()
    } else if let Some(rest) = loc.strip_prefix('p') {
        rest.parse::<usize>().ok().map(|p| p.saturating_sub(1))
    } else {
        None
    };
    if chapter_count == 0 {
        return None;
    }
    match chapter {
        Some(idx) if percent > 0.0 || loc.starts_with('p') => Some(ResumePoint {
            chapter: idx.min(chapter_count - 1),
            percent,
        }),
        _ if percent > 0.0 => Some(ResumePoint {
            chapter: (((percent / 100.0) * chapter_count as f64).floor() as usize).min(chapter_count - 1),
            percent,
        }),
        _ => None,
    }
}
