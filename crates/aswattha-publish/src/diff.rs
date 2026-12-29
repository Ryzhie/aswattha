//! Local note model and the publish-dialog diff: NEW / CHANGED / UNCHANGED /
//! REMOVED. Precedence follows ORIG-44 §7: manual publish is the default;
//! auto-publish is opt-in per folder and only for notes with frontmatter
//! `publish: true` that are neither `draft: true` nor `visibility: private`.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use aswattha_core::frontmatter::parse_note_file;
use aswattha_core::markdown::extract_wikilinks;
use aswattha_core::ulid::{format_rfc3339, now_ms};
use aswattha_core::Vault;

use crate::error::PublishError;
use crate::hash::{content_hash, ContentFields};
use crate::model::{GardenIndex, IndexNote, PublishMeta, PublishRequest, KINDS, VISIBILITIES};

const KNOWN_EXTRA: &[&str] = &[
    "publish",
    "draft",
    "visibility",
    "slug",
    "description",
    "date",
    "cover",
    "cssclasses",
    "kind",
    "format",
    "variorumRev",
    "variorum_rev",
];

/// Lowercase ASCII slug matching the server's `^[a-z0-9]+(?:-[a-z0-9]+)*$`
/// (with common Latin accents transliterated like the server's NFKD step).
pub fn slug_for_title(title: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in title.chars() {
        let mapped: Option<char> = match ch.to_ascii_lowercase() {
            c if c.is_ascii_alphanumeric() => Some(c),
            'é' | 'è' | 'ê' | 'ë' => Some('e'),
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => Some('a'),
            'í' | 'ì' | 'î' | 'ï' => Some('i'),
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' => Some('o'),
            'ú' | 'ù' | 'û' | 'ü' => Some('u'),
            'ñ' => Some('n'),
            'ç' => Some('c'),
            'ý' | 'ÿ' => Some('y'),
            'ø' => Some('o'),
            _ => None,
        };
        match mapped {
            Some(c) => {
                out.push(c);
                prev_dash = false;
            }
            None => {
                if !prev_dash && !out.is_empty() {
                    out.push('-');
                    prev_dash = true;
                }
            }
        }
    }
    let trimmed = out.trim_matches('-');
    let cut: String = trimmed.chars().take(80).collect();
    let cut = cut.trim_matches('-').to_string();
    if cut.is_empty() {
        "note".to_string()
    } else {
        cut
    }
}

pub fn is_valid_slug(slug: &str) -> bool {
    if slug.is_empty() || slug.len() > 80 {
        return false;
    }
    let bytes = slug.as_bytes();
    if bytes[0] == b'-' || bytes[bytes.len() - 1] == b'-' {
        return false;
    }
    let mut prev_dash = false;
    for &b in bytes {
        if b == b'-' {
            if prev_dash {
                return false;
            }
            prev_dash = true;
        } else if b.is_ascii_lowercase() || b.is_ascii_digit() {
            prev_dash = false;
        } else {
            return false;
        }
    }
    true
}

fn today_utc() -> String {
    format_rfc3339(now_ms()).chars().take(10).collect()
}

fn as_bool(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.trim().eq_ignore_ascii_case("true"),
        _ => false,
    }
}

fn as_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::Bool(b)) => Some(b.to_string()),
        _ => None,
    }
}

fn as_string_list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|x| match x {
                Value::String(s) => Some(s.trim().to_string()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect(),
        Some(Value::String(s)) => s
            .split(',')
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

fn valid_cover(s: &str) -> bool {
    let rest = match s.strip_prefix("garden/assets/") {
        Some(r) => r,
        None => return false,
    };
    let (sha, ext) = match rest.rsplit_once('.') {
        Some(parts) => parts,
        None => return false,
    };
    sha.len() == 64
        && sha.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && !ext.is_empty()
        && ext.len() <= 8
        && ext.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// A vault note rendered for publishing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocalNote {
    pub slug: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub date: String,
    pub markdown: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    pub visibility: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default)]
    pub cssclasses: Vec<String>,
    #[serde(default)]
    pub meta_extra: BTreeMap<String, Value>,
    #[serde(default)]
    pub publish_flag: bool,
    #[serde(default)]
    pub draft_flag: bool,
    #[serde(default)]
    pub links: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variorum_rev: Option<String>,
}

