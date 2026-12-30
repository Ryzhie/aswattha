//! App-service layer for the Aswattha desktop shell.
//!
//! Wraps [`aswattha_core::Vault`] in a thread-safe session that the Tauri
//! command layer (`apps/desktop/src-tauri`) and any future local API call
//! into. Nothing here depends on Tauri, so the crate builds and tests in
//! plain CI and can be reused by the CLI or an HTTP surface.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use aswattha_core::markdown::slugify;
use aswattha_core::model::*;
use aswattha_core::projector;
use aswattha_core::Vault;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub mod boards;
pub mod home;
pub mod publish;
pub mod settings;
pub mod sync;
pub mod thoughts;

pub use boards::{BoardFile, BoardSummary};
pub use home::{HomeSummary, LastNote, TendIdea};
pub use publish::{
    PublishCounts, PublishNoteView, PublishOverview, PublishResponse, UnpublishResponse,
};
pub use settings::{AppSettings, SettingsStore};
pub use sync::{
    DeviceView, GithubView, KeyView, PairingView, SyncConflictView, SyncService, SyncView,
};
pub use thoughts::Thought;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("no vault is open")]
    NoVault,
    #[error("{0} is not an Aswattha vault (missing .aswattha/vault.json)")]
    NotAVault(String),
    #[error("a vault path is required")]
    EmptyPath,
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Core(#[from] aswattha_core::AswatthaError),
    #[error(transparent)]
    Publish(#[from] aswattha_publish::PublishError),
    #[error(transparent)]
    Sync(#[from] aswattha_sync::SyncError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("loro error: {0}")]
    Loro(String),
    #[error("board not found: {0}")]
    BoardNotFound(String),
    #[error("invalid board id: {0}")]
    InvalidBoardId(String),
}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultInfo {
    pub path: String,
    pub name: String,
    pub note_count: usize,
    pub state_dir: String,
    pub index_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRead {
    pub note: NoteView,
    pub markdown: String,
    pub backlinks: Vec<Backlink>,
    pub links: Vec<LinkRef>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct NewNoteInput {
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub note_type: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteWriteResult {
    pub note: NoteSummary,
    pub markdown: String,
    pub outcome: ImportOutcome,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReindexReport {
    pub notes: usize,
    pub elapsed_ms: u64,
    pub indexed_at_ms: i64,
}

#[derive(Clone)]
pub struct AppState {
    session: Arc<Mutex<Option<Vault>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        Self {
            session: Arc::new(Mutex::new(None)),
        }
    }

    fn with_vault<T>(&self, f: impl FnOnce(&mut Vault) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_mut().ok_or(AppError::NoVault)?;
        f(vault)
    }

    /// Open an existing vault directory and make it the active session.
    pub fn open(&self, path: &str) -> AppResult<VaultInfo> {
        let root = expand_home(path)?;
        if !root.join(".aswattha").join("vault.json").exists() {
            return Err(AppError::NotAVault(root.display().to_string()));
        }
        let mut vault = Vault::open(&root)?;
        let info = vault_info(&mut vault)?;
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = Some(vault);
        Ok(info)
    }

    /// Create a new vault at `path` and make it the active session.
    pub fn create(&self, path: &str, name: Option<&str>) -> AppResult<VaultInfo> {
        let root = expand_home(path)?;
        let mut vault = Vault::init(&root, name)?;
        let info = vault_info(&mut vault)?;
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = Some(vault);
        Ok(info)
    }

    pub fn close(&self) {
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    pub fn is_open(&self) -> bool {
        self.session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    pub fn info(&self) -> AppResult<VaultInfo> {
        self.with_vault(vault_info)
    }

    pub fn list_notes(&self) -> AppResult<Vec<NoteSummary>> {
        self.with_vault(|v| Ok(v.list_notes()?))
    }

    pub fn resolve_note(&self, query: &str) -> AppResult<Option<NoteSummary>> {
        self.with_vault(|v| match v.resolve_note(query) {
            Ok(n) => Ok(Some(n)),
            Err(aswattha_core::AswatthaError::NoteNotFound(_)) => Ok(None),
            Err(e) => Err(e.into()),
        })
    }

    pub fn read_note(&self, query: &str) -> AppResult<NoteRead> {
        self.with_vault(|v| read_note_inner(v, query))
    }

    pub fn write_note(&self, query: &str, body: &str) -> AppResult<NoteWriteResult> {
        self.with_vault(|v| {
            let outcome = v.set_body(query, body)?;
            let id = v.resolve_note_id(query)?;
            let doc = v.load_doc(&id)?;
            let meta = doc.meta()?;
            let note = NoteSummary::from_meta(&meta, doc.order().len());
            let markdown = projector::render_body(&doc);
            Ok(NoteWriteResult {
                note,
                markdown,
                outcome,
            })
        })
    }

    pub fn create_note(&self, input: NewNoteInput) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let title = input.title.trim();
            let path = match input.folder.as_deref().map(clean_folder) {
                Some(folder) if !folder.is_empty() => {
                    let slug = slugify(if title.is_empty() { "untitled" } else { title });
                    let mut candidate = format!("notes/{folder}/{slug}.md");
                    let mut n = 2;
                    while v.root().join(&candidate).exists() {
                        candidate = format!("notes/{folder}/{slug}-{n}.md");
                        n += 1;
                    }
                    Some(candidate)
                }
                _ => None,
            };
            let new = NewNote {
                title: if title.is_empty() {
                    "Untitled".to_string()
                } else {
                    title.to_string()
                },
                body: input.body,
                note_type: input.note_type,
                tags: input.tags,
                aliases: Vec::new(),
                extra: Default::default(),
                path,
            };
            Ok(v.create_note(new)?)
        })
    }

    pub fn rename_note(&self, query: &str, title: &str) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.rename_note(query, title)?))
    }

    pub fn search(&self, query: &str, limit: usize) -> AppResult<Vec<SearchHit>> {
        self.with_vault(|v| Ok(v.search(query, limit)?))
    }

    pub fn graph(&self) -> AppResult<Graph> {
        self.with_vault(|v| Ok(v.graph()?))
    }

    pub fn backlinks(&self, query: &str) -> AppResult<Vec<Backlink>> {
        self.with_vault(|v| Ok(v.backlinks(query)?))
    }

    pub fn links(&self, query: &str) -> AppResult<Vec<LinkRef>> {
        self.with_vault(|v| Ok(v.links(query)?))
    }

    pub fn history(&self, query: &str) -> AppResult<HistoryView> {
        self.with_vault(|v| Ok(v.history(query, None)?))
    }

    pub fn version_save(&self, query: &str, label: Option<&str>) -> AppResult<NoteMoment> {
        self.with_vault(|v| {
            Ok(v.capture_note_moment(query, label, MomentKind::Manual)?)
        })
    }

    pub fn restore_moment(&self, query: &str, block: &str, moment: &str) -> AppResult<NoteRead> {
        self.with_vault(|v| {
            v.restore(query, block, moment)?;
            read_note_inner(v, query)
        })
    }

    pub fn restore_version(&self, query: &str, version: &str) -> AppResult<NoteRead> {
        self.with_vault(|v| {
            v.restore_version(query, version)?;
            read_note_inner(v, query)
        })
    }

    pub fn note_at(&self, query: &str, version: &str) -> AppResult<NoteAtView> {
        self.with_vault(|v| Ok(v.note_at(query, version)?))
    }

    // ----- thought layer -------------------------------------------------

    pub fn list_thoughts(&self) -> AppResult<Vec<Thought>> {
        self.with_vault(|v| Ok(thoughts::list(v.root())?))
    }

    pub fn keep_thought(&self, text: &str) -> AppResult<Thought> {
        self.with_vault(|v| Ok(thoughts::keep(v.root(), text)?))
    }

    pub fn delete_thought(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(thoughts::delete(v.root(), id)?))
    }

    /// Turn a thought into a note (the only path from Think to the graph),
    /// then remove it from the thought stream.
    pub fn crystallize_thought(&self, id: &str, title: Option<&str>) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let root = v.root().to_path_buf();
            let thought = thoughts::get(&root, id)?.ok_or_else(|| {
                AppError::Core(aswattha_core::AswatthaError::Other(format!(
                    "thought not found: {id}"
                )))
            })?;
            let derived = title
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| title_from_thought(&thought.text));
            let new = NewNote {
                title: derived,
                body: thought.text,
                ..Default::default()
            };
            let summary = v.create_note(new)?;
            thoughts::delete(&root, id)?;
            Ok(summary)
        })
    }

    // ----- boards (edgeless canvas) --------------------------------------

    pub fn list_boards(&self) -> AppResult<Vec<BoardSummary>> {
        self.with_vault(|v| boards::list_boards(v.root()))
    }

    pub fn read_board(&self, id: &str) -> AppResult<BoardFile> {
        self.with_vault(|v| boards::read_board(v.root(), id))
    }

    pub fn save_board(&self, file: BoardFile) -> AppResult<BoardSummary> {
        self.with_vault(|v| boards::save_board(v.root(), file))
    }

    pub fn create_board(&self, title: Option<&str>) -> AppResult<BoardFile> {
        self.with_vault(|v| boards::create_board(v.root(), title))
    }

    pub fn delete_board(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| boards::delete_board(v.root(), id))
    }

    pub fn home_summary(&self) -> AppResult<HomeSummary> {
        self.with_vault(|v| {
            let kept = thoughts::list(v.root())?;
            home::summary(v, &kept)
        })
    }

    /// Root directory of the open vault (for sync/publish services).
    pub fn vault_root(&self) -> AppResult<PathBuf> {
        self.with_vault(|v| Ok(v.root().to_path_buf()))
    }

    /// Rebuild the derived FTS/graph index from the vault documents and
    /// report how long it took.
    pub fn rebuild_index(&self) -> AppResult<ReindexReport> {
        self.with_vault(|v| {
            let started = Instant::now();
            let notes = v.rebuild_index()?;
            Ok(ReindexReport {
                notes,
                elapsed_ms: started.elapsed().as_millis() as u64,
                indexed_at_ms: aswattha_core::ulid::now_ms(),
            })
        })
    }

    // ----- publish -------------------------------------------------------

    pub fn publish_overview(&self, settings: &SettingsStore) -> AppResult<PublishOverview> {
        self.with_vault(|v| publish::overview(v, settings))
    }

    pub fn publish_note_detail(
        &self,
        settings: &SettingsStore,
        query: &str,
    ) -> AppResult<PublishNoteView> {
        self.with_vault(|v| publish::note_detail(v, settings, query))
    }

    pub fn publish_note(
        &self,
        settings: &SettingsStore,
        slug: &str,
        visibility: Option<&str>,
        status: Option<&str>,
        force: bool,
        expected_rev: Option<i64>,
    ) -> AppResult<PublishResponse> {
        self.with_vault(|v| {
            publish::publish_note(v, settings, slug, visibility, status, force, expected_rev)
        })
    }

    pub fn publish_preview(
        &self,
        settings: &SettingsStore,
        slug: &str,
        visibility: Option<&str>,
    ) -> AppResult<PublishResponse> {
        self.with_vault(|v| publish::preview_note(v, settings, slug, visibility))
    }

    pub fn publish_unpublish(
        &self,
        settings: &SettingsStore,
        slug: &str,
    ) -> AppResult<UnpublishResponse> {
        publish::unpublish_note(settings, slug)
    }

    pub fn publish_rollback(
        &self,
        settings: &SettingsStore,
        slug: &str,
        rev: i64,
    ) -> AppResult<PublishResponse> {
        publish::rollback_note(settings, slug, rev)
    }

    // ----- sync ----------------------------------------------------------

    pub fn sync_status(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.status(&root, settings)
    }

    pub fn sync_now(&self, sync: &SyncService, settings: &SettingsStore) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.sync_now(&root, settings)
    }

    pub fn github_connect(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
        repo: &str,
        branch: &str,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.github_connect(&root, settings, repo, branch)
    }

    pub fn github_disconnect(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.github_disconnect(&root, settings)
    }

    pub fn github_push(&self, sync: &SyncService, settings: &SettingsStore) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.github_push(&root, settings)
    }

    pub fn github_pull(&self, sync: &SyncService, settings: &SettingsStore) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.github_pull(&root, settings)
    }

    pub fn github_sync(&self, sync: &SyncService, settings: &SettingsStore) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.github_sync(&root, settings)
    }

    pub fn sync_init_keys(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
        passphrase: &str,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.init_keys(&root, settings, passphrase)
    }

    pub fn sync_revoke_device(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
        device_id: &str,
        passphrase: Option<&str>,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.revoke_device(&root, settings, device_id, passphrase)
    }

    pub fn sync_rotate_key(
        &self,
        sync: &SyncService,
        settings: &SettingsStore,
        passphrase: &str,
    ) -> AppResult<SyncView> {
        let root = self.vault_root()?;
        sync.rotate_key(&root, settings, passphrase)
    }

    pub fn sync_recovery_bundle(&self, sync: &SyncService) -> AppResult<Vec<u8>> {
        let root = self.vault_root()?;
        sync.recovery_bundle(&root)
    }

    pub fn sync_pair_start(&self, sync: &SyncService) -> AppResult<PairingView> {
        let root = self.vault_root()?;
        sync.pair_start(&root)
    }

    pub fn sync_pair_join(&self, sync: &SyncService, ticket: &str) -> AppResult<PairingView> {
        let root = self.vault_root()?;
        sync.pair_join(&root, ticket)
    }
}

