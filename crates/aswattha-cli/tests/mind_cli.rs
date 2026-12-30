//! End-to-end CLI tests for the W14 Gardener commands: parse, bonds,
//! clusters, suggest, growth, at, export, import.

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};

use serde_json::Value;
use tempfile::TempDir;

struct Runner {
    _dir: TempDir,
    root: PathBuf,
    state: PathBuf,
}

impl Runner {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let state = dir.path().join("state");
        fs::create_dir_all(&root).unwrap();
        Runner {
            _dir: dir,
            root,
            state,
        }
    }

    fn raw(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_aswattha"))
            .args(args)
            .current_dir(&self.root)
            .env("ASWATTHA_STATE_DIR", &self.state)
            .env_remove("ASWATTHA_VAULT")
            .output()
            .unwrap()
    }

    fn run(&self, args: &[&str]) -> String {
        let out = self.raw(args);
        assert!(
            out.status.success(),
            "command {:?} failed:\nstdout: {}\nstderr: {}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    fn run_json(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        serde_json::from_str(&out)
            .unwrap_or_else(|e| panic!("invalid JSON from {args:?}: {e}\n{out}"))
    }

    fn run_fail(&self, args: &[&str]) -> String {
        let out = self.raw(args);
        assert!(!out.status.success(), "expected failure for {args:?}");
        String::from_utf8_lossy(&out.stderr).to_string()
    }

    fn init(&self) {
        self.run(&["init", "--name", "mind-cli"]);
    }
}

