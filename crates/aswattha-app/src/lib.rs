//! App-service layer for the Aswattha desktop shell.
//!
//! Wraps [`aswattha_core::Vault`] in a thread-safe session that the Tauri
//! command layer (`apps/desktop/src-tauri`) and any future local API call
//! into. Nothing here depends on Tauri, so the crate builds and tests in
//! plain CI and can be reused by the CLI or an HTTP surface.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use aswattha_core::diff::DiffResult;
use aswattha_core::markdown::slugify;
use aswattha_core::model::*;
use aswattha_core::projector;
use aswattha_core::Vault;
use aswattha_core::quote::QuoteMatch;
use aswattha_core::{BlockTreeView, EmbedView, LinkSuggestion, MarkKind, ResolvedReference};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub mod boards;
pub mod books;
pub mod capture;
pub mod flow;
pub mod gemini;
pub mod home;
pub mod lexicon_api;
pub mod life;
pub mod library;
pub mod practice;
pub mod publish;
pub mod reading;
pub mod settings;
pub mod shelf;
pub mod sync;
pub mod thoughts;
pub mod update;
pub mod voice_api;
pub mod youtube;
pub mod essays;
pub mod internet;
pub mod reddit;
pub mod vision;
pub mod plugins;

pub use boards::{BoardFile, BoardSummary};
pub use flow::{FlowCommitInput, FlowDraft, FlowRelationInput};
pub use home::{HomeSummary, LastNote, TendIdea};
pub use practice::{
    Attempt, AttemptInput, GeneratedQuestion, Grade, Highlight, Judgement, JudgementInput,
    NewQuestion, PracticeStore, Question, QuestionGeneration, QuestionScope, QuestionSource,
    QuestionStore, SourceBlock,
};
pub use publish::{
    PublishCounts, PublishNoteView, PublishOverview, PublishResponse, UnpublishResponse,
};
pub use settings::{AppSettings, SettingsStore};
pub use sync::{
    DeviceView, GithubView, KeyView, PairingView, SyncConflictView, SyncService, SyncView,
};
pub use thoughts::{Thought, ThoughtPatch};

/// W64 — a new quote thought for a stream.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuoteInsertInput {
    pub note: String,
    pub text: String,
    #[serde(default)]
    pub source: Option<SourceRef>,
    #[serde(default)]
    pub synthesis: Option<String>,
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub annotation: Option<QuoteAnnotationInput>,
}

/// W64 — convert a typed block into a quote (the word-for-word guard's fix).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuoteConvertInput {
    #[serde(default)]
    pub source: Option<SourceRef>,
    #[serde(default)]
    pub annotation: Option<QuoteAnnotationInput>,
}

/// Where the quote sits in its source, so the source can show it was quoted.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuoteAnnotationInput {
    pub block_id: String,
    pub start: usize,
    pub end: usize,
    #[serde(default)]
    pub locator: Option<aswattha_core::sources::Locator>,
}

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
    #[serde(default)]
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
}

/// Options for turning a thought into a note (crystallize).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CrystallizeOptions {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub about: Option<String>,
}

/// A note linked by a thought's `about` spine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AboutNote {
    pub id: String,
    pub title: String,
}

/// Dry-run preview of what crystallizing a thought will create. Nothing is
/// written until `crystallize_thought_with` runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CrystallizePreview {
    pub thought_id: String,
    pub title: String,
    pub state: String,
    pub path: String,
    pub blocks: Vec<String>,
    pub tags: Vec<String>,
    pub about_note: Option<AboutNote>,
    pub links_to_add: Vec<String>,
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

/// Result of `infer_kind`: the proposed block form with confidence and cue.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InferredKind {
    pub kind: String,
    pub confidence: f32,
    pub reason: String,
}

/// A suggested note-level relation type and the reason behind it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelationSuggestion {
    pub type_id: String,
    pub reason: String,
}

/// Infer a block's form from its sentence (W34 §4.5 cue table).
pub fn infer_block_kind(text: &str) -> InferredKind {
    let (kind, confidence, reason) = aswattha_core::links::infer_kind(text);
    InferredKind {
        kind: kind.as_str().to_string(),
        confidence,
        reason: reason.to_string(),
    }
}

#[derive(Clone)]
pub struct AppState {
    session: Arc<Mutex<Option<Vault>>>,
    import_cancel: Arc<AtomicBool>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// Everything the shell needs to paint after opening or refreshing a vault,
/// gathered under one vault lock so the UI makes one IPC round-trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSnapshot {
    pub notes: Vec<NoteSummary>,
    pub graph: Graph,
    pub home: HomeSummary,
    pub thoughts: Vec<Thought>,
    pub folders: Vec<String>,
}

/// A progress report while a vault opens or its index rebuilds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultProgress {
    /// "open" while opening a vault, "reindex" for a manual rebuild.
    pub kind: String,
    /// "checking" | "indexing" | "reconciling" | "ready"
    pub stage: String,
    pub done: usize,
    pub total: usize,
}