fn vault_info(v: &mut Vault) -> AppResult<VaultInfo> {
    let note_count = v.list_notes()?.len();
    Ok(VaultInfo {
        path: v.root().display().to_string(),
        name: v.name().to_string(),
        note_count,
        state_dir: v.state_dir().display().to_string(),
        index_path: v.index_path().display().to_string(),
    })
}

fn read_note_inner(v: &mut Vault, query: &str) -> AppResult<NoteRead> {
    let id = v.resolve_note_id(query)?;
    let note = v.read_note(&id)?;
    let doc = v.load_doc(&id)?;
    let markdown = projector::render_body(&doc);
    let backlinks = v.backlinks(&id)?;
    let links = v.links(&id)?;
    Ok(NoteRead {
        note,
        markdown,
        backlinks,
        links,
    })
}

fn expand_home(path: &str) -> AppResult<PathBuf> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::EmptyPath);
    }
    if trimmed == "~" {
        if let Ok(home) = std::env::var("HOME") {
            return Ok(PathBuf::from(home));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return Ok(PathBuf::from(home).join(rest));
        }
    }
    Ok(PathBuf::from(trimmed))
}

fn clean_folder(folder: &str) -> String {
    folder
        .replace('\\', "/")
        .split('/')
        .map(str::trim)
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect::<Vec<_>>()
        .join("/")
}

fn title_from_thought(text: &str) -> String {
    let first_line = text.lines().next().unwrap_or("").trim();
    let words: Vec<&str> = first_line.split_whitespace().take(7).collect();
    let mut title = words.join(" ");
    title = title.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
    if title.is_empty() {
        "Untitled thought".to_string()
    } else if title.chars().count() > 56 {
        let cut: String = title.chars().take(53).collect();
        format!("{}…", cut.trim_end())
    } else {
        title
    }
}
