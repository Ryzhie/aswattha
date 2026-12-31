//! Tokenisation for the sentence-block tree.
//!
//! Tokens are stored per block (and per take) with byte offsets into the
//! block's Markdown text. Kinds: word, number, punctuation, code (inline or
//! fenced), link (Markdown link, wiki-link, or embed), and tag (an inline
//! `#hashtag`). Mark delimiters (`**`, `*`, `==`, `{colour:`/`}`) are syntax
//! and produce no tokens; the content inside them is tokenised at its real
//! byte offsets.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenKind {
    Word,
    Number,
    Punctuation,
    Code,
    Link,
    Tag,
}

impl TokenKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TokenKind::Word => "word",
            TokenKind::Number => "number",
            TokenKind::Punctuation => "punctuation",
            TokenKind::Code => "code",
            TokenKind::Link => "link",
            TokenKind::Tag => "tag",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "word" => Some(TokenKind::Word),
            "number" => Some(TokenKind::Number),
            "punctuation" | "punct" => Some(TokenKind::Punctuation),
            "code" => Some(TokenKind::Code),
            "link" => Some(TokenKind::Link),
            "tag" | "hashtag" => Some(TokenKind::Tag),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Token {
    pub kind: TokenKind,
    pub text: String,
    /// Lower-cased form used by the word index / future lexicon.
    pub norm: String,
    pub start: usize,
    pub end: usize,
}

struct Chars {
    chars: Vec<char>,
    offsets: Vec<usize>,
    len: usize,
}

impl Chars {
    fn new(text: &str) -> Self {
        let mut chars = Vec::new();
        let mut offsets = Vec::new();
        for (i, c) in text.char_indices() {
            chars.push(c);
            offsets.push(i);
        }
        offsets.push(text.len());
        Chars {
            chars,
            offsets,
            len: text.len(),
        }
    }

    fn bo(&self, idx: usize) -> usize {
        self.offsets.get(idx).copied().unwrap_or(self.len)
    }

    fn slice(&self, from: usize, to: usize) -> String {
        if from >= to || from >= self.chars.len() {
            return String::new();
        }
        let to = to.min(self.chars.len());
        self.chars[from..to].iter().collect()
    }
}

/// Tokenise a block's Markdown text.
pub fn tokenize(text: &str) -> Vec<Token> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let sc = Chars::new(text);
    let mut out = Vec::new();
    // A block that is a fenced code block becomes one Code token.
    let trimmed_start = text.trim_start();
    if trimmed_start.starts_with("```") || trimmed_start.starts_with("~~~") {
        out.push(Token {
            kind: TokenKind::Code,
            text: text.to_string(),
            norm: text.to_string(),
            start: 0,
            end: text.len(),
        });
        return out;
    }
    tokenize_range(&sc, 0, sc.chars.len(), &mut out);
    out.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.end.cmp(&b.end)));
    out
}