/// Graph + home only (the debounced post-save refresh).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphHome {
    pub graph: Graph,
    pub home: HomeSummary,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            session: Arc::new(Mutex::new(None)),
            import_cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn reset_import_cancel(&self) {
        self.import_cancel.store(false, Ordering::SeqCst);
    }

    pub(crate) fn import_cancel_flag(&self) -> &AtomicBool {
        &self.import_cancel
    }

    pub fn book_import_cancel(&self) -> bool {
        !self.import_cancel.swap(true, Ordering::SeqCst)
    }

    pub(crate) fn with_vault<T>(&self, f: impl FnOnce(&mut Vault) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_mut().ok_or(AppError::NoVault)?;
        f(vault)
    }

    /// Open an existing vault directory and make it the active session.
    pub fn open(&self, path: &str) -> AppResult<VaultInfo> {
        self.open_with_progress(path, None)
    }

    /// Open a vault and report what it is doing — a stale index rebuilds here,
    /// which on a large vault after an update takes real time.
    pub fn open_with_progress(
        &self,
        path: &str,
        on_progress: Option<Arc<dyn Fn(VaultProgress) + Send + Sync>>,
    ) -> AppResult<VaultInfo> {
        let root = expand_home(path)?;
        if !root.join(".aswattha").join("vault.json").exists() {
            return Err(AppError::NotAVault(root.display().to_string()));
        }
        if let Some(report) = &on_progress {
            report(VaultProgress {
                kind: "open".into(),
                stage: "checking".into(),
                done: 0,
                total: 0,
            });
        }
        let mut vault = match &on_progress {
            Some(report) => {
                let cb = |stage: &str, done: usize, total: usize| {
                    report(VaultProgress {
                        kind: "open".into(),
                        stage: stage.to_string(),
                        done,
                        total,
                    });
                };
                Vault::open_with_progress(&root, aswattha_core::VaultOptions::default(), Some(&cb))?
            }
            None => Vault::open(&root)?,
        };
        let info = vault_info(&mut vault)?;
        if let Some(report) = &on_progress {
            report(VaultProgress {
                kind: "open".into(),
                stage: "ready".into(),
                done: info.note_count,
                total: info.note_count,
            });
        }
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
            let (note, markdown, outcome) = v.write_body_read(query, body)?;
            Ok(NoteWriteResult {
                note,
                markdown,
                outcome,
            })
        })
    }

    /// The `.asw` projection of one note (github.com/Ryzhie/asw).
    pub fn export_asw(&self, query: &str) -> AppResult<String> {
        self.with_vault(|v| Ok(v.export_asw(query)?))
    }

    /// Write every note as a `.asw` file under `dir`; returns the files written.
    pub fn export_asw_dir(&self, dir: &str) -> AppResult<Vec<String>> {
        self.with_vault(|v| {
            let written = v.export_asw_dir(std::path::Path::new(dir))?;
            Ok(written
                .into_iter()
                .map(|p| p.display().to_string())
                .collect())
        })
    }

    pub fn create_note(&self, input: NewNoteInput) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let title = input.title.trim();
            let title = if title.is_empty() {
                "Untitled".to_string()
            } else {
                title.to_string()
            };
            let path = note_path_for(v, input.folder.as_deref(), &title);
            let new = NewNote {
                title,
                body: input.body,
                note_type: input.note_type,
                tags: input.tags,
                aliases: Vec::new(),
                extra: input.extra,
                path,
            };
            Ok(v.create_note(new)?)
        })
    }

    pub fn rename_note(&self, query: &str, title: &str) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.rename_note(query, title)?))
    }

    pub fn move_note(&self, query: &str, path: &str) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.move_note(query, path)?))
    }

    pub fn set_note_tags(&self, query: &str, tags: Vec<String>) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.set_note_tags(query, &tags)?))
    }

    pub fn rename_tag(&self, from: &str, to: &str) -> AppResult<TagRenameResult> {
        self.with_vault(|v| Ok(v.rename_tag(from, to)?))
    }

    pub fn delete_tag(&self, tag: &str) -> AppResult<TagDeleteResult> {
        self.with_vault(|v| Ok(v.delete_tag(tag)?))
    }

    pub fn tag_counts(&self) -> AppResult<Vec<TagCount>> {
        self.with_vault(|v| Ok(v.tag_counts()?))
    }

    pub fn notes_with_tag(&self, tag: &str) -> AppResult<Vec<String>> {
        self.with_vault(|v| Ok(v.notes_with_tag(tag)?))
    }

    pub fn list_folders(&self) -> AppResult<Vec<String>> {
        self.with_vault(|v| Ok(v.list_folders()?))
    }

    pub fn create_folder(&self, rel_path: &str) -> AppResult<VaultTree> {
        self.with_vault(|v| Ok(v.create_folder(rel_path)?))
    }

    pub fn rename_folder(&self, path: &str, new_name: &str) -> AppResult<VaultTree> {
        self.with_vault(|v| Ok(v.rename_folder(path, new_name)?))
    }

    /// Hybrid search: FTS5 lexical score blended with the semantic (MiniLM)
    /// score when the model is installed; plain lexical otherwise.
    pub fn search(&self, query: &str, limit: usize) -> AppResult<Vec<SearchHit>> {
        self.with_vault(|v| Ok(v.search_hybrid(query, limit)?))
    }

    pub fn semantic_status(&self) -> AppResult<aswattha_core::SemanticStatus> {
        self.with_vault(|v| Ok(v.semantic_status()?))
    }

    /// Consented first-run download of the 23 MB embedding model.
    pub fn semantic_install(&self) -> AppResult<aswattha_core::SemanticStatus> {
        aswattha_core::install_model(&aswattha_core::model_dir())?;
        self.with_vault(|v| Ok(v.semantic_status()?))
    }

    /// Incremental vectorisation: embeds up to `limit` notes whose vector is
    /// missing or stale and returns what is left to do.
    pub fn semantic_vectorise(&self, limit: usize) -> AppResult<aswattha_core::SemanticIndexReport> {
        self.with_vault(|v| Ok(v.semantic_vectorise(limit)?))
    }

    /// Pure meaning search (no lexical matching).
    pub fn semantic_search(&self, query: &str, limit: usize) -> AppResult<Vec<SearchHit>> {
        self.with_vault(|v| Ok(v.semantic_search(query, limit)?))
    }

    /// Cluster-suggested tags: one candidate tag per semantic cluster.
    pub fn semantic_tag_suggestions(&self) -> AppResult<Vec<aswattha_core::TagSuggestion>> {
        self.with_vault(|v| Ok(v.semantic_tag_suggestions()?))
    }

    /// W55 — weight of the semantic cosine in the Gardener bond blend.
    pub fn set_bond_semantic_weight(&self, weight: f64) -> AppResult<f64> {
        self.with_vault(|v| {
            v.set_bond_semantic_weight(weight)?;
            Ok(v.bond_semantic_weight())
        })
    }

    /// Optional cloud tier — status only; nothing is sent by asking.
    pub fn gemini_status(&self, store: &SettingsStore) -> AppResult<gemini::GeminiStatus> {
        let settings = store.snapshot();
        self.with_vault(|v| gemini::status(v, &settings))
    }

    /// Explicit action: ask Gemini for tags for one note (cached; rate-limit
    /// tolerant; the local engine is untouched if this fails).
    pub fn gemini_suggest_tags(
        &self,
        store: &SettingsStore,
        note_id: &str,
    ) -> AppResult<gemini::GeminiTags> {
        let settings = store.snapshot();
        self.with_vault(|v| gemini::suggest_tags(v, &settings, note_id))
    }

    pub fn graph(&self) -> AppResult<Graph> {
        self.with_vault(|v| Ok(v.graph()?))
    }

    // ----- concepts (W68) ------------------------------------------------

    pub fn concepts(&self) -> AppResult<Vec<aswattha_core::Concept>> {
        self.with_vault(|v| Ok(v.concepts()?))
    }

    pub fn concept_suggestions(&self) -> AppResult<Vec<aswattha_core::ConceptSuggestion>> {
        self.with_vault(|v| Ok(v.concept_suggestions()?))
    }

    pub fn concept_detail(&self, query: &str) -> AppResult<aswattha_core::ConceptDetail> {
        self.with_vault(|v| Ok(v.concept_detail(query)?))
    }

    pub fn concepts_recompute(&self) -> AppResult<aswattha_core::ConceptRecomputeReport> {
        self.with_vault(|v| Ok(v.concepts_recompute()?))
    }

    pub fn concepts_tick(&self) -> AppResult<Option<aswattha_core::ConceptRecomputeReport>> {
        self.with_vault(|v| Ok(v.concepts_tick()?))
    }

    pub fn concept_for_note(&self, note: &str) -> AppResult<Option<aswattha_core::Concept>> {
        self.with_vault(|v| Ok(v.concept_for_note(note)?))
    }

    pub fn concept_promote(
        &self,
        name: Option<&str>,
        members: &[String],
    ) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_promote(name, members)?))
    }

    pub fn concept_add_note(&self, concept: &str, note: &str) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_add_note(concept, note)?))
    }

    pub fn concept_remove_note(&self, concept: &str, note: &str) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_remove_note(concept, note)?))
    }

    pub fn concept_rename(&self, concept: &str, name: &str) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_rename(concept, name)?))
    }

    pub fn concept_set_color(&self, concept: &str, color: &str) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_set_color(concept, color)?))
    }

    pub fn concept_merge(&self, concept: &str, other: &str) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_merge(concept, other)?))
    }

    pub fn concept_dissolve(&self, concept: &str) -> AppResult<()> {
        self.with_vault(|v| Ok(v.concept_dissolve(concept)?))
    }

    pub fn concept_dismiss(&self, members: &[String]) -> AppResult<()> {
        self.with_vault(|v| Ok(v.concept_dismiss(members)?))
    }

    pub fn concept_accept(&self, members: &[String], name: Option<&str>) -> AppResult<aswattha_core::Concept> {
        self.with_vault(|v| Ok(v.concept_accept(members, name)?))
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

    pub fn compare_versions(&self, query: &str, from: &str, to: &str) -> AppResult<DiffResult> {
        self.with_vault(|v| Ok(v.compare_versions(query, from, to)?))
    }

    pub fn compare_moments(
        &self,
        query: &str,
        block: &str,
        from: &str,
        to: &str,
    ) -> AppResult<DiffResult> {
        self.with_vault(|v| Ok(v.compare_moments(query, block, from, to)?))
    }

    pub fn block_commit(
        &self,
        query: &str,
        block: &str,
        label: Option<&str>,
    ) -> AppResult<CommitResult> {
        self.with_vault(|v| Ok(v.commit(query, Some(block), label, MomentKind::Manual)?))
    }

    pub fn quiet_capture(&self, query: &str) -> AppResult<Vec<Moment>> {
        self.with_vault(|v| Ok(v.capture_quiet(query)?))
    }

    pub fn branch_take(
        &self,
        query: &str,
        block: &str,
        from_take: Option<&str>,
        label: Option<&str>,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.branch_take(query, block, from_take, label)?))
    }

    pub fn new_blank_take(
        &self,
        query: &str,
        block: &str,
        label: Option<&str>,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.new_blank_take(query, block, label)?))
    }

    pub fn choose_take(&self, query: &str, block: &str, take: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.choose_take(query, block, take)?))
    }

    pub fn label_take(
        &self,
        query: &str,
        block: &str,
        take: &str,
        label: Option<&str>,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.label_take(query, block, take, label)?))
    }

    pub fn lenses(&self, query: &str) -> AppResult<Vec<Lens>> {
        self.with_vault(|v| Ok(v.lenses(query)?))
    }

    pub fn save_lens(&self, query: &str, name: &str) -> AppResult<Lens> {
        self.with_vault(|v| Ok(v.save_lens(query, name)?))
    }

    pub fn apply_lens(&self, query: &str, lens: &str) -> AppResult<NoteRead> {
        self.with_vault(|v| {
            v.apply_lens(query, lens)?;
            read_note_inner(v, query)
        })
    }

    pub fn fork_note(&self, query: &str, version: Option<&str>) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.fork_note(query, version)?))
    }

    pub fn forks(&self, query: &str) -> AppResult<Vec<Fork>> {
        self.with_vault(|v| Ok(v.forks(query)?))
    }

    /// Mint a new note from the word diff between two versions (or a version
    /// and `now`).
    pub fn save_diff_note(
        &self,
        query: &str,
        from: &str,
        to: &str,
        from_label: Option<&str>,
        to_label: Option<&str>,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let diff = v.compare_versions(query, from, to)?;
            let note = v.resolve_note(query)?;
            let fl = from_label
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(from);
            let tl = to_label
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(to);
            let title = format!("Diff · {} · {} → {}", note.title, fl, tl);
            let body = render_diff_markdown(&note.title, fl, tl, &diff);
            Ok(v.create_note(NewNote {
                title,
                body,
                tags: vec!["diff".to_string(), "variorum".to_string()],
                ..Default::default()
            })?)
        })
    }

    // ----- thought-stream tree (sentence blocks) -------------------------

    pub fn thought_tree(&self, query: &str) -> AppResult<BlockTreeView> {
        self.with_vault(|v| Ok(v.tree(query)?))
    }

    pub fn thought_branch(&self, query: &str, parent: &str, text: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.branch_block(query, parent, text)?))
    }

    pub fn thought_set_kind(&self, query: &str, block: &str, kind: &str) -> AppResult<BlockView> {
        let kind = BlockKind::parse(kind).ok_or_else(|| {
            AppError::Core(aswattha_core::AswatthaError::InvalidArgument(format!(
                "unknown block kind: {kind}"
            )))
        })?;
        self.with_vault(|v| Ok(v.set_kind(query, block, kind)?))
    }

    pub fn thought_indent(&self, query: &str, block: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.indent_block(query, block)?))
    }

    pub fn thought_outdent(&self, query: &str, block: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.outdent_block(query, block)?))
    }

    pub fn thought_split_block(
        &self,
        query: &str,
        block: &str,
        char_index: usize,
    ) -> AppResult<(BlockView, BlockView)> {
        self.with_vault(|v| Ok(v.split_block(query, block, char_index)?))
    }

    pub fn thought_split_sentences(&self, query: &str, block: &str) -> AppResult<Vec<BlockView>> {
        self.with_vault(|v| Ok(v.split_sentences(query, block)?))
    }

    pub fn thought_edit_block(&self, query: &str, block: &str, text: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.edit_block(query, block, text)?))
    }

    pub fn thought_delete_block(&self, query: &str, block: &str) -> AppResult<()> {
        self.with_vault(|v| Ok(v.delete_block(query, block)?))
    }

    /// Undo of a delete: the block returns where it sat, children and all.
    pub fn thought_restore_block(&self, query: &str, block: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.restore_block(query, block)?))
    }

    pub fn thought_fold(&self, query: &str, block: &str, folded: bool) -> AppResult<()> {
        self.with_vault(|v| Ok(v.fold(query, block, folded)?))
    }

    pub fn thought_mark(
        &self,
        query: &str,
        block: &str,
        start: usize,
        end: usize,
        kind: &str,
        color: Option<&str>,
    ) -> AppResult<BlockView> {
        let mark_kind = MarkKind::parse(kind).ok_or_else(|| {
            AppError::Core(aswattha_core::AswatthaError::InvalidArgument(format!(
                "unknown mark kind: {kind}"
            )))
        })?;
        if mark_kind == MarkKind::Link {
            return Err(AppError::Core(
                aswattha_core::AswatthaError::InvalidArgument(
                    "use thought_mark_link for link marks".into(),
                ),
            ));
        }
        self.with_vault(|v| Ok(v.mark_block(query, block, start, end, mark_kind, color)?))
    }

    pub fn thought_mark_link(
        &self,
        query: &str,
        block: &str,
        start: usize,
        end: usize,
        url: &str,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.mark_link(query, block, start, end, url)?))
    }

    pub fn thought_unmark(&self, query: &str, block: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.unmark_block(query, block)?))
    }

    pub fn thought_embeds(&self, query: &str) -> AppResult<Vec<EmbedView>> {
        self.with_vault(|v| Ok(v.embeds(query)?))
    }

    pub fn thought_resolve(&self, query: &str, target: &str) -> AppResult<ResolvedReference> {
        self.with_vault(|v| Ok(v.resolve_reference(query, target)?))
    }

    pub fn thought_suggest(&self, prefix: &str, limit: usize) -> AppResult<Vec<LinkSuggestion>> {
        self.with_vault(|v| Ok(v.suggest_links(prefix, limit)?))
    }

    pub fn thought_insert(&self, query: &str, index: usize, text: &str) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.insert_block(query, index, text)?))
    }

    // ----- W63: thoughts first-class --------------------------------------

    pub fn thought_library(&self) -> AppResult<Vec<aswattha_core::ThoughtEntry>> {
        self.with_vault(|v| Ok(v.thought_library()?))
    }

    pub fn thought_refs(&self, query: &str) -> AppResult<Vec<aswattha_core::ThoughtRef>> {
        self.with_vault(|v| Ok(v.thought_refs(query)?))
    }

    pub fn section_create(
        &self,
        query: &str,
        name: Option<&str>,
        summary: Option<&str>,
        block_ids: Vec<String>,
    ) -> AppResult<BlockTreeView> {
        self.with_vault(|v| Ok(v.section_create(query, name, summary, &block_ids)?))
    }

    pub fn section_rename(
        &self,
        query: &str,
        section: &str,
        name: Option<&str>,
        summary: Option<&str>,
    ) -> AppResult<BlockTreeView> {
        self.with_vault(|v| Ok(v.section_rename(query, section, name, summary)?))
    }

    pub fn section_delete(&self, query: &str, section: &str) -> AppResult<BlockTreeView> {
        self.with_vault(|v| Ok(v.section_delete(query, section)?))
    }

    pub fn section_assign(
        &self,
        query: &str,
        block: &str,
        section: Option<&str>,
    ) -> AppResult<BlockTreeView> {
        self.with_vault(|v| Ok(v.section_assign(query, block, section)?))
    }

    pub fn thought_promote(
        &self,
        query: &str,
        block: &str,
        title: Option<&str>,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.promote_thought(query, block, title)?))
    }

    pub fn thought_synthesize(
        &self,
        query: &str,
        blocks: Vec<String>,
        title: Option<&str>,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.synthesize_thoughts(query, &blocks, title)?))
    }

    pub fn thought_promote_into(
        &self,
        query: &str,
        blocks: Vec<String>,
        into: &str,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.promote_into(query, &blocks, into)?))
    }

    // ----- W64: quote the source, then write your synthesis ----------------

    /// Insert a Quote thought into a stream: the borrowed passage, the source
    /// it came from, and (optionally) the writer's own synthesis, never merged.
    pub fn quote_insert(&self, input: QuoteInsertInput) -> AppResult<BlockView> {
        self.with_vault(|v| {
            let block = v.insert_quote(
                &input.note,
                aswattha_core::quote::NewQuote {
                    text: input.text.clone(),
                    source: input.source.clone(),
                    synthesis: input.synthesis.clone(),
                    after: input.after.clone(),
                },
            )?;
            if let (Some(ann), Some(source)) = (&input.annotation, &input.source) {
                if !source.source_id.is_empty() {
                    let stream_title = v
                        .read_note(&input.note)
                        .map(|n| n.note.title)
                        .unwrap_or_default();
                    v.add_annotation(aswattha_core::sources::NewAnnotation {
                        source_id: source.source_id.clone(),
                        block_id: ann.block_id.clone(),
                        start: ann.start,
                        end: ann.end,
                        quote: Some(input.text.clone()),
                        kind: Some("note".into()),
                        note: Some(format!("Quoted in [[{stream_title}]]")),
                        color: None,
                        relation: None,
                        target_block_id: Some(block.id.clone()),
                        locator: ann.locator.clone(),
                        parent_id: None,
                    })?;
                }
            }
            Ok(block)
        })
    }

    /// Turn a typed block into a Quote thought, attaching the source the
    /// word-for-word guard matched (one click from the hint).
    pub fn quote_convert(
        &self,
        query: &str,
        block: &str,
        input: QuoteConvertInput,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| {
            let out = v.quote_block(query, block, input.source.clone())?;
            if let (Some(ann), Some(source)) = (&input.annotation, &input.source) {
                if !source.source_id.is_empty() {
                    let stream_title = v
                        .read_note(query)
                        .map(|n| n.note.title)
                        .unwrap_or_default();
                    let text = out.text.clone();
                    v.add_annotation(aswattha_core::sources::NewAnnotation {
                        source_id: source.source_id.clone(),
                        block_id: ann.block_id.clone(),
                        start: ann.start,
                        end: ann.end,
                        quote: Some(text),
                        kind: Some("note".into()),
                        note: Some(format!("Quoted in [[{stream_title}]]")),
                        color: None,
                        relation: None,
                        target_block_id: Some(out.id.clone()),
                        locator: ann.locator.clone(),
                        parent_id: None,
                    })?;
                }
            }
            Ok(out)
        })
    }

    /// Set (or clear) the synthesis on a quote thought.
    pub fn thought_set_synthesis(
        &self,
        query: &str,
        block: &str,
        text: Option<&str>,
    ) -> AppResult<BlockView> {
        self.with_vault(|v| Ok(v.set_synthesis(query, block, text)?))
    }

    /// W64 word-for-word guard: does this text repeat a source passage?
    pub fn quote_match(&self, text: &str, min_words: Option<usize>) -> AppResult<Option<QuoteMatch>> {
        let mut hit = self.with_vault(|v| Ok(v.source_match(text, min_words)?))?;
        if let Some(h) = hit.as_mut() {
            if h.page.is_none() && h.start_ms.is_none() {
                if let Ok(layout) = self.source_pdf_layout(&h.source_id) {
                    for pg in &layout {
                        if !aswattha_core::formats::find_pdf_rects(&layout, pg.page, &h.passage).is_empty() {
                            h.page = Some(pg.page);
                            h.locator_label = format!("p. {}", pg.page);
                            break;
                        }
                    }
                }
            }
        }
        Ok(hit)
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

    pub fn update_thought(&self, id: &str, patch: ThoughtPatch) -> AppResult<Thought> {
        self.with_vault(|v| {
            thoughts::update(v.root(), id, &patch)?.ok_or_else(|| {
                AppError::Core(aswattha_core::AswatthaError::Other(format!(
                    "thought not found: {id}"
                )))
            })
        })
    }

    pub fn fork_thought(&self, id: &str, text: Option<&str>) -> AppResult<Thought> {
        self.with_vault(|v| {
            thoughts::fork(v.root(), id, text)?.ok_or_else(|| {
                AppError::Core(aswattha_core::AswatthaError::Other(format!(
                    "thought not found: {id}"
                )))
            })
        })
    }

    pub fn restore_thought(&self, thought: Thought) -> AppResult<Thought> {
        self.with_vault(|v| Ok(thoughts::restore(v.root(), thought)?))
    }

    /// Dry-run preview of what crystallizing a thought will create. Writes
    /// nothing; the sheet shown before the user confirms.
    pub fn crystallize_preview(
        &self,
        id: &str,
        opts: CrystallizeOptions,
    ) -> AppResult<CrystallizePreview> {
        self.with_vault(|v| crystallize_plan(v, id, &opts))
    }

    /// Turn a thought into a note (the only path from Think to the graph),
    /// then remove it from the thought stream.
    pub fn crystallize_thought(&self, id: &str, title: Option<&str>) -> AppResult<NoteSummary> {
        self.crystallize_thought_with(
            id,
            CrystallizeOptions {
                title: title.map(str::to_string),
                ..Default::default()
            },
        )
    }

    pub fn crystallize_thought_with(
        &self,
        id: &str,
        opts: CrystallizeOptions,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let plan = crystallize_plan(v, id, &opts)?;
            let root = v.root().to_path_buf();
            let mut extra = std::collections::BTreeMap::new();
            if let Some(about) = &plan.about_note {
                extra.insert(
                    "about".to_string(),
                    serde_json::Value::String(about.title.clone()),
                );
            }
            let path = note_path_for(v, opts.folder.as_deref(), &plan.title);
            let new = NewNote {
                title: plan.title,
                body: plan.blocks.join("\n\n"),
                note_type: Some(plan.state),
                tags: plan.tags,
                aliases: Vec::new(),
                extra,
                path,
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

    pub fn snapshot(&self) -> AppResult<AppSnapshot> {
        self.with_vault(|v| {
            let kept = thoughts::list(v.root())?;
            let notes = v.list_notes()?;
            let folders = v.list_folders()?;
            let graph = v.graph()?;
            let home = home::summary_with_graph(v, &kept, &graph)?;
            Ok(AppSnapshot {
                notes,
                graph,
                home,
                thoughts: kept,
                folders,
            })
        })
    }

    pub fn graph_home(&self) -> AppResult<GraphHome> {
        self.with_vault(|v| {
            let kept = thoughts::list(v.root())?;
            let graph = v.graph()?;
            let home = home::summary_with_graph(v, &kept, &graph)?;
            Ok(GraphHome { graph, home })
        })
    }

    /// Root directory of the open vault (for sync/publish services).
    pub fn vault_root(&self) -> AppResult<PathBuf> {
        self.with_vault(|v| Ok(v.root().to_path_buf()))
    }

    /// Rebuild the derived FTS/graph index from the vault documents and
    /// report how long it took.
    pub fn rebuild_index(&self) -> AppResult<ReindexReport> {
        self.rebuild_index_with_progress(None)
    }

    pub fn rebuild_index_with_progress(
        &self,
        on_progress: Option<Arc<dyn Fn(VaultProgress) + Send + Sync>>,
    ) -> AppResult<ReindexReport> {
        let report = |stage: &str, done: usize, total: usize| {
            if let Some(cb) = &on_progress {
                cb(VaultProgress {
                    kind: "reindex".into(),
                    stage: stage.to_string(),
                    done,
                    total,
                });
            }
        };
        self.with_vault(|v| {
            let started = Instant::now();
            let notes = v.rebuild_index_with_progress(Some(&report))?;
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
    // ----- lifecycle states, relations, extra metadata -------------------

    pub fn set_note_state(
        &self,
        query: &str,
        to: &str,
        reason: Option<&str>,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| {
            let id = v.resolve_note_id(query)?;
            let store = practice::load(v.root())?;
            let returns_passed = practice::return_passed(&store, &id);
            let contexts = v.backlinks(&id)?.len() + v.links(&id)?.len();
            let evidence = aswattha_core::state::StateEvidence {
                returns_passed,
                contexts,
            };
            Ok(v.set_state(query, to, reason, &evidence)?)
        })
    }

    pub fn set_note_relations(
        &self,
        query: &str,
        relations: Vec<FlowRelationInput>,
    ) -> AppResult<NoteSummary> {
        let pairs: Vec<(String, String)> = relations
            .into_iter()
            .map(|r| (r.kind, r.target))
            .collect();
        self.with_vault(|v| Ok(v.set_relations(query, &pairs)?))
    }

    pub fn set_note_extra(
        &self,
        query: &str,
        key: &str,
        value: Option<serde_json::Value>,
    ) -> AppResult<NoteSummary> {
        self.with_vault(|v| Ok(v.set_extra(query, key, value)?))
    }

    // ----- W34: block links, annotations, relation suggestion -----------

    pub fn block_links(&self, query: &str) -> AppResult<Vec<BlockLinkView>> {
        self.with_vault(|v| Ok(v.block_links(query)?))
    }

    pub fn set_block_link(
        &self,
        query: &str,
        from: &str,
        to: &str,
        kind: EdgeKind,
        origin: LinkOrigin,
    ) -> AppResult<BlockLinkView> {
        self.with_vault(|v| Ok(v.set_block_link(query, from, to, kind, origin)?))
    }

    pub fn clear_block_link(&self, query: &str, from: &str, kind: EdgeKind) -> AppResult<bool> {
        self.with_vault(|v| Ok(v.clear_block_link(query, from, kind)?))
    }

    pub fn confirm_block_link(&self, query: &str, edge_id: &str) -> AppResult<BlockLinkView> {
        self.with_vault(|v| Ok(v.confirm_block_link(query, edge_id)?))
    }

    pub fn infer_block_links(&self, query: &str) -> AppResult<Vec<BlockLinkView>> {
        self.with_vault(|v| Ok(v.infer_block_links(query)?))
    }

    pub fn suggest_block_target(
        &self,
        query: &str,
        from: &str,
        kind: EdgeKind,
    ) -> AppResult<Option<aswattha_core::links::Suggestion>> {
        self.with_vault(|v| Ok(v.suggest_block_target(query, from, kind)?))
    }

    pub fn block_annotations(
        &self,
        query: &str,
    ) -> AppResult<std::collections::BTreeMap<String, Vec<aswattha_core::sources::AnnotationView>>>
    {
        self.with_vault(|v| Ok(v.block_annotations(query)?))
    }

    pub fn suggest_relation_type(
        &self,
        from_note: &str,
        to_note: &str,
    ) -> AppResult<RelationSuggestion> {
        self.with_vault(|v| {
            let (type_id, reason) = v.suggest_relation(from_note, to_note)?;
            Ok(RelationSuggestion { type_id, reason })
        })
    }

    // ----- guided flow drafts -------------------------------------------

    pub fn flow_drafts(&self) -> AppResult<Vec<FlowDraft>> {
        self.with_vault(|v| Ok(flow::list_drafts(v.root())?))
    }

    pub fn flow_draft_save(&self, draft: FlowDraft) -> AppResult<FlowDraft> {
        self.with_vault(|v| Ok(flow::save_draft(v.root(), draft)?))
    }

    pub fn flow_draft_delete(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(flow::delete_draft(v.root(), id)?))
    }

    pub fn flow_commit(&self, input: FlowCommitInput) -> AppResult<NoteSummary> {
        self.with_vault(|v| flow::commit(v, input))
    }

    // ----- practice loops -----------------------------------------------

    pub fn practice_state(&self) -> AppResult<PracticeStore> {
        self.with_vault(|v| Ok(practice::load(v.root())?))
    }

    pub fn practice_add_highlight(&self, note_query: &str, quote: &str) -> AppResult<Highlight> {
        self.with_vault(|v| {
            let id = v.resolve_note_id(note_query)?;
            let title = v.read_note(&id)?.note.title;
            Ok(practice::add_highlight(v.root(), &id, &title, quote)?)
        })
    }

    pub fn practice_remove_highlight(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(practice::remove_highlight(v.root(), id)?))
    }

    pub fn practice_record_attempt(&self, input: practice::AttemptInput) -> AppResult<Attempt> {
        self.with_vault(|v| Ok(practice::record_attempt(v.root(), input)?))
    }

    pub fn practice_record_judgement(&self, input: practice::JudgementInput) -> AppResult<Judgement> {
        self.with_vault(|v| Ok(practice::record_judgement(v.root(), input)?))
    }

    pub fn practice_set_highlight_verdict(
        &self,
        id: &str,
        verdict: &str,
    ) -> AppResult<Option<Highlight>> {
        self.with_vault(|v| Ok(practice::set_highlight_verdict(v.root(), id, verdict)?))
    }

    pub fn practice_dismiss_collision(&self, a: &str, b: &str) -> AppResult<()> {
        self.with_vault(|v| Ok(practice::dismiss_collision(v.root(), a, b)?))
    }

    // ----- W109: questions as their own object ---------------------------

    pub fn question_state(&self) -> AppResult<QuestionStore> {
        self.with_vault(|v| Ok(aswattha_core::practice::load_questions(v.root())?))
    }

    pub fn question_add(&self, input: NewQuestion) -> AppResult<Question> {
        self.with_vault(|v| {
            Ok(aswattha_core::practice::add_question(
                v.root(),
                input,
                aswattha_core::ulid::now_ms(),
            )?)
        })
    }

    pub fn question_delete(&self, id: &str) -> AppResult<bool> {
        self.with_vault(|v| Ok(aswattha_core::practice::delete_question(v.root(), id)?))
    }

    pub fn question_record_attempt(&self, id: &str, grade: Grade, seconds: u32) -> AppResult<Question> {
        self.with_vault(|v| {
            let (question, _) = aswattha_core::practice::record_attempt(
                v.root(),
                id,
                grade,
                seconds,
                aswattha_core::ulid::now_ms(),
            )?;
            Ok(question)
        })
    }

    pub fn question_dismiss(&self, key: &str) -> AppResult<QuestionStore> {
        self.with_vault(|v| Ok(aswattha_core::practice::dismiss_candidate(v.root(), key)?))
    }

    pub fn question_generate(&self, scope: practice::QuestionScope) -> AppResult<QuestionGeneration> {
        self.with_vault(|v| Ok(practice::generate_questions(v, &scope)?))
    }
}

fn crystallize_plan(
    v: &mut Vault,
    id: &str,
    opts: &CrystallizeOptions,
) -> AppResult<CrystallizePreview> {
    let thought = thoughts::get(v.root(), id)?.ok_or_else(|| {
        AppError::Core(aswattha_core::AswatthaError::Other(format!(
            "thought not found: {id}"
        )))
    })?;
    let title = opts
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| title_from_thought(&thought.text));
    let state = aswattha_core::state::normalize_state(opts.state.as_deref())
        .unwrap_or("fleeting")
        .to_string();
    let about_note = opts
        .about
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .and_then(|a| v.resolve_note(a).ok())
        .map(|n| AboutNote {
            id: n.id,
            title: n.title,
        });
    let mut blocks = aswattha_core::markdown::parse_blocks(&thought.text);
    let mut links_to_add = Vec::new();
    if let Some(about) = &about_note {
        let link = format!("[[{}]]", about.title);
        links_to_add.push(about.title.clone());
        if !thought.text.contains(&link) {
            blocks.push(format!("About: {link}"));
        }
    }
    let path = note_path_for(v, opts.folder.as_deref(), &title)
        .unwrap_or_else(|| format!("notes/{}.md", slugify(&title)));
    Ok(CrystallizePreview {
        thought_id: id.to_string(),
        title,
        state,
        path,
        blocks,
        tags: opts.tags.clone(),
        about_note,
        links_to_add,
    })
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
        if let Some(home) = aswattha_core::paths::home_dir() {
            return Ok(home);
        }
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = aswattha_core::paths::home_dir() {
            return Ok(home.join(rest));
        }
    }
    Ok(PathBuf::from(trimmed))
}

