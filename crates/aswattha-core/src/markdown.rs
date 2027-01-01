//! Markdown body handling: deterministic block segmentation, thought-stream
//! sigils and branch indentation, canonical rendering, slug generation, and
//! wiki-link / embed reference extraction.
//!
//! Tree structure and block kinds serialise as framework §11 sigils:
//! 2 spaces of indentation per depth, then a leading sigil + space for the
//! block kind (`> ` branch, `>> ` branch-span, `? ` question, `! ` claim,
//! `= ` definition, `+ ` evidence, `/ ` contrast, `~ ` fleeting, `\ ` aside,
//! `1. `…`9. ` step, `# ` heading). Plain blocks have no sigil; a plain block
//! whose text starts with a sigil (or `# `) is escaped with a leading `\`.
//! A `> ` / `>> ` marker at indent 0 branches off the previous block.

use crate::model::BlockKind;
use crate::reference::{block_heading, Anchor, Reference};

/// A parsed block with its tree depth (0 = root), kind, and branch marker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutlineBlock {
    pub text: String,
    pub depth: usize,
    pub kind: BlockKind,
    pub step: Option<u8>,
    /// `Some(Branch)` for a `> ` marker, `Some(BranchSpan)` for `>> `.
    pub branch_marker: Option<BlockKind>,
}

impl OutlineBlock {
    pub fn plain(text: impl Into<String>, depth: usize) -> Self {
        OutlineBlock {
            text: text.into(),
            depth,
            kind: BlockKind::Plain,
            step: None,
            branch_marker: None,
        }
    }
}

/// Parse a Markdown body into block texts (indent + sigil stripped).
///
/// Blocks are separated by blank lines. ATX headings (`# ...`) always start a
/// new block even without a preceding blank line. Blank lines inside fenced
/// code blocks do not split a block.
pub fn parse_blocks(body: &str) -> Vec<String> {
    parse_outline(body).into_iter().map(|b| b.text).collect()
}

#[derive(Clone)]
struct ParsedPrefix {
    depth: usize,
    kind: BlockKind,
    step: Option<u8>,
    branch_marker: Option<BlockKind>,
    content: String,
}

fn strip_indent(line: &str) -> (usize, &str) {
    let spaces = line.bytes().take_while(|b| *b == b' ').count();
    let depth = spaces / 2;
    (depth, &line[depth * 2..])
}

fn strip_exact_indent(line: &str, depth: usize) -> &str {
    let want = depth * 2;
    let spaces = line.bytes().take_while(|b| *b == b' ').count();
    let take = spaces.min(want);
    &line[take..]
}

fn digit_step_prefix(s: &str) -> Option<(u8, &str)> {
    let mut chars = s.chars();
    let d = chars.next()?;
    if !('1'..='9').contains(&d) {
        return None;
    }
    let rest = chars.as_str();
    let rest = rest.strip_prefix(". ")?;
    Some((d as u8 - b'0', rest))
}

fn parse_kind_sigil(s: &str) -> Option<(BlockKind, Option<u8>, String)> {
    for (pat, kind) in [
        ("? ", BlockKind::Question),
        ("! ", BlockKind::Claim),
        ("= ", BlockKind::Definition),
        ("+ ", BlockKind::Evidence),
        ("/ ", BlockKind::Contrast),
        ("~ ", BlockKind::Fleeting),
        ("\\ ", BlockKind::Aside),
        ("“ ", BlockKind::Quote),
    ] {
        if let Some(rest) = s.strip_prefix(pat) {
            return Some((kind, None, rest.to_string()));
        }
    }
    if let Some((n, rest)) = digit_step_prefix(s) {
        return Some((BlockKind::Step, Some(n), rest.to_string()));
    }
    None
}

fn starts_with_sigil_pattern(s: &str) -> bool {
    s.starts_with(">> ")
        || s.starts_with("> ")
        || s.starts_with("? ")
        || s.starts_with("! ")
        || s.starts_with("= ")
        || s.starts_with("+ ")
        || s.starts_with("/ ")
        || s.starts_with("~ ")
        || s.starts_with("\\ ")
        || s.starts_with("“ ")
        || digit_step_prefix(s).is_some()
}

