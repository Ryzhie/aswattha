//! Markdown body handling: deterministic block segmentation, canonical
//! rendering, slug generation, and wiki-link extraction.

/// Parse a Markdown body into block texts.
///
/// Blocks are separated by blank lines. ATX headings (`# ...`) always start a
/// new block even without a preceding blank line. Blank lines inside fenced
/// code blocks do not split a block.
pub fn parse_blocks(body: &str) -> Vec<String> {
    let normalized = body.replace("\r\n", "\n");
    let mut blocks: Vec<String> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let mut fence: Option<(char, usize)> = None;

    for line in normalized.split('\n') {
        if let Some((ch, len)) = fence {
            current.push(line);
            if is_closing_fence(line, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some((ch, len)) = opening_fence(line) {
            current.push(line);
            fence = Some((ch, len));
            continue;
        }
        if line.trim().is_empty() {
            flush_block(&mut current, &mut blocks);
            continue;
        }
        if is_atx_heading(line) {
            flush_block(&mut current, &mut blocks);
            current.push(line);
            flush_block(&mut current, &mut blocks);
            continue;
        }
        current.push(line);
    }
    flush_block(&mut current, &mut blocks);
    blocks
}

fn flush_block(current: &mut Vec<&str>, blocks: &mut Vec<String>) {
    while current.first().is_some_and(|l| l.trim().is_empty()) {
        current.remove(0);
    }
    while current.last().is_some_and(|l| l.trim().is_empty()) {
        current.pop();
    }
    if !current.is_empty() {
        blocks.push(current.join("\n"));
    }
    current.clear();
}

/// Render block texts into a canonical Markdown body: blocks joined by a
/// blank line, with a single trailing newline. Empty input renders as `""`.
pub fn render_blocks(blocks: &[String]) -> String {
    if blocks.is_empty() {
        return String::new();
    }
    let mut out = blocks.join("\n\n");
    out.push('\n');
    out
}

fn fence_info(line: &str) -> Option<(char, usize)> {
    let trimmed = line.trim_start();
    let mut chars = trimmed.chars();
    let first = chars.next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let mut len = 1;
    for c in chars {
        if c == first {
            len += 1;
        } else {
            break;
        }
    }
    if len < 3 {
        return None;
    }
    // Backtick info strings may not contain backticks.
    if first == '`' && trimmed[len..].contains('`') {
        return None;
    }
    Some((first, len))
}

fn opening_fence(line: &str) -> Option<(char, usize)> {
    fence_info(line)
}

fn is_closing_fence(line: &str, ch: char, min_len: usize) -> bool {
    let trimmed = line.trim();
    if trimmed.len() < min_len {
        return false;
    }
    let mut len = 0;
    for c in trimmed.chars() {
        if c == ch {
            len += 1;
        } else {
            break;
        }
    }
    len >= min_len && trimmed[len..].trim().is_empty()
}

fn is_atx_heading(line: &str) -> bool {
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return false;
    }
    let rest = &trimmed[hashes..];
    rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t')
}

/// Validate that `text` is exactly one canonical block: non-empty, and parsing
/// it yields a single block identical to the text. This keeps the projector
/// byte-idempotent (render -> parse -> render).
pub fn is_single_block(text: &str) -> bool {
    if text.trim().is_empty() || text.contains('\r') {
        return false;
    }
    fences_balanced(text) && parse_blocks(text) == vec![text.to_string()]
}

/// Whether every fenced code block opened in `text` is closed inside it.
/// Blocks with unbalanced fences are rejected so joining blocks with blank
/// lines can never merge them on re-parse.
fn fences_balanced(text: &str) -> bool {
    let mut fence: Option<(char, usize)> = None;
    for line in text.replace("\r\n", "\n").split('\n') {
        if let Some((ch, len)) = fence {
            if is_closing_fence(line, ch, len) {
                fence = None;
            }
        } else if let Some(fl) = opening_fence(line) {
            fence = Some(fl);
        }
    }
    fence.is_none()
}

/// Extract the text of the first ATX heading in a body, if any.
pub fn first_heading(body: &str) -> Option<String> {
    let normalized = body.replace("\r\n", "\n");
    let mut fence: Option<(char, usize)> = None;
    for line in normalized.lines() {
        if let Some((ch, len)) = fence {
            if is_closing_fence(line, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some(fl) = opening_fence(line) {
            fence = Some(fl);
            continue;
        }
        let trimmed = line.trim_start();
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&hashes) {
            let rest = &trimmed[hashes..];
            if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                let title = rest.trim().trim_end_matches('#').trim();
                if !title.is_empty() {
                    return Some(title.to_string());
                }
            }
        }
    }
    None
}

/// A wiki-link found in note text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wikilink {
    pub target: String,
    pub kind: WikilinkKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WikilinkKind {
    Link,
    Embed,
}

impl WikilinkKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            WikilinkKind::Link => "link",
            WikilinkKind::Embed => "embed",
        }
    }
}

