//! The thought layer: free-form notes-to-self that ask for nothing.
//!
//! Thoughts live in `<vault>/.aswattha/thoughts.jsonl`, outside `notes/`, so
//! they are invisible to the graph, the search index, and every note count.
//! Each line is one JSON `Thought`; the file is append-only for `keep` /
//! `restore` / `fork`, and only updates (`update`) and `delete` rewrite it
//! atomically.
//!
//! A thought asks for no title, no state and no structure. It can still be
//! tended: set aside (parked, resurfaced later), challenged (the strongest
//! counterpoint written against it), connected (linked to a note), forked
//! (a variant kept alongside), decided against (kept — contexts change), or
//! thrown away (with `restore` for "put it back").

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use aswattha_core::ulid::{new_prefixed, now_ms};
use serde::{Deserialize, Serialize};

pub const STATUSES: [&str; 3] = ["kept", "set_aside", "decided_against"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Thought {
    pub id: String,
    pub text: String,
    pub at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub challenges: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork_of: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
}

impl Thought {
    pub fn new(id: impl Into<String>, text: impl Into<String>, at: i64) -> Self {
        Self {
            id: id.into(),
            text: text.into(),
            at,
            status: None,
            about: None,
            challenges: Vec::new(),
            links: Vec::new(),
            fork_of: None,
            quote: None,
            updated_at: None,
        }
    }

    /// `kept` unless the thought was explicitly parked or decided against.
    pub fn status(&self) -> &str {
        self.status.as_deref().unwrap_or("kept")
    }
}

/// Partial update for a thought; only `Some` fields change.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ThoughtPatch {
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub about: Option<String>,
    #[serde(default)]
    pub add_challenge: Option<String>,
    #[serde(default)]
    pub add_link: Option<String>,
    #[serde(default)]
    pub quote: Option<String>,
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

fn invalid(msg: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, msg)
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

fn append(vault_root: &Path, thought: &Thought) -> std::io::Result<()> {
    let path = thoughts_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let line = serde_json::to_string(thought).map_err(std::io::Error::other)?;
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    writeln!(file, "{line}")?;
    file.sync_all()?;
    Ok(())
}

fn rewrite(vault_root: &Path, thoughts: &[Thought]) -> std::io::Result<()> {
    let path = thoughts_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut out = String::new();
    for t in thoughts {
        out.push_str(&serde_json::to_string(t).map_err(std::io::Error::other)?);
        out.push('\n');
    }
    let tmp = path.with_extension("jsonl.tmp");
    fs::write(&tmp, out)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Keep a thought. Empty text is rejected: a thought still has to say something.
pub fn keep(vault_root: &Path, text: &str) -> std::io::Result<Thought> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(invalid("a thought needs some words"));
    }
    let thought = Thought::new(new_prefixed("thg_"), text, now_ms());
    append(vault_root, &thought)?;
    Ok(thought)
}

/// Put a thrown-away thought back exactly as it was.
pub fn restore(vault_root: &Path, thought: Thought) -> std::io::Result<Thought> {
    if thought.text.trim().is_empty() {
        return Err(invalid("a thought needs some words"));
    }
    if get(vault_root, &thought.id)?.is_some() {
        return Ok(thought);
    }
    append(vault_root, &thought)?;
    Ok(thought)
}

/// Remove one thought, rewriting the file atomically. Returns whether it existed.
pub fn delete(vault_root: &Path, id: &str) -> std::io::Result<bool> {
    let path = thoughts_path(vault_root);
    if !path.exists() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&path)?;
    let mut kept: Vec<Thought> = Vec::new();
    let mut removed = false;
    for line in raw.lines() {
        if let Some(t) = parse_line(line) {
            if t.id == id {
                removed = true;
            } else {
                kept.push(t);
            }
        }
    }
    if removed {
        rewrite(vault_root, &kept)?;
    }
    Ok(removed)
}

/// Apply a partial update to one thought.
pub fn update(vault_root: &Path, id: &str, patch: &ThoughtPatch) -> std::io::Result<Option<Thought>> {
    if let Some(status) = &patch.status {
        if !STATUSES.contains(&status.as_str()) {
            return Err(invalid(&format!("unknown thought status: {status}")));
        }
    }
    if let Some(text) = &patch.text {
        if text.trim().is_empty() {
            return Err(invalid("a thought needs some words"));
        }
    }
    let mut all = list(vault_root)?;
    let Some(thought) = all.iter_mut().find(|t| t.id == id) else {
        return Ok(None);
    };
    if let Some(text) = &patch.text {
        thought.text = text.trim().to_string();
    }
    if let Some(status) = &patch.status {
        thought.status = if status == "kept" {
            None
        } else {
            Some(status.clone())
        };
    }
    if let Some(about) = &patch.about {
        let trimmed = about.trim();
        thought.about = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(challenge) = &patch.add_challenge {
        let trimmed = challenge.trim();
        if !trimmed.is_empty() {
            thought.challenges.push(trimmed.to_string());
        }
    }
    if let Some(link) = &patch.add_link {
        let trimmed = link.trim();
        if !trimmed.is_empty() && !thought.links.iter().any(|l| l == trimmed) {
            thought.links.push(trimmed.to_string());
        }
    }
    if let Some(quote) = &patch.quote {
        let trimmed = quote.trim();
        thought.quote = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    thought.updated_at = Some(now_ms());
    let updated = thought.clone();
    rewrite(vault_root, &all)?;
    Ok(Some(updated))
}

/// Keep a variant of a thought alongside it. The fork shares the original's
/// `about` spine and records `fork_of`; it starts with the same text unless
/// a new variant is supplied.
pub fn fork(vault_root: &Path, id: &str, text: Option<&str>) -> std::io::Result<Option<Thought>> {
    let Some(original) = get(vault_root, id)? else {
        return Ok(None);
    };
    let body = text
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or(&original.text)
        .to_string();
    let now = now_ms();
    let mut variant = Thought::new(new_prefixed("thg_"), body, now);
    variant.about = original.about.clone();
    variant.quote = original.quote.clone();
    variant.fork_of = Some(original.id.clone());
    append(vault_root, &variant)?;
    Ok(Some(variant))
}