fn tokenize_range(sc: &Chars, from: usize, to: usize, out: &mut Vec<Token>) {
    let to = to.min(sc.chars.len());
    let mut i = from;
    while i < to {
        let c = sc.chars[i];
        // Escaped literal character: tokenize the escaped char as plain text.
        if c == '\\' && i + 1 < to {
            let next = sc.chars[i + 1];
            if next.is_alphanumeric() {
                let start = i + 1;
                let (end, tok) = scan_word_or_number(sc, start, to);
                let text = sc.slice(start, end);
                out.push(Token {
                    kind: tok,
                    norm: text.to_lowercase(),
                    text,
                    start: sc.bo(start),
                    end: sc.bo(end),
                });
                i = end;
            } else {
                let start = i + 1;
                let text = sc.slice(start, start + 1);
                out.push(Token {
                    kind: TokenKind::Punctuation,
                    norm: text.clone(),
                    text,
                    start: sc.bo(start),
                    end: sc.bo(start + 1),
                });
                i += 2;
            }
            continue;
        }
        // Code span.
        if c == '`' {
            let n = run_len(sc, i, to, '`');
            if let Some(close) = find_code_close(sc, i + n, to, n) {
                let text = sc.slice(i + n, close);
                out.push(Token {
                    kind: TokenKind::Code,
                    norm: text.to_lowercase(),
                    text,
                    start: sc.bo(i + n),
                    end: sc.bo(close),
                });
                i = close + n;
                continue;
            }
            i += n;
            continue;
        }
        // Embeds and wiki-links.
        if (c == '!' && i + 2 < to && sc.chars[i + 1] == '[' && sc.chars[i + 2] == '[')
            || (c == '[' && i + 1 < to && sc.chars[i + 1] == '[')
        {
            let inner_start = if c == '!' { i + 3 } else { i + 2 };
            if let Some(close) = find_double_close(sc, inner_start, to) {
                let inner = sc.slice(inner_start, close);
                // Locate the label (or target) inside the inner slice so the
                // token's byte offsets point at real text.
                let (label, label_char_start, label_char_end) =
                    wikilink_label_range(&inner, inner_start);
                if !label.is_empty() {
                    out.push(Token {
                        kind: TokenKind::Link,
                        norm: label.to_lowercase(),
                        text: label,
                        start: sc.bo(label_char_start),
                        end: sc.bo(label_char_end),
                    });
                }
                i = close + 2;
                continue;
            }
        }
        // Markdown links.
        if c == '[' {
            if let Some((label_close, paren_close, _url)) = scan_link(sc, i, to) {
                let raw_label = sc.slice(i + 1, label_close);
                let plain = crate::marks::strip_marks(&raw_label);
                if !plain.trim().is_empty() {
                    out.push(Token {
                        kind: TokenKind::Link,
                        norm: plain.trim().to_lowercase(),
                        text: plain.trim().to_string(),
                        start: sc.bo(i + 1),
                        end: sc.bo(label_close),
                    });
                }
                i = paren_close + 1;
                continue;
            }
        }
        // Bold italic / bold / italic: skip delimiters, tokenise content.
        if c == '*' {
            if i + 2 < to && sc.chars[i + 1] == '*' && sc.chars[i + 2] == '*' {
                if let Some(close) = find_sequence(sc, i + 3, to, "***") {
                    if close > i + 3 {
                        tokenize_range(sc, i + 3, close, out);
                        i = close + 3;
                        continue;
                    }
                }
            }
            if i + 1 < to && sc.chars[i + 1] == '*' {
                if let Some(close) = find_sequence(sc, i + 2, to, "**") {
                    if close > i + 2 {
                        tokenize_range(sc, i + 2, close, out);
                        i = close + 2;
                        continue;
                    }
                }
                i += 2;
                continue;
            }
            if let Some(close) = find_italic_close(sc, i + 1, to) {
                if close > i + 1 {
                    tokenize_range(sc, i + 1, close, out);
                    i = close + 1;
                    continue;
                }
            }
            // Literal asterisk.
            let text = "*".to_string();
            out.push(Token {
                kind: TokenKind::Punctuation,
                norm: text.clone(),
                text,
                start: sc.bo(i),
                end: sc.bo(i + 1),
            });
            i += 1;
            continue;
        }
        // Highlight ==...==
        if c == '=' && i + 1 < to && sc.chars[i + 1] == '=' {
            if let Some(close) = find_sequence(sc, i + 2, to, "==") {
                if close > i + 2 {
                    let inner = sc.slice(i + 2, close);
                    let content_start = if let Some((name, _rest)) = inner.split_once(':') {
                        if crate::marks::is_palette_color(name) {
                            i + 2 + name.chars().count() + 1
                        } else {
                            i + 2
                        }
                    } else {
                        i + 2
                    };
                    tokenize_range(sc, content_start, close, out);
                    i = close + 2;
                    continue;
                }
            }
        }
        // Colour {name:text}
        if c == '{' {
            if let Some((_color, content_start, close)) = scan_color(sc, i, to) {
                tokenize_range(sc, content_start, close, out);
                i = close + 1;
                continue;
            }
        }
        // Fenced code at the start of a line inside a multi-line block.
        if c == '`' || c == '~' {
            let at_line_start = i == 0 || sc.chars[i - 1] == '\n';
            if at_line_start {
                let n = run_len(sc, i, to, c);
                if n >= 3 {
                    let fence_line_end = find_line_end(sc, i, to);
                    let mut j = if fence_line_end < to {
                        fence_line_end + 1
                    } else {
                        to
                    };
                    let mut closed_end = None;
                    while j < to {
                        let line_end = find_line_end(sc, j, to);
                        let line = sc.slice(j, line_end);
                        let t = line.trim();
                        if t.len() >= n && t.chars().all(|ch| ch == c) {
                            closed_end = Some(line_end);
                            break;
                        }
                        j = if line_end < to { line_end + 1 } else { to };
                    }
                    let end = closed_end.unwrap_or(to);
                    let text = sc.slice(i, end);
                    out.push(Token {
                        kind: TokenKind::Code,
                        norm: text.to_lowercase(),
                        text,
                        start: sc.bo(i),
                        end: sc.bo(end),
                    });
                    i = end;
                    continue;
                }
            }
        }
        // Inline #hashtag (Obsidian-style): # followed by a tag char at a
        // word boundary. Headings (`# `), C#, URLs and anchors are skipped.
        if c == '#' {
            let boundary = i == 0 || sc.chars[i - 1].is_whitespace();
            if boundary {
                if let Some(len) = crate::tags::tag_at(&sc.chars, i) {
                    let end = i + len;
                    let text = sc.slice(i, end);
                    let norm = text.trim_start_matches('#').to_lowercase();
                    out.push(Token {
                        kind: TokenKind::Tag,
                        norm,
                        text,
                        start: sc.bo(i),
                        end: sc.bo(end),
                    });
                    i = end;
                    continue;
                }
            }
        }
        // Plain text.
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c.is_alphabetic() || c.is_ascii_digit() {
            let start = i;
            let (end, kind) = scan_word_or_number(sc, start, to);
            let text = sc.slice(start, end);
            out.push(Token {
                kind,
                norm: text.to_lowercase(),
                text,
                start: sc.bo(start),
                end: sc.bo(end),
            });
            i = end;
            continue;
        }
        // Punctuation.
        let text = c.to_string();
        out.push(Token {
            kind: TokenKind::Punctuation,
            norm: text.clone(),
            text,
            start: sc.bo(i),
            end: sc.bo(i + 1),
        });
        i += 1;
    }
}

