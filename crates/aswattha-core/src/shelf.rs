//! Shelf Spin: what a bookshelf photo reads as — spine lines from OCR, and the
//! match of each line to the vault's library or a small built-in catalogue.
//!
//! Matching is deliberately forgiving: a spine is often a clipped title in a
//! display face read sideways, so a line matches when its significant words
//! cover the title (or the title covers the line) with a character-similarity
//! backstop. It never invents an author for an unmatched line.

use serde::{Deserialize, Serialize};

/// Below this a line is left unmatched — the reader can still add it by hand.
pub const MATCH_THRESHOLD: f32 = 0.62;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShelfLine {
    pub text: String,
    #[serde(default)]
    pub confidence: f32,
    #[serde(default)]
    pub angle: i32,
}

/// Something a spine line can match: a book already in the library (`book_id`)
/// or an entry from the catalogue (`book_id` None).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShelfCandidate {
    pub title: String,
    pub author: String,
    #[serde(default)]
    pub book_id: Option<i64>,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShelfMatch {
    pub line: String,
    pub score: f32,
    pub title: String,
    pub author: String,
    pub book_id: Option<i64>,
    pub source: String,
}

/// The built-in shelf catalogue: books common enough to recognise from a spine
/// with no other hint. Kept compact on purpose — the library is the real source.
pub const CATALOGUE: &[(&str, &str)] = &[
    ("The Joy of X", "Steven Strogatz"),
    ("Infinite Powers", "Steven Strogatz"),
    ("How to Solve It", "George Pólya"),
    ("Visual Complex Analysis", "Tristan Needham"),
    ("Calculus Unravelled", "Easdown"),
    ("Mathematica: A Secret World of Intuition and Curiosity", "David Bessis"),
    ("Thinking, Fast and Slow", "Daniel Kahneman"),
    ("The Beginning of Infinity", "David Deutsch"),
    ("Gödel, Escher, Bach", "Douglas Hofstadter"),
    ("Structure and Interpretation of Computer Programs", "Harold Abelson"),
    ("The Art of Computer Programming", "Donald Knuth"),
    ("Concrete Mathematics", "Ronald Graham"),
    ("Introduction to Algorithms", "Thomas H. Cormen"),
    ("The Feynman Lectures on Physics", "Richard Feynman"),
    ("Six Easy Pieces", "Richard Feynman"),
    ("Surely You're Joking, Mr. Feynman!", "Richard Feynman"),
    ("A Brief History of Time", "Stephen Hawking"),
    ("The Selfish Gene", "Richard Dawkins"),
    ("Sapiens", "Yuval Noah Harari"),
    ("Meditations", "Marcus Aurelius"),
    ("Letters from a Stoic", "Seneca"),
    ("On the Shortness of Life", "Seneca"),
    ("The Republic", "Plato"),
    ("Nicomachean Ethics", "Aristotle"),
    ("Thus Spoke Zarathustra", "Friedrich Nietzsche"),
    ("Beyond Good and Evil", "Friedrich Nietzsche"),
    ("The Bhagavad Gita", "Anonymous"),
    ("Tao Te Ching", "Laozi"),
    ("The Art of War", "Sun Tzu"),
    ("Walden", "Henry David Thoreau"),
    ("Atomic Habits", "James Clear"),
    ("Deep Work", "Cal Newport"),
    ("The Pragmatic Programmer", "Andrew Hunt"),
    ("Clean Code", "Robert C. Martin"),
    ("Designing Data-Intensive Applications", "Martin Kleppmann"),
    ("The Mythical Man-Month", "Frederick Brooks"),
    ("Code: The Hidden Language of Computer Hardware and Software", "Charles Petzold"),
    ("The Information", "James Gleick"),
    ("The Gene", "Siddhartha Mukherjee"),
    ("The Emperor's New Mind", "Roger Penrose"),
    ("The Road to Reality", "Roger Penrose"),
    ("Quantum Mechanics: The Theoretical Minimum", "Leonard Susskind"),
    ("Classical Mechanics: The Theoretical Minimum", "Leonard Susskind"),
    ("Linear Algebra Done Right", "Sheldon Axler"),
    ("Understanding Analysis", "Stephen Abbott"),
    ("Principles of Mathematical Analysis", "Walter Rudin"),
    ("Naive Set Theory", "Paul Halmos"),
    ("A Mathematician's Apology", "G. H. Hardy"),
    ("The Man Who Knew Infinity", "Robert Kanigel"),
    ("Gödel's Proof", "Ernest Nagel"),
    ("The Music of the Primes", "Marcus du Sautoy"),
    ("The Princeton Companion to Mathematics", "Timothy Gowers"),
    ("The Calculus Gallery", "William Dunham"),
    ("Journey Through Genius", "William Dunham"),
    ("Proofs from THE BOOK", "Martin Aigner"),
    ("Introduction to Linear Algebra", "Gilbert Strang"),
    ("Fooled by Randomness", "Nassim Nicholas Taleb"),
    ("The Black Swan", "Nassim Nicholas Taleb"),
    ("Antifragile", "Nassim Nicholas Taleb"),
    ("Thinking in Systems", "Donella Meadows"),
    ("Poor Charlie's Almanack", "Charlie Munger"),
    ("The Almanack of Naval Ravikant", "Eric Jorgenson"),
    ("Zero to One", "Peter Thiel"),
    ("The Lean Startup", "Eric Ries"),
    ("Meditations on First Philosophy", "René Descartes"),
    ("Critique of Pure Reason", "Immanuel Kant"),
    ("The Structure of Scientific Revolutions", "Thomas Kuhn"),
    ("The Logic of Scientific Discovery", "Karl Popper"),
    ("Ways of Seeing", "John Berger"),
    ("The Elements of Style", "William Strunk"),
    ("On Writing Well", "William Zinsser"),
    ("The Sense of Style", "Steven Pinker"),
    ("How to Read a Book", "Mortimer J. Adler"),
    ("Crime and Punishment", "Fyodor Dostoevsky"),
    ("The Brothers Karamazov", "Fyodor Dostoevsky"),
    ("War and Peace", "Leo Tolstoy"),
    ("Anna Karenina", "Leo Tolstoy"),
    ("Ulysses", "James Joyce"),
    ("Moby-Dick", "Herman Melville"),
    ("The Odyssey", "Homer"),
    ("The Iliad", "Homer"),
    ("The Divine Comedy", "Dante Alighieri"),
    ("Hamlet", "William Shakespeare"),
    ("The Waste Land", "T. S. Eliot"),
    ("Siddhartha", "Hermann Hesse"),
    ("The Alchemist", "Paulo Coelho"),
    ("Man's Search for Meaning", "Viktor E. Frankl"),
    ("The Book of Disquiet", "Fernando Pessoa"),
    ("In Search of Lost Time", "Marcel Proust"),
    ("The Prophet", "Kahlil Gibran"),
    ("Brave New World", "Aldous Huxley"),
    ("Nineteen Eighty-Four", "George Orwell"),
    ("The Master and Margarita", "Mikhail Bulgakov"),
];