fn parse_line_prefix(line: &str) -> ParsedPrefix {
    let (depth, rest) = strip_indent(line);
    // Escaped plain block: `\` followed by a sigil pattern or another `\`.
    if let Some(after) = rest.strip_prefix('\\') {
        if starts_with_sigil_pattern(after) || is_atx_heading(after) || after.starts_with('\\') {
            return ParsedPrefix {
                depth,
                kind: BlockKind::Plain,
                step: None,
                branch_marker: None,
                content: after.to_string(),
            };
        }
    }
    // Branch markers `>> ` / `> ` (optionally followed by a kind sigil).
    let mut branch_marker = None;
    let mut rem = rest;
    if let Some(r) = rem.strip_prefix(">> ") {
        branch_marker = Some(BlockKind::BranchSpan);
        rem = r;
    } else if let Some(r) = rem.strip_prefix("> ") {
        branch_marker = Some(BlockKind::Branch);
        rem = r;
    }
    if let Some(marker) = branch_marker {
        if is_atx_heading(rem) {
            return ParsedPrefix {
                depth,
                kind: BlockKind::Heading,
                step: None,
                branch_marker,
                content: rem.to_string(),
            };
        }
        if let Some((kind, step, content)) = parse_kind_sigil(rem) {
            return ParsedPrefix {
                depth,
                kind,
                step,
                branch_marker: Some(marker),
                content,
            };
        }
        return ParsedPrefix {
            depth,
            kind: marker,
            step: None,
            branch_marker: Some(marker),
            content: rem.to_string(),
        };
    }
    if is_atx_heading(rest) {
        return ParsedPrefix {
            depth,
            kind: BlockKind::Heading,
            step: None,
            branch_marker: None,
            content: rest.to_string(),
        };
    }
    if let Some((kind, step, content)) = parse_kind_sigil(rest) {
        return ParsedPrefix {
            depth,
            kind,
            step,
            branch_marker: None,
            content,
        };
    }
    ParsedPrefix {
        depth,
        kind: BlockKind::Plain,
        step: None,
        branch_marker: None,
        content: rest.to_string(),
    }
}

/// Parse a Markdown body into blocks with depth, kind, and branch marker.
pub fn parse_outline(body: &str) -> Vec<OutlineBlock> {
    let normalized = body.replace("\r\n", "\n");
    let mut blocks: Vec<OutlineBlock> = Vec::new();
    let mut current_lines: Vec<String> = Vec::new();
    let mut current_meta: Option<ParsedPrefix> = None;
    let mut current_depth: usize = 0;
    let mut fence: Option<(char, usize)> = None;
    let mut prev_depth: usize = 0;
    let mut seen_any = false;

    for line in normalized.split('\n') {
        if let Some((ch, len)) = fence {
            let stripped = strip_exact_indent(line, current_depth);
            current_lines.push(stripped.to_string());
            if is_closing_fence(stripped, ch, len) {
                fence = None;
            }
            continue;
        }
        let parsed = parse_line_prefix(line);
        if parsed.content.trim().is_empty() && parsed.branch_marker.is_none() {
            flush_outline(
                &mut current_lines,
                &mut current_meta,
                &mut blocks,
                &mut prev_depth,
                &mut seen_any,
            );
            continue;
        }
        if parsed.branch_marker.is_some() && parsed.content.trim().is_empty() {
            // A bare branch marker (`> `) is a separator, not an empty block.
            flush_outline(
                &mut current_lines,
                &mut current_meta,
                &mut blocks,
                &mut prev_depth,
                &mut seen_any,
            );
            continue;
        }
        // A sigil (or branch marker) starts a new block even without a blank
        // line before it, so streams can be typed one block per line.
        if parsed.kind != BlockKind::Plain || parsed.branch_marker.is_some() {
            flush_outline(
                &mut current_lines,
                &mut current_meta,
                &mut blocks,
                &mut prev_depth,
                &mut seen_any,
            );
        }
        if let Some((ch, len)) = opening_fence(&parsed.content) {
            if current_meta.is_none() {
                let d = resolve_depth(&parsed, prev_depth, seen_any);
                current_depth = d;
                current_meta = Some(ParsedPrefix {
                    depth: d,
                    ..parsed.clone()
                });
            }
            current_lines.push(parsed.content.clone());
            fence = Some((ch, len));
            continue;
        }
        if parsed.kind == BlockKind::Heading {
            flush_outline(
                &mut current_lines,
                &mut current_meta,
                &mut blocks,
                &mut prev_depth,
                &mut seen_any,
            );
            let d = resolve_depth(&parsed, prev_depth, seen_any);
            blocks.push(OutlineBlock {
                text: parsed.content.clone(),
                depth: d,
                kind: BlockKind::Heading,
                step: None,
                branch_marker: parsed.branch_marker,
            });
            prev_depth = d;
            seen_any = true;
            continue;
        }
        if current_meta.is_none() {
            let d = resolve_depth(&parsed, prev_depth, seen_any);
            current_depth = d;
            current_meta = Some(ParsedPrefix {
                depth: d,
                kind: parsed.kind,
                step: parsed.step,
                branch_marker: parsed.branch_marker,
                content: parsed.content.clone(),
            });
            current_lines.push(parsed.content);
        } else {
            let stripped = strip_exact_indent(line, current_depth);
            current_lines.push(stripped.to_string());
        }
    }
    flush_outline(
        &mut current_lines,
        &mut current_meta,
        &mut blocks,
        &mut prev_depth,
        &mut seen_any,
    );
    blocks
}