fn scan_word_or_number(sc: &Chars, start: usize, to: usize) -> (usize, TokenKind) {
    let first = sc.chars[start];
    if first.is_ascii_digit() {
        let mut j = start + 1;
        while j < to {
            let c = sc.chars[j];
            let digit_sep = (c == '.' || c == ',')
                && j + 1 < to
                && sc.chars[j + 1].is_ascii_digit();
            if c.is_ascii_digit() || digit_sep {
                j += 1;
            } else {
                break;
            }
        }
        return (j, TokenKind::Number);
    }
    let mut j = start + 1;
    while j < to {
        let c = sc.chars[j];
        let apostrophe = (c == '\'' || c == '’')
            && j + 1 < to
            && sc.chars[j + 1].is_alphabetic();
        if c.is_alphanumeric() || apostrophe {
            j += 1;
        } else {
            break;
        }
    }
    (j, TokenKind::Word)
}

/// Return `(label, label_char_start, label_char_end)` for a wiki-link inner
/// string whose first char sits at `base`.
fn wikilink_label_range(inner: &str, base: usize) -> (String, usize, usize) {
    let chars: Vec<char> = inner.chars().collect();
    let pipe = chars.iter().position(|&c| c == '|');
    let (from, to) = match pipe {
        Some(p) => (p + 1, chars.len()),
        None => (0, chars.len()),
    };
    let mut s = from;
    let mut e = to;
    while s < e && chars[s].is_whitespace() {
        s += 1;
    }
    while e > s && chars[e - 1].is_whitespace() {
        e -= 1;
    }
    let label: String = chars[s..e].iter().collect();
    (label, base + s, base + e)
}

fn run_len(sc: &Chars, i: usize, to: usize, ch: char) -> usize {
    let mut n = 0;
    while i + n < to && sc.chars[i + n] == ch {
        n += 1;
    }
    n
}

