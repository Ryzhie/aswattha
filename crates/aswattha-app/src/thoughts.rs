//! The thought layer: free-form notes-to-self that ask for nothing.
//!
//! Thoughts live in `<vault>/.aswattha/thoughts.jsonl`, outside `notes/`, so
//! they are invisible to the graph, the search index, and every note count.
//! Each line is one JSON `Thought`; the file is append-only for `keep`, and
//! only `delete` (used by crystallize / throw away) rewrites it atomically.

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use aswattha_core::ulid::{new_prefixed, now_ms};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Thought {
    pub id: String,
    pub text: String,
    pub at: i64,
}

pub fn thoughts_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".aswattha").join("thoughts.jsonl")
}

fn parse_line(line: &str) -> Option<Thought> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<Thought>(trimmed).ok()
}

/// All kept thoughts, newest first.
pub fn list(vault_root: &Path) -> std::io::Result<Vec<Thought>> {
    let path = thoughts_path(vault_root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = fs::File::open(path)?;
    let mut out: Vec<Thought> = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| parse_line(&line))
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));
    Ok(out)
}

pub fn get(vault_root: &Path, id: &str) -> std::io::Result<Option<Thought>> {
    Ok(list(vault_root)?.into_iter().find(|t| t.id == id))
}

/// Keep a thought. Empty text is rejected: a thought still has to say something.
pub fn keep(vault_root: &Path, text: &str) -> std::io::Result<Thought> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "a thought needs some words",
        ));
    }
    let thought = Thought {
        id: new_prefixed("thg_"),
        text,
        at: now_ms(),
    };
    let path = thoughts_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let line = serde_json::to_string(&thought).map_err(std::io::Error::other)?;
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    writeln!(file, "{line}")?;
    file.sync_all()?;
    Ok(thought)
}

/// Remove one thought, rewriting the file atomically. Returns whether it existed.
pub fn delete(vault_root: &Path, id: &str) -> std::io::Result<bool> {
    let path = thoughts_path(vault_root);
    if !path.exists() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&path)?;
    let mut kept = String::new();
    let mut removed = false;
    for line in raw.lines() {
        match parse_line(line) {
            Some(t) if t.id == id => removed = true,
            Some(_) => {
                kept.push_str(line.trim());
                kept.push('\n');
            }
            None => {}
        }
    }
    if removed {
        let tmp = path.with_extension("jsonl.tmp");
        fs::write(&tmp, kept)?;
        fs::rename(&tmp, &path)?;
    }
    Ok(removed)
}