fn resolve_depth(parsed: &ParsedPrefix, prev_depth: usize, seen_any: bool) -> usize {
    if parsed.depth > 0 {
        parsed.depth
    } else if parsed.branch_marker.is_some() && seen_any {
        prev_depth + 1
    } else {
        0
    }
}

fn flush_outline(
    current_lines: &mut Vec<String>,
    current_meta: &mut Option<ParsedPrefix>,
    blocks: &mut Vec<OutlineBlock>,
    prev_depth: &mut usize,
    seen_any: &mut bool,
) {
    while current_lines
        .last()
        .is_some_and(|l| l.trim().is_empty())
    {
        current_lines.pop();
    }
    while current_lines
        .first()
        .is_some_and(|l| l.trim().is_empty())
    {
        current_lines.remove(0);
    }
    if let Some(meta) = current_meta.take() {
        if !current_lines.is_empty() {
            let text = current_lines.join("\n");
            if !text.trim().is_empty() {
                blocks.push(OutlineBlock {
                    text,
                    depth: meta.depth,
                    kind: meta.kind,
                    step: meta.step,
                    branch_marker: meta.branch_marker,
                });
                *prev_depth = meta.depth;
                *seen_any = true;
            }
        }
    }
    current_lines.clear();
}

/// Render block texts into a canonical Markdown body: blocks joined by a
/// blank line, with a single trailing newline. Empty input renders as `""`.
pub fn render_blocks(blocks: &[String]) -> String {
    let pairs: Vec<(String, usize)> = blocks.iter().map(|b| (b.clone(), 0)).collect();
    render_outline(&pairs)
}

/// Render `(text, depth)` blocks (compatibility wrapper): heading text is
/// rendered as a heading block, everything else as plain.
pub fn render_outline(blocks: &[(String, usize)]) -> String {
    let items: Vec<OutlineBlock> = blocks
        .iter()
        .map(|(text, depth)| {
            let kind = if block_heading(text).is_some() {
                BlockKind::Heading
            } else {
                BlockKind::Plain
            };
            OutlineBlock {
                text: text.clone(),
                depth: *depth,
                kind,
                step: None,
                branch_marker: None,
            }
        })
        .collect();
    render_outline_blocks(&items)
}

fn plain_needs_escape(first_line: &str) -> bool {
    is_atx_heading(first_line)
        || starts_with_sigil_pattern(first_line)
        || (first_line.starts_with('\\')
            && (starts_with_sigil_pattern(&first_line[1..])
                || first_line[1..].starts_with('\\')))
}

