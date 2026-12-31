//! Tags: canonicalisation, Obsidian-style inline `#hashtag` extraction and
//! in-text tag rewriting (used by rename/delete across notes).
//!
//! A note's effective tags are its frontmatter `tags` (explicit) merged with
//! the `#tag` tokens found in its body (derived). Inline tags live only in the
//! text: editing the text removes them.

use std::collections::HashSet;

/// Maximum tag length in characters (excluding the leading `#`).
const MAX_TAG_LEN: usize = 64;

/// Canonical form of a tag: lower-case, leading `#` stripped, whitespace runs
/// collapsed to `-`, only `[a-z0-9_/-]` kept. Returns `None` when nothing is
/// left.
pub fn normalize_tag(raw: &str) -> Option<String> {
    let mut s = raw.trim();
    if let Some(rest) = s.strip_prefix('#') {
        s = rest.trim_start();
    }
    let mut out = String::new();
    let mut last_space = false;
    for c in s.chars() {
        if out.chars().count() >= MAX_TAG_LEN {
            break;
        }
        if c.is_whitespace() {
            last_space = true;
            continue;
        }
        if c.is_alphanumeric() || c == '_' || c == '-' || c == '/' {
            if last_space && !out.is_empty() && !out.ends_with('-') && !out.ends_with('/') {
                out.push('-');
            }
            last_space = false;
            out.extend(c.to_lowercase());
        }
    }
    let out = out
        .trim_matches(|c: char| c == '-' || c == '/')
        .to_string();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Normalise and de-duplicate a list of tags, preserving first-seen order.
pub fn normalize_tags<I, S>(tags: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in tags {
        if let Some(tag) = normalize_tag(raw.as_ref()) {
            if seen.insert(tag.clone()) {
                out.push(tag);
            }
        }
    }
    out
}

/// Length (in chars, including the leading `#`) of a valid tag starting at
/// `chars[i] == '#'`, or `None` when there is no tag there. Boundary checks
/// are the caller's job.
pub fn tag_at(chars: &[char], i: usize) -> Option<usize> {
    if chars.get(i) != Some(&'#') {
        return None;
    }
    let mut j = i + 1;
    let first = *chars.get(j)?;
    if !(first.is_alphabetic() || first == '_') {
        return None;
    }
    j += 1;
    let mut body = 1usize;
    while let Some(&c) = chars.get(j) {
        if c.is_alphanumeric() || c == '_' || c == '-' || c == '/' {
            j += 1;
            body += 1;
            if body >= MAX_TAG_LEN {
                break;
            }
        } else {
            break;
        }
    }
    Some(j - i)
}

fn is_tag_boundary(chars: &[char], i: usize) -> bool {
    i == 0 || chars[i - 1].is_whitespace()
}

/// Extract inline `#tags` from Markdown text (Obsidian-style). Skips fenced
/// code blocks, inline code spans, wiki-links and Markdown link destinations.
/// Returns normalised tags in first-seen order, de-duplicated.
pub fn extract_inline_tags(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut in_fence: Option<(char, usize)> = None;
    for line in text.split_inclusive('\n') {
        let raw = line.trim_end_matches(['\n', '\r']);
        let trimmed = raw.trim_start();
        if let Some((ch, n)) = in_fence {
            let t = trimmed.trim_end();
            if t.len() >= n && t.chars().all(|c| c == ch) {
                in_fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap();
            let n = trimmed.chars().take_while(|&c| c == ch).count();
            in_fence = Some((ch, n));
            continue;
        }
        scan_inline_tags(raw, &mut out, &mut seen);
    }
    out
}

fn scan_inline_tags(line: &str, out: &mut Vec<String>, seen: &mut HashSet<String>) {
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() {
            i += 2;
            continue;
        }
        if c == '`' {
            let mut n = 0usize;
            while i + n < chars.len() && chars[i + n] == '`' {
                n += 1;
            }
            if let Some(close) = find_backtick_close(&chars, i + n, n) {
                i = close + n;
            } else {
                i += n;
            }
            continue;
        }
        if c == '[' && i + 1 < chars.len() && chars[i + 1] == '[' {
            if let Some(close) = find_pair(&chars, i + 2, ']', ']') {
                i = close + 2;
                continue;
            }
        }
        if c == ']' && i + 1 < chars.len() && chars[i + 1] == '(' {
            if let Some(close) = find_char(&chars, i + 2, ')') {
                i = close + 1;
                continue;
            }
        }
        if c == '#' && is_tag_boundary(&chars, i) {
            if let Some(len) = tag_at(&chars, i) {
                let raw: String = chars[i..i + len].iter().collect();
                if let Some(tag) = normalize_tag(&raw) {
                    if seen.insert(tag.clone()) {
                        out.push(tag);
                    }
                }
                i += len;
                continue;
            }
        }
        i += 1;
    }
}

fn find_backtick_close(chars: &[char], from: usize, n: usize) -> Option<usize> {
    let mut j = from;
    while j < chars.len() {
        if chars[j] == '`' {
            let mut m = 0usize;
            while j + m < chars.len() && chars[j + m] == '`' {
                m += 1;
            }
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

fn find_pair(chars: &[char], from: usize, a: char, b: char) -> Option<usize> {
    let mut j = from;
    while j + 1 < chars.len() {
        if chars[j] == a && chars[j + 1] == b {
            return Some(j);
        }
        j += 1;
    }
    None
}

fn find_char(chars: &[char], from: usize, target: char) -> Option<usize> {
    let mut j = from;
    while j < chars.len() {
        if chars[j] == target {
            return Some(j);
        }
        j += 1;
    }
    None
}

/// Rewrite every inline `#tag` token equal to `tag` in `text`:
/// `Some(new_tag)` replaces it with `#new_tag`; `None` removes it (and one
/// adjacent space so words do not collide). Code spans/fences are untouched.
pub fn rewrite_tag_in_text(text: &str, tag: &str, replacement: Option<&str>) -> String {
    let Some(old) = normalize_tag(tag) else {
        return text.to_string();
    };
    let tokens = crate::tokenize::tokenize(text);
    let ranges: Vec<(usize, usize)> = tokens
        .iter()
        .filter(|t| t.kind == crate::tokenize::TokenKind::Tag && t.norm == old)
        .map(|t| (t.start, t.end))
        .collect();
    if ranges.is_empty() {
        return text.to_string();
    }
    let replacement = replacement.and_then(normalize_tag);
    let mut out = text.to_string();
    for &(s, e) in ranges.iter().rev() {
        let (mut s, mut e) = (s.min(out.len()), e.min(out.len()));
        match &replacement {
            Some(new_tag) => {
                out.replace_range(s..e, &format!("#{new_tag}"));
            }
            None => {
                let bytes = out.as_bytes();
                let next = bytes.get(e).copied();
                let next_breaks = next.is_none_or(|b| {
                    b.is_ascii_whitespace() || b".!?,;:)]}".contains(&b)
                });
                if s > 0 && bytes[s - 1] == b' ' && next_breaks {
                    s -= 1;
                } else if s == 0 && next == Some(b' ') {
                    e += 1;
                }
                out.replace_range(s..e, "");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_strips_hash_case_spaces_and_punctuation() {
        assert_eq!(normalize_tag("#Maths").as_deref(), Some("maths"));
        assert_eq!(normalize_tag("  Machine Learning ").as_deref(), Some("machine-learning"));
        assert_eq!(normalize_tag("#maths/calculus").as_deref(), Some("maths/calculus"));
        assert_eq!(normalize_tag("ph.3.4.1").as_deref(), Some("ph341"));
        assert_eq!(normalize_tag("#").as_deref(), None);
        assert_eq!(normalize_tag("   ").as_deref(), None);
        assert_eq!(normalize_tag("---").as_deref(), None);
    }

    #[test]
    fn normalize_tags_dedupes_in_order() {
        let tags = vec!["Maths".to_string(), "#maths".to_string(), "physics".to_string()];
        assert_eq!(normalize_tags(tags), vec!["maths", "physics"]);
    }

    #[test]
    fn extracts_inline_tags_from_prose() {
        let text = "We studied #maths and #calculus today, then #maths/vectors.\n\nSee #Maths again.";
        assert_eq!(
            extract_inline_tags(text),
            vec!["maths", "calculus", "maths/vectors"]
        );
    }

    #[test]
    fn skips_headings_code_urls_and_anchors() {
        let text = "# Heading\n\nNot a tag: # 5, C#, https://example.com/#frag, [[note#heading]], [x](#anchor).\n\nInline `#code` here.\n\n```\n#fenced\n```\n\nReal #tag here.";
        assert_eq!(extract_inline_tags(text), vec!["tag"]);
    }

    #[test]
    fn tag_needs_a_boundary_and_letter_start() {
        assert!(extract_inline_tags("word#tag").is_empty());
        assert!(extract_inline_tags("#123").is_empty());
        assert_eq!(extract_inline_tags("(#paren)").len(), 0);
        assert_eq!(extract_inline_tags("(#paren) #ok"), vec!["ok"]);
    }

    #[test]
    fn rewrites_and_removes_inline_tags_without_touching_code() {
        let text = "About #maths and `#maths` and #maths/calc.";
        assert_eq!(
            rewrite_tag_in_text(text, "maths", Some("mathematics")),
            "About #mathematics and `#maths` and #maths/calc."
        );
        assert_eq!(
            rewrite_tag_in_text("hello #maths world", "maths", None),
            "hello world"
        );
        assert_eq!(
            rewrite_tag_in_text("#maths at the start", "maths", None),
            "at the start"
        );
        assert_eq!(
            rewrite_tag_in_text("kept `#maths` and #maths", "maths", None),
            "kept `#maths` and"
        );
        assert_eq!(
            rewrite_tag_in_text("Only inline #maths.", "maths", None),
            "Only inline."
        );
    }
}