/// Extract `[[target]]` / `[[target|label]]` / `[[target#heading]]` /
/// `![[embed]]` links, skipping fenced code blocks and inline code spans.
/// Order is preserved; duplicates are kept so callers can count them.
pub fn extract_wikilinks(body: &str) -> Vec<Wikilink> {
    let normalized = body.replace("\r\n", "\n");
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for line in normalized.split('\n') {
        if let Some((ch, len)) = fence {
            if is_closing_fence(line, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some(fl) = opening_fence(line) {
            fence = Some(fl);
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '`' {
                // skip inline code span (matching run of backticks)
                let mut run = 0;
                while i + run < chars.len() && chars[i + run] == '`' {
                    run += 1;
                }
                i += run;
                let mut found = false;
                while i < chars.len() {
                    if chars[i] == '`' {
                        let mut close = 0;
                        while i + close < chars.len() && chars[i + close] == '`' {
                            close += 1;
                        }
                        if close == run {
                            i += close;
                            found = true;
                            break;
                        }
                        i += close;
                    } else {
                        i += 1;
                    }
                }
                if !found {
                    break;
                }
                continue;
            }
            if chars[i] == '[' && i + 1 < chars.len() && chars[i + 1] == '[' {
                if let Some(end) = find_closing_brackets(&chars, i + 2) {
                    let inner: String = chars[i + 2..end].iter().collect();
                    let embed = i > 0 && chars[i - 1] == '!';
                    if let Some(target) = link_target(&inner) {
                        out.push(Wikilink {
                            target,
                            kind: if embed {
                                WikilinkKind::Embed
                            } else {
                                WikilinkKind::Link
                            },
                        });
                    }
                    i = end + 2;
                    continue;
                }
            }
            i += 1;
        }
    }
    out
}

fn find_closing_brackets(chars: &[char], from: usize) -> Option<usize> {
    let mut i = from;
    while i + 1 < chars.len() {
        if chars[i] == ']' && chars[i + 1] == ']' {
            return Some(i);
        }
        if chars[i] == '\n' {
            return None;
        }
        i += 1;
    }
    None
}

fn link_target(inner: &str) -> Option<String> {
    let target_part = inner.split('|').next().unwrap_or(inner);
    let target = target_part.split('#').next().unwrap_or(target_part);
    let target = target.split('^').next().unwrap_or(target);
    let target = target.trim();
    if target.is_empty() {
        return None;
    }
    Some(target.to_string())
}

/// A typed relation declared in frontmatter (`relations:` map or `related:`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relation {
    pub target: String,
    pub kind: String,
}

/// Extract typed relations from frontmatter extra fields.
///
/// * `relations: { <kind>: <target> | [<target>, ...] }` — one relation per target
/// * `related: <target> | [<target>, ...]` — kind `related`
///
/// Targets may be wrapped in `[[...]]` and may carry `|label` / `#heading`.
pub fn extract_frontmatter_relations(
    extra: &std::collections::BTreeMap<String, serde_json::Value>,
) -> Vec<Relation> {
    let mut out = Vec::new();
    if let Some(relations) = extra.get("relations") {
        match relations {
            serde_json::Value::Object(map) => {
                for (kind, value) in map {
                    let kind = kind.trim();
                    if kind.is_empty() {
                        continue;
                    }
                    collect_relation_value(value, kind, &mut out);
                }
            }
            other => collect_relation_value(other, "related", &mut out),
        }
    }
    if let Some(related) = extra.get("related") {
        collect_relation_value(related, "related", &mut out);
    }
    out
}

fn collect_relation_value(value: &serde_json::Value, kind: &str, out: &mut Vec<Relation>) {
    match value {
        serde_json::Value::String(s) => {
            if let Some(target) = relation_target(s) {
                out.push(Relation {
                    target,
                    kind: kind.to_string(),
                });
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                if let serde_json::Value::String(s) = item {
                    if let Some(target) = relation_target(s) {
                        out.push(Relation {
                            target,
                            kind: kind.to_string(),
                        });
                    }
                }
            }
        }
        _ => {}
    }
}

fn relation_target(raw: &str) -> Option<String> {
    let mut t = raw.trim();
    if let Some(inner) = t.strip_prefix("[[").and_then(|s| s.strip_suffix("]]")) {
        t = inner;
    }
    let t = t.split('|').next().unwrap_or(t);
    let t = t.split('#').next().unwrap_or(t).trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

/// Turn a title into a filesystem-friendly slug. Unicode letters and digits
/// are kept (lowercased); runs of other characters become single hyphens.
pub fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in title.chars() {
        if c.is_alphanumeric() {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let out = out.trim_matches('-').to_string();
    let out: String = out.chars().take(80).collect();
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "note".to_string()
    } else {
        out
    }
}

/// Convert a character index into a byte index in `text` (clamped to len).
pub fn char_to_byte(text: &str, char_index: usize) -> usize {
    text.char_indices()
        .nth(char_index)
        .map(|(i, _)| i)
        .unwrap_or(text.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_on_blank_lines() {
        let body = "First para.\n\nSecond para.\n\n\nThird para.\n";
        assert_eq!(
            parse_blocks(body),
            vec!["First para.", "Second para.", "Third para."]
        );
    }

    #[test]
    fn headings_start_their_own_block() {
        let body = "# Title\nSome text right after.\n\nNext.";
        assert_eq!(
            parse_blocks(body),
            vec!["# Title", "Some text right after.", "Next."]
        );
    }

    #[test]
    fn fenced_code_keeps_blank_lines() {
        let body = "Intro.\n\n```rust\nfn a() {}\n\nfn b() {}\n```\n\nOutro.";
        let blocks = parse_blocks(body);
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[1], "```rust\nfn a() {}\n\nfn b() {}\n```");
        assert_eq!(render_blocks(&blocks), format!("{body}\n"));
    }

    #[test]
    fn render_parse_roundtrip_canonical() {
        let body = "# Title\n\nFirst paragraph.\n\n- a\n- b\n\n```\ncode\n\nmore\n```\n";
        let blocks = parse_blocks(body);
        let rendered = render_blocks(&blocks);
        assert_eq!(rendered, body);
        assert_eq!(parse_blocks(&rendered), blocks);
    }

    #[test]
    fn empty_body_has_no_blocks() {
        assert!(parse_blocks("").is_empty());
        assert!(parse_blocks("   \n\n").is_empty());
        assert_eq!(render_blocks(&[]), "");
    }

    #[test]
    fn single_block_validation() {
        assert!(is_single_block("Hello world."));
        assert!(is_single_block("Line one\nline two"));
        assert!(is_single_block("```\na\n\nb\n```"));
        assert!(!is_single_block("```\nunclosed"));
        assert!(!is_single_block("````\na\n```"));
        assert!(!is_single_block(""));
        assert!(!is_single_block("   "));
        assert!(!is_single_block("One\n\nTwo"));
        assert!(!is_single_block("# H\ntext"));
        assert!(!is_single_block("has\rcr"));
    }

    #[test]
    fn first_heading_skips_code_fences() {
        let body = "```\n# not this\n```\n\n# Real Heading\n\ntext";
        assert_eq!(first_heading(body).as_deref(), Some("Real Heading"));
        assert_eq!(first_heading("no heading"), None);
    }

    #[test]
    fn slugify_handles_punctuation_and_unicode() {
        assert_eq!(slugify("Hello, World!"), "hello-world");
        assert_eq!(slugify("  Many   spaces -- here  "), "many-spaces-here");
        assert_eq!(slugify("Café thoughts"), "café-thoughts");
        assert_eq!(slugify("!!!"), "note");
        assert_eq!(slugify(""), "note");
    }

    #[test]
    fn extracts_wikilinks_with_aliases_headings_embeds() {
        let body = "See [[Alpha]] and [[Beta|the beta one]] and [[Gamma#Section]].\n\n![[Image.png]]\n\n`[[not a link]]` and ``[[also not]]``\n\n```\n[[fenced out]]\n```\n\n[[Alpha]] again";
        let links = extract_wikilinks(body);
        let targets: Vec<(&str, &str)> = links
            .iter()
            .map(|l| (l.target.as_str(), l.kind.as_str()))
            .collect();
        assert_eq!(
            targets,
            vec![
                ("Alpha", "link"),
                ("Beta", "link"),
                ("Gamma", "link"),
                ("Image.png", "embed"),
                ("Alpha", "link"),
            ]
        );
    }

    #[test]
    fn ignores_self_heading_links() {
        let links = extract_wikilinks("Jump to [[#Heading]] and [[ ]]");
        assert!(links.is_empty());
    }

    #[test]
    fn extracts_frontmatter_relations() {
        let mut extra = std::collections::BTreeMap::new();
        extra.insert(
            "relations".to_string(),
            serde_json::json!({
                "prerequisite": ["Alpha", "[[Beta|the beta]]"],
                "source": "[[Book#Chapter 1]]",
                "ignored": 42
            }),
        );
        extra.insert("related".to_string(), serde_json::json!("Gamma"));
        let rels = extract_frontmatter_relations(&extra);
        assert_eq!(
            rels,
            vec![
                Relation {
                    target: "Alpha".into(),
                    kind: "prerequisite".into()
                },
                Relation {
                    target: "Beta".into(),
                    kind: "prerequisite".into()
                },
                Relation {
                    target: "Book".into(),
                    kind: "source".into()
                },
                Relation {
                    target: "Gamma".into(),
                    kind: "related".into()
                },
            ]
        );
        assert!(extract_frontmatter_relations(&Default::default()).is_empty());
    }

    #[test]
    fn char_to_byte_is_clamped() {
        assert_eq!(char_to_byte("abc", 0), 0);
        assert_eq!(char_to_byte("abc", 2), 2);
        assert_eq!(char_to_byte("abc", 9), 3);
        assert_eq!(char_to_byte("éx", 1), 2);
    }
}