fn sigil_for_block(block: &OutlineBlock) -> String {
    match block.kind {
        BlockKind::Plain => {
            let first = block.text.split('\n').next().unwrap_or("");
            if plain_needs_escape(first) {
                "\\".to_string()
            } else {
                String::new()
            }
        }
        BlockKind::Heading => String::new(),
        BlockKind::Branch => "> ".to_string(),
        BlockKind::BranchSpan => ">> ".to_string(),
        BlockKind::Question => "? ".to_string(),
        BlockKind::Claim => "! ".to_string(),
        BlockKind::Definition => "= ".to_string(),
        BlockKind::Evidence => "+ ".to_string(),
        BlockKind::Contrast => "/ ".to_string(),
        BlockKind::Fleeting => "~ ".to_string(),
        BlockKind::Aside => "\\ ".to_string(),
        BlockKind::Step => format!("{}. ", block.step.unwrap_or(1).clamp(1, 9)),
        BlockKind::Quote => "“ ".to_string(),
    }
}

/// Render blocks with framework sigils: 2-space indentation per depth, then
/// the block's sigil + space on the first line; continuation lines carry the
/// indentation only.
pub fn render_outline_blocks(blocks: &[OutlineBlock]) -> String {
    if blocks.is_empty() {
        return String::new();
    }
    let rendered: Vec<String> = blocks
        .iter()
        .map(|b| {
            let indent = "  ".repeat(b.depth);
            let sigil = sigil_for_block(b);
            let mut lines = b.text.split('\n');
            let first = lines.next().unwrap_or("");
            let mut out = format!("{indent}{sigil}{first}");
            for line in lines {
                out.push('\n');
                if !line.is_empty() {
                    out.push_str(&indent);
                    out.push_str(line);
                }
            }
            out
        })
        .collect();
    let mut out = rendered.join("\n\n");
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
    pub anchor: Option<Anchor>,
    pub label: Option<String>,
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

/// Extract every `[[...]]` / `![[...]]` reference (links and embeds),
/// including self-anchors (`[[#Heading]]`) and block anchors
/// (`[[Note#^blk_...]]`), skipping fenced code blocks and inline code spans.
/// Order is preserved; duplicates are kept so callers can count them.
pub fn extract_references(body: &str) -> Vec<Reference> {
    let normalized = body.replace("\r\n", "\n");
    #[cfg(feature = "blood")]
    {
        if let Ok(raw) = aswattha_blood::link_scan().scan(&normalized) {
            if let Some(out) = references_from_raw(&normalized, &raw) {
                return out;
            }
        }
    }
    extract_references_rust(&normalized)
}

#[cfg(feature = "blood")]
fn references_from_raw(
    normalized: &str,
    raw: &[aswattha_blood::RawLink],
) -> Option<Vec<Reference>> {
    let mut out = Vec::with_capacity(raw.len());
    for link in raw {
        let inner = normalized.get(link.start..link.end)?;
        if let Some(reference) = Reference::parse(inner, link.embed) {
            out.push(reference);
        }
    }
    Some(out)
}

fn extract_references_rust(normalized: &str) -> Vec<Reference> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for line in normalized.split('\n') {
        let (_, content) = strip_indent(line);
        if let Some((ch, len)) = fence {
            if is_closing_fence(content, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some(fl) = opening_fence(content) {
            fence = Some(fl);
            continue;
        }
        let chars: Vec<char> = content.chars().collect();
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
                    if let Some(reference) = Reference::parse(&inner, embed) {
                        out.push(reference);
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

/// Extract note-targeted `[[target]]` / `[[target|label]]` /
/// `[[target#heading]]` / `![[embed]]` links, skipping self-only anchors
/// (`[[#Heading]]`) and code. Order is preserved; duplicates are kept.
pub fn extract_wikilinks(body: &str) -> Vec<Wikilink> {
    extract_references(body)
        .into_iter()
        .filter(|r| !r.target.is_empty())
        .map(|r| Wikilink {
            target: r.target.clone(),
            kind: if r.embed {
                WikilinkKind::Embed
            } else {
                WikilinkKind::Link
            },
            anchor: r.anchor,
            label: r.label,
        })
        .collect()
}

/// Rewrite wiki-links and embeds in `body` where `f` returns a replacement
/// token (full `[[...]]` / `![[...]]` syntax); returning `None` keeps the
/// original text. Fenced code blocks and inline code spans are left
/// untouched, using the same scanning rules as [`extract_references`].
pub fn rewrite_references(body: &str, mut f: impl FnMut(&Reference) -> Option<String>) -> String {
    let mut out = String::with_capacity(body.len());
    let mut fence: Option<(char, usize)> = None;
    for line in body.split_inclusive('\n') {
        let (content, ending) = match line.strip_suffix('\n') {
            Some(rest) => match rest.strip_suffix('\r') {
                Some(c) => (c, "\r\n"),
                None => (rest, "\n"),
            },
            None => (line, ""),
        };
        let (_, trimmed) = strip_indent(content);
        if let Some((ch, len)) = fence {
            if is_closing_fence(trimmed, ch, len) {
                fence = None;
            }
            out.push_str(line);
            continue;
        }
        if let Some(fl) = opening_fence(trimmed) {
            fence = Some(fl);
            out.push_str(line);
            continue;
        }
        let chars: Vec<char> = content.chars().collect();
        let mut piece = String::with_capacity(content.len());
        let mut last = 0usize;
        let mut i = 0usize;
        let mut changed = false;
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
                    if let Some(reference) = Reference::parse(&inner, embed) {
                        if let Some(replacement) = f(&reference) {
                            let start = if embed { i - 1 } else { i };
                            piece.extend(&chars[last..start]);
                            piece.push_str(&replacement);
                            last = end + 2;
                            changed = true;
                        }
                    }
                    i = end + 2;
                    continue;
                }
            }
            i += 1;
        }
        if changed {
            piece.extend(&chars[last..]);
            out.push_str(&piece);
            out.push_str(ending);
        } else {
            out.push_str(line);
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
                    // W67 — one canonical vocabulary: synonyms and legacy
                    // spellings collapse onto the one relation id.
                    let kind = crate::relations::normalise_kind(kind);
                    collect_relation_value(value, &kind, &mut out);
                }
            }
            other => {
                let kind = crate::relations::normalise_kind("related");
                collect_relation_value(other, &kind, &mut out)
            }
        }
    }
    if let Some(related) = extra.get("related") {
        let kind = crate::relations::normalise_kind("related");
        collect_relation_value(related, &kind, &mut out);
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
    fn inline_mark_syntax_round_trips() {
        let body = "**bold** *italic* ~~strike~~ <u>underline</u> `code` ==amber:hot== {red:colour} [[Alpha|al]].\n\nSecond block with ~~gone~~ and <u>kept</u>.\n";
        let blocks = parse_blocks(body);
        assert_eq!(blocks.len(), 2);
        assert!(is_single_block(&blocks[0]));
        assert!(is_single_block(&blocks[1]));
        assert_eq!(render_blocks(&blocks), body);
        assert_eq!(parse_blocks(&render_blocks(&blocks)), blocks);
        let outline = parse_outline(body);
        assert_eq!(outline.len(), 2);
        assert_eq!(outline[0].text, blocks[0]);
        assert_eq!(render_outline_blocks(&outline), body);
        assert_eq!(parse_outline(&render_outline_blocks(&outline)), outline);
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
                    kind: "prerequisite-of".into()
                },
                Relation {
                    target: "Beta".into(),
                    kind: "prerequisite-of".into()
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

    #[test]
    fn outline_sigils_and_indentation_roundtrip() {
        let blocks = vec![
            OutlineBlock {
                text: "abstraction is the way".into(),
                depth: 0,
                kind: BlockKind::Question,
                step: None,
                branch_marker: None,
            },
            OutlineBlock {
                text: "this is something i am thinking".into(),
                depth: 1,
                kind: BlockKind::Branch,
                step: None,
                branch_marker: Some(BlockKind::Branch),
            },
            OutlineBlock {
                text: "oh this is better".into(),
                depth: 2,
                kind: BlockKind::Fleeting,
                step: None,
                branch_marker: None,
            },
            OutlineBlock {
                text: "another root".into(),
                depth: 0,
                kind: BlockKind::Claim,
                step: None,
                branch_marker: None,
            },
            OutlineBlock {
                text: "first step".into(),
                depth: 0,
                kind: BlockKind::Step,
                step: Some(2),
                branch_marker: None,
            },
        ];
        let rendered = render_outline_blocks(&blocks);
        assert_eq!(
            rendered,
            "? abstraction is the way\n\n  > this is something i am thinking\n\n    ~ oh this is better\n\n! another root\n\n2. first step\n"
        );
        assert_eq!(parse_outline(&rendered), blocks);
        assert_eq!(
            parse_blocks(&rendered),
            blocks.iter().map(|b| b.text.clone()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn branch_markers_branch_off_the_previous_block() {
        let body = "! Photosynthesis converts light energy into chemical energy.\n+ Chlorophyll absorbs mostly red and blue light.\n/ However, green light is reflected, not used.\n> ? Which pigments would a plant in deep shade need?\n~ Maybe accessory pigments widen the usable spectrum.\n";
        let blocks = parse_outline(body);
        assert_eq!(blocks.len(), 5);
        assert_eq!(blocks[0].kind, BlockKind::Claim);
        assert_eq!(blocks[1].kind, BlockKind::Evidence);
        assert_eq!(blocks[2].kind, BlockKind::Contrast);
        assert_eq!(blocks[3].kind, BlockKind::Question);
        assert_eq!(blocks[3].depth, 1);
        assert_eq!(blocks[3].branch_marker, Some(BlockKind::Branch));
        assert_eq!(blocks[3].text, "Which pigments would a plant in deep shade need?");
        assert_eq!(blocks[4].kind, BlockKind::Fleeting);
        assert_eq!(blocks[4].depth, 0);
        // Canonical projection uses 2-space indentation and drops the
        // redundant `>`; re-parsing and re-rendering is idempotent.
        let rendered = render_outline_blocks(&blocks);
        assert_eq!(
            rendered,
            "! Photosynthesis converts light energy into chemical energy.\n\n+ Chlorophyll absorbs mostly red and blue light.\n\n/ However, green light is reflected, not used.\n\n  ? Which pigments would a plant in deep shade need?\n\n~ Maybe accessory pigments widen the usable spectrum.\n"
        );
        let again = parse_outline(&rendered);
        assert_eq!(again[3].text, blocks[3].text);
        assert_eq!(again[3].depth, 1);
        assert_eq!(again[3].kind, BlockKind::Question);
        assert_eq!(render_outline_blocks(&again), rendered);

        // `>> ` marks a branch-span off the previous block.
        let span = parse_outline("plain\n>> deeper\n");
        assert_eq!(span[1].kind, BlockKind::BranchSpan);
        assert_eq!(span[1].depth, 1);
        assert_eq!(span[1].branch_marker, Some(BlockKind::BranchSpan));
    }

    #[test]
    fn outline_handles_multiline_children_escapes_and_flat_bodies() {
        let body = "root\n\n  > line one\n  line two\n\n  ```rust\n  fn a() {}\n\n  fn b() {}\n  ```\n\n\\? escaped question\n\n\\# not a heading\n";
        let blocks = parse_outline(body);
        assert_eq!(blocks.len(), 5);
        assert_eq!(blocks[1].text, "line one\nline two");
        assert_eq!(blocks[1].depth, 1);
        assert_eq!(blocks[1].kind, BlockKind::Branch);
        assert_eq!(blocks[2].text, "```rust\nfn a() {}\n\nfn b() {}\n```");
        assert_eq!(blocks[2].depth, 1);
        assert_eq!(blocks[2].kind, BlockKind::Plain);
        assert_eq!(blocks[3].text, "? escaped question");
        assert_eq!(blocks[3].kind, BlockKind::Plain);
        assert_eq!(blocks[4].text, "# not a heading");
        assert_eq!(blocks[4].kind, BlockKind::Plain);
        let rendered = render_outline_blocks(&blocks);
        assert_eq!(rendered, body);
        // Flat notes keep the old projection byte-for-byte.
        assert_eq!(parse_blocks("A.\n\nB.\n"), vec!["A.", "B."]);
        assert_eq!(render_blocks(&["A.".into(), "B.".into()]), "A.\n\nB.\n");
    }

    #[test]
    fn references_include_self_and_block_anchors() {
        let refs = extract_references(
            "See [[Alpha#Heading]], [[#Local]], [[Alpha#^blk_1|label]] and ![[Beta#blk_2]].",
        );
        assert_eq!(refs.len(), 4);
        assert_eq!(refs[0].target, "Alpha");
        assert_eq!(refs[0].anchor, Some(Anchor::Heading("Heading".into())));
        assert_eq!(refs[1].target, "");
        assert_eq!(refs[1].anchor, Some(Anchor::Heading("Local".into())));
        assert_eq!(refs[2].anchor, Some(Anchor::Block("blk_1".into())));
        assert_eq!(refs[2].label.as_deref(), Some("label"));
        assert!(refs[3].embed);
        assert_eq!(refs[3].link_kind(), "transclude");
        // extract_wikilinks keeps the note-targeted subset (self anchors skipped).
        let links = extract_wikilinks("See [[Alpha#Heading]], [[#Local]].");
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "Alpha");
        assert_eq!(links[0].anchor, Some(Anchor::Heading("Heading".into())));
    }

    #[cfg(feature = "blood")]
    #[test]
    fn blood_link_scan_matches_rust() {
        if !aswattha_blood::blood_available() {
            eprintln!("blood artifact unavailable; skipping link-scan parity test");
            return;
        }
        let fixtures = [
            "",
            "no links",
            "See [[Alpha]] and [[Beta|the beta one]] and [[Gamma#Section]].\n\n![[Image.png]]\n\n`[[not a link]]` and ``[[also not]]``\n\n```\n[[fenced out]]\n```\n\n[[Alpha]] again",
            "Jump to [[#Heading]] and [[ ]] and [[#^blk_1]] and [[Note#^blk_1|label]] and ![[blk_2]]",
            "  [[indented two]]\n   [[indented three]]\n    ![[indented four]]",
            "  ```\n  [[fenced after indent]]\n  ```\n  [[after indented fence]]",
            "```\r\n[[crlf fence]]\r\n```\r\n[[after]]",
            "[[ a ]] [[\u{00A0}b\u{00A0}]] [[c^d]] [[e#f|g]] [[h|i#j]]",
            "\u{00A0}~~~\n[[hidden]]\n~~~\n[[shown]]",
            "`unclosed [[hidden]]\n[[shown]]",
            "````\n[[in]]\n```\n[[still]]\n````\n[[out]]",
            "[[a[b]] [[a]]b]] [[ [[nested]] [[#h]] [[ ]] [[|x]]",
        ];
        for body in fixtures {
            let normalized = body.replace("\r\n", "\n");
            let rust = extract_references_rust(&normalized);
            let blood = extract_references(body);
            assert_eq!(blood, rust, "reference scan differs for {body:?}");
        }
        let pieces = [
            "[[", "]]", "|", "#", "^", "!", "a", "b", "blk_", " ", "\n", "`", "``", "```", "~~~",
            "  ", "x", "é", "\u{00A0}", "[[a]]", "[[b|c]]", "![[d]]", "[[e#f]]", "[[g^h]]",
        ];
        let mut state = 0xD1CE_5EEDu64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for case in 0..300 {
            let count = (next() % 25) as usize;
            let mut body = String::new();
            for _ in 0..count {
                body.push_str(pieces[(next() % pieces.len() as u64) as usize]);
            }
            let normalized = body.replace("\r\n", "\n");
            let rust = extract_references_rust(&normalized);
            let blood = extract_references(&body);
            assert_eq!(blood, rust, "reference scan differs on fuzz case {case}: {body:?}");
        }
    }

    #[test]
    fn rewrites_references_but_leaves_code_untouched() {
        let body = "See [[Alpha]] and [[Alpha|the alpha]] and ![[Alpha#Intro]].\n\n`[[Alpha]]` and ``[[Alpha]]`` stay.\n\n```\n[[Alpha]]\n```\n\nEnd [[Beta#^blk_1|label]] and [[#Local]].";
        let out = rewrite_references(body, |r| {
            if r.target == "Alpha" {
                let mut next = r.clone();
                next.target = "Alpha Renamed".into();
                Some(next.syntax())
            } else {
                None
            }
        });
        assert_eq!(
            out,
            "See [[Alpha Renamed]] and [[Alpha Renamed|the alpha]] and ![[Alpha Renamed#Intro]].\n\n`[[Alpha]]` and ``[[Alpha]]`` stay.\n\n```\n[[Alpha]]\n```\n\nEnd [[Beta#^blk_1|label]] and [[#Local]]."
        );
        // No-op rewrites return the input byte-for-byte (including CRLF).
        let crlf = "Line one [[Alpha]]\r\nLine two [[Beta]].\r\n";
        assert_eq!(rewrite_references(crlf, |_| None), crlf);
    }
}