impl LocalNote {
    /// Parse a Markdown note file (frontmatter + body) into a publish candidate.
    pub fn from_markdown(source: &str, source_path: Option<String>) -> Result<LocalNote, PublishError> {
        let (parsed, body) = parse_note_file(source)?;
        let parsed = parsed.unwrap_or_default();
        let extra = &parsed.extra;

        let title = parsed
            .title
            .clone()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .or_else(|| {
                aswattha_core::markdown::first_heading(&body)
            })
            .or_else(|| {
                source_path.as_deref().and_then(|p| {
                    Path::new(p)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .map(|s| s.replace(['-', '_'], " "))
                })
            })
            .unwrap_or_else(|| "Untitled".to_string());
        let title = if title.trim().is_empty() {
            "Untitled".to_string()
        } else {
            title.trim().chars().take(200).collect()
        };

        let slug = as_string(extra.get("slug"))
            .filter(|s| is_valid_slug(s))
            .unwrap_or_else(|| slug_for_title(&title));

        let description = as_string(extra.get("description")).unwrap_or_default();
        let tags = parsed.tags.clone();
        let aliases = parsed.aliases.clone();

        let date = as_string(extra.get("date"))
            .filter(|d| valid_date(d))
            .or_else(|| {
                parsed
                    .created
                    .as_deref()
                    .map(|c| c.chars().take(10).collect::<String>())
                    .filter(|d| valid_date(d))
            })
            .unwrap_or_else(today_utc);

        let draft_flag = as_bool(extra.get("draft"));
        let publish_flag = as_bool(extra.get("publish"));
        let status = if draft_flag { "draft" } else { "published" }.to_string();

        let visibility = as_string(extra.get("visibility"))
            .map(|v| v.to_lowercase())
            .filter(|v| VISIBILITIES.contains(&v.as_str()))
            .unwrap_or_else(|| "private".to_string());

        let kind = as_string(extra.get("kind"))
            .map(|k| k.to_lowercase())
            .filter(|k| KINDS.contains(&k.as_str()))
            .or_else(|| {
                parsed
                    .note_type
                    .as_deref()
                    .map(|t| t.to_lowercase())
                    .filter(|t| KINDS.contains(&t.as_str()))
            })
            .unwrap_or_else(|| "note".to_string());

        let format = as_string(extra.get("format"))
            .map(|f| f.to_lowercase())
            .filter(|f| ["markdown", "json", "html", "image"].contains(&f.as_str()));

        let cover = as_string(extra.get("cover")).filter(|c| valid_cover(c));
        let cssclasses = as_string_list(extra.get("cssclasses"))
            .into_iter()
            .filter(|c| c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
            .collect();
        let variorum_rev = as_string(extra.get("variorumRev"))
            .or_else(|| as_string(extra.get("variorum_rev")));

        let mut meta_extra = BTreeMap::new();
        for (key, value) in extra {
            if KNOWN_EXTRA.contains(&key.as_str()) {
                continue;
            }
            if key == "id" || key == "title" || key == "type" || key == "tags" || key == "aliases"
                || key == "created" || key == "updated"
            {
                continue;
            }
            meta_extra.insert(key.clone(), value.clone());
        }

        Ok(LocalNote {
            slug,
            title,
            description,
            tags,
            aliases,
            date,
            markdown: body,
            kind,
            format,
            data: None,
            visibility,
            status,
            cover,
            cssclasses,
            meta_extra,
            publish_flag,
            draft_flag,
            links: Vec::new(),
            source_path,
            variorum_rev,
        })
    }

    /// Build a JSON Canvas / moodboard candidate from a canvas JSON file.
    pub fn from_canvas_json(
        slug: &str,
        title: &str,
        data: Value,
        kind: &str,
        visibility: &str,
    ) -> Result<LocalNote, PublishError> {
        if !is_valid_slug(slug) {
            return Err(PublishError::Validation(format!(
                "invalid slug '{slug}': must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ and be at most 80 chars"
            )));
        }
        if !KINDS.contains(&kind) || kind == "note" || kind == "essay" {
            return Err(PublishError::Validation(
                "canvas kind must be one of canvas, moodboard, collection".into(),
            ));
        }
        let visibility = if VISIBILITIES.contains(&visibility) {
            visibility.to_string()
        } else {
            "private".to_string()
        };
        Ok(LocalNote {
            slug: slug.to_string(),
            title: title.trim().chars().take(200).collect(),
            description: String::new(),
            tags: Vec::new(),
            aliases: Vec::new(),
            date: today_utc(),
            markdown: String::new(),
            kind: kind.to_string(),
            format: Some("json".to_string()),
            data: Some(data),
            visibility,
            status: "published".to_string(),
            cover: None,
            cssclasses: Vec::new(),
            meta_extra: BTreeMap::new(),
            publish_flag: false,
            draft_flag: false,
            links: Vec::new(),
            source_path: None,
            variorum_rev: None,
        })
    }

    /// Same hash the server stores in `head.json` / `index.json`.
    pub fn content_hash(&self) -> String {
        let extra_val = Value::Object(self.meta_extra.clone().into_iter().collect());
        let fields = ContentFields {
            kind: &self.kind,
            title: &self.title,
            description: &self.description,
            tags: &self.tags,
            aliases: &self.aliases,
            date: &self.date,
            visibility: &self.visibility,
            status: &self.status,
            markdown: &self.markdown,
            data: self.data.as_ref(),
            cover: self.cover.as_deref(),
            cssclasses: &self.cssclasses,
            meta_extra: Some(&extra_val),
        };
        content_hash(&fields)
    }

    pub fn to_publish_request(&self, base_rev: Option<i64>) -> PublishRequest {
        PublishRequest {
            kind: self.kind.clone(),
            slug: self.slug.clone(),
            title: self.title.clone(),
            markdown: self.markdown.clone(),
            data: self.data.clone(),
            format: self.format.clone(),
            meta: PublishMeta {
                description: if self.description.is_empty() {
                    None
                } else {
                    Some(self.description.clone())
                },
                tags: self.tags.clone(),
                aliases: self.aliases.clone(),
                date: Some(self.date.clone()),
                cover: self.cover.clone(),
                cssclasses: self.cssclasses.clone(),
                extra: self.meta_extra.clone(),
            },
            visibility: self.visibility.clone(),
            status: self.status.clone(),
            base_rev,
            base_hash: None,
            assets: Vec::new(),
            idempotency_key: None,
            variorum_rev: self.variorum_rev.clone(),
        }
    }

    /// Eligible for folder-level autoPublish: frontmatter `publish: true`,
    /// never `draft: true` or `visibility: private`.
    pub fn auto_publish_eligible(&self) -> bool {
        self.publish_flag && !self.draft_flag && self.visibility != "private" && self.status != "draft"
    }

    /// True when the note's vault-relative path lies inside `folder` (matched
    /// on whole path segments, so `garden` matches `notes/garden/a.md`).
    pub fn matches_folder(&self, folder: &str) -> bool {
        let folder = folder.trim_matches('/');
        if folder.is_empty() {
            return true;
        }
        let path = match self.source_path.as_deref() {
            Some(p) => p.replace('\\', "/"),
            None => return false,
        };
        let want: Vec<&str> = folder.split('/').filter(|s| !s.is_empty()).collect();
        let have: Vec<&str> = path.split('/').collect();
        if want.is_empty() {
            return true;
        }
        have.len() >= want.len() && have.windows(want.len()).any(|w| w == want.as_slice())
    }
}

/// Opt-in auto-publish gate: folder/collection switch AND eligible note.
pub fn should_auto_publish(folder_auto_publish: bool, note: &LocalNote) -> bool {
    folder_auto_publish && note.auto_publish_eligible()
}

/// Resolve `[[wikilinks]]` across a set of local notes into slug edges.
pub fn resolve_local_links(notes: &mut [LocalNote]) {
    let mut by_key: BTreeMap<String, String> = BTreeMap::new();
    for n in notes.iter() {
        by_key.insert(n.slug.clone(), n.slug.clone());
        let t = slug_for_title(&n.title);
        by_key.entry(t).or_insert_with(|| n.slug.clone());
        for a in &n.aliases {
            let k = slug_for_title(a);
            if !k.is_empty() {
                by_key.entry(k).or_insert_with(|| n.slug.clone());
            }
        }
    }
    let resolved: Vec<Vec<String>> = notes
        .iter()
        .map(|n| {
            let mut out = Vec::new();
            for wl in extract_wikilinks(&n.markdown) {
                let key = slug_for_title(&wl.target);
                if let Some(slug) = by_key.get(&key) {
                    if slug != &n.slug && !out.contains(slug) {
                        out.push(slug.clone());
                    }
                }
            }
            out
        })
        .collect();
    for (n, links) in notes.iter_mut().zip(resolved) {
        n.links = links;
    }
}

/// Collect every note in a vault as a publish candidate (links resolved
/// across the whole vault).
pub fn collect_all_local_notes(vault: &mut Vault) -> Result<Vec<LocalNote>, PublishError> {
    let summaries = vault.list_notes()?;
    let root = vault.root().to_path_buf();
    let mut notes = Vec::new();
    for s in summaries {
        let path = root.join(&s.path);
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let mut note = LocalNote::from_markdown(&content, Some(s.path.clone()))?;
        if note.title.is_empty() {
            note.title = s.title.clone();
        }
        notes.push(note);
    }
    resolve_local_links(&mut notes);
    Ok(notes)
}

/// Collect publish candidates, optionally restricted to a folder (matching on
/// whole path segments). Links are still resolved against the whole vault.
pub fn collect_local_notes(vault: &mut Vault, folder: Option<&str>) -> Result<Vec<LocalNote>, PublishError> {
    let all = collect_all_local_notes(vault)?;
    match folder {
        Some(f) if !f.trim_matches('/').is_empty() => {
            Ok(all.into_iter().filter(|n| n.matches_folder(f)).collect())
        }
        _ => Ok(all),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    New,
    Changed,
    Unchanged,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffEntry {
    pub slug: String,
    pub title: String,
    pub kind: ChangeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_hash: Option<String>,
    /// Remote head revision to send as `baseRev` when publishing (CHANGED).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_rev: Option<i64>,
    pub visibility: String,
    pub status: String,
    #[serde(default)]
    pub links: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublishDiff {
    pub new: Vec<DiffEntry>,
    pub changed: Vec<DiffEntry>,
    pub unchanged: Vec<DiffEntry>,
    pub removed: Vec<DiffEntry>,
    #[serde(default)]
    pub redirects: BTreeMap<String, String>,
}

impl PublishDiff {
    pub fn is_empty(&self) -> bool {
        self.new.is_empty() && self.changed.is_empty() && self.removed.is_empty()
    }

    pub fn entries(&self) -> Vec<&DiffEntry> {
        self.new
            .iter()
            .chain(self.changed.iter())
            .chain(self.unchanged.iter())
            .chain(self.removed.iter())
            .collect()
    }

    pub fn counts(&self) -> (usize, usize, usize, usize) {
        (
            self.new.len(),
            self.changed.len(),
            self.unchanged.len(),
            self.removed.len(),
        )
    }

    pub fn summary(&self) -> String {
        let (n, c, u, r) = self.counts();
        format!("NEW {n} · CHANGED {c} · UNCHANGED {u} · REMOVED {r}")
    }

    /// Slugs the dialog would publish by default (NEW + CHANGED; deletions
    /// are never automatic — pass `include_removed: true` only when the
    /// explicit deletion checkbox is ticked).
    pub fn default_selection(&self, include_removed: bool) -> Vec<String> {
        let mut out: Vec<String> = self
            .new
            .iter()
            .chain(self.changed.iter())
            .map(|e| e.slug.clone())
            .collect();
        if include_removed {
            out.extend(self.removed.iter().map(|e| e.slug.clone()));
        }
        out
    }

    /// "Add linked": expand a selection to include local notes reachable via
    /// wikilinks (transitively), in BFS order with the seeds first.
    pub fn add_linked(&self, selected: &[String], local: &[LocalNote]) -> Vec<String> {
        let map: BTreeMap<&str, &LocalNote> = local.iter().map(|n| (n.slug.as_str(), n)).collect();
        let mut out: Vec<String> = Vec::new();
        let mut seen: BTreeSet<String> = BTreeSet::new();
        let mut queue: VecDeque<String> = VecDeque::new();
        for s in selected {
            if map.contains_key(s.as_str()) && seen.insert(s.clone()) {
                out.push(s.clone());
                queue.push_back(s.clone());
            }
        }
        while let Some(cur) = queue.pop_front() {
            if let Some(note) = map.get(cur.as_str()) {
                for link in &note.links {
                    if map.contains_key(link.as_str()) && seen.insert(link.clone()) {
                        out.push(link.clone());
                        queue.push_back(link.clone());
                    }
                }
            }
        }
        out
    }
}

/// Classify local notes against the remote index: NEW (no remote note),
/// CHANGED (different hash, or remote is draft/unpublished), UNCHANGED (live
/// remote with the same content hash), REMOVED (live remote note with no
/// local counterpart — never deleted automatically).
pub fn compute_diff(local: &[LocalNote], remote: &GardenIndex) -> PublishDiff {
    let mut remote_map: BTreeMap<&str, &IndexNote> = BTreeMap::new();
    for n in &remote.notes {
        remote_map.insert(n.slug.as_str(), n);
    }
    let local_slugs: BTreeSet<&str> = local.iter().map(|n| n.slug.as_str()).collect();
    let mut diff = PublishDiff {
        redirects: remote.redirects.clone(),
        ..Default::default()
    };

    for note in local {
        let lh = note.content_hash();
        match remote_map.get(note.slug.as_str()) {
            None => diff.new.push(DiffEntry {
                slug: note.slug.clone(),
                title: note.title.clone(),
                kind: ChangeKind::New,
                local_hash: Some(lh),
                remote_hash: None,
                remote_rev: None,
                visibility: note.visibility.clone(),
                status: note.status.clone(),
                links: note.links.clone(),
            }),
            Some(r) => {
                let is_live = r.status.is_empty() || r.status == "published";
                let entry = DiffEntry {
                    slug: note.slug.clone(),
                    title: note.title.clone(),
                    kind: if is_live && r.hash == lh {
                        ChangeKind::Unchanged
                    } else {
                        ChangeKind::Changed
                    },
                    local_hash: Some(lh),
                    remote_hash: Some(r.hash.clone()),
                    remote_rev: Some(r.rev),
                    visibility: note.visibility.clone(),
                    status: note.status.clone(),
                    links: note.links.clone(),
                };
                if entry.kind == ChangeKind::Unchanged {
                    diff.unchanged.push(entry);
                } else {
                    diff.changed.push(entry);
                }
            }
        }
    }
    for (slug, r) in remote_map {
        if local_slugs.contains(slug) {
            continue;
        }
        if r.status.is_empty() || r.status == "published" {
            diff.removed.push(DiffEntry {
                slug: r.slug.clone(),
                title: r.title.clone(),
                kind: ChangeKind::Removed,
                local_hash: None,
                remote_hash: Some(r.hash.clone()),
                remote_rev: Some(r.rev),
                visibility: r.visibility.clone(),
                status: r.status.clone(),
                links: r.links.clone(),
            });
        }
    }
    diff.new.sort_by(|a, b| a.slug.cmp(&b.slug));
    diff.changed.sort_by(|a, b| a.slug.cmp(&b.slug));
    diff.unchanged.sort_by(|a, b| a.slug.cmp(&b.slug));
    diff.removed.sort_by(|a, b| a.slug.cmp(&b.slug));
    diff
}
