//! Byte-identical parity tests: Blood WASM backend vs the Rust reference.

use aswattha_blood::{
    artifact_embedded, blood_available, BloodLinkScan, BloodWordDiff, LinkScan, RawLink,
    RustLinkScan, RustWordDiff, Step, WordDiff,
};

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn check_steps(a: &[&str], b: &[&str], steps: &[Step]) {
    let mut ai = 0usize;
    let mut bi = 0usize;
    for step in steps {
        match *step {
            Step::Equal(x, y) => {
                assert_eq!((x, y), (ai, bi), "equal out of order");
                assert_eq!(a[x], b[y], "equal tokens differ");
                ai += 1;
                bi += 1;
            }
            Step::Delete(x) => {
                assert_eq!(x, ai, "delete out of order");
                ai += 1;
            }
            Step::Insert(y) => {
                assert_eq!(y, bi, "insert out of order");
                bi += 1;
            }
        }
    }
    assert_eq!(ai, a.len());
    assert_eq!(bi, b.len());
}

fn diff_pair(a: &[&str], b: &[&str], max_d: usize, work_limit: usize) {
    let blood = BloodWordDiff.steps(a, b, max_d, work_limit);
    let rust = RustWordDiff.steps(a, b, max_d, work_limit).unwrap();
    let blood = match blood {
        Ok(v) => v,
        Err(e) => panic!("blood failed on {a:?} vs {b:?}: {e}"),
    };
    assert_eq!(blood, rust, "steps differ for {a:?} vs {b:?} (max_d={max_d}, work_limit={work_limit})");
    if let Some(steps) = &blood {
        check_steps(a, b, steps);
    }
}

#[test]
fn blood_artifact_loads() {
    assert!(artifact_embedded(), "checked-in WASM artifact is missing");
    assert!(blood_available(), "Blood WASM module failed to load");
}

#[test]
fn word_diff_fixtures_match_rust() {
    let cases: Vec<(Vec<&str>, Vec<&str>)> = vec![
        (vec![], vec![]),
        (vec![], vec!["hello", " ", "world"]),
        (vec!["a"], vec!["b"]),
        (vec!["the", " ", "quick", " ", "brown", " ", "fox"], vec!["the", " ", "quick", " ", "red", " ", "fox"]),
        (vec!["x", " ", "y"], vec!["x", " ", "y"]),
        (vec!["a", "b", "c", "d"], vec!["a", "c", "b", "d"]),
        (vec!["é", " ", "😀"], vec!["é", " ", "😀", "!"]),
        (vec![" ", "\n", "a"], vec!["\n", " ", "a"]),
        (vec!["one", " ", "two", " ", "three"], vec!["four", " ", "five"]),
    ];
    for (a, b) in &cases {
        for &(max_d, work_limit) in &[(0usize, 0usize), (1, 1), (2, 10), (5, 100), (1000, 8_000_000)] {
            diff_pair(a, b, max_d, work_limit);
        }
    }
}

#[test]
fn word_diff_fuzz_matches_rust() {
    let alphabet = ["a", "b", "c", "ab", "ba", " ", "\n", "\t", "é", "😀", "x'y", ".", "[[", "]]"];
    let mut rng = Rng::new(0xA11CE);
    for case in 0..600 {
        let na = rng.below(22);
        let nb = rng.below(22);
        let mut a: Vec<&str> = Vec::with_capacity(na);
        for _ in 0..na {
            a.push(alphabet[rng.below(alphabet.len())]);
        }
        let mut b: Vec<&str> = Vec::with_capacity(nb);
        if case % 3 == 0 && !a.is_empty() {
            b.extend_from_slice(&a);
            let edits = 1 + rng.below(4);
            for _ in 0..edits {
                match rng.below(3) {
                    0 if !b.is_empty() => {
                        let i = rng.below(b.len());
                        b[i] = alphabet[rng.below(alphabet.len())];
                    }
                    1 if !b.is_empty() => {
                        let i = rng.below(b.len());
                        b.remove(i);
                    }
                    _ => {
                        let i = rng.below(b.len() + 1);
                        b.insert(i, alphabet[rng.below(alphabet.len())]);
                    }
                }
            }
        } else {
            for _ in 0..nb {
                b.push(alphabet[rng.below(alphabet.len())]);
            }
        }
        let max_d = [0usize, 1, 2, 3, 5, 10, 40, 1000][rng.below(8)];
        let work_limit = [1usize, 5, 25, 200, 1_000_000][rng.below(5)];
        diff_pair(&a, &b, max_d, work_limit);
    }
}

