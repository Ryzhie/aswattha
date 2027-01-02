//! W111 — Internet: the internet inside Aswattha. The surface is a reader:
//! an address bar that reads a page (fetched with the machine's own
//! connection, stripped to readable text by the essays pipeline and shown on
//! a paper page), a search that lists DuckDuckGo's results, and a shelf of
//! kept pages in the vault at `.aswattha/input/web.json`.
//!
//! Nothing here phones home, asks for a key or stores an account: a page is
//! fetched only when the person asks for it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use aswattha_core::ulid::now_ms;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::essays::{decode_entities, html_paragraphs, http_get, readable_paragraphs};
use crate::{AppError, AppResult, AppState};

pub const WEB_SCHEMA: u32 = 1;

const PAGE_TIMEOUT: Duration = Duration::from_secs(25);
const SEARCH_TIMEOUT: Duration = Duration::from_secs(25);
/// The search endpoint: DuckDuckGo's plain HTML page, no key and no account.
pub const SEARCH_ENDPOINT: &str = "https://html.duckduckgo.com/html/";

fn default_schema() -> u32 {
    WEB_SCHEMA
}

/// A page read in the surface: where it came from, its title and its
/// readable paragraphs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebPage {
    pub url: String,
    pub title: String,
    pub domain: String,
    pub paragraphs: Vec<String>,
    pub fetched_at: i64,
}

/// One result row from a search.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SearchHit {
    pub title: String,
    pub url: String,
    pub domain: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SearchResults {
    pub query: String,
    pub hits: Vec<SearchHit>,
    pub fetched_at: i64,
}

/// A kept page on the shelf: the address and title, the text as it was read,
/// and one line for what the person wants from it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebEntry {
    pub id: String,
    pub url: String,
    pub title: String,
    pub domain: String,
    #[serde(default)]
    pub intent: Option<String>,
    #[serde(default)]
    pub paragraphs: Vec<String>,
    pub saved_at: i64,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub entries: Vec<WebEntry>,
}

/// What the surface hands over when a page is kept.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct KeepInput {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub paragraphs: Vec<String>,
}

// ----- the address bar -----------------------------------------------------

fn has_scheme(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// True when the address bar text is a web address rather than a search.
pub fn looks_like_address(input: &str) -> bool {
    let s = input.trim();
    if s.is_empty() || s.split_whitespace().count() > 1 {
        return false;
    }
    if has_scheme(s) {
        return true;
    }
    if s.contains("://") {
        return false;
    }
    let host = s.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit('@').next().unwrap_or(host);
    let hostname = host.split(':').next().unwrap_or(host);
    if hostname.eq_ignore_ascii_case("localhost") {
        return true;
    }
    // A dotted name with a believable suffix (`example.com`, `docs.rs/x`).
    match host.rsplit_once('.') {
        Some((name, tld)) => {
            !name.is_empty()
                && tld.len() >= 2
                && tld.chars().all(|c| c.is_ascii_alphanumeric())
                && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
        }
        None => false,
    }
}

/// The address to fetch for what was typed: adds `https://` when it was left
/// off, and refuses anything that is not a web address.
pub fn normalize_address(input: &str) -> Result<String, String> {
    let s = input.trim();
    if s.is_empty() {
        return Err("Type a web address or a search.".to_string());
    }
    if s.split_whitespace().count() > 1 {
        return Err("That looks like a search, not an address.".to_string());
    }
    if !has_scheme(s) {
        if s.contains("://") {
            return Err("Only web addresses can be opened here.".to_string());
        }
        if !looks_like_address(s) {
            return Err("Type a full web address, like example.com.".to_string());
        }
        let with_scheme = format!("https://{s}");
        return normalize_address(&with_scheme);
    }
    let rest = s.split_once("://").map(|(_, r)| r).unwrap_or("");
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() {
        return Err("That address has no site name in it.".to_string());
    }
    Ok(s.to_string())
}

/// The site's name as a page shows it: the host without `www.`.
pub fn domain_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit('@').next().unwrap_or(host);
    host.trim_start_matches("www.").to_ascii_lowercase()
}