fn find_code_close(sc: &Chars, from: usize, to: usize, n: usize) -> Option<usize> {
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

fn find_double_close(sc: &Chars, from: usize, to: usize) -> Option<usize> {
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

fn find_sequence(sc: &Chars, from: usize, to: usize, pat: &str) -> Option<usize> {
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

fn find_italic_close(sc: &Chars, from: usize, to: usize) -> Option<usize> {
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

fn scan_color(sc: &Chars, start: usize, to: usize) -> Option<(String, usize, usize)> {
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
    if !crate::marks::is_palette_color(&lower) {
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

fn scan_link(sc: &Chars, start: usize, to: usize) -> Option<(usize, usize, String)> {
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

fn find_line_end(sc: &Chars, from: usize, to: usize) -> usize {
    let mut j = from;
    while j < to && sc.chars[j] != '\n' {
        j += 1;
    }
    j
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_offsets(text: &str, tokens: &[Token]) {
        for t in tokens {
            assert!(t.start < t.end, "empty token {:?}", t);
            assert!(t.end <= text.len(), "token past end {:?}", t);
            assert!(text.is_char_boundary(t.start));
            assert!(text.is_char_boundary(t.end));
        }
    }

    #[test]
    fn tokenises_words_numbers_punctuation_code_links() {
        let text = "Abstraction, 3.14 times `fn x()` see [[Alpha|the alpha]] and [docs](https://x.test)!";
        let tokens = tokenize(text);
        check_offsets(text, &tokens);
        let summary: Vec<(&str, &str)> = tokens
            .iter()
            .map(|t| (t.kind.as_str(), t.text.as_str()))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("word", "Abstraction"),
                ("punctuation", ","),
                ("number", "3.14"),
                ("word", "times"),
                ("code", "fn x()"),
                ("word", "see"),
                ("link", "the alpha"),
                ("word", "and"),
                ("link", "docs"),
                ("punctuation", "!"),
            ]
        );
        assert_eq!(tokens[0].norm, "abstraction");
        let link = tokens.iter().find(|t| t.text == "the alpha").unwrap();
        assert_eq!(&text[link.start..link.end], "the alpha");
        let code = tokens.iter().find(|t| t.kind == TokenKind::Code).unwrap();
        assert_eq!(&text[code.start..code.end], "fn x()");
    }

    #[test]
    fn mark_delimiters_are_syntax_and_content_keeps_offsets() {
        let text = "**bold** ==amber:hot== {red:red} and ![[Note#^blk_1|embed]]";
        let tokens = tokenize(text);
        check_offsets(text, &tokens);
        let words: Vec<&str> = tokens
            .iter()
            .filter(|t| t.kind == TokenKind::Word)
            .map(|t| t.text.as_str())
            .collect();
        assert_eq!(words, vec!["bold", "hot", "red", "and"]);
        for t in &tokens {
            if t.kind == TokenKind::Word {
                assert_eq!(&text[t.start..t.end], t.text);
            }
        }
        let embed = tokens.iter().find(|t| t.kind == TokenKind::Link).unwrap();
        assert_eq!(embed.text, "embed");
        assert_eq!(&text[embed.start..embed.end], "embed");
    }

    #[test]
    fn fenced_code_is_one_token() {
        let text = "```rust\nfn main() {}\n\nlet x = 1;\n```";
        let tokens = tokenize(text);
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].kind, TokenKind::Code);
        assert_eq!(tokens[0].start, 0);
        assert_eq!(tokens[0].end, text.len());
    }

    #[test]
    fn contractions_stay_words() {
        let tokens = tokenize("don't stop");
        assert_eq!(tokens[0].text, "don't");
        assert_eq!(tokens[0].kind, TokenKind::Word);
    }
}

#[cfg(test)]
mod tag_token_tests {
    use super::*;

    #[test]
    fn hashtags_become_tag_tokens_with_offsets() {
        let text = "Read about #maths and #maths/calculus, not C# or #123 or `#code`.";
        let tokens = tokenize(text);
        let tags: Vec<(&str, &str)> = tokens
            .iter()
            .filter(|t| t.kind == TokenKind::Tag)
            .map(|t| (t.text.as_str(), t.norm.as_str()))
            .collect();
        assert_eq!(tags, vec![("#maths", "maths"), ("#maths/calculus", "maths/calculus")]);
        for t in tokens.iter().filter(|t| t.kind == TokenKind::Tag) {
            assert_eq!(&text[t.start..t.end], t.text);
        }
    }

    #[test]
    fn heading_marker_is_not_a_tag() {
        let tokens = tokenize("# Heading\n\n#tag");
        let tags: Vec<&str> = tokens
            .iter()
            .filter(|t| t.kind == TokenKind::Tag)
            .map(|t| t.text.as_str())
            .collect();
        assert_eq!(tags, vec!["#tag"]);
    }
}