fn fold_char(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' | 'ē' => 'e',
        'ì' | 'í' | 'î' | 'ï' | 'ī' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' => 'o',
        'ù' | 'ú' | 'û' | 'ü' | 'ū' => 'u',
        'ý' | 'ÿ' => 'y',
        'ł' => 'l',
        'ß' => 's',
        'œ' => 'o',
        'æ' => 'a',
        other => other,
    }
}

/// Lowercase, accent-folded words of a title: `Gödel, Escher, Bach` → `godel escher bach`.
pub fn words(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in s.chars() {
        let c = fold_char(ch.to_lowercase().next().unwrap_or(ch));
        if c.is_alphanumeric() {
            cur.push(c);
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

const STOPWORDS: &[&str] = &[
    "the", "a", "an", "of", "and", "or", "to", "in", "on", "for", "with", "is", "are", "at", "by", "from", "as", "its", "it", "his", "her",
    "their", "you", "your", "mr", "mrs", "dr",
];

fn significant(words: &[String]) -> Vec<String> {
    let mut out: Vec<String> = words.iter().filter(|w| !STOPWORDS.contains(&w.as_str())).cloned().collect();
    if out.is_empty() {
        out = words.to_vec();
    }
    out
}

/// Normal form used for equality and dedupe: significant words joined by a space.
pub fn normalise_title(s: &str) -> String {
    significant(&words(s)).join(" ")
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = if ca == cb { 0 } else { 1 };
            cur[j + 1] = (prev[j + 1] + 1).min(cur[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 0..1 character similarity for two strings of any length.
pub fn char_similarity(a: &str, b: &str) -> f32 {
    let ac: Vec<char> = a.chars().filter(|c| c.is_alphanumeric()).collect();
    let bc: Vec<char> = b.chars().filter(|c| c.is_alphanumeric()).collect();
    let max = ac.len().max(bc.len());
    if max == 0 {
        return 0.0;
    }
    let d = levenshtein(&ac, &bc);
    1.0 - (d as f32 / max as f32)
}

fn token_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    // short words must agree exactly — "war" is not "way"
    if a.len() < 4 || b.len() < 4 {
        return false;
    }
    char_similarity(a, b) >= 0.78
}

/// How much a spine line looks like a title, 0..1.
pub fn title_score(line: &str, title: &str) -> f32 {
    let lw = significant(&words(line));
    let tw = significant(&words(title));
    if lw.is_empty() || tw.is_empty() {
        return 0.0;
    }
    let matched = lw.iter().filter(|w| tw.iter().any(|t| token_match(w, t))).count();
    if matched == 0 {
        return 0.0;
    }
    let line_cov = matched as f32 / lw.len() as f32;
    let title_cov = matched as f32 / tw.len() as f32;
    let char_sim = char_similarity(&lw.join(" "), &tw.join(" "));
    (0.6 * line_cov + 0.25 * title_cov + 0.15 * char_sim).min(1.0)
}

/// Best candidate for one spine line, or None when nothing clears the threshold.
pub fn match_line(line: &str, library: &[ShelfCandidate]) -> Option<ShelfMatch> {
    let text = clean_line(line);
    if text.is_empty() {
        return None;
    }
    let mut best: Option<ShelfMatch> = None;
    for cand in library {
        let mut score = title_score(&text, &cand.title);
        if score <= 0.0 {
            continue;
        }
        // A book already in the library wins a close tie with the catalogue.
        if cand.book_id.is_some() {
            score = (score + 0.02).min(1.0);
        }
        let better = match &best {
            None => true,
            Some(b) => score > b.score,
        };
        if better {
            best = Some(ShelfMatch {
                line: text.clone(),
                score,
                title: cand.title.clone(),
                author: cand.author.clone(),
                book_id: cand.book_id,
                source: cand.source.clone(),
            });
        }
    }
    best.filter(|m| m.score >= MATCH_THRESHOLD)
}

/// Match every OCR line against the library first, then the catalogue.
pub fn match_lines(lines: &[ShelfLine], library: &[ShelfCandidate]) -> Vec<ShelfMatch> {
    let mut pool: Vec<ShelfCandidate> = library.to_vec();
    for (title, author) in CATALOGUE {
        let dup = pool.iter().any(|c| normalise_title(&c.title) == normalise_title(title));
        if !dup {
            pool.push(ShelfCandidate {
                title: (*title).to_string(),
                author: (*author).to_string(),
                book_id: None,
                source: "catalogue".into(),
            });
        }
    }
    lines.iter().filter_map(|l| match_line(&l.text, &pool)).collect()
}

/// Tidy one OCR line: collapse whitespace, trim stray punctuation, drop junk.
pub fn clean_line(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| if c == '\u{2019}' || c == '\u{2018}' { '\'' } else { c })
        .filter(|c| !matches!(c, '|' | '¦' | '~' | '^' | '_' | '`')) 
        .collect();
    let alpha = cleaned.chars().filter(|c| c.is_alphabetic()).count();
    let total = cleaned.chars().filter(|c| !c.is_whitespace()).count();
    if alpha < 3 || (total > 0 && alpha * 2 < total) {
        return String::new();
    }
    let joined = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    joined.trim_matches(|c: char| !(c.is_alphanumeric() || c == '\'' || c == ')' || c == '!' || c == '?')).to_string()
}

/// Read Tesseract TSV into spine lines: one per recognised text line, with the
/// character-weighted confidence and the rotation the pass ran at.
pub fn parse_tsv_lines(tsv: &str, angle: i32) -> Vec<ShelfLine> {
    use std::collections::BTreeMap;
    struct Group {
        top: i32,
        left: i32,
        words: Vec<(i32, String, f32, usize)>,
    }
    // key = (block, par, line)
    let mut groups: BTreeMap<(i32, i32, i32), Group> = BTreeMap::new();
    for raw in tsv.lines().skip(1) {
        let cols: Vec<&str> = raw.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        let level = cols[0].trim().parse::<i32>().unwrap_or(0);
        if level != 5 {
            continue;
        }
        let block = cols[2].trim().parse::<i32>().unwrap_or(0);
        let par = cols[3].trim().parse::<i32>().unwrap_or(0);
        let line = cols[4].trim().parse::<i32>().unwrap_or(0);
        let left = cols[6].trim().parse::<i32>().unwrap_or(0);
        let top = cols[7].trim().parse::<i32>().unwrap_or(0);
        let conf = cols[10].trim().parse::<f32>().unwrap_or(-1.0);
        let text = cols[11].trim();
        if text.is_empty() || conf < 0.0 {
            continue;
        }
        let entry = groups.entry((block, par, line)).or_insert_with(|| Group {
            top,
            left,
            words: Vec::new(),
        });
        if top < entry.top {
            entry.top = top;
        }
        if left < entry.left {
            entry.left = left;
        }
        entry.words.push((left, text.to_string(), conf, text.chars().count().max(1)));
    }
    let mut ordered: Vec<(i32, i32, ShelfLine)> = Vec::new();
    for (_, group) in groups {
        let Group { top, left, mut words } = group;
        words.sort_by_key(|w| w.0);
        let chars: usize = words.iter().map(|w| w.3).sum();
        if chars == 0 {
            continue;
        }
        let conf = words.iter().map(|w| w.2 * w.3 as f32).sum::<f32>() / chars as f32;
        let text = clean_line(&words.iter().map(|w| w.1.clone()).collect::<Vec<_>>().join(" "));
        if text.is_empty() || conf < 30.0 {
            continue;
        }
        ordered.push((top, left, ShelfLine { text, confidence: (conf * 10.0).round() / 10.0, angle }));
    }
    ordered.sort_by_key(|(top, left, _)| (*top, *left));
    ordered.into_iter().map(|(_, _, l)| l).collect()
}

/// Merge the passes (0°, 90°, −90°): keep one line per normal form, highest
/// confidence, first-seen order.
pub fn merge_lines(lines: Vec<ShelfLine>) -> Vec<ShelfLine> {
    let mut out: Vec<ShelfLine> = Vec::new();
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for l in lines {
        let key = normalise_title(&l.text);
        if key.is_empty() {
            continue;
        }
        match index.get(&key) {
            Some(&i) => {
                if l.confidence > out[i].confidence {
                    out[i].confidence = l.confidence;
                    out[i].angle = l.angle;
                }
            }
            None => {
                index.insert(key, out.len());
                out.push(l);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lib() -> Vec<ShelfCandidate> {
        vec![
            ShelfCandidate {
                title: "The Joy of X".into(),
                author: "Steven Strogatz".into(),
                book_id: Some(7),
                source: "library".into(),
            },
            ShelfCandidate {
                title: "Thinking, Fast and Slow".into(),
                author: "Daniel Kahneman".into(),
                book_id: Some(3),
                source: "library".into(),
            },
        ]
    }

    #[test]
    fn normalises_accents_articles_and_punctuation() {
        assert_eq!(normalise_title("Gödel, Escher, Bach"), "godel escher bach");
        assert_eq!(normalise_title("The Joy of X"), "joy x");
        assert_eq!(normalise_title("  HOW   TO  SOLVE IT "), "how solve");
        assert_eq!(normalise_title("—"), "");
    }

    #[test]
    fn exact_and_clipped_spines_match() {
        let l = lib();
        let m = match_line("THE JOY OF X", &l).unwrap();
        assert_eq!(m.book_id, Some(7));
        assert!(m.score > 0.95);
        let m = match_line("JOY OF X", &l).unwrap();
        assert_eq!(m.book_id, Some(7));
        let m = match_line("THINKING FAST AND SLOW", &l).unwrap();
        assert_eq!(m.book_id, Some(3));
    }

    #[test]
    fn catalogue_matches_when_library_does_not() {
        let lines = vec![ShelfLine { text: "How to Solve It".into(), confidence: 88.0, angle: 0 }];
        let m = match_lines(&lines, &[]);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].title, "How to Solve It");
        assert_eq!(m[0].author, "George Pólya");
        assert_eq!(m[0].book_id, None);
        assert_eq!(m[0].source, "catalogue");
    }

    #[test]
    fn noise_and_other_objects_do_not_match() {
        assert!(match_line("a jar of pens", &lib()).is_none());
        assert!(match_line("WATER BOTTLE", &lib()).is_none());
        assert!(match_line("|  ~", &lib()).is_none());
        assert_eq!(clean_line("x"), "");
        assert_eq!(clean_line("1234"), "");
    }

    #[test]
    fn tsv_lines_group_words_with_weighted_confidence() {
        let tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
5\t1\t1\t1\t1\t1\t10\t20\t40\t14\t92.5\tTHE\n\
5\t1\t1\t1\t1\t2\t52\t20\t30\t14\t80.0\tJOY\n\
5\t1\t1\t1\t1\t3\t84\t20\t10\t14\t70.0\tOF\n\
5\t1\t1\t1\t1\t4\t94\t20\t12\t14\t88.0\tX\n\
5\t1\t1\t1\t2\t1\t10\t60\t80\t14\t20.0\tblur\n\
4\t1\t1\t1\t1\t1\t10\t20\t96\t14\t-1\t\n";
        let lines = parse_tsv_lines(tsv, 0);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "THE JOY OF X");
        assert!((lines[0].confidence - 82.8).abs() < 0.2, "weighted conf {}", lines[0].confidence);
        assert_eq!(lines[0].angle, 0);
    }

    #[test]
    fn merge_dedupes_across_rotation_passes() {
        let merged = merge_lines(vec![
            ShelfLine { text: "the joy of x".into(), confidence: 71.0, angle: 90 },
            ShelfLine { text: "The Joy of X".into(), confidence: 88.0, angle: 0 },
        ]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].confidence, 88.0);
        assert_eq!(merged[0].angle, 0);
    }
}