// ----- the page ------------------------------------------------------------

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The page's own `<title>`, or its first heading when it has none.
pub fn html_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(at) = lower.find("<title") {
        if let Some(gt) = lower[at..].find('>') {
            let start = at + gt + 1;
            if let Some(end) = lower[start..].find("</title>") {
                let title = collapse(&decode_entities(&html[start..start + end]));
                if !title.is_empty() {
                    return title;
                }
            }
        }
    }
    if let Some(at) = lower.find("<h1") {
        if let Some(gt) = lower[at..].find('>') {
            let start = at + gt + 1;
            if let Some(end) = lower[start..].find("</h1>") {
                let heading = html_paragraphs(&html[start..start + end]).join(" ");
                if !heading.is_empty() {
                    return heading;
                }
            }
        }
    }
    String::new()
}

/// Turn a fetched document into a page: its title, and its readable text
/// (the essays pipeline: chrome dropped, `<article>` preferred).
pub fn page_from_html(url: &str, html: &str) -> WebPage {
    let domain = domain_of(url);
    let mut title = html_title(html);
    if title.is_empty() {
        title = domain.clone();
    }
    let paragraphs: Vec<String> = readable_paragraphs(html)
        .into_iter()
        .filter(|p| p.chars().any(|c| c.is_alphanumeric()))
        .collect();
    WebPage {
        url: url.to_string(),
        title,
        domain,
        paragraphs,
        fetched_at: now_ms(),
    }
}

pub fn fetch_page(url: &str) -> Result<WebPage, String> {
    let clean = normalize_address(url)?;
    let html = http_get(&clean, "text/html, application/xhtml+xml, */*", PAGE_TIMEOUT)?;
    let page = page_from_html(&clean, &html);
    if page.paragraphs.is_empty() {
        return Err("That page gave no readable text — open it in your browser instead.".to_string());
    }
    Ok(page)
}

