//! Sentence segmentation for the sentence-block tree.
//!
//! Splits a block's Markdown text into sentences while keeping inline marks,
//! wiki-links, Markdown links, and code spans intact. The split is purely
//! syntactic and deterministic: a sentence ends at `.`, `!`, or `?` followed
//! (after any closing quotes/brackets/mark delimiters) by whitespace and then
//! an uppercase letter, digit, or opening delimiter. Decimals, ellipses, and
//! common abbreviations do not split.

const ABBREVIATIONS: &[&str] = &[
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "fig", "no",
    "vol", "ch", "pp", "p", "approx", "dept", "est", "inc", "ltd", "eg", "ie", "cf", "al",
];

fn is_terminator(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | '…' | '。' | '！' | '？')
}

fn is_closer(c: char) -> bool {
    matches!(
        c,
        '"' | '\'' | '”' | '’' | ')' | ']' | '}' | '*' | '_' | '=' | '»'
    )
}

fn is_starter(c: char) -> bool {
    c.is_uppercase()
        || c.is_ascii_digit()
        || matches!(
            c,
            '"' | '\'' | '“' | '‘' | '(' | '[' | '{' | '*' | '_' | '=' | '`' | '#' | '>' | '↳'
        )
}

/// Split block text into sentences. Returns an empty vector for blank input.
pub fn split_sentences(text: &str) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut boundaries: Vec<usize> = Vec::new(); // char indices where a sentence ends (exclusive)
    let mut i = 0usize;
    let mut code_run: Option<usize> = None;
    while i < chars.len() {
        let c = chars[i];
        if let Some(run) = code_run {
            if c == '`' {
                let mut n = 0;
                while i + n < chars.len() && chars[i + n] == '`' {
                    n += 1;
                }
                if n == run {
                    code_run = None;
                }
                i += n;
            } else {
                i += 1;
            }
            continue;
        }
        if c == '`' {
            let mut n = 0;
            while i + n < chars.len() && chars[i + n] == '`' {
                n += 1;
            }
            // Only treat as a code span when it closes; otherwise literal text.
            let mut j = i + n;
            let mut closes = false;
            while j < chars.len() {
                if chars[j] == '`' {
                    let mut m = 0;
                    while j + m < chars.len() && chars[j + m] == '`' {
                        m += 1;
                    }
                    if m == n {
                        closes = true;
                        break;
                    }
                    j += m;
                } else {
                    j += 1;
                }
            }
            if closes {
                code_run = Some(n);
                i += n;
                continue;
            }
            i += n;
            continue;
        }
        // Wiki-links and embeds: [[...]] / ![[...]]
        if c == '[' && i + 1 < chars.len() && chars[i + 1] == '[' {
            let mut j = i + 2;
            let mut found = None;
            while j + 1 < chars.len() {
                if chars[j] == ']' && chars[j + 1] == ']' {
                    found = Some(j + 2);
                    break;
                }
                if chars[j] == '\n' && chars[j + 1] == '\n' {
                    break;
                }
                j += 1;
            }
            if let Some(end) = found {
                i = end;
                continue;
            }
            i += 2;
            continue;
        }
        // Markdown links [label](url)
        if c == '[' {
            if let Some((label_end, url_end)) = scan_md_link(&chars, i) {
                i = url_end.max(label_end);
                continue;
            }
        }
        if is_terminator(c) {
            // Ellipsis or decimals never split here.
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let next = chars.get(i + 1).copied();
            let dotted = c == '.' || c == '…';
            if dotted && (next == Some('.') || prev == Some('.')) {
                i += 1;
                continue;
            }
            if c == '.' && prev.is_some_and(|p| p.is_ascii_digit()) && next.is_some_and(|n| n.is_ascii_digit()) {
                i += 1;
                continue;
            }
            // Consume trailing closing delimiters (quotes, brackets, mark ends).
            let mut end = i + 1;
            while end < chars.len() && is_closer(chars[end]) {
                end += 1;
            }
            // Must be followed by whitespace or end of text.
            if end < chars.len() && !chars[end].is_whitespace() {
                i += 1;
                continue;
            }
            if c == '.' && is_abbreviation(&chars, i) {
                i += 1;
                continue;
            }
            let mut k = end;
            while k < chars.len() && chars[k].is_whitespace() {
                k += 1;
            }
            if k >= chars.len() {
                // End of text: the tail is flushed by the caller.
                i += 1;
                continue;
            }
            if is_starter(chars[k]) {
                boundaries.push(end);
            }
            i = end;
            continue;
        }
        i += 1;
    }

    let mut out = Vec::new();
    let mut start = 0usize;
    for b in boundaries {
        if b > start {
            let s: String = chars[start..b].iter().collect();
            let s = s.trim();
            if !s.is_empty() {
                out.push(s.to_string());
            }
        }
        start = b;
    }
    if start < chars.len() {
        let s: String = chars[start..].iter().collect();
        let s = s.trim();
        if !s.is_empty() {
            out.push(s.to_string());
        }
    }
    out
}

