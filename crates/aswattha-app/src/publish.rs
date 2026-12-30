//! Publish service for the desktop shell: the NEW / CHANGED / UNCHANGED /
//! REMOVED diff, note-level detail for the publish dialog, and the explicit
//! publish / preview / rollback / unpublish actions. Everything goes through
//! `aswattha-publish`; the token comes from settings first, then the
//! environment / conventional token files.

use std::path::Path;

use aswattha_core::Vault;
use aswattha_publish::{
    collect_all_local_notes, compute_diff, ChangeKind, DiffEntry, GardenIndex, LocalNote,
    PublishClient, PublishDiff, PublishError,
};
pub use aswattha_publish::{PublishResponse, UnpublishResponse};
use serde::{Deserialize, Serialize};

use crate::settings::SettingsStore;
use crate::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublishCounts {
    pub new: usize,
    pub changed: usize,
    pub unchanged: usize,
    pub removed: usize,
}

impl From<&PublishDiff> for PublishCounts {
    fn from(diff: &PublishDiff) -> Self {
        let (new, changed, unchanged, removed) = diff.counts();
        Self {
            new,
            changed,
            unchanged,
            removed,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishOverview {
    pub base_url: String,
    pub site: String,
    pub configured: bool,
    pub token_source: Option<String>,
    pub remote_rev: i64,
    pub remote_updated_at: Option<String>,
    pub counts: PublishCounts,
    pub diff: PublishDiff,
    pub default_visibility: String,
    pub auto_publish: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishNoteView {
    pub slug: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub date: String,
    pub markdown: String,
    pub kind: String,
    pub visibility: String,
    pub status: String,
    pub publish_flag: bool,
    pub draft_flag: bool,
    pub links: Vec<String>,
    pub source_path: Option<String>,
    pub local_hash: String,
    pub change: ChangeKind,
    pub remote_exists: bool,
    pub remote_rev: Option<i64>,
    pub remote_hash: Option<String>,
    pub remote_status: Option<String>,
    pub remote_visibility: Option<String>,
    pub remote_updated: Option<String>,
    pub remote_markdown: Option<String>,
    pub url: String,
    pub overview: PublishOverview,
}


fn frontmatter_has_key(raw: &str, key: &str) -> bool {
    let trimmed = raw.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---") {
        return false;
    }
    let mut lines = trimmed.lines();
    lines.next();
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        if let Some((k, _)) = line.split_once(':') {
            if k.trim() == key {
                return true;
            }
        }
    }
    false
}

/// Collect local publish candidates and apply the configured default
/// visibility to notes whose frontmatter does not pin one, so the hash the
/// dialog publishes with matches the hash the next diff compares against.
fn collect_notes(vault: &mut Vault, settings: &SettingsStore) -> AppResult<Vec<LocalNote>> {
    let default_visibility = settings.snapshot().default_visibility;
    let root = vault.root().to_path_buf();
    let mut notes = collect_all_local_notes(vault)?;
    if aswattha_publish::model::VISIBILITIES.contains(&default_visibility.as_str()) {
        for note in &mut notes {
            let Some(rel) = note.source_path.as_deref() else {
                continue;
            };
            let raw = std::fs::read_to_string(Path::new(&root).join(rel)).unwrap_or_default();
            if !frontmatter_has_key(&raw, "visibility") {
                note.visibility = default_visibility.clone();
            }
        }
    }
    Ok(notes)
}

fn no_token_error() -> AppError {
    AppError::Publish(PublishError::Auth(
        "no publish token — add one in Settings → Publish".into(),
    ))
}

/// Build a publish client from the configured site + token.
pub fn client(settings: &SettingsStore) -> AppResult<(PublishClient, String, Option<String>)> {
    let s = settings.snapshot();
    let (token, source) = settings.effective_publish_token().ok_or_else(no_token_error)?;
    let base_url = s.publish_site.clone();
    let client = PublishClient::new(base_url.clone(), token);
    Ok((client, base_url, Some(source.to_string())))
}

fn overview_from(
    settings: &SettingsStore,
    base_url: &str,
    token_source: Option<String>,
    index: &GardenIndex,
    local: &[LocalNote],
) -> PublishOverview {
    let s = settings.snapshot();
    let diff = compute_diff(local, index);
    PublishOverview {
        base_url: base_url.to_string(),
        site: s.site_display(),
        configured: true,
        token_source,
        remote_rev: index.rev,
        remote_updated_at: index.updated_at.clone(),
        counts: PublishCounts::from(&diff),
        diff,
        default_visibility: s.default_visibility,
        auto_publish: s.auto_publish,
    }
}

/// Vault-level status against the live garden index: the four counters the
/// publish dialog's summary strip shows.
pub fn overview(vault: &mut Vault, settings: &SettingsStore) -> AppResult<PublishOverview> {
    let (client, base_url, token_source) = client(settings)?;
    let index = client.fetch_index()?;
    let local = collect_notes(vault, settings)?;
    Ok(overview_from(
        settings,
        &base_url,
        token_source,
        &index,
        &local,
    ))
}

fn find_local(local: &[LocalNote], slug: &str, query: &str) -> Option<LocalNote> {
    if let Some(n) = local.iter().find(|n| n.slug == slug) {
        return Some(n.clone());
    }
    let q = query.trim().to_ascii_lowercase();
    local
        .iter()
        .find(|n| {
            n.slug == q
                || n.title.to_ascii_lowercase() == q
                || n.source_path
                    .as_deref()
                    .map(|p| p.to_ascii_lowercase() == q)
                    .unwrap_or(false)
        })
        .cloned()
}

/// Everything the publish dialog needs for one note: the local candidate,
/// the remote head (markdown + revision + hash when it exists), the note's
/// change kind, and the vault-level counters.
pub fn note_detail(
    vault: &mut Vault,
    settings: &SettingsStore,
    query: &str,
) -> AppResult<PublishNoteView> {
    let (client, base_url, token_source) = client(settings)?;
    let summary = vault.resolve_note(query)?;
    let local_notes = collect_notes(vault, settings)?;
    let note = find_local(&local_notes, query, &summary.path).ok_or_else(|| {
        AppError::Publish(PublishError::NotFound(format!(
            "no publishable note matches {query}"
        )))
    })?;
    let index = client.fetch_index()?;
    let overview = overview_from(
        settings,
        &base_url,
        token_source,
        &index,
        &local_notes,
    );
    let change = overview
        .diff
        .entries()
        .into_iter()
        .find(|e| e.slug == note.slug)
        .map(|e| e.kind)
        .unwrap_or(ChangeKind::New);

    let index_entry = index.notes.iter().find(|n| n.slug == note.slug);
    let remote = if index_entry.is_some() {
        client.fetch_note(&note.slug, None, None).ok()
    } else {
        None
    };

    let remote_exists = index_entry.is_some();
    let remote_rev = index_entry.map(|n| n.rev);
    let remote_hash = index_entry.map(|n| n.hash.clone());
    let remote_status = remote.as_ref().map(|n| n.status.clone()).or_else(|| {
        index_entry.map(|n| {
            if n.status.is_empty() {
                "published".to_string()
            } else {
                n.status.clone()
            }
        })
    });
    let remote_visibility = remote
        .as_ref()
        .map(|n| n.visibility.clone())
        .or_else(|| index_entry.map(|n| n.visibility.clone()));
    let remote_updated = remote
        .as_ref()
        .map(|n| n.updated.clone())
        .or_else(|| index_entry.map(|n| n.updated.clone()));
    let remote_markdown = remote.as_ref().map(|n| n.markdown.clone());

    Ok(PublishNoteView {
        slug: note.slug.clone(),
        title: note.title.clone(),
        description: note.description.clone(),
        tags: note.tags.clone(),
        aliases: note.aliases.clone(),
        date: note.date.clone(),
        markdown: note.markdown.clone(),
        kind: note.kind.clone(),
        visibility: note.visibility.clone(),
        status: note.status.clone(),
        publish_flag: note.publish_flag,
        draft_flag: note.draft_flag,
        links: note.links.clone(),
        source_path: note.source_path.clone(),
        local_hash: note.content_hash(),
        change,
        remote_exists,
        remote_rev,
        remote_hash,
        remote_status,
        remote_visibility,
        remote_updated,
        remote_markdown,
        url: format!("{base_url}/garden/{}", note.slug),
        overview,
    })
}

fn request_for(
    note: &LocalNote,
    base_rev: Option<i64>,
    visibility: Option<&str>,
    status: Option<&str>,
) -> aswattha_publish::PublishRequest {
    let mut req = note.to_publish_request(base_rev);
    if let Some(v) = visibility {
        let v = v.trim().to_ascii_lowercase();
        if aswattha_publish::model::VISIBILITIES.contains(&v.as_str()) {
            req.visibility = v;
        }
    }
    if let Some(s) = status {
        let s = s.trim().to_ascii_lowercase();
        if aswattha_publish::model::STATUSES.contains(&s.as_str()) {
            req.status = s;
        }
    }
    req
}

fn remote_rev_for(index: &GardenIndex, slug: &str) -> Option<i64> {
    index.notes.iter().find(|n| n.slug == slug).map(|n| n.rev)
}

/// Publish one note. `baseRev` is the remote head rev (stale → 409
/// conflict) unless `force` is set. When the dialog passes the revision it
/// loaded, that stale-able value is used as `baseRev`; otherwise the index
/// head is fetched here.
pub fn publish_note(
    vault: &mut Vault,
    settings: &SettingsStore,
    slug: &str,
    visibility: Option<&str>,
    status: Option<&str>,
    force: bool,
    expected_rev: Option<i64>,
) -> AppResult<PublishResponse> {
    let (client, _, _) = client(settings)?;
    let local = collect_notes(vault, settings)?;
    let note = find_local(&local, slug, slug)
        .ok_or_else(|| AppError::Publish(PublishError::NotFound(format!("no local note {slug}"))))?;
    let base_rev = if force {
        None
    } else if let Some(rev) = expected_rev {
        Some(rev)
    } else {
        let index = client.fetch_index()?;
        remote_rev_for(&index, &note.slug)
    };
    let req = request_for(&note, base_rev, visibility, status);
    Ok(client.publish(&req)?)
}

/// Save a draft revision without touching the live index; returns the signed
/// preview URL.
pub fn preview_note(
    vault: &mut Vault,
    settings: &SettingsStore,
    slug: &str,
    visibility: Option<&str>,
) -> AppResult<PublishResponse> {
    let (client, _, _) = client(settings)?;
    let local = collect_notes(vault, settings)?;
    let note = find_local(&local, slug, slug)
        .ok_or_else(|| AppError::Publish(PublishError::NotFound(format!("no local note {slug}"))))?;
    let index = client.fetch_index()?;
    let base_rev = remote_rev_for(&index, &note.slug);
    let req = request_for(&note, base_rev, visibility, Some("draft"));
    Ok(client.preview(&req)?)
}

pub fn unpublish_note(settings: &SettingsStore, slug: &str) -> AppResult<UnpublishResponse> {
    let (client, _, _) = client(settings)?;
    Ok(client.unpublish(slug)?)
}

pub fn rollback_note(
    settings: &SettingsStore,
    slug: &str,
    rev: i64,
) -> AppResult<PublishResponse> {
    if rev < 1 {
        return Err(AppError::Publish(PublishError::Validation(
            "rollback revision must be 1 or greater".into(),
        )));
    }
    let (client, _, _) = client(settings)?;
    Ok(client.rollback(slug, rev)?)
}

/// Flat list of the diff entries for the dialog's note picker (NEW, CHANGED
/// and UNCHANGED local notes, then REMOVED remote-only notes).
pub fn diff_entries(overview: &PublishOverview) -> Vec<DiffEntry> {
    overview
        .diff
        .entries()
        .into_iter()
        .cloned()
        .collect()
}