// ----- search --------------------------------------------------------------

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query_param(href: &str, key: &str) -> Option<String> {
    let query = href.split_once('?').map(|(_, q)| q)?;
    for part in query.split('&') {
        if let Some((k, v)) = part.split_once('=') {
            if k == key {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

/// The real destination behind a DuckDuckGo redirect link (`/l/?uddg=…`).
fn result_url(href: &str) -> Option<String> {
    let href = href.trim();
    if href.is_empty() {
        return None;
    }
    let decoded = if let Some(u) = query_param(href, "uddg") {
        u
    } else if let Some(rest) = href.strip_prefix("//") {
        format!("https://{rest}")
    } else if href.starts_with("http://") || href.starts_with("https://") {
        href.to_string()
    } else {
        return None;
    };
    if decoded.starts_with("http://") || decoded.starts_with("https://") {
        Some(decoded)
    } else {
        None
    }
}

fn attr_of(tag: &str, key: &str) -> Option<String> {
    let needle = format!("{key}=\"");
    let at = tag.find(&needle)?;
    let rest = &tag[at + needle.len()..];
    let end = rest.find('"')?;
    Some(decode_entities(&rest[..end]))
}

/// Parse DuckDuckGo's HTML results page into plain result rows.
pub fn parse_results(html: &str) -> Vec<SearchHit> {
    let lower = html.to_ascii_lowercase();
    let mut hits: Vec<SearchHit> = Vec::new();
    let mut from = 0;
    while let Some(rel) = lower[from..].find("result__a") {
        let at = from + rel;
        // The enclosing `<a …>` tag.
        let Some(tag_start_rel) = lower[..at].rfind("<a ") else {
            from = at + 9;
            continue;
        };
        let Some(gt_rel) = lower[at..].find('>') else { break };
        let gt = at + gt_rel;
        let tag = &html[tag_start_rel..gt];
        let Some(href) = attr_of(tag, "href") else {
            from = gt + 1;
            continue;
        };
        let Some(url) = result_url(&href) else {
            from = gt + 1;
            continue;
        };
        let Some(close_rel) = lower[gt..].find("</a>") else { break };
        let close = gt + close_rel;
        let title = html_paragraphs(&html[gt + 1..close]).join(" ");
        // The snippet follows within the same result block.
        let block_end = (close + 4000).min(html.len());
        let block = &html[close..block_end];
        let block_lower = block.to_ascii_lowercase();
        let snippet = match block_lower.find("result__snippet") {
            Some(s_at) => {
                let s_from = close + s_at;
                match lower[s_from..].find('>') {
                    Some(s_gt) => {
                        let s_start = s_from + s_gt + 1;
                        match lower[s_start..].find("</a>") {
                            Some(s_end) => html_paragraphs(&html[s_start..s_start + s_end]).join(" "),
                            None => String::new(),
                        }
                    }
                    None => String::new(),
                }
            }
            None => String::new(),
        };
        if !title.is_empty() && !hits.iter().any(|h| h.url == url) {
            hits.push(SearchHit {
                title,
                domain: domain_of(&url),
                url,
                snippet,
            });
        }
        from = close + 4;
        if hits.len() >= 20 {
            break;
        }
    }
    hits
}

pub fn search_web(query: &str) -> Result<SearchResults, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("Type something to search for.".to_string());
    }
    let url = format!("{SEARCH_ENDPOINT}?q={}", url_encode(q));
    let html = http_get(&url, "text/html, application/xhtml+xml, */*", SEARCH_TIMEOUT)?;
    Ok(SearchResults {
        query: q.to_string(),
        hits: parse_results(&html),
        fetched_at: now_ms(),
    })
}

// ----- the shelf -----------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("web.json")
}

pub fn load_state(root: &Path) -> WebState {
    let path = store_path(root);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return WebState {
            schema: WEB_SCHEMA,
            entries: Vec::new(),
        };
    };
    match serde_json::from_str::<WebState>(&text) {
        Ok(mut state) => {
            state.schema = WEB_SCHEMA;
            state
        }
        Err(_) => WebState {
            schema: WEB_SCHEMA,
            entries: Vec::new(),
        },
    }
}