/// If `chars[start] == '['` begins a simple Markdown link, return the char
/// index just after `]` and just after `)`.
fn scan_md_link(chars: &[char], start: usize) -> Option<(usize, usize)> {
    let mut i = start + 1;
    let mut depth = 0usize;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 2,
            '[' => {
                depth += 1;
                i += 1;
            }
            ']' => {
                if depth == 0 {
                    let label_end = i + 1;
                    if chars.get(i + 1) == Some(&'(') {
                        let mut j = i + 2;
                        let mut parens = 0usize;
                        while j < chars.len() {
                            match chars[j] {
                                '\\' => j += 2,
                                '(' => {
                                    parens += 1;
                                    j += 1;
                                }
                                ')' => {
                                    if parens == 0 {
                                        return Some((label_end, j + 1));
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

/// Whether the period at `dot` ends a common abbreviation.
fn is_abbreviation(chars: &[char], dot: usize) -> bool {
    let mut start = dot;
    while start > 0 {
        let c = chars[start - 1];
        if c.is_alphanumeric() || c == '.' {
            start -= 1;
        } else {
            break;
        }
    }
    if start == dot {
        return false;
    }
    let word: String = chars[start..dot].iter().collect();
    let word = word.trim_matches('.').to_lowercase();
    if word.is_empty() {
        return false;
    }
    ABBREVIATIONS.contains(&word.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_basic_sentences() {
        assert_eq!(
            split_sentences("First sentence. Second one! Third? Done."),
            vec![
                "First sentence.",
                "Second one!",
                "Third?",
                "Done."
            ]
        );
        assert_eq!(split_sentences("  "), Vec::<String>::new());
        assert_eq!(split_sentences("No terminator"), vec!["No terminator"]);
    }

    #[test]
    fn keeps_marks_links_and_code_intact() {
        let text = "He said [[Alpha|hello]]. Then **bold.** Next `code. inside` and [a link. here](https://x.test/a.b). Last.";
        assert_eq!(
            split_sentences(text),
            vec![
                "He said [[Alpha|hello]].",
                "Then **bold.**",
                "Next `code. inside` and [a link. here](https://x.test/a.b).",
                "Last.",
            ]
        );
    }

    #[test]
    fn decimals_abbreviations_and_ellipses_do_not_split() {
        assert_eq!(split_sentences("Pi is 3.14 today. Yes."), vec!["Pi is 3.14 today.", "Yes."]);
        assert_eq!(
            split_sentences("Dr. Smith met Mr. Jones, e.g. at noon. They left."),
            vec!["Dr. Smith met Mr. Jones, e.g. at noon.", "They left."]
        );
        assert_eq!(
            split_sentences("Wait... then go. Fine."),
            vec!["Wait... then go.", "Fine."]
        );
    }

    #[test]
    fn closing_quotes_and_brackets_stay_with_the_sentence() {
        assert_eq!(
            split_sentences("She said \"Hello.\" He waved. (Really!) Yes."),
            vec!["She said \"Hello.\"", "He waved.", "(Really!)", "Yes."]
        );
    }
}
