//! Real-path benchmark: Blood WASM backend vs the Rust reference for the two
//! operations aswattha-core delegates (`WordDiff::steps`, `LinkScan::scan`),
//! plus the active end-to-end `aswattha_core::compare` / `extract_wikilinks`.
//!
//! Run with `cargo run --release -p aswattha-core --example blood_bench`.
//! Run with `ASWATTHA_BLOOD=0` in the environment to see the Rust active path.

use std::hint::black_box;
use std::time::Instant;

use aswattha_blood::{
    active_backend, blood_available, BloodLinkScan, BloodWordDiff, LinkScan, RustLinkScan,
    RustWordDiff, WordDiff,
};
use aswattha_core::diff::tokenize;
use aswattha_core::{compare, markdown};

fn bench<F: FnMut()>(mut f: F, iters: u32) -> f64 {
    for _ in 0..(iters / 10).max(1) {
        f();
    }
    let mut samples = Vec::with_capacity(5);
    for _ in 0..5 {
        let start = Instant::now();
        for _ in 0..iters {
            f();
        }
        samples.push(start.elapsed().as_nanos() as f64 / iters as f64);
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    samples[2]
}

fn mids<'a>(a: &'a [String], b: &'a [String]) -> (&'a [String], &'a [String]) {
    let mut prefix = 0;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }
    (&a[prefix..a.len() - suffix], &b[prefix..b.len() - suffix])
}

fn make_para(words: usize, seed: u64) -> String {
    let vocab = [
        "alpha", "beta", "gamma", "delta", "epsilon", "zeta", "theta", "iota", "kappa", "lambda",
        "mu", "nu", "xi", "omicron", "pi", "rho", "sigma", "tau", "upsilon", "phi",
    ];
    let mut x = seed;
    let mut out = String::new();
    for i in 0..words {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        if i > 0 {
            out.push(' ');
        }
        out.push_str(vocab[(x % vocab.len() as u64) as usize]);
    }
    out
}

fn scatter_edits(text: &str, count: usize, seed: u64) -> String {
    let mut words: Vec<String> = text.split(' ').map(|s| s.to_string()).collect();
    let mut x = seed;
    for i in 0..count.min(words.len()) {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        let idx = (x as usize) % words.len();
        words[idx] = format!("edit{i}");
    }
    words.join(" ")
}

fn make_corpus(notes: usize) -> String {
    let mut out = String::new();
    for i in 0..notes {
        out.push_str(&format!(
            "Note {i} links to [[Note {}]] and [[Target {}|alias {}]] and [[Topic {}#Heading]].\n\
             Inline `[[not a link {i}]]` and a sentence about thinking systems.\n\n",
            (i * 7) % notes,
            (i * 13) % 997,
            i % 13,
            i % 97
        ));
    }
    out
}

fn main() {
    let active = active_backend();
    println!("active backend: {active}");
    if !blood_available() {
        println!("blood artifact unavailable; Blood columns will mirror Rust");
    }

    let p200 = make_para(200, 0x1234);
    let p200_one = scatter_edits(&p200, 1, 7);
    let p200_scattered = scatter_edits(&p200, 12, 9);
    let p200_rewrite = make_para(200, 0x9999);
    let doc2000 = make_para(2000, 0x5678);
    let doc2000_scattered = scatter_edits(&doc2000, 20, 11);

    let diff_cases: Vec<(&str, String, String)> = vec![
        ("para200_identical", p200.clone(), p200.clone()),
        ("para200_one_word", p200.clone(), p200_one),
        ("para200_scattered", p200.clone(), p200_scattered),
        ("para200_rewrite", p200.clone(), p200_rewrite),
        ("doc2000_scattered", doc2000.clone(), doc2000_scattered),
    ];

    println!("\nword diff (steps over core-tokenized mids, budget 1000, work 8M):");
    println!(
        "{:<22} {:>9} {:>12} {:>12} {:>8}",
        "case", "in_bytes", "blood_us", "rust_us", "ratio"
    );
    for (name, old, new) in &diff_cases {
        let a = tokenize(old);
        let b = tokenize(new);
        let (am, bm) = mids(&a, &b);
        let ar: Vec<&str> = am.iter().map(String::as_str).collect();
        let br: Vec<&str> = bm.iter().map(String::as_str).collect();
        let blood = BloodWordDiff
            .steps(&ar, &br, 1000, 8_000_000)
            .expect("blood diff");
        let rust = RustWordDiff
            .steps(&ar, &br, 1000, 8_000_000)
            .expect("rust diff");
        assert_eq!(blood, rust, "blood and rust steps differ on {name}");
        let iters = if name.contains("rewrite") { 20 } else if name.starts_with("doc") { 40 } else { 200 };
        let blood_ns = bench(
            || {
                black_box(BloodWordDiff.steps(black_box(&ar), black_box(&br), 1000, 8_000_000))
                    .unwrap();
            },
            iters,
        );
        let rust_ns = bench(
            || {
                black_box(RustWordDiff.steps(black_box(&ar), black_box(&br), 1000, 8_000_000))
                    .unwrap();
            },
            iters,
        );
        println!(
            "{:<22} {:>9} {:>12.2} {:>12.2} {:>8.2}",
            name,
            old.len() + new.len(),
            blood_ns / 1000.0,
            rust_ns / 1000.0,
            blood_ns / rust_ns
        );
    }

    println!("\nend-to-end aswattha_core::compare (active backend):");
    for (name, old, new) in &diff_cases {
        let iters = if name.contains("rewrite") { 20 } else if name.starts_with("doc") { 40 } else { 200 };
        let ns = bench(
            || {
                black_box(compare(black_box(old), black_box(new)));
            },
            iters,
        );
        println!("{name:<22} {:>12.2} us", ns / 1000.0);
    }

    let corpus = make_corpus(10_000);
    println!("\nlink scan (corpus: {} bytes, 10k notes):", corpus.len());
    let blood_links = BloodLinkScan.scan(&corpus).expect("blood scan");
    let rust_links = RustLinkScan.scan(&corpus).expect("rust scan");
    assert_eq!(blood_links, rust_links, "blood and rust scans differ");
    let links = markdown::extract_wikilinks(&corpus);
    assert_eq!(links.len(), rust_links.len());
    let blood_ns = bench(
        || {
            black_box(BloodLinkScan.scan(black_box(&corpus))).unwrap();
        },
        10,
    );
    let rust_ns = bench(
        || {
            black_box(RustLinkScan.scan(black_box(&corpus))).unwrap();
        },
        10,
    );
    let e2e_ns = bench(
        || {
            black_box(markdown::extract_wikilinks(black_box(&corpus)));
        },
        10,
    );
    println!("links found: {}", links.len());
    println!(
        "scan: blood {:.2} ms  rust {:.2} ms  ratio {:.2}",
        blood_ns / 1e6,
        rust_ns / 1e6,
        blood_ns / rust_ns
    );
    println!(
        "extract_wikilinks end-to-end (active backend): {:.2} ms",
        e2e_ns / 1e6
    );

    let note = "See [[Alpha]] and [[Beta|the beta one]] and [[Gamma#Section]].\n\n![[Image.png]]\n\n`[[not a link]]` and ``[[also not]]``\n\n```\n[[fenced out]]\n```\n\n[[Alpha]] again";
    let note_blood = BloodLinkScan.scan(note).unwrap();
    let note_rust = RustLinkScan.scan(note).unwrap();
    assert_eq!(note_blood, note_rust);
    println!(
        "\nmarkdown_note: {} bytes, {} raw links",
        note.len(),
        note_blood.len()
    );
}