fn scan_pair(text: &str) {
    let blood = BloodLinkScan.scan(text);
    let rust = RustLinkScan.scan(text).unwrap();
    let blood = match blood {
        Ok(v) => v,
        Err(e) => panic!("blood scan failed on {text:?}: {e}"),
    };
    assert_eq!(blood, rust, "raw links differ for {text:?}");
    for link in &blood {
        assert!(link.start <= link.end && link.end <= text.len());
        assert!(text.is_char_boundary(link.start));
        assert!(text.is_char_boundary(link.end));
    }
}

#[test]
fn link_scan_fixtures_match_rust() {
    let fixtures = [
        "",
        "no links here",
        "See [[Alpha]] and [[Beta|the beta one]] and [[Gamma#Section]].\n\n![[Image.png]]\n\n`[[not a link]]` and ``[[also not]]``\n\n```\n[[fenced out]]\n```\n\n[[Alpha]] again",
        "Jump to [[#Heading]] and [[ ]]",
        "[[a|b#c]] [[a#b|c]] [[a^b#c]] [[a#b^c]] [[a|b^c]]",
        "![[a]] !![[b]] x![[c]]",
        "[[a[b]] [[a]]b]] [[ [[nested]]",
        "`unclosed [[hidden]]\n[[shown]]",
        "````\n[[in four]]\n```\n[[still in]]\n````\n[[out]]",
        "~~~\n[[tilde fence]]\n~~~\n[[after]]",
        "```rust\n[[in info fence]]\n```\n[[after info]]",
        "``` x ` y\n[[not a fence]]",
        "   ```\n[[indented fence]]\n   ```\n[[after indented]]",
        "```\r\n[[crlf fence]]\r\n```\r\n[[after crlf]]",
        "[[ a ]] [[\u{00A0}b\u{00A0}]] [[\u{2003}c\u{3000}]]",
        "\u{00A0}```\n[[x]]\n```\n[[y]]",
        "a\rb [[x]]\r\n[[y]]",
        "[[a\nb]]\n[[c]]",
        "text `code [[hidden]] code` [[visible]]",
        "`` `` [[x]]",
        "`a`b`c` [[x]]",
        "```\n[[a]]\n```tail\n[[b]]\n```\n[[c]]",
        "~~~info with ` backticks\n[[a]]\n~~~\n[[b]]",
        "text [[a]] mid [[b|c]] tail",
        "[[target]]]] [[more]]",
        "[[a|]] [[|b]] [[#]] [[^]]",
        "é [[café]] 😀 [[x]]",
    ];
    for text in fixtures {
        scan_pair(text);
    }
}

#[test]
fn link_scan_fuzz_matches_rust() {
    let pieces = [
        "[[", "]]", "[", "]", "|", "#", "^", "!", "a", "b", " ", "\t", "\n", "\r", "`", "``",
        "```", "~~~", "````", "x", "é", "😀", "\u{00A0}", "\u{2003}", "foo", "bar", "[[a]]",
        "[[b|c]]", "![[d]]", "[[e#f]]", "[[g^h]]",
    ];
    let mut rng = Rng::new(0xB100D);
    for _ in 0..600 {
        let count = rng.below(30);
        let mut text = String::new();
        for _ in 0..count {
            text.push_str(pieces[rng.below(pieces.len())]);
        }
        scan_pair(&text);
    }
}

#[test]
fn raw_links_are_inner_spans() {
    let text = "See [[ Alpha | alias ]] and ![[ Gamma ]] and [[#Heading]] and [[Note#^blk_1]]";
    let links: Vec<RawLink> = BloodLinkScan.scan(text).unwrap();
    assert_eq!(links.len(), 4);
    let inners: Vec<(&str, bool)> = links
        .iter()
        .map(|l| (&text[l.start..l.end], l.embed))
        .collect();
    assert_eq!(
        inners,
        vec![
            (" Alpha | alias ", false),
            (" Gamma ", true),
            ("#Heading", false),
            ("Note#^blk_1", false),
        ]
    );
}