pub(crate) fn clean_folder(folder: &str) -> String {
    folder
        .replace('\\', "/")
        .split('/')
        .map(str::trim)
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect::<Vec<_>>()
        .join("/")
}

/// Allocate a unique `notes/[folder/]<slug>.md` path without creating it.
pub(crate) fn note_path_for(v: &Vault, folder: Option<&str>, title: &str) -> Option<String> {
    let slug = slugify(if title.trim().is_empty() {
        "untitled"
    } else {
        title.trim()
    });
    let clean = folder.map(clean_folder).filter(|f| !f.is_empty());
    let base = match &clean {
        Some(f) => format!("notes/{f}/{slug}"),
        None => format!("notes/{slug}"),
    };
    for n in 1..10_000 {
        let candidate = if n == 1 {
            format!("{base}.md")
        } else {
            format!("{base}-{n}.md")
        };
        if !v.root().join(&candidate).exists() {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn unique_note_path_for(v: &Vault, folder: Option<&str>, title: &str) -> Option<String> {
    note_path_for(v, folder, title)
}

fn render_diff_markdown(title: &str, from: &str, to: &str, diff: &DiffResult) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {title}\n\n"));
    out.push_str(&format!(
        "*{from}* → *{to}* · {} change{}.\n\n",
        diff.change_count,
        if diff.change_count == 1 { "" } else { "s" }
    ));
    if diff.changes.is_empty() {
        out.push_str("No changes.\n");
        return out;
    }
    for (i, change) in diff.changes.iter().enumerate() {
        out.push_str(&format!("## {}\n\n", i + 1));
        if !change.old.is_empty() {
            out.push_str(&format!("~~{}~~\n\n", change.old.replace('\n', " ")));
        }
        if !change.new.is_empty() {
            out.push_str(&format!("**→ {}**\n\n", change.new.replace('\n', " ")));
        }
    }
    out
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