#[test]
fn gardener_cli_end_to_end() {
    let r = Runner::new();
    r.init();

    r.run(&[
        "new",
        "Photosynthesis",
        "--body",
        "Photosynthesis converts light energy into chemical energy.",
    ]);
    r.run(&[
        "new",
        "Plants",
        "--body",
        "Plants use photosynthesis to convert light into sugar.",
    ]);
    r.run(&[
        "new",
        "Energy Logic",
        "--body",
        "Cells convert fuel into usable energy.\n\nBecause mitochondria release stored energy, the cell can work. Therefore energy is conserved.\n\nHowever, the cell does not create energy from nothing.",
    ]);
    r.run(&[
        "new",
        "Foxes",
        "--body",
        "The quick brown fox jumps over the lazy dog. The quick brown fox sleeps in the sun.",
    ]);

    // --- parse ----------------------------------------------------------
    let parse = r.run_json(&["parse", "Energy Logic", "--json"]);
    assert_eq!(parse["blocks"].as_array().unwrap().len(), 3);
    let first_tokens = parse["blocks"][0]["tokens"].as_array().unwrap();
    assert!(first_tokens
        .iter()
        .any(|t| t["norm"] == "cells" && t["pos"] == "noun"));
    assert!(first_tokens
        .iter()
        .any(|t| t["norm"] == "convert" && t["pos"] == "verb"));
    let chains = parse["chains"].as_array().unwrap();
    assert!(chains
        .iter()
        .any(|c| c["role"] == "reason" && c["suggested_edge"]["kind"] == "grounds"));
    assert!(chains
        .iter()
        .any(|c| c["role"] == "contrast" && c["suggested_edge"]["kind"] == "contrasts"));
    assert!(chains
        .iter()
        .any(|c| c["role"] == "implication" && c["sentence"] == 1));
    let block_id = parse["blocks"][0]["block_id"].as_str().unwrap().to_string();
    let one = r.run_json(&["parse", "Energy Logic", "--block", &block_id, "--json"]);
    assert_eq!(one["block_id"], block_id.as_str());
    assert!(one["tokens"].as_array().unwrap().len() > 3);

    // --- bonds ----------------------------------------------------------
    let bonds = r.run_json(&["bonds", "--json"]);
    let arr = bonds.as_array().unwrap();
    assert!(!arr.is_empty(), "expected a bond: {bonds}");
    let bond = arr
        .iter()
        .find(|b| b["from_note_id"].is_string())
        .unwrap();
    let id = bond["id"].as_str().unwrap();
    assert!(bond["evidence"]["explanation"]
        .as_str()
        .unwrap()
        .contains("shared"));
    let explained = r.run_json(&["bonds", "--explain", id, "--json"]);
    assert_eq!(explained["id"], id);
    let note_bonds = r.run_json(&["bonds", "--note", "Photosynthesis", "--json"]);
    assert!(!note_bonds.as_array().unwrap().is_empty());
    let none = r.run_json(&["bonds", "--kind", "contrasts", "--min-score", "0.99", "--json"]);
    assert!(none.as_array().unwrap().is_empty());
    let recomputed = r.run_json(&["bonds", "--recompute", "--json"]);
    assert_eq!(recomputed["provider"], "tfidf");
    assert!(recomputed["bonds"].as_u64().unwrap() >= 1);
    // Text output is human-readable too.
    let text = r.run(&["bonds"]);
    assert!(text.contains("why:"));

    // --- clusters -------------------------------------------------------
    let clusters = r.run_json(&["clusters", "--json"]);
    let carr = clusters.as_array().unwrap();
    assert!(!carr.is_empty());
    assert!(carr[0]["id"].as_str().unwrap().starts_with("cl_"));
    assert!(!carr[0]["keywords"].as_array().unwrap().is_empty());
    let filtered = r.run_json(&["clusters", "--min-size", "99", "--json"]);
    assert!(filtered.as_array().unwrap().is_empty());
    let ctext = r.run(&["clusters"]);
    assert!(ctext.contains("cl_"));

    // --- suggest (Echo) -------------------------------------------------
    let next = r.run_json(&["suggest", "The quick ", "--json"]);
    let sarr = next.as_array().unwrap();
    assert!(!sarr.is_empty(), "expected suggestions: {next}");
    assert_eq!(sarr[0]["text"].as_str().unwrap().to_lowercase(), "brown fox");
    let comp = r.run_json(&["suggest", "The quick br", "--json"]);
    let carr = comp.as_array().unwrap();
    assert_eq!(carr[0]["text"].as_str().unwrap().to_lowercase(), "brown");
    assert_eq!(carr[0]["insert"], "own");
    let stats = r.run_json(&["suggest", "--stats", "--json"]);
    assert!(stats["words"].as_u64().unwrap() >= 8);
    assert!(stats["phrases"].as_u64().unwrap() >= 2);
    let accepted = r.run_json(&["suggest", "--accept", "brown fox", "--json"]);
    assert_eq!(accepted["accepted"], "brown fox");
    let rejected = r.run_json(&["suggest", "--reject", "brown fox", "--json"]);
    assert_eq!(rejected["rejected"], "brown fox");

    // --- growth + at (time-travel) --------------------------------------
    let growth = r.run_json(&["growth", "--json"]);
    assert!(growth["totals"]["notes"].as_u64().unwrap() >= 4);
    assert!(growth["totals"]["bonds"].as_u64().unwrap() >= 1);
    assert!(!growth["days"].as_array().unwrap().is_empty());
    let today = growth["days"][0]["date"].as_str().unwrap().to_string();
    assert!(growth["days"][0]["notes_created"].as_u64().unwrap() >= 4);
    let ancient = r.run_json(&["growth", "--at", "2000-01-01", "--json"]);
    assert_eq!(ancient["counts"]["notes"], 0);
    assert_eq!(ancient["counts"]["blocks"], 0);
    let at = r.run_json(&["at", "2999-01-01", "--json"]);
    assert_eq!(at["counts"]["notes"], 4);
    assert!(at["counts"]["blocks"].as_u64().unwrap() >= 5);
    assert!(at["counts"]["bonds"].as_u64().unwrap() >= 1);
    assert!(at["counts"]["clusters"].as_u64().unwrap() >= 1);
    let at_today = r.run_json(&["at", &today, "--json"]);
    assert_eq!(at_today["counts"]["notes"], 4);
    let bad_date = r.run_fail(&["at", "not-a-date"]);
    assert!(bad_date.contains("invalid date"));

    // --- export ---------------------------------------------------------
    let bundle = r.root.join("out/garden.tar");
    let export = r.run_json(&["export", bundle.to_str().unwrap(), "--json"]);
    assert_eq!(export["format"], "aswattha-vault/1");
    assert_eq!(export["notes"], 4);
    assert!(bundle.exists());
    // The archive is a readable ustar tar.
    let raw = fs::read(&bundle).unwrap();
    assert!(raw.len() > 1024);
    assert_eq!(&raw[257..262], b"ustar");

    // --- import into a fresh vault --------------------------------------
    let r2 = Runner::new();
    r2.init();
    // dry-run first
    let dry = r2.run_json(&["import", bundle.to_str().unwrap(), "--dry-run", "--json"]);
    assert_eq!(dry["dry_run"], true);
    assert_eq!(dry["notes_added"], 4);
    assert_eq!(r2.run_json(&["list", "--json"]).as_array().unwrap().len(), 0);
    // real import
    let imported = r2.run_json(&["import", bundle.to_str().unwrap(), "--json"]);
    assert_eq!(imported["format"], "aswattha-vault/1");
    assert_eq!(imported["notes_added"], 4);
    assert!(imported["checksums_verified"].as_u64().unwrap() > 0);
    let notes = r2.run_json(&["list", "--json"]);
    assert_eq!(notes.as_array().unwrap().len(), 4);
    // The imported vault has working Parser, bonds, Echo and growth.
    let parse2 = r2.run_json(&["parse", "Energy Logic", "--json"]);
    assert_eq!(parse2["blocks"].as_array().unwrap().len(), 3);
    assert!(!r2.run_json(&["bonds", "--json"]).as_array().unwrap().is_empty());
    let echo2 = r2.run_json(&["suggest", "The quick br", "--json"]);
    assert_eq!(echo2[0]["text"].as_str().unwrap().to_lowercase(), "brown");
    let growth2 = r2.run_json(&["growth", "--json"]);
    assert!(growth2["totals"]["notes"].as_u64().unwrap() >= 4);
    // Re-import is idempotent.
    let again = r2.run_json(&["import", bundle.to_str().unwrap(), "--json"]);
    assert_eq!(again["notes_added"], 0);
    assert_eq!(again["notes_updated"], 0);
    assert_eq!(again["notes_unchanged"], 4);
}
