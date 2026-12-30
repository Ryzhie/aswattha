//! Guided flow drafts and the single write path a flow has.
//!
//! A flow wizard never touches `notes/` until the last step: every keystroke
//! updates a draft in `<vault>/.aswattha/flow-drafts.json`. Only
//! [`commit`] creates the note (with its blocks, lifecycle state and typed
//! relations) and removes the draft.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use aswattha_core::model::{NewNote, NoteSummary};
use aswattha_core::state;
use aswattha_core::ulid::{new_prefixed, now_ms};
use aswattha_core::Vault;
use aswattha_core::AswatthaError;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::{unique_note_path_for, AppError, AppResult};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlowDraft {
    pub id: String,
    pub template_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub step: usize,
    #[serde(default)]
    pub answers: BTreeMap<String, String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

pub fn drafts_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".aswattha").join("flow-drafts.json")
}

fn invalid(msg: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, msg)
}

pub fn list_drafts(vault_root: &Path) -> std::io::Result<Vec<FlowDraft>> {
    let path = drafts_path(vault_root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut drafts: Vec<FlowDraft> = serde_json::from_str(&raw).map_err(std::io::Error::other)?;
    drafts.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| b.id.cmp(&a.id)));
    Ok(drafts)
}

fn write_drafts(vault_root: &Path, drafts: &[FlowDraft]) -> std::io::Result<()> {
    let path = drafts_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(drafts).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Create or update a draft. An empty `id` mints a new `dft_` id.
pub fn save_draft(vault_root: &Path, mut draft: FlowDraft) -> std::io::Result<FlowDraft> {
    if draft.template_id.trim().is_empty() {
        return Err(invalid("a flow draft needs a template"));
    }
    let now = now_ms();
    if draft.id.trim().is_empty() {
        draft.id = new_prefixed("dft_");
    }
    if draft.created_at == 0 {
        draft.created_at = now;
    }
    draft.updated_at = now;
    let mut all = list_drafts(vault_root)?;
    match all.iter_mut().find(|d| d.id == draft.id) {
        Some(existing) => *existing = draft.clone(),
        None => all.push(draft.clone()),
    }
    write_drafts(vault_root, &all)?;
    Ok(draft)
}

pub fn delete_draft(vault_root: &Path, id: &str) -> std::io::Result<bool> {
    let mut all = list_drafts(vault_root)?;
    let before = all.len();
    all.retain(|d| d.id != id);
    if all.len() == before {
        return Ok(false);
    }
    write_drafts(vault_root, &all)?;
    Ok(true)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowRelationInput {
    pub kind: String,
    pub target: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FlowCommitInput {
    pub title: String,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub blocks: Vec<String>,
    #[serde(default)]
    pub relations: Vec<FlowRelationInput>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub extra: BTreeMap<String, JsonValue>,
    #[serde(default)]
    pub draft_id: Option<String>,
}

/// Create the note a flow describes. This is the only function in the flow
/// layer that writes into `notes/`.
pub fn commit(vault: &mut Vault, input: FlowCommitInput) -> AppResult<NoteSummary> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err(AppError::Core(AswatthaError::InvalidArgument(
            "a flow needs a title before it can create a note".into(),
        )));
    }
    let state_name = match input.state.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => state::normalize_state(Some(raw)).ok_or_else(|| {
            AppError::Core(AswatthaError::InvalidArgument(format!(
                "unknown note state: {raw}"
            )))
        })?,
        None => "fleeting",
    };
    let mut extra = input.extra;
    let rels: Vec<(String, String)> = input
        .relations
        .iter()
        .filter(|r| !r.kind.trim().is_empty() && !r.target.trim().is_empty())
        .map(|r| (r.kind.trim().to_string(), r.target.trim().to_string()))
        .collect();
    if !rels.is_empty() {
        extra.insert("relations".into(), state::relations_to_json(&rels));
    }
    let blocks: Vec<String> = input
        .blocks
        .iter()
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty())
        .collect();
    let path = unique_note_path_for(vault, input.folder.as_deref(), title);
    let new = NewNote {
        title: title.to_string(),
        body: blocks.join("\n\n"),
        note_type: Some(state_name.to_string()),
        tags: input.tags,
        aliases: Vec::new(),
        extra,
        path,
    };
    let summary = vault.create_note(new)?;
    if let Some(draft_id) = input.draft_id.as_deref() {
        let _ = delete_draft(vault.root(), draft_id);
    }
    Ok(summary)
}