pub fn save_state(root: &Path, state: &WebState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not make {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| format!("Could not encode the shelf: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn entry_id(url: &str) -> String {
    let key = url.trim().trim_end_matches('/');
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("web_{hex}")
}

/// Put a page on the shelf (or refresh the copy already there, keeping its
/// intent line).
pub fn keep_page(root: &Path, input: &KeepInput) -> Result<WebState, String> {
    let url = normalize_address(&input.url)?;
    let paragraphs: Vec<String> = input
        .paragraphs
        .iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if paragraphs.is_empty() {
        return Err("That page has no text to keep — open it in your browser instead.".to_string());
    }
    let domain = if input.domain.trim().is_empty() {
        domain_of(&url)
    } else {
        input.domain.trim().to_string()
    };
    let title = if input.title.trim().is_empty() {
        domain.clone()
    } else {
        input.title.trim().to_string()
    };
    let now = now_ms();
    let mut state = load_state(root);
    let id = entry_id(&url);
    match state.entries.iter_mut().find(|e| e.id == id) {
        Some(existing) => {
            existing.url = url;
            existing.title = title;
            existing.domain = domain;
            existing.paragraphs = paragraphs;
            existing.updated_at = Some(now);
        }
        None => state.entries.insert(
            0,
            WebEntry {
                id,
                url,
                title,
                domain,
                intent: None,
                paragraphs,
                saved_at: now,
                updated_at: None,
            },
        ),
    }
    save_state(root, &state)?;
    Ok(state)
}

pub fn set_intent(root: &Path, id: &str, intent: Option<&str>) -> Result<WebState, String> {
    let mut state = load_state(root);
    let next = intent.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let entry = state
        .entries
        .iter_mut()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("kept page not found: {id}"))?;
    entry.intent = next;
    entry.updated_at = Some(now_ms());
    save_state(root, &state)?;
    Ok(state)
}

pub fn remove_entry(root: &Path, id: &str) -> Result<WebState, String> {
    let mut state = load_state(root);
    state.entries.retain(|e| e.id != id);
    save_state(root, &state)?;
    Ok(state)
}

// ----- AppState ------------------------------------------------------------

impl AppState {
    fn internet_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn web_state(&self) -> AppResult<WebState> {
        Ok(load_state(&self.internet_root()?))
    }

    pub fn web_fetch(&self, url: &str) -> AppResult<WebPage> {
        let _ = self.internet_root()?;
        fetch_page(url).map_err(AppError::Invalid)
    }

    pub fn web_search(&self, query: &str) -> AppResult<SearchResults> {
        let _ = self.internet_root()?;
        search_web(query).map_err(AppError::Invalid)
    }

    pub fn web_keep(&self, input: KeepInput) -> AppResult<WebState> {
        keep_page(&self.internet_root()?, &input).map_err(AppError::Invalid)
    }

    pub fn web_set_intent(&self, id: &str, intent: Option<&str>) -> AppResult<WebState> {
        set_intent(&self.internet_root()?, id, intent).map_err(AppError::Invalid)
    }

    pub fn web_remove(&self, id: &str) -> AppResult<WebState> {
        remove_entry(&self.internet_root()?, id).map_err(AppError::Invalid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_read_and_non_addresses_refused() {
        assert_eq!(normalize_address("example.com").unwrap(), "https://example.com");
        assert_eq!(normalize_address("  https://example.com/a?b=1 ").unwrap(), "https://example.com/a?b=1");
        assert_eq!(normalize_address("docs.rs/serde").unwrap(), "https://docs.rs/serde");
        assert_eq!(normalize_address("localhost:5173").unwrap(), "https://localhost:5173");
        assert!(normalize_address("").is_err());
        assert!(normalize_address("how do trees grow").is_err());
        assert!(normalize_address("javascript:alert(1)").is_err());
        assert!(normalize_address("file:///etc/passwd").is_err());
        assert!(normalize_address("https://").is_err());
    }

    #[test]
    fn the_address_bar_tells_a_link_from_a_search() {
        assert!(looks_like_address("https://example.com"));
        assert!(looks_like_address("example.com"));
        assert!(looks_like_address("sub.example.org/essay"));
        assert!(looks_like_address("localhost:5173"));
        assert!(!looks_like_address("ashvattha tree"));
        assert!(!looks_like_address("example"));
        assert!(!looks_like_address("what is a. a thing"));
        assert!(!looks_like_address(""));
    }

    #[test]
    fn domains_drop_the_scheme_www_and_path() {
        assert_eq!(domain_of("https://www.themarginalian.org/2026/12/x/"), "themarginalian.org");
        assert_eq!(domain_of("https://en.wikipedia.org/wiki/Ficus"), "en.wikipedia.org");
        assert_eq!(domain_of("http://example.com"), "example.com");
    }

    #[test]
    fn the_title_comes_from_title_then_heading() {
        assert_eq!(
            html_title("<html><head><title>The &amp; Tree — Notes</title></head><body></body></html>"),
            "The & Tree — Notes"
        );
        assert_eq!(html_title("<html><body><h1>A Heading</h1></body></html>"), "A Heading");
        assert_eq!(html_title("<html><body><p>none</p></body></html>"), "");
    }

    #[test]
    fn a_page_keeps_its_article_text_and_drops_the_chrome() {
        let html = "<html><head><title>A Page</title><style>.x{}</style></head><body>\
<nav><p>Home</p><p>About</p></nav>\
<article><h1>A Page</h1><p>First real paragraph of the page, long enough to count.</p>\
<p>Second real paragraph with an &amp; inside.</p><script>var x = 1;</script></article>\
<footer><p>Copyright</p></footer></body></html>";
        let page = page_from_html("https://www.example.com/a", html);
        assert_eq!(page.title, "A Page");
        assert_eq!(page.domain, "example.com");
        assert!(page.paragraphs.contains(&"First real paragraph of the page, long enough to count.".to_string()));
        assert!(page.paragraphs.contains(&"Second real paragraph with an & inside.".to_string()));
        let joined = page.paragraphs.join(" ");
        assert!(!joined.contains("Copyright"));
        assert!(!joined.contains("var x"));
    }

    const DDG_FIXTURE: &str = r#"<html><body>
<div class="result">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FFicus_religiosa&amp;rut=abc">Ficus religiosa - <b>Wikipedia</b></a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FFicus_religiosa">Ficus religiosa is a species of fig &amp; sacred tree.</a>
</div>
<div class="result">
  <a rel="nofollow" class="result__a" href="https://example.org/tree?x=1">The <b>ashvattha</b> tree</a>
  <a class="result__snippet" href="https://example.org/tree?x=1">The tree of life in the Gita.</a>
</div>
</body></html>"#;

    #[test]
    fn search_results_are_read_from_the_html_page() {
        let hits = parse_results(DDG_FIXTURE);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "Ficus religiosa - Wikipedia");
        assert_eq!(hits[0].url, "https://en.wikipedia.org/wiki/Ficus_religiosa");
        assert_eq!(hits[0].domain, "en.wikipedia.org");
        assert_eq!(hits[0].snippet, "Ficus religiosa is a species of fig & sacred tree.");
        assert_eq!(hits[1].url, "https://example.org/tree?x=1");
        assert_eq!(hits[1].domain, "example.org");
        assert_eq!(hits[1].title, "The ashvattha tree");
    }

    #[test]
    fn the_shelf_round_trips_keep_intent_and_remove() {
        let dir = std::env::temp_dir().join(format!("aswattha-web-test-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let input = KeepInput {
            url: "https://www.example.com/essay".into(),
            title: "An essay".into(),
            domain: "example.com".into(),
            paragraphs: vec!["First paragraph.".into(), "Second paragraph.".into()],
        };
        let state = keep_page(&dir, &input).unwrap();
        assert_eq!(state.entries.len(), 1);
        let id = state.entries[0].id.clone();
        assert_eq!(state.entries[0].title, "An essay");
        assert_eq!(state.entries[0].paragraphs.len(), 2);
        assert!(store_path(&dir).exists());

        let state = set_intent(&dir, &id, Some("  the relation-making eye  ")).unwrap();
        assert_eq!(state.entries[0].intent.as_deref(), Some("the relation-making eye"));

        // Keeping the same page again refreshes the text and keeps the line.
        let again = keep_page(
            &dir,
            &KeepInput {
                paragraphs: vec!["Fresh text.".into()],
                ..input.clone()
            },
        )
        .unwrap();
        assert_eq!(again.entries.len(), 1);
        assert_eq!(again.entries[0].intent.as_deref(), Some("the relation-making eye"));
        assert_eq!(again.entries[0].paragraphs, vec!["Fresh text.".to_string()]);

        let state = remove_entry(&dir, &id).unwrap();
        assert!(state.entries.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_page_with_no_text_is_not_kept() {
        let dir = std::env::temp_dir().join(format!("aswattha-web-empty-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let err = keep_page(
            &dir,
            &KeepInput {
                url: "https://example.com".into(),
                title: "Empty".into(),
                domain: "".into(),
                paragraphs: vec!["   ".into()],
            },
        )
        .unwrap_err();
        assert!(err.contains("no text to keep"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_shelf_falls_back_to_empty() {
        let dir = std::env::temp_dir().join(format!("aswattha-web-corrupt-{}", now_ms()));
        std::fs::create_dir_all(dir.join(".aswattha").join("input")).unwrap();
        std::fs::write(store_path(&dir), "{ not json").unwrap();
        assert!(load_state(&dir).entries.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
