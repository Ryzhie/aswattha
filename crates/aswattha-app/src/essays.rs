//! W108 — Input · Essays: Substack publications, Medium authors and tags, and
//! any RSS feed → their recent essays in the Input feed → a reader page with
//! the text on paper, a selection quoted into a stream (with the essay's
//! author + title as its locator), and a "build on this" synthesis.
//!
//! The subscriptions and the essay list live in the vault at
//! `.aswattha/input/essays.json`; the full text of an essay is cached at
//! `.aswattha/input/essays/<id>.json`. Feeds are fetched with the machine's
//! own connection (no API key): Substack hands the whole post in
//! `<content:encoded>`, Medium's feed too; when the feed only carries a
//! summary the page itself is fetched on open and its readable text kept.

use std::path::{Path, PathBuf};
use std::time::Duration;

use aswattha_core::ulid::now_ms;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{AppError, AppResult, AppState};

pub const ESSAYS_SCHEMA: u32 = 1;

const FEED_TIMEOUT: Duration = Duration::from_secs(25);
const PAGE_TIMEOUT: Duration = Duration::from_secs(25);
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) Aswattha/0.3 (personal reading feed)";
/// A feed body shorter than this is a summary, not the essay.
const FULL_TEXT_FLOOR: usize = 600;

fn default_schema() -> u32 {
    ESSAYS_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EssaySubscription {
    pub id: String,
    /// "substack" | "medium-author" | "medium-tag" | "rss"
    pub kind: String,
    #[serde(default)]
    pub name: String,
    /// The feed URL actually fetched.
    pub url: String,
    /// What the person pasted, kept for the settings list.
    #[serde(default)]
    pub input: String,
    pub added_at: i64,
    #[serde(default)]
    pub last_refreshed_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EssayEntry {
    pub id: String,
    pub subscription_id: String,
    #[serde(default)]
    pub source_name: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// `YYYY-MM-DD`.
    #[serde(default)]
    pub published: Option<String>,
    #[serde(default)]
    pub published_ts: Option<i64>,
    pub link: String,
    /// The feed's own summary, plain text, a line or two.
    #[serde(default)]
    pub summary: String,
    /// What the person wants from this essay, in their own line.
    #[serde(default)]
    pub intent: Option<String>,
    /// The writer's own "build on this" — what it makes them think or make.
    #[serde(default)]
    pub synthesis: Option<String>,
    #[serde(default)]
    pub read: bool,
    pub added_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct EssaysState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub subscriptions: Vec<EssaySubscription>,
    #[serde(default)]
    pub entries: Vec<EssayEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EssayRefreshResult {
    pub subscription_id: String,
    pub name: String,
    pub fetched: usize,
    pub added: usize,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EssaysRefresh {
    pub state: EssaysState,
    pub results: Vec<EssayRefreshResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EssayContent {
    pub essay_id: String,
    pub fetched_at: i64,
    /// Plain-text paragraphs, in reading order.
    pub paragraphs: Vec<String>,
    /// True when this is the whole essay; false when only the feed's summary is here.
    #[serde(default)]
    pub complete: bool,
    /// Plain words when the full text could not be fetched.
    #[serde(default)]
    pub note: Option<String>,
}

// ----- storage -------------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("essays.json")
}

pub fn content_dir(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("essays")
}

fn content_path(root: &Path, essay_id: &str) -> PathBuf {
    content_dir(root).join(format!("{essay_id}.json"))
}

pub fn load_state(root: &Path) -> EssaysState {
    let mut state: EssaysState = std::fs::read_to_string(store_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if state.schema == 0 {
        state.schema = ESSAYS_SCHEMA;
    }
    state
}

pub fn save_state(root: &Path, state: &EssaysState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn load_cached_content(root: &Path, essay_id: &str) -> Option<EssayContent> {
    let text = std::fs::read_to_string(content_path(root, essay_id)).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_content(root: &Path, content: &EssayContent) -> Result<(), String> {
    let dir = content_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let path = content_path(root, &content.essay_id);
    let text = serde_json::to_string(content).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn short_hash(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    let out = h.finalize();
    hex::encode(&out[..8])
}

// ----- what the person pastes ---------------------------------------------

/// Turn what was pasted into a feed: a Substack publication
/// (`name.substack.com`, `https://name.substack.com`, `name`), a Medium author
/// (`@user`, `medium.com/@user`) or tag (`tag: x`, `medium.com/tag/x`), or
/// any RSS/Atom address. Returns (kind, feed url, a name guessed from the address).
pub fn normalize_feed_input(input: &str) -> Result<(String, String, Option<String>), String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Paste a Substack or Medium link (or @handle), or any RSS address.".into());
    }
    let lower = raw.to_ascii_lowercase();

    // A Medium author handle: "@user" or medium.com/@user
    if let Some(rest) = raw.strip_prefix('@') {
        let handle = rest.split(['/', '?', '#', ' ']).next().unwrap_or("").trim();
        if handle.is_empty() {
            return Err("Paste a Substack or Medium link (or @handle), or any RSS address.".into());
        }
        return Ok((
            "medium-author".into(),
            format!("https://medium.com/feed/@{handle}"),
            Some(format!("@{handle}")),
        ));
    }
    if let Some(rest) = lower.strip_prefix("tag:") {
        let tag = rest.trim().split(['/', '?', '#', ' ']).next().unwrap_or("").trim();
        if tag.is_empty() {
            return Err("Put the tag after “tag:” — e.g. tag: philosophy.".into());
        }
        return Ok((
            "medium-tag".into(),
            format!("https://medium.com/feed/tag/{tag}"),
            Some(format!("Medium · {tag}")),
        ));
    }

    if lower.starts_with("http://") || lower.starts_with("https://") {
        let host = lower
            .split("://")
            .nth(1)
            .and_then(|r| r.split(['/', '?', '#']).next())
            .unwrap_or("");
        if host.ends_with("substack.com") {
            let pub_name = host.trim_end_matches(".substack.com").trim_start_matches("www.");
            return Ok((
                "substack".into(),
                format!("https://{host}/feed"),
                Some(pub_name.to_string()),
            ));
        }
        if host.ends_with("medium.com") {
            // medium.com/@user[/...] or medium.com/tag/x or /feed/...
            if let Some(at) = raw.find("/@") {
                let handle = raw[at + 1..].split(['/', '?', '#']).next().unwrap_or("");
                return Ok((
                    "medium-author".into(),
                    format!("https://medium.com/feed/{handle}"),
                    Some(handle.to_string()),
                ));
            }
            if let Some(at) = lower.find("/tag/") {
                let tag = raw[at + 5..].split(['/', '?', '#']).next().unwrap_or("");
                return Ok((
                    "medium-tag".into(),
                    format!("https://medium.com/feed/tag/{tag}"),
                    Some(format!("Medium · {tag}")),
                ));
            }
            // Already a feed of some kind — use it as it is.
            return Ok(("rss".into(), raw.to_string(), Some("Medium".into())));
        }
        // Any other address is taken as an RSS/Atom feed.
        return Ok(("rss".into(), raw.to_string(), None));
    }

    // Bare addresses: a Substack domain, or the publication's short name.
    if lower.contains("substack.com") {
        let host = lower.split(['/', '?', '#']).next().unwrap_or("").trim_end_matches('/');
        let pub_name = host.trim_end_matches(".substack.com").trim_start_matches("www.");
        return Ok((
            "substack".into(),
            format!("https://{host}/feed"),
            Some(pub_name.to_string()),
        ));
    }
    if raw.contains('.') || raw.contains('/') || raw.contains(' ') {
        return Err(format!(
            "“{raw}” is not a Substack or Medium link, an @handle or an RSS address."
        ));
    }
    // A plain word: the publication's Substack name (name.substack.com).
    Ok((
        "substack".into(),
        format!("https://{lower}.substack.com/feed"),
        Some(raw.to_string()),
    ))
}

// ----- reading a feed ------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FeedItem {
    pub guid: String,
    pub title: String,
    pub link: String,
    pub author: String,
    pub published_raw: String,
    pub summary_html: String,
    pub content_html: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedFeed {
    pub title: String,
    pub items: Vec<FeedItem>,
}

fn strip_cdata(s: &str) -> String {
    if !s.contains("<![CDATA[") {
        return s.to_string();
    }
    let mut out = String::new();
    let mut rest = s;
    while let Some(start) = rest.find("<![CDATA[") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 9..];
        match after.find("]]>") {
            Some(end) => {
                out.push_str(&after[..end]);
                rest = &after[end + 3..];
            }
            None => {
                out.push_str(after);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Decode the HTML/XML entities feeds actually use, named and numeric.
pub fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < s.len() {
        if bytes[i] == b'&' {
            let rest = &s[i..];
            let end = rest.find(';').filter(|e| *e <= 10);
            if let Some(end) = end {
                let name = &rest[1..end];
                let decoded: Option<String> = match name {
                    "amp" => Some("&".into()),
                    "lt" => Some("<".into()),
                    "gt" => Some(">".into()),
                    "quot" => Some("\"".into()),
                    "apos" => Some("'".into()),
                    "nbsp" => Some(" ".into()),
                    "ndash" => Some("–".into()),
                    "mdash" => Some("—".into()),
                    "hellip" => Some("…".into()),
                    "lsquo" => Some("‘".into()),
                    "rsquo" => Some("’".into()),
                    "ldquo" => Some("“".into()),
                    "rdquo" => Some("”".into()),
                    other => {
                        if let Some(hex) = other.strip_prefix("#x").or_else(|| other.strip_prefix("#X")) {
                            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32).map(|c| c.to_string())
                        } else if let Some(dec) = other.strip_prefix('#') {
                            dec.parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string())
                        } else {
                            None
                        }
                    }
                };
                if let Some(decoded) = decoded {
                    out.push_str(&decoded);
                    i += end + 1;
                    continue;
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn attr_value(open_tag: &str, key: &str) -> Option<String> {
    let lower = open_tag.to_ascii_lowercase();
    let needle = format!("{key}=");
    let mut from = 0;
    while let Some(rel) = lower[from..].find(&needle) {
        let at = from + rel;
        // The attribute name must begin at a boundary (space or start after tag name).
        let before = lower[..at].chars().last();
        if matches!(before, Some(c) if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':') {
            from = at + needle.len();
            continue;
        }
        let after = &open_tag[at + needle.len()..];
        let quote = after.chars().next()?;
        if quote == '"' || quote == '\'' {
            let rest = &after[1..];
            let end = rest.find(quote)?;
            return Some(decode_entities(&rest[..end]));
        }
        let end = after.find(|c: char| c.is_whitespace() || c == '>').unwrap_or(after.len());
        return Some(decode_entities(&after[..end]));
    }
    None
}

/// The inside of the first `<name …>…</name>` in `block` (attributes ignored).
fn tag_inner(block: &str, name: &str) -> Option<String> {
    let needle = format!("<{name}");
    let mut from = 0;
    while let Some(rel) = block[from..].find(&needle) {
        let at = from + rel;
        let after = &block[at + needle.len()..];
        let next = after.chars().next();
        let boundary = matches!(next, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('/'));
        if !boundary {
            from = at + needle.len();
            continue;
        }
        let open_end_rel = after.find('>')?;
        if after[..open_end_rel].trim_end().ends_with('/') {
            return Some(String::new());
        }
        let body_start = at + needle.len() + open_end_rel + 1;
        let close = format!("</{name}>");
        let close_rel = block[body_start..].find(&close)?;
        return Some(block[body_start..body_start + close_rel].to_string());
    }
    None
}

/// Every opening `<name …>` tag's attribute text in `block`.
fn open_tags(block: &str, name: &str) -> Vec<String> {
    let needle = format!("<{name}");
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(rel) = block[from..].find(&needle) {
        let at = from + rel;
        let after = &block[at + needle.len()..];
        let next = after.chars().next();
        from = at + needle.len();
        if !matches!(next, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('/')) {
            continue;
        }
        if let Some(gt) = after.find('>') {
            out.push(after[..gt].to_string());
            from = at + needle.len() + gt + 1;
        }
    }
    out
}

/// RSS `<link>url</link>` or Atom `<link rel="alternate" href="url"/>`.
fn item_link(block: &str) -> Option<String> {
    if let Some(inner) = tag_inner(block, "link") {
        let t = decode_entities(&strip_cdata(&inner)).trim().to_string();
        if t.starts_with("http") {
            return Some(t);
        }
    }
    for tag in open_tags(block, "link") {
        let rel = attr_value(&tag, "rel").unwrap_or_default();
        if rel == "self" || rel == "replies" || rel == "enclosure" || rel == "hub" {
            continue;
        }
        if let Some(href) = attr_value(&tag, "href") {
            if href.starts_with("http") {
                return Some(href);
            }
        }
    }
    None
}

fn item_guid(block: &str) -> String {
    for name in ["guid", "id"] {
        if let Some(inner) = tag_inner(block, name) {
            let t = decode_entities(&strip_cdata(&inner)).trim().to_string();
            if !t.is_empty() {
                return t;
            }
        }
    }
    String::new()
}

fn item_author(block: &str) -> String {
    for name in ["dc:creator", "creator"] {
        if let Some(inner) = tag_inner(block, name) {
            let t = collapse_ws(&decode_entities(&strip_cdata(&inner)));
            if !t.is_empty() {
                return t;
            }
        }
    }
    for name in ["author", "itunes:author"] {
        if let Some(inner) = tag_inner(block, name) {
            let decoded = decode_entities(&strip_cdata(&inner));
            if let Some(name_inner) = tag_inner(&decoded, "name") {
                let t = collapse_ws(&decode_entities(&strip_cdata(&name_inner)));
                if !t.is_empty() {
                    return t;
                }
            }
            // RSS <author>mail (Name)</author>
            let t = collapse_ws(&decoded);
            if let Some(start) = t.find('(') {
                if let Some(end) = t.rfind(')') {
                    if end > start + 1 {
                        return t[start + 1..end].trim().to_string();
                    }
                }
            }
            if !t.is_empty() && !t.contains('@') {
                return t;
            }
        }
    }
    String::new()
}

fn item_published(block: &str) -> String {
    for name in ["pubDate", "published", "updated", "dc:date"] {
        if let Some(inner) = tag_inner(block, name) {
            let t = collapse_ws(&decode_entities(&strip_cdata(&inner)));
            if !t.is_empty() {
                return t;
            }
        }
    }
    String::new()
}

fn item_summary(block: &str) -> String {
    for name in ["description", "summary"] {
        if let Some(inner) = tag_inner(block, name) {
            return decode_entities(&strip_cdata(&inner));
        }
    }
    String::new()
}

fn item_content(block: &str) -> String {
    for name in ["content:encoded", "content"] {
        if let Some(inner) = tag_inner(block, name) {
            if !inner.trim().is_empty() {
                return decode_entities(&strip_cdata(&inner));
            }
        }
    }
    String::new()
}

/// Parse an RSS 2.0 or Atom feed: its title and its items (newest first as the
/// feed orders them). No external XML crate: feeds are regular enough and the
/// tags are read by name.
pub fn parse_feed(xml: &str) -> ParsedFeed {
    let mut feed = ParsedFeed::default();

    // Channel title: the first <title> before the first item/entry.
    let first_item = ["<item", "<entry"]
        .iter()
        .filter_map(|n| xml.find(n))
        .min()
        .unwrap_or(xml.len());
    if let Some(inner) = tag_inner(&xml[..first_item], "title") {
        feed.title = collapse_ws(&decode_entities(&strip_cdata(&inner)));
    }

    // Items: walk both <item> and <entry> blocks in document order.
    let mut i = 0;
    while i < xml.len() {
        let rest = &xml[i..];
        let next_item = rest.find("<item");
        let next_entry = rest.find("<entry");
        let (at, tag, close) = match (next_item, next_entry) {
            (None, None) => break,
            (Some(a), None) => (a, "item", "</item>"),
            (None, Some(b)) => (b, "entry", "</entry>"),
            (Some(a), Some(b)) => {
                if a < b {
                    (a, "item", "</item>")
                } else {
                    (b, "entry", "</entry>")
                }
            }
        };
        let after = &rest[at + 1 + tag.len()..];
        // `<items>` is not an item.
        let boundary = matches!(after.chars().next(), Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r'));
        if !boundary {
            i += at + 1 + tag.len();
            continue;
        }
        let Some(end) = rest[at..].find(close) else {
            break;
        };
        let block = &rest[at..at + end];
        let link = item_link(block).unwrap_or_default();
        let guid = item_guid(block);
        if !link.is_empty() || !guid.is_empty() {
            feed.items.push(FeedItem {
                guid,
                title: tag_inner(block, "title")
                    .map(|t| collapse_ws(&decode_entities(&strip_cdata(&t))))
                    .unwrap_or_default(),
                link,
                author: item_author(block),
                published_raw: item_published(block),
                summary_html: item_summary(block),
                content_html: item_content(block),
            });
        }
        i += at + end + close.len();
    }
    feed
}

// ----- dates ---------------------------------------------------------------

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn month_number(name: &str) -> Option<i64> {
    let lower = name.to_ascii_lowercase();
    let key = lower.get(..3)?;
    Some(match key {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    })
}

fn hms(text: &str) -> (i64, i64, i64) {
    let parts: Vec<&str> = text.split(':').collect();
    if parts.len() < 2 {
        return (0, 0, 0);
    }
    let h = parts[0].parse::<i64>().unwrap_or(0);
    let m = parts[1].parse::<i64>().unwrap_or(0);
    let s = parts
        .get(2)
        .map(|x| x.trim_end_matches(|c: char| !c.is_ascii_digit()).parse::<i64>().unwrap_or(0))
        .unwrap_or(0);
    (h, m, s)
}

fn zone_offset(zone: &str) -> i64 {
    let z = zone.trim();
    if z.is_empty() || z.eq_ignore_ascii_case("gmt") || z.eq_ignore_ascii_case("utc") || z.eq_ignore_ascii_case("z") {
        return 0;
    }
    if z.eq_ignore_ascii_case("est") {
        return -5 * 3600;
    }
    if z.eq_ignore_ascii_case("edt") {
        return -4 * 3600;
    }
    if z.eq_ignore_ascii_case("pst") {
        return -8 * 3600;
    }
    if z.eq_ignore_ascii_case("pdt") {
        return -7 * 3600;
    }
    if z.eq_ignore_ascii_case("bst") {
        return 3600;
    }
    let sign = if z.starts_with('-') { -1 } else { 1 };
    let digits: String = z.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 4 {
        let h: i64 = digits[..2].parse().unwrap_or(0);
        let m: i64 = digits[2..].parse().unwrap_or(0);
        return sign * (h * 3600 + m * 60);
    }
    if digits.len() == 2 {
        return sign * digits.parse::<i64>().unwrap_or(0) * 3600;
    }
    0
}

/// RFC 822 (`Tue, 20 Dec 2026 10:00:00 GMT`) or ISO 8601
/// (`2026-12-20T10:00:00Z`) → (`YYYY-MM-DD`, seconds since the epoch).
pub fn parse_date(raw: &str) -> Option<(String, i64)> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    // ISO 8601: the date is the first ten characters.
    if raw.len() >= 10 && raw.as_bytes()[4] == b'-' && raw.as_bytes()[7] == b'-' {
        let (y, m, d) = (raw[0..4].parse::<i64>().ok()?, raw[5..7].parse::<i64>().ok()?, raw[8..10].parse::<i64>().ok()?);
        let mut ts = days_from_civil(y, m, d) * 86_400;
        if raw.len() >= 19 && &raw.as_bytes()[13..14] == b":" {
            let (h, mi, s) = hms(&raw[11..19]);
            ts += h * 3600 + mi * 60 + s;
            let zone = raw[19..].trim();
            if zone.ends_with('Z') || zone.ends_with('z') {
                // already UTC
            } else if !zone.is_empty() {
                ts -= zone_offset(zone);
            }
        }
        return Some((format!("{y:04}-{m:02}-{d:02}"), ts));
    }
    // RFC 822: "Tue, 20 Dec 2026 10:00:00 GMT" (the weekday may be absent).
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    let day_idx = tokens.iter().position(|t| {
        let d = t.trim_end_matches(',');
        d.len() <= 2 && d.chars().all(|c| c.is_ascii_digit()) && !d.is_empty()
    })?;
    let day: i64 = tokens[day_idx].trim_end_matches(',').parse().ok()?;
    let month = month_number(tokens.get(day_idx + 1)?)?;
    let year: i64 = tokens.get(day_idx + 2)?.trim_end_matches(',').parse().ok()?;
    let year = if year < 100 { year + 2000 } else { year };
    let mut ts = days_from_civil(year, month, day) * 86_400;
    let mut zone = "";
    if let Some(time) = tokens.get(day_idx + 3) {
        if time.contains(':') {
            let (h, mi, s) = hms(time);
            ts += h * 3600 + mi * 60 + s;
            zone = tokens.get(day_idx + 4).copied().unwrap_or("");
        }
    }
    ts -= zone_offset(zone);
    Some((format!("{year:04}-{month:02}-{day:02}"), ts))
}

// ----- HTML → text ---------------------------------------------------------

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Remove `<name …>…</name>` blocks (script, style, nav …) — not nested.
fn remove_blocks(html: &str, names: &[&str]) -> String {
    let mut out = html.to_string();
    for name in names {
        let open = format!("<{name}");
        let close = format!("</{name}>");
        let mut from = 0;
        loop {
            let lower = out.to_ascii_lowercase();
            let Some(rel) = lower[from..].find(&open) else { break };
            let at = from + rel;
            let after = out[at + open.len()..].chars().next();
            let boundary = matches!(after, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('/'));
            if !boundary {
                from = at + open.len();
                continue;
            }
            let Some(gt_rel) = out[at..].find('>') else { break };
            let body_start = at + gt_rel + 1;
            let Some(cr) = out[body_start..].to_ascii_lowercase().find(&close) else {
                out.truncate(at);
                break;
            };
            let end = body_start + cr + close.len();
            out.replace_range(at..end, " ");
        }
    }
    out
}

/// Turn the inside of an HTML fragment into plain-text paragraphs.
pub fn html_paragraphs(html: &str) -> Vec<String> {
    let mut s = remove_blocks(html, &["script", "style", "noscript", "template"]);
    // Comments
    while let Some(start) = s.find("<!--") {
        match s[start..].find("-->") {
            Some(end) => s.replace_range(start..start + end + 3, " "),
            None => {
                s.truncate(start);
                break;
            }
        }
    }
    // Block boundaries → newlines.
    let lower = s.to_ascii_lowercase();
    let mut marked = String::with_capacity(s.len());
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < s.len() {
        if bytes[i] == b'<' {
            if let Some(gt) = lower[i..].find('>') {
                let tag = &lower[i + 1..i + gt];
                let name = tag
                    .trim_start_matches('/')
                    .split(|c: char| c.is_whitespace() || c == '/' || c == '>')
                    .next()
                    .unwrap_or("");
                let is_block = matches!(
                    name,
                    "p" | "div" | "br" | "li" | "ul" | "ol" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote"
                        | "pre" | "tr" | "table" | "section" | "article" | "figure" | "figcaption" | "hr"
                );
                if is_block {
                    marked.push('\n');
                }
                i += gt + 1;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        marked.push(ch);
        i += ch.len_utf8();
    }
    let decoded = decode_entities(&marked);
    decoded
        .split('\n')
        .map(collapse_ws)
        .filter(|line| !line.is_empty())
        .collect()
}

/// A one-clause plain summary from a feed's HTML summary.
pub fn summary_line_from_html(html: &str) -> String {
    let paras = html_paragraphs(html);
    let joined = paras.join(" ");
    if joined.chars().count() <= 300 {
        return joined;
    }
    let short: String = joined.chars().take(280).collect();
    let cut = short.rfind(' ').map(|i| short[..i].to_string()).unwrap_or(short);
    format!("{}…", cut.trim_end_matches(['.', ',', ';']))
}

/// The readable body of a web page: drop the chrome, prefer an `<article>`,
/// and keep its paragraphs.
pub fn readable_paragraphs(html: &str) -> Vec<String> {
    let cleaned = remove_blocks(
        html,
        &["script", "style", "nav", "header", "footer", "aside", "form", "svg", "noscript", "template", "figure"],
    );
    let lower = cleaned.to_ascii_lowercase();
    let candidate = if let Some(at) = lower.find("<article") {
        let end = lower[at..].rfind("</article>").unwrap_or(lower.len() - at);
        html_paragraphs(&cleaned[at..at + end])
    } else {
        Vec::new()
    };
    let chars: usize = candidate.iter().map(|p| p.len()).sum();
    if chars >= 200 {
        return candidate;
    }
    // A thin <article>: fall back to the whole cleaned page.
    html_paragraphs(&cleaned)
}

// ----- the network ---------------------------------------------------------

pub(crate) fn http_get(url: &str, accept: &str, timeout: Duration) -> Result<String, String> {
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .build()
        .new_agent();
    let mut resp = match agent.get(url).header("User-Agent", USER_AGENT).header("Accept", accept).call() {
        Ok(r) => r,
        Err(ureq::Error::StatusCode(code)) => {
            return Err(match code {
                404 => "the page was not found (HTTP 404)".to_string(),
                401 | 403 => format!("the site refused the fetch (HTTP {code})"),
                429 => "the site is rate-limiting requests right now (HTTP 429) — try again in a little while".to_string(),
                other => format!("the site answered HTTP {other}"),
            })
        }
        Err(ureq::Error::HostNotFound) => return Err("could not find that site — check the address".to_string()),
        Err(e) => return Err(format!("could not reach the site — check the connection ({e})")),
    };
    let body = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("could not read the reply ({e})"))?;
    Ok(body)
}

pub fn fetch_feed(url: &str) -> Result<ParsedFeed, String> {
    let text = http_get(url, "application/rss+xml, application/atom+xml, application/xml, text/xml, */*", FEED_TIMEOUT)?;
    let feed = parse_feed(&text);
    if feed.items.is_empty() {
        return Err("The address answered, but it is not a feed with entries.".to_string());
    }
    Ok(feed)
}

fn fetch_page_paragraphs(url: &str) -> Result<Vec<String>, String> {
    let html = http_get(url, "text/html, application/xhtml+xml, */*", PAGE_TIMEOUT)?;
    Ok(readable_paragraphs(&html))
}

fn host_of(url: &str) -> String {
    url.split("://")
        .nth(1)
        .and_then(|r| r.split(['/', '?', '#']).next())
        .unwrap_or(url)
        .trim_start_matches("www.")
        .to_string()
}

fn pretty_name(guess: &str) -> String {
    let g = guess.trim_start_matches("www.").trim();
    if g.is_empty() {
        return g.to_string();
    }
    g.to_string()
}

// ----- state transitions ---------------------------------------------------

fn entry_id_for(item: &FeedItem) -> String {
    let key = if !item.link.is_empty() {
        item.link.clone()
    } else if !item.guid.is_empty() {
        item.guid.clone()
    } else {
        format!("{}|{}", item.title, item.published_raw)
    };
    short_hash(key.trim_end_matches('/'))
}

fn content_from_item(item: &FeedItem, fallbacks: &[&str]) -> EssayContent {
    let mut paragraphs = html_paragraphs(&item.content_html);
    let mut complete = !paragraphs.is_empty();
    if complete {
        let chars: usize = paragraphs.iter().map(|p| p.len()).sum();
        if chars < FULL_TEXT_FLOOR {
            complete = false;
        }
    }
    if !complete {
        paragraphs = html_paragraphs(&item.summary_html);
        if paragraphs.is_empty() {
            for f in fallbacks {
                if !f.is_empty() {
                    paragraphs.push((*f).to_string());
                }
            }
        }
    }
    EssayContent {
        essay_id: String::new(),
        fetched_at: now_ms(),
        paragraphs,
        complete,
        note: None,
    }
}

fn upsert_entries(
    root: &Path,
    state: &mut EssaysState,
    sub: &EssaySubscription,
    feed_title: &str,
    items: &[FeedItem],
    now: i64,
) -> usize {
    let mut added = 0;
    for item in items {
        let id = entry_id_for(item);
        if id.is_empty() {
            continue;
        }
        let summary = summary_line_from_html(if !item.summary_html.is_empty() {
            &item.summary_html
        } else {
            &item.content_html
        });
        let (published, published_ts) = match parse_date(&item.published_raw) {
            Some((date, ts)) => (Some(date), Some(ts)),
            None => (None, None),
        };
        let author = if item.author.is_empty() {
            String::new()
        } else {
            item.author.clone()
        };
        if let Some(existing) = state.entries.iter_mut().find(|e| e.id == id) {
            existing.title = if item.title.is_empty() { existing.title.clone() } else { item.title.clone() };
            existing.subscription_id = sub.id.clone();
            existing.source_name = if feed_title.is_empty() { sub.name.clone() } else { feed_title.to_string() };
            if !author.is_empty() {
                existing.author = author;
            }
            if published.is_some() {
                existing.published = published;
                existing.published_ts = published_ts;
            }
            if !summary.is_empty() {
                existing.summary = summary;
            }
            if existing.link.is_empty() {
                existing.link = item.link.clone();
            }
            existing.updated_at = now;
        } else {
            state.entries.push(EssayEntry {
                id: id.clone(),
                subscription_id: sub.id.clone(),
                source_name: if feed_title.is_empty() { sub.name.clone() } else { feed_title.to_string() },
                title: if item.title.is_empty() { "Untitled".to_string() } else { item.title.clone() },
                author,
                published,
                published_ts,
                link: item.link.clone(),
                summary: summary.clone(),
                intent: None,
                synthesis: None,
                read: false,
                added_at: now,
                updated_at: now,
            });
            added += 1;
        }
        // Keep the full text the feed carried: a Substack or Medium feed gives
        // the whole post in content:encoded. Never overwrite a text already kept.
        if load_cached_content(root, &id).is_none() {
            let mut content = content_from_item(item, &[item.title.as_str()]);
            content.essay_id = id.clone();
            let _ = save_content(root, &content);
        }
    }
    added
}

fn subscription_id(url: &str) -> String {
    format!("s-{}", short_hash(url.trim_end_matches('/')))
}

impl AppState {
    fn essays_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn essays_state(&self) -> AppResult<EssaysState> {
        Ok(load_state(&self.essays_root()?))
    }

    /// Add a publication / author / tag / feed: fetched now, so it is only
    /// added when the feed actually answered.
    pub fn essays_add_subscription(&self, input: &str) -> AppResult<EssaysState> {
        let root = self.essays_root()?;
        let (kind, url, guess) = normalize_feed_input(input).map_err(AppError::Invalid)?;
        let feed = fetch_feed(&url).map_err(AppError::Invalid)?;
        let now = now_ms();
        let mut state = load_state(&root);
        let id = subscription_id(&url);
        let name = if feed.title.is_empty() {
            guess.map(|g| pretty_name(&g)).filter(|n| !n.is_empty()).unwrap_or_else(|| host_of(&url))
        } else {
            feed.title.clone()
        };
        let idx = state.subscriptions.iter().position(|s| s.id == id || s.url == url);
        let sub = match idx {
            Some(i) => {
                let s = &mut state.subscriptions[i];
                s.url = url.clone();
                s.name = name.clone();
                s.kind = kind.clone();
                s.input = input.trim().to_string();
                s.last_refreshed_at = Some(now);
                s.last_error = None;
                s.clone()
            }
            None => {
                let s = EssaySubscription {
                    id: id.clone(),
                    kind: kind.clone(),
                    name: name.clone(),
                    url: url.clone(),
                    input: input.trim().to_string(),
                    added_at: now,
                    last_refreshed_at: Some(now),
                    last_error: None,
                };
                state.subscriptions.push(s.clone());
                s
            }
        };
        upsert_entries(&root, &mut state, &sub, &name, &feed.items, now);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Drop a subscription, its essays, and their kept texts.
    pub fn essays_remove_subscription(&self, subscription: &str) -> AppResult<EssaysState> {
        let root = self.essays_root()?;
        let mut state = load_state(&root);
        let gone: Vec<String> = state
            .entries
            .iter()
            .filter(|e| e.subscription_id == subscription)
            .map(|e| e.id.clone())
            .collect();
        state.subscriptions.retain(|s| s.id != subscription);
        state.entries.retain(|e| e.subscription_id != subscription);
        for id in gone {
            let _ = std::fs::remove_file(content_path(&root, &id));
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Refresh every subscription (or one): fetch the feed, merge the new
    /// essays in, keep everything already there when a fetch fails.
    pub fn essays_refresh(&self, subscription: Option<String>) -> AppResult<EssaysRefresh> {
        let root = self.essays_root()?;
        let now = now_ms();
        let snapshot = load_state(&root);
        let targets: Vec<EssaySubscription> = snapshot
            .subscriptions
            .iter()
            .filter(|s| subscription.as_deref().map(|id| id == s.id).unwrap_or(true))
            .cloned()
            .collect();
        let mut results = Vec::new();
        let mut updates: Vec<(String, Result<ParsedFeed, String>)> = Vec::new();
        for s in &targets {
            let fetched = fetch_feed(&s.url);
            results.push(EssayRefreshResult {
                subscription_id: s.id.clone(),
                name: s.name.clone(),
                fetched: fetched.as_ref().map(|f| f.items.len()).unwrap_or(0),
                added: 0,
                error: fetched.as_ref().err().cloned(),
            });
            updates.push((s.id.clone(), fetched));
        }
        let mut state = load_state(&root);
        for (idx, (sid, fetched)) in updates.into_iter().enumerate() {
            let Some(sub) = state.subscriptions.iter_mut().find(|s| s.id == sid) else {
                continue;
            };
            match fetched {
                Ok(feed) => {
                    if !feed.title.is_empty() {
                        sub.name = feed.title.clone();
                    }
                    sub.last_refreshed_at = Some(now);
                    sub.last_error = None;
                    let sub_now = sub.clone();
                    let added = upsert_entries(&root, &mut state, &sub_now, &sub_now.name, &feed.items, now);
                    if let Some(r) = results.get_mut(idx) {
                        r.added = added;
                        r.name = sub_now.name;
                    }
                }
                Err(e) => {
                    sub.last_error = Some(e);
                }
            }
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(EssaysRefresh { state, results })
    }

    /// The full text of an essay: the feed's own full text when it carried
    /// one, otherwise the page fetched once on open and kept in the vault.
    pub fn essays_content(&self, essay_id: &str) -> AppResult<EssayContent> {
        let root = self.essays_root()?;
        let id = essay_id.trim();
        if id.is_empty() {
            return Err(AppError::Invalid("an essay id is required".into()));
        }
        let cached = load_cached_content(&root, id);
        if let Some(c) = &cached {
            if c.complete {
                return Ok(c.clone());
            }
        }
        let state = load_state(&root);
        let Some(entry) = state.entries.iter().find(|e| e.id == id) else {
            return Err(AppError::Invalid(
                "That essay is no longer in the feed — it may have been removed with its source.".into(),
            ));
        };
        if entry.link.is_empty() {
            return Err(AppError::Invalid("That essay has no link to fetch its text from.".into()));
        }
        match fetch_page_paragraphs(&entry.link) {
            Ok(paragraphs) if !paragraphs.is_empty() => {
                let content = EssayContent {
                    essay_id: id.to_string(),
                    fetched_at: now_ms(),
                    paragraphs,
                    complete: true,
                    note: None,
                };
                let _ = save_content(&root, &content);
                Ok(content)
            }
            Ok(_) => match cached {
                Some(mut c) if !c.paragraphs.is_empty() => {
                    c.note = Some("The page carried no readable text — showing what the feed sent.".into());
                    Ok(c)
                }
                _ => Err(AppError::Invalid("The page carried no readable text.".into())),
            },
            Err(e) => {
                let note = format!("Could not fetch the full text — {e}.");
                match cached {
                    Some(mut c) if !c.paragraphs.is_empty() => {
                        c.note = Some(note);
                        Ok(c)
                    }
                    _ => Err(AppError::Invalid(note)),
                }
            }
        }
    }

    pub fn essays_set_intent(&self, essay_id: &str, intent: Option<&str>) -> AppResult<EssayEntry> {
        let root = self.essays_root()?;
        let mut state = load_state(&root);
        let next = intent.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let now = now_ms();
        let entry = state
            .entries
            .iter_mut()
            .find(|e| e.id == essay_id)
            .ok_or_else(|| AppError::Invalid(format!("essay not found: {essay_id}")))?;
        entry.intent = next;
        entry.updated_at = now;
        let out = entry.clone();
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(out)
    }

    pub fn essays_set_synthesis(&self, essay_id: &str, synthesis: Option<&str>) -> AppResult<EssayEntry> {
        let root = self.essays_root()?;
        let mut state = load_state(&root);
        let next = synthesis.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let now = now_ms();
        let entry = state
            .entries
            .iter_mut()
            .find(|e| e.id == essay_id)
            .ok_or_else(|| AppError::Invalid(format!("essay not found: {essay_id}")))?;
        entry.synthesis = next;
        entry.updated_at = now;
        let out = entry.clone();
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(out)
    }

    pub fn essays_set_read(&self, essay_id: &str, read: bool) -> AppResult<EssayEntry> {
        let root = self.essays_root()?;
        let mut state = load_state(&root);
        let now = now_ms();
        let entry = state
            .entries
            .iter_mut()
            .find(|e| e.id == essay_id)
            .ok_or_else(|| AppError::Invalid(format!("essay not found: {essay_id}")))?;
        entry.read = read;
        entry.updated_at = now;
        let out = entry.clone();
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RSS_FIXTURE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>The Marginalian</title>
    <link>https://www.themarginalian.org</link>
    <description>Essays on what it means to live.</description>
    <item>
      <title>The Universe in a Grain of Sand &amp; Other Small Wonders</title>
      <link>https://www.themarginalian.org/2026/12/18/wonders/</link>
      <guid isPermaLink="false">https://www.themarginalian.org/?p=50121</guid>
      <dc:creator><![CDATA[Maria Popova]]></dc:creator>
      <pubDate>Fri, 18 Dec 2026 14:30:00 +0000</pubDate>
      <description><![CDATA[<p>A short look at <em>the small</em>.</p>]]></description>
      <content:encoded><![CDATA[<p>First paragraph of the essay, with a <em>little</em> emphasis.</p><p>Second paragraph runs on &mdash; and carries a question: what is a grain of sand?</p><blockquote><p>A quote inside the piece.</p></blockquote><p>Third paragraph closes it out, still talking about wonder &amp; attention.</p><p>Fourth paragraph adds a little more length so the whole thing reads like an essay rather than a note — fragments, light, the ordinary made immense, the way a single afternoon can hold a life.</p><p>Fifth paragraph goes on at a walking pace, the way these pieces do, because the point of an essay is to take the reader somewhere by hand and not by headline: sand, sea glass, the moon in a window, a line of poetry remembered decades after the book went back to the shelf and the shelf was given away.</p>]]></content:encoded>
    </item>
    <item>
      <title>A second piece</title>
      <link>https://www.themarginalian.org/2026/12/01/second/</link>
      <dc:creator>Maria Popova</dc:creator>
      <pubDate>Tue, 01 Dec 2026 09:00:00 +0000</pubDate>
      <description>A one line summary.</description>
    </item>
  </channel>
</rss>"#;

    const ATOM_FIXTURE: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example Notes</title>
  <entry>
    <title>An atom entry</title>
    <link rel="alternate" type="text/html" href="https://example.com/atom-entry"/>
    <id>tag:example.com,2026:entry-1</id>
    <published>2026-11-20T08:15:00Z</published>
    <author><name>Ada Example</name></author>
    <summary>Short atom summary.</summary>
    <content type="html">&lt;p&gt;An atom content paragraph.&lt;/p&gt;</content>
  </entry>
</feed>"#;

    #[test]
    fn feed_input_normalises_substack_medium_and_rss() {
        assert_eq!(
            normalize_feed_input("https://thefp.substack.com").unwrap().1,
            "https://thefp.substack.com/feed"
        );
        assert_eq!(
            normalize_feed_input("https://thefp.substack.com/p/some-post").unwrap().1,
            "https://thefp.substack.com/feed"
        );
        assert_eq!(
            normalize_feed_input("thefp.substack.com").unwrap().1,
            "https://thefp.substack.com/feed"
        );
        assert_eq!(
            normalize_feed_input("thefp").unwrap().1,
            "https://thefp.substack.com/feed"
        );
        assert_eq!(
            normalize_feed_input("@davidperell").unwrap().1,
            "https://medium.com/feed/@davidperell"
        );
        assert_eq!(
            normalize_feed_input("https://medium.com/@davidperell/some-essay-123").unwrap().1,
            "https://medium.com/feed/@davidperell"
        );
        assert_eq!(
            normalize_feed_input("tag: philosophy").unwrap().1,
            "https://medium.com/feed/tag/philosophy"
        );
        assert_eq!(
            normalize_feed_input("https://medium.com/tag/writing").unwrap().1,
            "https://medium.com/feed/tag/writing"
        );
        assert_eq!(
            normalize_feed_input("https://www.themarginalian.org/feed/").unwrap().1,
            "https://www.themarginalian.org/feed/"
        );
        assert!(normalize_feed_input("not a link at all").is_err());
        assert!(normalize_feed_input("   ").is_err());
    }

    #[test]
    fn rss_feed_parses_title_items_author_dates_and_content() {
        let feed = parse_feed(RSS_FIXTURE);
        assert_eq!(feed.title, "The Marginalian");
        assert_eq!(feed.items.len(), 2);
        let first = &feed.items[0];
        assert_eq!(first.title, "The Universe in a Grain of Sand & Other Small Wonders");
        assert_eq!(first.link, "https://www.themarginalian.org/2026/12/18/wonders/");
        assert_eq!(first.author, "Maria Popova");
        assert_eq!(first.published_raw, "Fri, 18 Dec 2026 14:30:00 +0000");
        let (date, ts) = parse_date(&first.published_raw).unwrap();
        assert_eq!(date, "2026-12-18");
        assert_eq!(ts, 1_797_604_200);
        let paras = html_paragraphs(&first.content_html);
        assert_eq!(paras.len(), 6);
        assert!(paras[0].starts_with("First paragraph of the essay"));
        assert!(paras[1].contains("runs on — and carries a question"));
        assert_eq!(paras[2], "A quote inside the piece.");
        assert_eq!(summary_line_from_html(&first.summary_html), "A short look at the small.");

        let second = &feed.items[1];
        assert_eq!(second.author, "Maria Popova");
        assert!(second.content_html.is_empty());
        assert_eq!(summary_line_from_html(&second.summary_html), "A one line summary.");
        let (date2, _) = parse_date(&second.published_raw).unwrap();
        assert_eq!(date2, "2026-12-01");
    }

    #[test]
    fn atom_feed_parses_links_authors_and_dates() {
        let feed = parse_feed(ATOM_FIXTURE);
        assert_eq!(feed.title, "Example Notes");
        assert_eq!(feed.items.len(), 1);
        let e = &feed.items[0];
        assert_eq!(e.title, "An atom entry");
        assert_eq!(e.link, "https://example.com/atom-entry");
        assert_eq!(e.author, "Ada Example");
        assert_eq!(e.guid, "tag:example.com,2026:entry-1");
        let (date, ts) = parse_date(&e.published_raw).unwrap();
        assert_eq!(date, "2026-11-20");
        assert_eq!(ts, 1_795_162_500);
        assert_eq!(html_paragraphs(&e.content_html), vec!["An atom content paragraph.".to_string()]);
        assert_eq!(summary_line_from_html(&e.summary_html), "Short atom summary.");
    }

    #[test]
    fn readable_page_keeps_the_article_and_drops_the_chrome() {
        let page = "<html><head><title>x</title><style>.a{color:red}</style></head><body>\
<nav><p>Home</p><p>About</p></nav>\
<header><p>Site header</p></header>\
<article><h1>The Title</h1><p>First real paragraph of the essay, long enough to matter.</p>\
<p>Second real paragraph, with an &amp; and &ldquo;quotes&rdquo;.</p><script>var x = 1;</script></article>\
<footer><p>Copyright</p></footer></body></html>";
        let paras = readable_paragraphs(page);
        assert!(paras.contains(&"First real paragraph of the essay, long enough to matter.".to_string()));
        assert!(paras.contains(&"Second real paragraph, with an & and “quotes”.".to_string()));
        assert!(!paras.join(" ").contains("Site header"));
        assert!(!paras.join(" ").contains("Copyright"));
        assert!(!paras.join(" ").contains("var x"));
    }

    #[test]
    fn store_round_trips_and_keeps_intent_synthesis_and_read() {
        let dir = std::env::temp_dir().join(format!("aswattha-essays-test-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = EssaysState::default();
        state.subscriptions.push(EssaySubscription {
            id: "s-1".into(),
            kind: "substack".into(),
            name: "The FP".into(),
            url: "https://thefp.substack.com/feed".into(),
            input: "thefp.substack.com".into(),
            added_at: 1,
            last_refreshed_at: None,
            last_error: None,
        });
        state.entries.push(EssayEntry {
            id: "e-1".into(),
            subscription_id: "s-1".into(),
            source_name: "The FP".into(),
            title: "One".into(),
            author: "Someone".into(),
            published: Some("2026-12-18".into()),
            published_ts: Some(1_797_757_800),
            link: "https://thefp.substack.com/p/one".into(),
            summary: "A line.".into(),
            intent: Some("what it says about attention".into()),
            synthesis: Some("build a note on this".into()),
            read: true,
            added_at: 1,
            updated_at: 1,
        });
        save_state(&dir, &state).unwrap();
        let back = load_state(&dir);
        assert_eq!(back.schema, ESSAYS_SCHEMA);
        assert_eq!(back.subscriptions.len(), 1);
        assert_eq!(back.entries[0].intent.as_deref(), Some("what it says about attention"));
        assert_eq!(back.entries[0].synthesis.as_deref(), Some("build a note on this"));
        assert!(back.entries[0].read);

        let content = EssayContent {
            essay_id: "e-1".into(),
            fetched_at: 2,
            paragraphs: vec!["Hello.".into(), "World.".into()],
            complete: true,
            note: None,
        };
        save_content(&dir, &content).unwrap();
        assert_eq!(load_cached_content(&dir, "e-1"), Some(content));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_merges_new_items_and_keeps_the_persons_marks() {
        let dir = std::env::temp_dir().join(format!("aswattha-essays-upsert-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let sub = EssaySubscription {
            id: "s-1".into(),
            kind: "substack".into(),
            name: "The FP".into(),
            url: "https://thefp.substack.com/feed".into(),
            input: "thefp".into(),
            added_at: 1,
            last_refreshed_at: None,
            last_error: None,
        };
        let mut state = EssaysState::default();
        let feed = parse_feed(RSS_FIXTURE);
        assert_eq!(upsert_entries(&dir, &mut state, &sub, "The Marginalian", &feed.items, 10), 2);
        state.entries[0].intent = Some("keep me".into());
        state.entries[0].read = true;
        // The same feed again: nothing new, the marks stay.
        assert_eq!(upsert_entries(&dir, &mut state, &sub, "The Marginalian", &feed.items, 20), 0);
        assert_eq!(state.entries.len(), 2);
        assert_eq!(state.entries[0].intent.as_deref(), Some("keep me"));
        assert!(state.entries[0].read);
        // The first essay's full text was kept from the feed; the second had only a summary.
        let first = load_cached_content(&dir, &state.entries[0].id).unwrap();
        assert!(first.complete);
        assert!(first.paragraphs.len() >= 4);
        let second = load_cached_content(&dir, &state.entries[1].id).unwrap();
        assert!(!second.complete);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Live check (manual: `--ignored --nocapture`): a real Substack feed
    /// answers, parses, and carries the full post text.
    #[test]
    #[ignore]
    fn live_fetch_a_substack_feed() {
        let (kind, url, _) = normalize_feed_input("https://astralcodexten.substack.com").unwrap();
        assert_eq!(kind, "substack");
        let feed = fetch_feed(&url).expect("substack feed");
        eprintln!("feed {:?} items {}", feed.title, feed.items.len());
        assert!(!feed.items.is_empty());
        assert!(!feed.title.is_empty());
        let first = &feed.items[0];
        eprintln!("first {:?} by {:?} {:?}", first.title, first.author, first.published_raw);
        let paras = html_paragraphs(&first.content_html);
        eprintln!("paragraphs {}", paras.len());
        assert!(!paras.is_empty());
        assert!(paras.iter().map(|p| p.len()).sum::<usize>() > 600);
    }
}
