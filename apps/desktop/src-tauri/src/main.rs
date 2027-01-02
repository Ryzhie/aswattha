#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Aswattha desktop shell: Tauri 2.11 command layer over `aswattha-app`.
//!
//! Every command here is a thin adapter — validation, settings persistence,
//! and window actions live here; vault logic lives in `aswattha-app` and
//! `aswattha-core`.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use aswattha_app::books::{
    BookProgressInput, BookStatusInput, CollectionInput, CollectionRefInput, ImportBookInput,
};
use aswattha_core::library::read::{BookFile, BookRead, PageImage};
use aswattha_app::capture::{
    CaptureCommitInput, CaptureCommitResult, CaptureOcrInput, CaptureUpdateInput,
};
use aswattha_app::lexicon_api::{LexiconAddInput, LexiconGlossInput, LexiconIgnoreInput};
use aswattha_app::library::{
    AnnotationRef, ImportSourceInput, ResolveAnnotationInput, SourceReadingInput, SourceRectInput,
    TranscriptInput, UpdateAnnotationInput,
};
use aswattha_app::{
    AppSettings, AppSnapshot, AppState, Attempt, GraphHome, AttemptInput, BoardFile, BoardSummary,
    CrystallizeOptions, CrystallizePreview, FlowCommitInput, FlowDraft, FlowRelationInput, Highlight,
    HomeSummary, InferredKind, Judgement, JudgementInput, NewNoteInput, NoteRead, NoteWriteResult,
    PairingView, PracticeStore, PublishNoteView, PublishOverview, PublishResponse, ReindexReport, VaultProgress,
    RelationSuggestion, SettingsStore, SyncService, SyncView, Thought, ThoughtPatch,
    UnpublishResponse, VaultInfo,
};
use aswattha_core::diff::DiffResult;
use aswattha_core::fields::CaptureSheet;
use aswattha_core::library::{
    BookCollection, BookDetail, BookFilter, BookHighlight, BookPatch, CoverData, HighlightPatch, ImportReport, ImportResult,
    LibraryView as BookLibraryView, NewHighlightInput, ScanReport,
};
use aswattha_core::lexicon::{
    GrowthPoint, LexiconGraph, LexiconIndexEntry, LexiconLookupInput, LexiconOverview,
    LexiconReviewInput, WordCard,
};
use aswattha_core::model::{
    Backlink, BlockLinkView, BlockView, CommitResult, EdgeKind, Fork, Graph, HistoryView, Lens,
    LinkOrigin, LinkRef, Moment, NoteAtView, NoteMoment, NoteSummary, SearchHit, TagCount,
    TagDeleteResult, TagRenameResult, VaultTree,
};
use aswattha_core::sources::{
    Annotation, AnnotationView, LibraryView, MirrorView, NewAnnotation, NewSource,
    QuoteToNoteInput, Shelf, SourceDetail, SourceDNA, SourcePatch, Transcript,
};
use aswattha_core::{BlockTreeView, EmbedView, LinkSuggestion, ResolvedReference};
use aswattha_app::update::{self, UpdateStatus};
use aswattha_core::voice::{VaultVoice, VoiceReport};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

mod dialogs;

#[cfg(target_os = "linux")]
mod webview_lock;
#[cfg(target_os = "linux")]
mod window_glass;

struct PrefsState {
    store: Arc<SettingsStore>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    last_vault: Option<String>,
    #[serde(default)]
    recent_vaults: Vec<String>,
}

struct SettingsState {
    inner: Mutex<Settings>,
    path: PathBuf,
}

impl SettingsState {
    fn load(path: PathBuf) -> Self {
        let settings = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Settings>(&raw).ok())
            .unwrap_or_default();
        Self {
            inner: Mutex::new(settings),
            path,
        }
    }

    fn remember(&self, vault_path: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let vault_path = vault_path.trim().to_string();
        if vault_path.is_empty() {
            return;
        }
        guard.recent_vaults.retain(|p| p != &vault_path);
        guard.recent_vaults.insert(0, vault_path.clone());
        guard.recent_vaults.truncate(8);
        guard.last_vault = Some(vault_path);
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&*guard) {
            let _ = fs::write(&self.path, json);
        }
    }

    fn snapshot(&self) -> (Option<String>, Vec<String>) {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (guard.last_vault.clone(), guard.recent_vaults.clone())
    }
}

#[derive(Debug, Serialize)]
struct Bootstrap {
    vault: Option<VaultInfo>,
    last_vault: Option<String>,
    recent_vaults: Vec<String>,
    boot_error: Option<String>,
    config_path: String,
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

async fn blocking<T, E, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    E: std::fmt::Display + Send + 'static,
    F: FnOnce() -> Result<T, E> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(f).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(err(e)),
        Err(e) => Err(format!("background task failed: {e}")),
    }
}

// ----- settings / vault index ---------------------------------------------

#[tauri::command]
async fn settings_get(prefs: State<'_, PrefsState>) -> Result<AppSettings, String> {
    Ok(prefs.store.snapshot())
}

#[tauri::command]
async fn settings_update(
    app: tauri::AppHandle,
    prefs: State<'_, PrefsState>,
    patch: serde_json::Value,
) -> Result<AppSettings, String> {
    let store = prefs.store.clone();
    let saved = blocking(move || store.update(&patch)).await?;
    if let Some(window) = app.get_webview_window("main") {
        let amount = saved.window_transparency;
        let target = window.clone();
        let _ = window.run_on_main_thread(move || apply_window_transparency(&target, amount));
    }
    Ok(saved)
}

// ----- W101: window transparency -------------------------------------------

/// Whether this display can show the desktop through a window: always on
/// Windows and Wayland; on X11 only when a compositing manager owns the
/// `_NET_WM_CM_S<screen>` selection (KWin, mutter, picom …). Without it the
/// window stays opaque — X11 hands back a black, unpainted window otherwise.
fn desktop_composited() -> bool {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return true;
        }
        use x11_dl::xlib::{self, Xlib};
        let Ok(xlib) = Xlib::open() else { return false };
        unsafe {
            let display = (xlib.XOpenDisplay)(std::ptr::null());
            if display.is_null() {
                return false;
            }
            let screen = (xlib.XDefaultScreen)(display);
            let name = format!("_NET_WM_CM_S{screen}");
            let Ok(name) = std::ffi::CString::new(name) else {
                return false;
            };
            let atom = (xlib.XInternAtom)(display, name.as_ptr(), xlib::False);
            let owner = (xlib.XGetSelectionOwner)(display, atom);
            (xlib.XCloseDisplay)(display);
            owner != 0
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Apply the transparency amount (0 = solid) to the OS window. The webview
/// paints its own translucency from the same setting; this adds the blur
/// behind the window where the platform supports it and never fails a save.
fn apply_window_transparency(window: &tauri::WebviewWindow, amount: u32) {
    #[cfg(target_os = "linux")]
    if desktop_composited() {
        window_glass::set_blur_behind(window, amount > 0);
    }
    #[cfg(target_os = "windows")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        let _ = if amount > 0 {
            window.set_effects(
                EffectsBuilder::new()
                    .effect(Effect::Blur)
                    .state(EffectState::Active)
                    .radius(24.0)
                    .build(),
            )
        } else {
            window.set_effects(None)
        };
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (window, amount);
    }
}

#[tauri::command]
async fn vault_reindex(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<ReindexReport, String> {
    let state = state.inner().clone();
    let on_progress: Arc<dyn Fn(VaultProgress) + Send + Sync> = Arc::new(move |p| {
        let _ = app.emit("vault-progress", &p);
    });
    blocking(move || state.rebuild_index_with_progress(Some(on_progress))).await
}

// ----- publish -------------------------------------------------------------

#[tauri::command]
async fn publish_overview(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
) -> Result<PublishOverview, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    blocking(move || state.publish_overview(&store)).await
}

#[tauri::command]
async fn publish_note_detail(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    query: String,
) -> Result<PublishNoteView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    blocking(move || state.publish_note_detail(&store, &query)).await
}

#[tauri::command]
async fn publish_note(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    slug: String,
    visibility: Option<String>,
    status: Option<String>,
    force: Option<bool>,
    expected_rev: Option<i64>,
) -> Result<PublishResponse, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    blocking(move || {
        state.publish_note(
            &store,
            &slug,
            visibility.as_deref(),
            status.as_deref(),
            force.unwrap_or(false),
            expected_rev,
        )
    })
    .await
}

#[tauri::command]
async fn publish_preview(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    slug: String,
    visibility: Option<String>,
) -> Result<PublishResponse, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    blocking(move || state.publish_preview(&store, &slug, visibility.as_deref())).await
}

#[tauri::command]
async fn publish_unpublish(
    prefs: State<'_, PrefsState>,
    slug: String,
) -> Result<UnpublishResponse, String> {
    let store = prefs.store.clone();
    blocking(move || aswattha_app::publish::unpublish_note(&store, &slug)).await
}

#[tauri::command]
async fn publish_rollback(
    prefs: State<'_, PrefsState>,
    slug: String,
    rev: i64,
) -> Result<PublishResponse, String> {
    let store = prefs.store.clone();
    blocking(move || aswattha_app::publish::rollback_note(&store, &slug, rev)).await
}

// ----- sync / GitHub / pairing --------------------------------------------

#[tauri::command]
async fn sync_status(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_status(&sync, &store)).await
}

#[tauri::command]
async fn sync_now(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_now(&sync, &store)).await
}

#[tauri::command]
async fn github_connect(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
    repo: String,
    branch: String,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.github_connect(&sync, &store, &repo, &branch)).await
}

#[tauri::command]
async fn github_disconnect(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.github_disconnect(&sync, &store)).await
}

#[tauri::command]
async fn github_push(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.github_push(&sync, &store)).await
}

#[tauri::command]
async fn github_pull(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.github_pull(&sync, &store)).await
}

#[tauri::command]
async fn github_sync(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.github_sync(&sync, &store)).await
}

#[tauri::command]
async fn sync_init_keys(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
    passphrase: String,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_init_keys(&sync, &store, &passphrase)).await
}

#[tauri::command]
async fn sync_revoke_device(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
    device_id: String,
    passphrase: Option<String>,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || {
        state.sync_revoke_device(&sync, &store, &device_id, passphrase.as_deref())
    })
    .await
}

#[tauri::command]
async fn sync_rotate_key(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    sync: State<'_, Arc<SyncService>>,
    passphrase: String,
) -> Result<SyncView, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_rotate_key(&sync, &store, &passphrase)).await
}

#[tauri::command]
async fn sync_export_recovery(
    state: State<'_, AppState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<Vec<u8>, String> {
    let state = state.inner().clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_recovery_bundle(&sync)).await
}

#[tauri::command]
async fn sync_pair_start(
    state: State<'_, AppState>,
    sync: State<'_, Arc<SyncService>>,
) -> Result<PairingView, String> {
    let state = state.inner().clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_pair_start(&sync)).await
}

#[tauri::command]
async fn sync_pair_join(
    state: State<'_, AppState>,
    sync: State<'_, Arc<SyncService>>,
    ticket: String,
) -> Result<PairingView, String> {
    let state = state.inner().clone();
    let sync = Arc::clone(sync.inner());
    blocking(move || state.sync_pair_join(&sync, &ticket)).await
}

#[tauri::command]
fn sync_pair_confirm(sync: State<'_, Arc<SyncService>>, accept: bool) -> PairingView {
    sync.pair_confirm(accept)
}

#[tauri::command]
fn sync_pair_cancel(sync: State<'_, Arc<SyncService>>) -> PairingView {
    sync.pair_cancel()
}

#[tauri::command]
fn sync_pairing_status(sync: State<'_, Arc<SyncService>>) -> PairingView {
    sync.pairing_view()
}

#[tauri::command]
async fn bootstrap(app: tauri::AppHandle, state: State<'_, AppState>, settings: State<'_, SettingsState>) -> Result<Bootstrap, String> {
    let mut boot_error = None;
    if !state.is_open() {
        let env_vault = std::env::var("ASWATTHA_VAULT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let (last_vault, _) = settings.snapshot();
        let from_env = env_vault.is_some();
        let candidate = env_vault.or(last_vault);
        if let Some(path) = candidate {
            let path_label = path.clone();
            let state_inner = state.inner().clone();
            let on_progress: Arc<dyn Fn(VaultProgress) + Send + Sync> = Arc::new(move |p| {
                let _ = app.emit("vault-progress", &p);
            });
            let opened = blocking(move || {
                state_inner
                    .open_with_progress(&path, Some(on_progress))
                    .map(|info| (path, info))
            })
            .await;
            match opened {
                Ok((_, info)) => {
                    if from_env {
                        settings.remember(&info.path);
                    }
                }
                Err(e) => boot_error = Some(format!("Could not open {path_label}: {e}")),
            }
        }
    }
    let vault = if state.is_open() {
        Some(state.info().map_err(err)?)
    } else {
        None
    };
    let (last_vault, recent_vaults) = settings.snapshot();
    Ok(Bootstrap {
        vault,
        last_vault,
        recent_vaults,
        boot_error,
        config_path: settings.path.display().to_string(),
    })
}

#[tauri::command]
async fn vault_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: State<'_, SettingsState>,
    path: String,
) -> Result<VaultInfo, String> {
    let state_inner = state.inner().clone();
    let on_progress: Arc<dyn Fn(VaultProgress) + Send + Sync> = Arc::new(move |p| {
        let _ = app.emit("vault-progress", &p);
    });
    let info = blocking(move || state_inner.open_with_progress(&path, Some(on_progress))).await?;
    settings.remember(&info.path);
    Ok(info)
}

#[tauri::command]
async fn vault_create(
    state: State<'_, AppState>,
    settings: State<'_, SettingsState>,
    path: String,
    name: Option<String>,
) -> Result<VaultInfo, String> {
    let info = state.create(&path, name.as_deref()).map_err(err)?;
    settings.remember(&info.path);
    Ok(info)
}

#[tauri::command]
async fn vault_close(state: State<'_, AppState>) -> Result<(), String> {
    state.close();
    Ok(())
}

#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let paths = dialogs::pick(&app, "Choose a vault folder", None, &[], dialogs::PickMode::Folder).await?;
    Ok(paths.into_iter().next())
}

#[tauri::command]
async fn notes_list(state: State<'_, AppState>) -> Result<Vec<NoteSummary>, String> {
    state.list_notes().map_err(err)
}

#[tauri::command]
async fn app_snapshot(state: State<'_, AppState>) -> Result<AppSnapshot, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.snapshot().map_err(err)
    }).await
}

#[tauri::command]
async fn graph_home(state: State<'_, AppState>) -> Result<GraphHome, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.graph_home().map_err(err)
    }).await
}

#[tauri::command]
async fn note_read(state: State<'_, AppState>, query: String) -> Result<NoteRead, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.read_note(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn note_write(
    state: State<'_, AppState>,
    query: String,
    body: String,
) -> Result<NoteWriteResult, String> {
    state.write_note(&query, &body).map_err(err)
}

#[tauri::command]
async fn export_asw(state: State<'_, AppState>, query: String) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || state.export_asw(&query).map_err(err)).await
}

#[tauri::command]
async fn export_asw_vault(state: State<'_, AppState>, dir: String) -> Result<Vec<String>, String> {
    let state = state.inner().clone();
    blocking(move || state.export_asw_dir(&dir).map_err(err)).await
}

#[tauri::command]
async fn note_create(
    state: State<'_, AppState>,
    input: NewNoteInput,
) -> Result<NoteSummary, String> {
    state.create_note(input).map_err(err)
}

#[tauri::command]
async fn note_rename(
    state: State<'_, AppState>,
    query: String,
    title: String,
) -> Result<NoteSummary, String> {
    state.rename_note(&query, &title).map_err(err)
}

#[tauri::command]
async fn note_move(
    state: State<'_, AppState>,
    query: String,
    path: String,
) -> Result<NoteSummary, String> {
    state.move_note(&query, &path).map_err(err)
}

#[tauri::command]
async fn note_set_tags(
    state: State<'_, AppState>,
    query: String,
    tags: Vec<String>,
) -> Result<NoteSummary, String> {
    state.set_note_tags(&query, tags).map_err(err)
}

#[tauri::command]
async fn tags_list(state: State<'_, AppState>) -> Result<Vec<TagCount>, String> {
    state.tag_counts().map_err(err)
}

#[tauri::command]
async fn tag_rename(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<TagRenameResult, String> {
    state.rename_tag(&from, &to).map_err(err)
}

#[tauri::command]
async fn tag_delete(
    state: State<'_, AppState>,
    tag: String,
) -> Result<TagDeleteResult, String> {
    state.delete_tag(&tag).map_err(err)
}

#[tauri::command]
async fn notes_with_tag(
    state: State<'_, AppState>,
    tag: String,
) -> Result<Vec<String>, String> {
    state.notes_with_tag(&tag).map_err(err)
}

#[tauri::command]
async fn folders_list(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.list_folders().map_err(err)
}

#[tauri::command]
async fn folder_create(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<VaultTree, String> {
    state.create_folder(&rel_path).map_err(err)
}

#[tauri::command]
async fn folder_rename(
    state: State<'_, AppState>,
    path: String,
    new_name: String,
) -> Result<VaultTree, String> {
    state.rename_folder(&path, &new_name).map_err(err)
}

#[tauri::command]
async fn note_resolve(
    state: State<'_, AppState>,
    query: String,
) -> Result<Option<NoteSummary>, String> {
    state.resolve_note(&query).map_err(err)
}

#[tauri::command]
async fn search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.search(&query, limit.unwrap_or(20)).map_err(err)
    }).await
}

#[tauri::command]
async fn semantic_status(state: State<'_, AppState>) -> Result<aswattha_core::SemanticStatus, String> {
    state.semantic_status().map_err(err)
}

#[tauri::command]
async fn semantic_install(state: State<'_, AppState>) -> Result<aswattha_core::SemanticStatus, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.semantic_install())
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn semantic_vectorise(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<aswattha_core::SemanticIndexReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.semantic_vectorise(limit.unwrap_or(0)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn semantic_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.semantic_search(&query, limit.unwrap_or(20)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn semantic_tag_suggestions(
    state: State<'_, AppState>,
) -> Result<Vec<aswattha_core::TagSuggestion>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.semantic_tag_suggestions())
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn bond_weight_set(state: State<'_, AppState>, weight: f64) -> Result<f64, String> {
    state.set_bond_semantic_weight(weight).map_err(err)
}

// ----- concepts (W68) ------------------------------------------------------

#[tauri::command]
async fn concepts(state: State<'_, AppState>) -> Result<Vec<aswattha_core::Concept>, String> {
    state.concepts().map_err(err)
}

#[tauri::command]
async fn concept_suggestions(
    state: State<'_, AppState>,
) -> Result<Vec<aswattha_core::ConceptSuggestion>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_suggestions())
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_detail(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_core::ConceptDetail, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_detail(&id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concepts_recompute(
    state: State<'_, AppState>,
) -> Result<aswattha_core::ConceptRecomputeReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concepts_recompute())
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concepts_tick(
    state: State<'_, AppState>,
) -> Result<Option<aswattha_core::ConceptRecomputeReport>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concepts_tick())
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_promote(
    state: State<'_, AppState>,
    name: Option<String>,
    members: Vec<String>,
) -> Result<aswattha_core::Concept, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_promote(name.as_deref(), &members))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_add_note(
    state: State<'_, AppState>,
    concept: String,
    note: String,
) -> Result<aswattha_core::Concept, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_add_note(&concept, &note))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_remove_note(
    state: State<'_, AppState>,
    concept: String,
    note: String,
) -> Result<aswattha_core::Concept, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_remove_note(&concept, &note))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_rename(
    state: State<'_, AppState>,
    concept: String,
    name: String,
) -> Result<aswattha_core::Concept, String> {
    state.concept_rename(&concept, &name).map_err(err)
}

#[tauri::command]
async fn concept_set_color(
    state: State<'_, AppState>,
    concept: String,
    color: String,
) -> Result<aswattha_core::Concept, String> {
    state.concept_set_color(&concept, &color).map_err(err)
}

#[tauri::command]
async fn concept_merge(
    state: State<'_, AppState>,
    concept: String,
    other: String,
) -> Result<aswattha_core::Concept, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_merge(&concept, &other))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn concept_dissolve(state: State<'_, AppState>, concept: String) -> Result<(), String> {
    state.concept_dissolve(&concept).map_err(err)
}

#[tauri::command]
async fn concept_dismiss(
    state: State<'_, AppState>,
    members: Vec<String>,
) -> Result<(), String> {
    state.concept_dismiss(&members).map_err(err)
}

#[tauri::command]
async fn concept_accept(
    state: State<'_, AppState>,
    members: Vec<String>,
    name: Option<String>,
) -> Result<aswattha_core::Concept, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.concept_accept(&members, name.as_deref()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

#[tauri::command]
async fn gemini_status(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
) -> Result<aswattha_app::gemini::GeminiStatus, String> {
    state.gemini_status(&prefs.store).map_err(err)
}

#[tauri::command]
async fn gemini_suggest_tags(
    state: State<'_, AppState>,
    prefs: State<'_, PrefsState>,
    note_id: String,
) -> Result<aswattha_app::gemini::GeminiTags, String> {
    let state = state.inner().clone();
    let store = prefs.store.clone();
    blocking(move || state.gemini_suggest_tags(&store, &note_id)).await
}

#[tauri::command]
async fn graph(state: State<'_, AppState>) -> Result<Graph, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.graph().map_err(err)
    }).await
}

#[tauri::command]
async fn note_backlinks(state: State<'_, AppState>, query: String) -> Result<Vec<Backlink>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.backlinks(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn note_links(state: State<'_, AppState>, query: String) -> Result<Vec<LinkRef>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.links(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn note_history(state: State<'_, AppState>, query: String) -> Result<HistoryView, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.history(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn version_save(
    state: State<'_, AppState>,
    query: String,
    label: Option<String>,
) -> Result<NoteMoment, String> {
    state.version_save(&query, label.as_deref()).map_err(err)
}

#[tauri::command]
async fn restore_moment(
    state: State<'_, AppState>,
    query: String,
    block: String,
    moment: String,
) -> Result<NoteRead, String> {
    state.restore_moment(&query, &block, &moment).map_err(err)
}

#[tauri::command]
async fn restore_version(
    state: State<'_, AppState>,
    query: String,
    version: String,
) -> Result<NoteRead, String> {
    state.restore_version(&query, &version).map_err(err)
}

#[tauri::command]
async fn note_at(
    state: State<'_, AppState>,
    query: String,
    version: String,
) -> Result<NoteAtView, String> {
    state.note_at(&query, &version).map_err(err)
}

#[tauri::command]
async fn compare_versions(
    state: State<'_, AppState>,
    query: String,
    from: String,
    to: String,
) -> Result<DiffResult, String> {
    state
        .compare_versions(&query, &from, &to)
        .map_err(err)
}

#[tauri::command]
async fn compare_moments(
    state: State<'_, AppState>,
    query: String,
    block: String,
    from: String,
    to: String,
) -> Result<DiffResult, String> {
    state
        .compare_moments(&query, &block, &from, &to)
        .map_err(err)
}

#[tauri::command]
async fn block_commit(
    state: State<'_, AppState>,
    query: String,
    block: String,
    label: Option<String>,
) -> Result<CommitResult, String> {
    state
        .block_commit(&query, &block, label.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn quiet_capture(state: State<'_, AppState>, query: String) -> Result<Vec<Moment>, String> {
    state.quiet_capture(&query).map_err(err)
}

#[tauri::command]
async fn take_branch(
    state: State<'_, AppState>,
    query: String,
    block: String,
    from_take: Option<String>,
    label: Option<String>,
) -> Result<BlockView, String> {
    state
        .branch_take(&query, &block, from_take.as_deref(), label.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn take_new_blank(
    state: State<'_, AppState>,
    query: String,
    block: String,
    label: Option<String>,
) -> Result<BlockView, String> {
    state
        .new_blank_take(&query, &block, label.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn take_choose(
    state: State<'_, AppState>,
    query: String,
    block: String,
    take: String,
) -> Result<BlockView, String> {
    state.choose_take(&query, &block, &take).map_err(err)
}

#[tauri::command]
async fn take_label(
    state: State<'_, AppState>,
    query: String,
    block: String,
    take: String,
    label: Option<String>,
) -> Result<BlockView, String> {
    state
        .label_take(&query, &block, &take, label.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn lenses_list(state: State<'_, AppState>, query: String) -> Result<Vec<Lens>, String> {
    state.lenses(&query).map_err(err)
}

#[tauri::command]
async fn lens_save(
    state: State<'_, AppState>,
    query: String,
    name: String,
) -> Result<Lens, String> {
    state.save_lens(&query, &name).map_err(err)
}

#[tauri::command]
async fn lens_apply(
    state: State<'_, AppState>,
    query: String,
    lens: String,
) -> Result<NoteRead, String> {
    state.apply_lens(&query, &lens).map_err(err)
}

#[tauri::command]
async fn note_fork(
    state: State<'_, AppState>,
    query: String,
    version: Option<String>,
) -> Result<NoteSummary, String> {
    state.fork_note(&query, version.as_deref()).map_err(err)
}

#[tauri::command]
async fn note_forks(state: State<'_, AppState>, query: String) -> Result<Vec<Fork>, String> {
    state.forks(&query).map_err(err)
}

#[tauri::command]
async fn save_diff_note(
    state: State<'_, AppState>,
    query: String,
    from: String,
    to: String,
    from_label: Option<String>,
    to_label: Option<String>,
) -> Result<NoteSummary, String> {
    state
        .save_diff_note(&query, &from, &to, from_label.as_deref(), to_label.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn thoughts_list(state: State<'_, AppState>) -> Result<Vec<Thought>, String> {
    state.list_thoughts().map_err(err)
}

#[tauri::command]
async fn thought_keep(state: State<'_, AppState>, text: String) -> Result<Thought, String> {
    state.keep_thought(&text).map_err(err)
}

#[tauri::command]
async fn thought_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.delete_thought(&id).map_err(err)
}

#[tauri::command]
async fn thought_crystallize(
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    note_state: Option<String>,
    folder: Option<String>,
    about: Option<String>,
) -> Result<NoteSummary, String> {
    state
        .crystallize_thought_with(
            &id,
            CrystallizeOptions {
                title,
                state: note_state,
                folder,
                tags: Vec::new(),
                about,
            },
        )
        .map_err(err)
}

#[tauri::command]
async fn thought_crystallize_preview(
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    note_state: Option<String>,
    folder: Option<String>,
    about: Option<String>,
) -> Result<CrystallizePreview, String> {
    state
        .crystallize_preview(
            &id,
            CrystallizeOptions {
                title,
                state: note_state,
                folder,
                tags: Vec::new(),
                about,
            },
        )
        .map_err(err)
}

#[tauri::command]
async fn thought_update(
    state: State<'_, AppState>,
    id: String,
    patch: ThoughtPatch,
) -> Result<Thought, String> {
    state.update_thought(&id, patch).map_err(err)
}

#[tauri::command]
async fn thought_fork(
    state: State<'_, AppState>,
    id: String,
    text: Option<String>,
) -> Result<Thought, String> {
    state.fork_thought(&id, text.as_deref()).map_err(err)
}

#[tauri::command]
async fn thought_restore(state: State<'_, AppState>, thought: Thought) -> Result<Thought, String> {
    state.restore_thought(thought).map_err(err)
}

#[tauri::command]
async fn note_set_state(
    state: State<'_, AppState>,
    query: String,
    to: String,
    reason: Option<String>,
) -> Result<NoteSummary, String> {
    state.set_note_state(&query, &to, reason.as_deref()).map_err(err)
}

#[tauri::command]
async fn note_set_relations(
    state: State<'_, AppState>,
    query: String,
    relations: Vec<FlowRelationInput>,
) -> Result<NoteSummary, String> {
    state.set_note_relations(&query, relations).map_err(err)
}

#[tauri::command]
async fn note_set_extra(
    state: State<'_, AppState>,
    query: String,
    key: String,
    value: Option<serde_json::Value>,
) -> Result<NoteSummary, String> {
    state.set_note_extra(&query, &key, value).map_err(err)
}

#[tauri::command]
async fn flow_drafts_list(state: State<'_, AppState>) -> Result<Vec<FlowDraft>, String> {
    state.flow_drafts().map_err(err)
}

#[tauri::command]
async fn flow_draft_save(state: State<'_, AppState>, draft: FlowDraft) -> Result<FlowDraft, String> {
    state.flow_draft_save(draft).map_err(err)
}

#[tauri::command]
async fn flow_draft_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.flow_draft_delete(&id).map_err(err)
}

#[tauri::command]
async fn flow_commit(state: State<'_, AppState>, input: FlowCommitInput) -> Result<NoteSummary, String> {
    state.flow_commit(input).map_err(err)
}

#[tauri::command]
async fn practice_state(state: State<'_, AppState>) -> Result<PracticeStore, String> {
    state.practice_state().map_err(err)
}

#[tauri::command]
async fn practice_add_highlight(
    state: State<'_, AppState>,
    note: String,
    quote: String,
) -> Result<Highlight, String> {
    state.practice_add_highlight(&note, &quote).map_err(err)
}

#[tauri::command]
async fn practice_remove_highlight(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.practice_remove_highlight(&id).map_err(err)
}

#[tauri::command]
async fn practice_record_attempt(
    state: State<'_, AppState>,
    input: AttemptInput,
) -> Result<Attempt, String> {
    state.practice_record_attempt(input).map_err(err)
}

#[tauri::command]
async fn practice_record_judgement(
    state: State<'_, AppState>,
    input: JudgementInput,
) -> Result<Judgement, String> {
    state.practice_record_judgement(input).map_err(err)
}

#[tauri::command]
async fn practice_set_highlight_verdict(
    state: State<'_, AppState>,
    id: String,
    verdict: String,
) -> Result<Option<Highlight>, String> {
    state.practice_set_highlight_verdict(&id, &verdict).map_err(err)
}

#[tauri::command]
async fn practice_dismiss_collision(
    state: State<'_, AppState>,
    a: String,
    b: String,
) -> Result<(), String> {
    state.practice_dismiss_collision(&a, &b).map_err(err)
}

#[tauri::command]
async fn thought_tree(state: State<'_, AppState>, query: String) -> Result<BlockTreeView, String> {
    state.thought_tree(&query).map_err(err)
}

#[tauri::command]
async fn thought_branch(
    state: State<'_, AppState>,
    query: String,
    parent: String,
    text: String,
) -> Result<BlockView, String> {
    state.thought_branch(&query, &parent, &text).map_err(err)
}

#[tauri::command]
async fn thought_set_kind(
    state: State<'_, AppState>,
    query: String,
    block: String,
    kind: String,
) -> Result<BlockView, String> {
    state.thought_set_kind(&query, &block, &kind).map_err(err)
}

#[tauri::command]
async fn thought_indent(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<BlockView, String> {
    state.thought_indent(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_outdent(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<BlockView, String> {
    state.thought_outdent(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_split_block(
    state: State<'_, AppState>,
    query: String,
    block: String,
    char_index: Option<usize>,
) -> Result<(BlockView, BlockView), String> {
    state
        .thought_split_block(&query, &block, char_index.unwrap_or(0))
        .map_err(err)
}

#[tauri::command]
async fn thought_split_sentences(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<Vec<BlockView>, String> {
    state.thought_split_sentences(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_edit_block(
    state: State<'_, AppState>,
    query: String,
    block: String,
    text: String,
) -> Result<BlockView, String> {
    state.thought_edit_block(&query, &block, &text).map_err(err)
}

#[tauri::command]
async fn thought_delete_block(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<(), String> {
    state.thought_delete_block(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_restore_block(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<BlockView, String> {
    state.thought_restore_block(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_fold(
    state: State<'_, AppState>,
    query: String,
    block: String,
    folded: bool,
) -> Result<(), String> {
    state.thought_fold(&query, &block, folded).map_err(err)
}

#[tauri::command]
async fn thought_mark(
    state: State<'_, AppState>,
    query: String,
    block: String,
    start: usize,
    end: usize,
    kind: String,
    color: Option<String>,
) -> Result<BlockView, String> {
    state
        .thought_mark(&query, &block, start, end, &kind, color.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn thought_mark_link(
    state: State<'_, AppState>,
    query: String,
    block: String,
    start: usize,
    end: usize,
    url: String,
) -> Result<BlockView, String> {
    state
        .thought_mark_link(&query, &block, start, end, &url)
        .map_err(err)
}

#[tauri::command]
async fn thought_unmark(
    state: State<'_, AppState>,
    query: String,
    block: String,
) -> Result<BlockView, String> {
    state.thought_unmark(&query, &block).map_err(err)
}

#[tauri::command]
async fn thought_embeds(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<EmbedView>, String> {
    state.thought_embeds(&query).map_err(err)
}

#[tauri::command]
async fn thought_resolve(
    state: State<'_, AppState>,
    query: String,
    target: String,
) -> Result<ResolvedReference, String> {
    state.thought_resolve(&query, &target).map_err(err)
}

#[tauri::command]
async fn thought_suggest(
    state: State<'_, AppState>,
    prefix: String,
    limit: Option<usize>,
) -> Result<Vec<LinkSuggestion>, String> {
    state
        .thought_suggest(&prefix, limit.unwrap_or(12))
        .map_err(err)
}

#[tauri::command]
async fn thought_set_synthesis(
    state: State<'_, AppState>,
    query: String,
    block: String,
    text: Option<String>,
) -> Result<BlockView, String> {
    state.thought_set_synthesis(&query, &block, text.as_deref()).map_err(err)
}

#[tauri::command]
async fn quote_match(
    state: State<'_, AppState>,
    text: String,
    min_words: Option<usize>,
) -> Result<Option<aswattha_core::quote::QuoteMatch>, String> {
    state.quote_match(&text, min_words).map_err(err)
}

#[tauri::command]
async fn quote_insert(
    state: State<'_, AppState>,
    input: aswattha_app::QuoteInsertInput,
) -> Result<BlockView, String> {
    state.quote_insert(input).map_err(err)
}

#[tauri::command]
async fn quote_convert(
    state: State<'_, AppState>,
    query: String,
    block: String,
    input: aswattha_app::QuoteConvertInput,
) -> Result<BlockView, String> {
    state.quote_convert(&query, &block, input).map_err(err)
}

#[tauri::command]
async fn thought_insert(
    state: State<'_, AppState>,
    query: String,
    index: usize,
    text: String,
) -> Result<BlockView, String> {
    state.thought_insert(&query, index, &text).map_err(err)
}

#[tauri::command]
async fn thought_library(
    state: State<'_, AppState>,
) -> Result<Vec<aswattha_core::ThoughtEntry>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.thought_library().map_err(err)
    }).await
}

#[tauri::command]
async fn thought_refs(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<aswattha_core::ThoughtRef>, String> {
    state.thought_refs(&query).map_err(err)
}

#[tauri::command]
async fn section_create(
    state: State<'_, AppState>,
    query: String,
    name: Option<String>,
    summary: Option<String>,
    blocks: Vec<String>,
) -> Result<BlockTreeView, String> {
    state
        .section_create(&query, name.as_deref(), summary.as_deref(), blocks)
        .map_err(err)
}

#[tauri::command]
async fn section_rename(
    state: State<'_, AppState>,
    query: String,
    section: String,
    name: Option<String>,
    summary: Option<String>,
) -> Result<BlockTreeView, String> {
    state
        .section_rename(&query, &section, name.as_deref(), summary.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn section_delete(
    state: State<'_, AppState>,
    query: String,
    section: String,
) -> Result<BlockTreeView, String> {
    state.section_delete(&query, &section).map_err(err)
}

#[tauri::command]
async fn section_assign(
    state: State<'_, AppState>,
    query: String,
    block: String,
    section: Option<String>,
) -> Result<BlockTreeView, String> {
    state
        .section_assign(&query, &block, section.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn thought_promote(
    state: State<'_, AppState>,
    query: String,
    block: String,
    title: Option<String>,
) -> Result<NoteSummary, String> {
    state
        .thought_promote(&query, &block, title.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn thought_synthesize(
    state: State<'_, AppState>,
    query: String,
    blocks: Vec<String>,
    title: Option<String>,
) -> Result<NoteSummary, String> {
    state
        .thought_synthesize(&query, blocks, title.as_deref())
        .map_err(err)
}

#[tauri::command]
async fn thought_promote_into(
    state: State<'_, AppState>,
    query: String,
    blocks: Vec<String>,
    into: String,
) -> Result<NoteSummary, String> {
    state.thought_promote_into(&query, blocks, &into).map_err(err)
}

#[tauri::command]
async fn home_summary(state: State<'_, AppState>) -> Result<HomeSummary, String> {
    state.home_summary().map_err(err)
}

#[tauri::command]
async fn boards_list(state: State<'_, AppState>) -> Result<Vec<BoardSummary>, String> {
    state.list_boards().map_err(err)
}

#[tauri::command]
async fn board_read(state: State<'_, AppState>, id: String) -> Result<BoardFile, String> {
    state.read_board(&id).map_err(err)
}

#[tauri::command]
async fn board_save(state: State<'_, AppState>, file: BoardFile) -> Result<BoardSummary, String> {
    state.save_board(file).map_err(err)
}

#[tauri::command]
async fn board_create(
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<BoardFile, String> {
    state.create_board(title.as_deref()).map_err(err)
}

#[tauri::command]
async fn board_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.delete_board(&id).map_err(err)
}

#[tauri::command]
fn window_action(window: tauri::Window, action: String) -> Result<(), String> {
    match action.as_str() {
        "minimize" => window.minimize().map_err(err),
        "toggle_maximize" => {
            let maximized = window.is_maximized().map_err(err)?;
            if maximized {
                window.unmaximize().map_err(err)
            } else {
                window.maximize().map_err(err)
            }
        }
        "close" => window.close().map_err(err),
        other => Err(format!("unknown window action: {other}")),
    }
}

// ----- W15: Library / Sources / mirror --------------------------------------

#[tauri::command]
async fn book_pick_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    dialogs::pick(
        &app,
        "Add books to the library",
        Some("Books"),
        &["*.epub", "*.pdf", "*.mobi", "*.azw3", "*.fb2", "*.cbz", "*.cbr"],
        dialogs::PickMode::Files,
    )
    .await
}

#[tauri::command]
async fn books_view(state: State<'_, AppState>, filter: BookFilter) -> Result<BookLibraryView, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.books_view(filter).map_err(err)
    }).await
}

#[tauri::command]
async fn book_detail(state: State<'_, AppState>, id: i64) -> Result<BookDetail, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.book_detail(id).map_err(err)
    }).await
}

#[tauri::command]
async fn book_import_paths(state: State<'_, AppState>, paths: Vec<String>) -> Result<ImportReport, String> {
    let state = state.inner().clone();
    blocking(move || state.book_import_paths(paths)).await
}

#[tauri::command]
async fn book_import_file(state: State<'_, AppState>, input: ImportBookInput) -> Result<ImportResult, String> {
    let state = state.inner().clone();
    blocking(move || state.book_import_file(input)).await
}

#[tauri::command]
fn book_import_cancel(state: State<'_, AppState>) -> bool {
    state.book_import_cancel()
}

#[tauri::command]
async fn book_update(state: State<'_, AppState>, id: i64, patch: BookPatch) -> Result<BookDetail, String> {
    let state = state.inner().clone();
    blocking(move || state.book_update(id, patch)).await
}

#[tauri::command]
async fn book_set_status(state: State<'_, AppState>, input: BookStatusInput) -> Result<BookDetail, String> {
    state.book_set_status(input).map_err(err)
}

#[tauri::command]
async fn book_set_progress(state: State<'_, AppState>, input: BookProgressInput) -> Result<BookDetail, String> {
    state.book_set_progress(input).map_err(err)
}

#[tauri::command]
async fn book_read(state: State<'_, AppState>, id: i64) -> Result<BookRead, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.book_read(id).map_err(err)
    }).await
}

#[tauri::command]
async fn book_page_image(state: State<'_, AppState>, id: i64, page: i64, dpi: Option<u32>) -> Result<PageImage, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.book_page_image(id, page, dpi).map_err(err)
    }).await
}

#[tauri::command]
async fn book_file(state: State<'_, AppState>, id: i64) -> Result<BookFile, String> {
    state.book_file(id).map_err(err)
}

#[tauri::command]
async fn book_add_highlight(state: State<'_, AppState>, input: NewHighlightInput) -> Result<BookHighlight, String> {
    state.book_add_highlight(input).map_err(err)
}

#[tauri::command]
async fn book_update_highlight(state: State<'_, AppState>, id: i64, patch: HighlightPatch) -> Result<BookHighlight, String> {
    state.book_update_highlight(id, patch).map_err(err)
}

#[tauri::command]
async fn book_delete_highlight(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    state.book_delete_highlight(id).map_err(err)
}

#[tauri::command]
async fn book_collection_create(state: State<'_, AppState>, input: CollectionInput) -> Result<BookCollection, String> {
    state.book_collection_create(&input.name, input.description.as_deref()).map_err(err)
}

#[tauri::command]
async fn book_collection_delete(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    state.book_collection_delete(id).map_err(err)
}

#[tauri::command]
async fn book_set_collections(state: State<'_, AppState>, input: CollectionRefInput) -> Result<BookDetail, String> {
    state.book_set_collections(input.book_id, &input.collection_ids).map_err(err)
}

#[tauri::command]
async fn book_remove(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    let state = state.inner().clone();
    blocking(move || state.book_remove(id)).await
}

#[tauri::command]
async fn book_cover(state: State<'_, AppState>, id: i64) -> Result<Option<CoverData>, String> {
    state.book_cover(id).map_err(err)
}

#[tauri::command]
async fn book_rescan(state: State<'_, AppState>) -> Result<ScanReport, String> {
    let state = state.inner().clone();
    blocking(move || state.book_rescan()).await
}


#[tauri::command]
async fn shelf_ocr(state: State<'_, AppState>, input: aswattha_app::shelf::ShelfOcrInput) -> Result<aswattha_app::shelf::ShelfRead, String> {
    let state = state.inner().clone();
    blocking(move || state.shelf_ocr(input).map_err(err)).await
}

#[tauri::command]
async fn shelf_match(state: State<'_, AppState>, lines: Vec<aswattha_core::shelf::ShelfLine>) -> Result<Vec<aswattha_core::shelf::ShelfMatch>, String> {
    state.shelf_match(lines).map_err(err)
}

#[tauri::command]
async fn shelf_save_books(
    state: State<'_, AppState>,
    books: Vec<aswattha_app::shelf::ShelfBookInput>,
) -> Result<aswattha_app::shelf::ShelfSaveReport, String> {
    let state = state.inner().clone();
    blocking(move || state.shelf_save_books(books).map_err(err)).await
}

#[tauri::command]
async fn library_overview(state: State<'_, AppState>) -> Result<LibraryView, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.library_overview().map_err(err)
    }).await
}

// ----- W107: Input · YouTube ------------------------------------------------

#[tauri::command]
async fn youtube_state(state: State<'_, AppState>) -> Result<aswattha_app::youtube::YouTubeState, String> {
    state.youtube_state().map_err(err)
}

#[tauri::command]
async fn youtube_add_channel(
    state: State<'_, AppState>,
    input: String,
) -> Result<aswattha_app::youtube::YouTubeState, String> {
    let state = state.inner().clone();
    blocking(move || state.youtube_add_channel(&input)).await
}

#[tauri::command]
async fn youtube_remove_channel(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::youtube::YouTubeState, String> {
    state.youtube_remove_channel(&id).map_err(err)
}

#[tauri::command]
async fn youtube_refresh(
    state: State<'_, AppState>,
    channel: Option<String>,
) -> Result<aswattha_app::youtube::YouTubeRefresh, String> {
    let state = state.inner().clone();
    blocking(move || state.youtube_refresh(channel)).await
}

#[tauri::command]
async fn youtube_transcript(
    state: State<'_, AppState>,
    video_id: String,
) -> Result<aswattha_app::youtube::YTTranscript, String> {
    let state = state.inner().clone();
    blocking(move || state.youtube_transcript(&video_id)).await
}

#[tauri::command]
async fn youtube_set_intent(
    state: State<'_, AppState>,
    video_id: String,
    intent: Option<String>,
) -> Result<aswattha_app::youtube::YTVideo, String> {
    state.youtube_set_intent(&video_id, intent.as_deref()).map_err(err)
}

#[tauri::command]
async fn youtube_set_watched(
    state: State<'_, AppState>,
    video_id: String,
    watched: bool,
) -> Result<aswattha_app::youtube::YTVideo, String> {
    state.youtube_set_watched(&video_id, watched).map_err(err)
}

// ----- W110: Life -----------------------------------------------------------

#[tauri::command]
async fn life_state(state: State<'_, AppState>) -> Result<aswattha_app::life::LifeState, String> {
    state.life_state().map_err(err)
}

#[tauri::command]
async fn life_capture(
    state: State<'_, AppState>,
    draft: aswattha_app::life::LifeDraft,
) -> Result<aswattha_app::life::LifeCapture, String> {
    state.life_capture(draft).map_err(err)
}

#[tauri::command]
async fn life_todo_add(state: State<'_, AppState>, text: String) -> Result<aswattha_app::life::LifeState, String> {
    state.life_todo_add(&text).map_err(err)
}

#[tauri::command]
async fn life_todo_set(
    state: State<'_, AppState>,
    id: String,
    done: bool,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_todo_set(&id, done).map_err(err)
}

#[tauri::command]
async fn life_goal_add(
    state: State<'_, AppState>,
    title: String,
    next_step: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_goal_add(&title, next_step.as_deref()).map_err(err)
}

#[tauri::command]
async fn life_goal_next(
    state: State<'_, AppState>,
    id: String,
    next_step: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_goal_next(&id, next_step.as_deref()).map_err(err)
}

#[tauri::command]
async fn life_count_add(
    state: State<'_, AppState>,
    kind: String,
    delta: i64,
    date: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_count_add(&kind, delta, date.as_deref()).map_err(err)
}

// ----- W114: Life · habits, workouts and body ---------------------------------

#[tauri::command]
async fn life_habit_add(
    state: State<'_, AppState>,
    name: String,
    target: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_habit_add(&name, target.as_deref()).map_err(err)
}

#[tauri::command]
async fn life_habit_toggle(
    state: State<'_, AppState>,
    id: String,
    date: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_habit_toggle(&id, date.as_deref()).map_err(err)
}

#[tauri::command]
async fn life_workout_add(
    state: State<'_, AppState>,
    name: String,
    minutes: u32,
    note: Option<String>,
    date: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_workout_add(&name, minutes, note.as_deref(), date.as_deref()).map_err(err)
}

#[tauri::command]
async fn life_weight_add(
    state: State<'_, AppState>,
    kg: f64,
    date: Option<String>,
) -> Result<aswattha_app::life::LifeState, String> {
    state.life_weight_add(kg, date.as_deref()).map_err(err)
}

// ----- W112: Input · Books and highlight resurfacing -------------------------

#[tauri::command]
async fn reading_state(state: State<'_, AppState>) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_state().map_err(err)
}

#[tauri::command]
async fn reading_add_book(
    state: State<'_, AppState>,
    title: String,
    author: String,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_add_book(&title, &author).map_err(err)
}

#[tauri::command]
async fn reading_set_book(
    state: State<'_, AppState>,
    patch: aswattha_app::reading::BookPatch,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_set_book(patch).map_err(err)
}

#[tauri::command]
async fn reading_add_highlight(
    state: State<'_, AppState>,
    input: aswattha_app::reading::HighlightAddInput,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_add_highlight(input).map_err(err)
}

#[tauri::command]
async fn reading_delete_highlight(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_delete_highlight(&id).map_err(err)
}

#[tauri::command]
async fn reading_keep_highlight(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_keep_highlight(&id).map_err(err)
}

#[tauri::command]
async fn reading_archive_highlight(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::reading::ReadingState, String> {
    state.reading_archive_highlight(&id).map_err(err)
}

// ----- W113: the Sunday reset and the vision board ---------------------------

#[tauri::command]
async fn life_reset_save(
    state: State<'_, AppState>,
    answers: aswattha_app::life::ResetAnswers,
) -> Result<aswattha_app::life::LifeResetSaved, String> {
    state.life_reset_save(answers).map_err(err)
}

#[tauri::command]
async fn vision_state(state: State<'_, AppState>) -> Result<aswattha_app::vision::VisionState, String> {
    state.vision_state().map_err(err)
}

#[tauri::command]
async fn vision_add(
    state: State<'_, AppState>,
    title: String,
    next_step: Option<String>,
) -> Result<aswattha_app::vision::VisionState, String> {
    state.vision_add(&title, next_step.as_deref()).map_err(err)
}

#[tauri::command]
async fn vision_update(
    state: State<'_, AppState>,
    id: String,
    title: String,
    next_step: Option<String>,
) -> Result<aswattha_app::vision::VisionState, String> {
    state.vision_update(&id, &title, next_step.as_deref()).map_err(err)
}

#[tauri::command]
async fn vision_remove(state: State<'_, AppState>, id: String) -> Result<aswattha_app::vision::VisionState, String> {
    state.vision_remove(&id).map_err(err)
}

#[tauri::command]
async fn vision_set_photo(
    state: State<'_, AppState>,
    id: String,
    data_url: String,
) -> Result<aswattha_app::vision::VisionState, String> {
    state.vision_set_photo(&id, &data_url).map_err(err)
}

#[tauri::command]
async fn vision_photo(state: State<'_, AppState>, id: String) -> Result<Option<String>, String> {
    state.vision_photo(&id).map_err(err)
}

// ----- W117: Plugins — local folders under .aswattha/plugins ---------------

#[tauri::command]
async fn plugins_list(state: State<'_, AppState>) -> Result<aswattha_app::plugins::PluginList, String> {
    state.plugins_list().map_err(err)
}

#[tauri::command]
async fn plugins_create_example(
    state: State<'_, AppState>,
) -> Result<aswattha_app::plugins::PluginList, String> {
    state.plugins_create_example().map_err(err)
}

#[tauri::command]
async fn plugins_open_folder(state: State<'_, AppState>) -> Result<String, String> {
    let list = state.plugins_list().map_err(err)?;
    let dir = std::path::PathBuf::from(&list.dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    #[cfg(target_os = "linux")]
    let child = std::process::Command::new("xdg-open").arg(&dir).spawn();
    #[cfg(target_os = "macos")]
    let child = std::process::Command::new("open").arg(&dir).spawn();
    #[cfg(target_os = "windows")]
    let child = std::process::Command::new("explorer").arg(&dir).spawn();
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let child: std::io::Result<std::process::Child> = Err(std::io::Error::other("unsupported platform"));
    match child {
        Ok(_) => Ok(list.dir),
        Err(_) => Err(format!("Could not open the folder — it is at {}", list.dir)),
    }
}

// ----- W109: Practice questions ---------------------------------------------

#[tauri::command]
async fn question_state(state: State<'_, AppState>) -> Result<aswattha_app::QuestionStore, String> {
    state.question_state().map_err(err)
}

#[tauri::command]
async fn question_add(
    state: State<'_, AppState>,
    input: aswattha_app::NewQuestion,
) -> Result<aswattha_app::Question, String> {
    state.question_add(input).map_err(err)
}

#[tauri::command]
async fn question_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.question_delete(&id).map_err(err)
}

#[tauri::command]
async fn question_record_attempt(
    state: State<'_, AppState>,
    id: String,
    grade: aswattha_app::Grade,
    seconds: u32,
) -> Result<aswattha_app::Question, String> {
    state.question_record_attempt(&id, grade, seconds).map_err(err)
}

#[tauri::command]
async fn question_dismiss(
    state: State<'_, AppState>,
    key: String,
) -> Result<aswattha_app::QuestionStore, String> {
    state.question_dismiss(&key).map_err(err)
}

#[tauri::command]
async fn question_generate(
    state: State<'_, AppState>,
    scope: aswattha_app::QuestionScope,
) -> Result<aswattha_app::QuestionGeneration, String> {
    let state = state.inner().clone();
    blocking(move || state.question_generate(scope).map_err(err)).await
}

// ----- W108: Input · Essays -------------------------------------------------

#[tauri::command]
async fn web_state(state: State<'_, AppState>) -> Result<aswattha_app::internet::WebState, String> {
    state.web_state().map_err(err)
}

#[tauri::command]
async fn web_fetch(state: State<'_, AppState>, url: String) -> Result<aswattha_app::internet::WebPage, String> {
    let state = state.inner().clone();
    blocking(move || state.web_fetch(&url)).await
}

#[tauri::command]
async fn web_search(state: State<'_, AppState>, query: String) -> Result<aswattha_app::internet::SearchResults, String> {
    let state = state.inner().clone();
    blocking(move || state.web_search(&query)).await
}

#[tauri::command]
async fn web_keep(
    state: State<'_, AppState>,
    input: aswattha_app::internet::KeepInput,
) -> Result<aswattha_app::internet::WebState, String> {
    let state = state.inner().clone();
    blocking(move || state.web_keep(input)).await
}

#[tauri::command]
async fn web_set_intent(
    state: State<'_, AppState>,
    id: String,
    intent: Option<String>,
) -> Result<aswattha_app::internet::WebState, String> {
    state.web_set_intent(&id, intent.as_deref()).map_err(err)
}

#[tauri::command]
async fn web_remove(state: State<'_, AppState>, id: String) -> Result<aswattha_app::internet::WebState, String> {
    state.web_remove(&id).map_err(err)
}

// ----- W115: Input · Reddit -------------------------------------------------

#[tauri::command]
async fn reddit_state(state: State<'_, AppState>) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_state().map_err(err)
}

#[tauri::command]
async fn reddit_add_subreddit(
    state: State<'_, AppState>,
    input: String,
) -> Result<aswattha_app::reddit::RedditState, String> {
    let state = state.inner().clone();
    blocking(move || state.reddit_add_subreddit(&input)).await
}

#[tauri::command]
async fn reddit_remove_subreddit(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_remove_subreddit(&id).map_err(err)
}

#[tauri::command]
async fn reddit_refresh(
    state: State<'_, AppState>,
    subreddit: Option<String>,
) -> Result<aswattha_app::reddit::RedditRefresh, String> {
    let state = state.inner().clone();
    blocking(move || state.reddit_refresh(subreddit)).await
}

#[tauri::command]
async fn reddit_save(state: State<'_, AppState>, id: String) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_save(&id).map_err(err)
}

#[tauri::command]
async fn reddit_set_intent(
    state: State<'_, AppState>,
    id: String,
    intent: Option<String>,
) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_set_intent(&id, intent.as_deref()).map_err(err)
}

#[tauri::command]
async fn reddit_set_read(
    state: State<'_, AppState>,
    id: String,
    read: bool,
) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_set_read(&id, read).map_err(err)
}

#[tauri::command]
async fn reddit_remove_saved(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::reddit::RedditState, String> {
    state.reddit_remove_saved(&id).map_err(err)
}

#[tauri::command]
async fn essays_state(state: State<'_, AppState>) -> Result<aswattha_app::essays::EssaysState, String> {
    state.essays_state().map_err(err)
}

#[tauri::command]
async fn essays_add_subscription(
    state: State<'_, AppState>,
    input: String,
) -> Result<aswattha_app::essays::EssaysState, String> {
    let state = state.inner().clone();
    blocking(move || state.essays_add_subscription(&input)).await
}

#[tauri::command]
async fn essays_remove_subscription(
    state: State<'_, AppState>,
    id: String,
) -> Result<aswattha_app::essays::EssaysState, String> {
    state.essays_remove_subscription(&id).map_err(err)
}

#[tauri::command]
async fn essays_refresh(
    state: State<'_, AppState>,
    subscription: Option<String>,
) -> Result<aswattha_app::essays::EssaysRefresh, String> {
    let state = state.inner().clone();
    blocking(move || state.essays_refresh(subscription)).await
}

#[tauri::command]
async fn essays_content(
    state: State<'_, AppState>,
    essay_id: String,
) -> Result<aswattha_app::essays::EssayContent, String> {
    let state = state.inner().clone();
    blocking(move || state.essays_content(&essay_id)).await
}

#[tauri::command]
async fn essays_set_intent(
    state: State<'_, AppState>,
    essay_id: String,
    intent: Option<String>,
) -> Result<aswattha_app::essays::EssayEntry, String> {
    state.essays_set_intent(&essay_id, intent.as_deref()).map_err(err)
}

#[tauri::command]
async fn essays_set_synthesis(
    state: State<'_, AppState>,
    essay_id: String,
    synthesis: Option<String>,
) -> Result<aswattha_app::essays::EssayEntry, String> {
    state.essays_set_synthesis(&essay_id, synthesis.as_deref()).map_err(err)
}

#[tauri::command]
async fn essays_set_read(
    state: State<'_, AppState>,
    essay_id: String,
    read: bool,
) -> Result<aswattha_app::essays::EssayEntry, String> {
    state.essays_set_read(&essay_id, read).map_err(err)
}

#[tauri::command]
async fn source_create(state: State<'_, AppState>, input: NewSource) -> Result<SourceDetail, String> {
    state.source_create(input).map_err(err)
}

#[tauri::command]
async fn source_import_file(
    state: State<'_, AppState>,
    input: ImportSourceInput,
) -> Result<SourceDetail, String> {
    let state = state.inner().clone();
    blocking(move || state.source_import_file(input)).await
}

#[tauri::command]
async fn source_get(state: State<'_, AppState>, id: String) -> Result<SourceDetail, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_get(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn source_update(
    state: State<'_, AppState>,
    id: String,
    patch: SourcePatch,
) -> Result<SourceDetail, String> {
    state.source_update(&id, patch).map_err(err)
}

#[tauri::command]
async fn source_set_reading(
    state: State<'_, AppState>,
    input: SourceReadingInput,
) -> Result<SourceDetail, String> {
    state.source_set_reading(input).map_err(err)
}

#[tauri::command]
async fn source_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.source_delete(&id).map_err(err)
}

#[tauri::command]
async fn source_annotate(
    state: State<'_, AppState>,
    input: NewAnnotation,
) -> Result<Annotation, String> {
    state.source_annotate(input).map_err(err)
}

#[tauri::command]
async fn source_update_annotation(
    state: State<'_, AppState>,
    input: UpdateAnnotationInput,
) -> Result<Annotation, String> {
    state.source_patch_annotation(input).map_err(err)
}

#[tauri::command]
async fn source_resolve_annotation(
    state: State<'_, AppState>,
    input: ResolveAnnotationInput,
) -> Result<Annotation, String> {
    state
        .source_resolve_annotation(&input.source_id, &input.annotation_id, input.resolved)
        .map_err(err)
}

#[tauri::command]
async fn source_pdf_layout(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<aswattha_core::formats::PdfPageLayout>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_pdf_layout(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn source_pdf_rects(
    state: State<'_, AppState>,
    input: SourceRectInput,
) -> Result<Vec<[f32; 4]>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state
        .source_pdf_rects(&input.source_id, input.page, &input.quote)
        .map_err(err)
    }).await
}

#[tauri::command]
async fn source_image(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<PageImage>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_image(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn source_transcript(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<Transcript>, String> {
    state.source_transcript(&id).map_err(err)
}

#[tauri::command]
async fn source_save_transcript(
    state: State<'_, AppState>,
    input: TranscriptInput,
) -> Result<Transcript, String> {
    state
        .source_save_transcript(&input.source_id, input.segments)
        .map_err(err)
}

#[tauri::command]
async fn source_delete_annotation(
    state: State<'_, AppState>,
    input: AnnotationRef,
) -> Result<bool, String> {
    state
        .source_delete_annotation(&input.source_id, &input.annotation_id)
        .map_err(err)
}

#[tauri::command]
async fn source_quote_to_note(
    state: State<'_, AppState>,
    input: QuoteToNoteInput,
) -> Result<NoteSummary, String> {
    state.source_quote_to_note(input).map_err(err)
}

#[tauri::command]
async fn source_mirror(state: State<'_, AppState>, id: String) -> Result<MirrorView, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_mirror(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn source_dna(state: State<'_, AppState>, id: String) -> Result<SourceDNA, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_dna(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn source_rebuild_dna(state: State<'_, AppState>, id: String) -> Result<SourceDetail, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.source_rebuild_dna(&id).map_err(err)
    }).await
}

#[tauri::command]
async fn shelf_create(state: State<'_, AppState>, name: String) -> Result<Shelf, String> {
    state.shelf_create(&name).map_err(err)
}

#[tauri::command]
async fn shelf_delete(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.shelf_delete(&id).map_err(err)
}

#[tauri::command]
async fn vocabulary_growth(state: State<'_, AppState>) -> Result<Vec<GrowthPoint>, String> {
    state.vocabulary_growth().map_err(err)
}

// ----- W65: writing analysis -------------------------------------------------

#[tauri::command]
async fn voice_note(state: State<'_, AppState>, query: String) -> Result<VoiceReport, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.voice_note(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn voice_vault(state: State<'_, AppState>) -> Result<VaultVoice, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.voice_vault().map_err(err)
    }).await
}

// ----- W15: Lexicon ---------------------------------------------------------

#[tauri::command]
async fn lexicon_overview(state: State<'_, AppState>) -> Result<LexiconOverview, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.lexicon_overview().map_err(err)
    }).await
}

#[tauri::command]
async fn lexicon_word(state: State<'_, AppState>, query: String) -> Result<WordCard, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.lexicon_word(&query).map_err(err)
    }).await
}

#[tauri::command]
async fn lexicon_lookup(
    state: State<'_, AppState>,
    input: LexiconLookupInput,
) -> Result<WordCard, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.lexicon_lookup(input).map_err(err)
    }).await
}

#[tauri::command]
async fn lexicon_add(state: State<'_, AppState>, input: LexiconAddInput) -> Result<WordCard, String> {
    state.lexicon_add(input).map_err(err)
}

#[tauri::command]
async fn lexicon_set_gloss(
    state: State<'_, AppState>,
    input: LexiconGlossInput,
) -> Result<WordCard, String> {
    state.lexicon_set_gloss(input).map_err(err)
}

#[tauri::command]
async fn lexicon_review(
    state: State<'_, AppState>,
    input: LexiconReviewInput,
) -> Result<WordCard, String> {
    state.lexicon_review(input).map_err(err)
}

#[tauri::command]
async fn lexicon_set_ignored(
    state: State<'_, AppState>,
    input: LexiconIgnoreInput,
) -> Result<WordCard, String> {
    state.lexicon_set_ignored(input).map_err(err)
}

#[tauri::command]
async fn lexicon_graph(state: State<'_, AppState>) -> Result<LexiconGraph, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.lexicon_graph().map_err(err)
    }).await
}

#[tauri::command]
async fn lexicon_index(state: State<'_, AppState>) -> Result<Vec<LexiconIndexEntry>, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.lexicon_index().map_err(err)
    }).await
}

// ----- W15: Field Sheets capture -------------------------------------------

#[tauri::command]
fn sheet_template(state: State<'_, AppState>, paper: String) -> String {
    state.sheet_template(&paper)
}

#[tauri::command]
async fn capture_ocr(
    state: State<'_, AppState>,
    input: CaptureOcrInput,
) -> Result<CaptureSheet, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.capture_ocr(input).map_err(err)
    }).await
}

#[tauri::command]
async fn capture_commit(
    state: State<'_, AppState>,
    input: CaptureCommitInput,
) -> Result<CaptureCommitResult, String> {
    let state = state.inner().clone();
    blocking(move || {
    state.capture_commit(input).map_err(err)
    }).await
}

#[tauri::command]
async fn capture_discard(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.capture_discard(&id).map_err(err)
}

#[tauri::command]
async fn capture_list(state: State<'_, AppState>) -> Result<Vec<CaptureSheet>, String> {
    state.capture_list().map_err(err)
}

#[tauri::command]
async fn capture_get(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<CaptureSheet>, String> {
    state.capture_get(&id).map_err(err)
}

#[tauri::command]
async fn capture_update_blocks(
    state: State<'_, AppState>,
    input: CaptureUpdateInput,
) -> Result<CaptureSheet, String> {
    state.capture_update_blocks(input).map_err(err)
}

// ----- W43: block links, annotations, locators, relation suggestion ------

#[tauri::command]
async fn block_links(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<BlockLinkView>, String> {
    state.block_links(&query).map_err(err)
}

#[tauri::command]
async fn set_block_link(
    state: State<'_, AppState>,
    query: String,
    from: String,
    to: String,
    kind: String,
    origin: Option<String>,
) -> Result<BlockLinkView, String> {
    let parsed_kind = EdgeKind::parse(&kind)
        .filter(|k| k.is_block_link())
        .ok_or_else(|| format!("unknown block link kind: {kind}"))?;
    let parsed_origin = match origin.as_deref() {
        Some(s) if !s.trim().is_empty() => {
            LinkOrigin::parse(s).ok_or_else(|| format!("unknown link origin: {s}"))?
        }
        _ => LinkOrigin::Explicit,
    };
    state
        .set_block_link(&query, &from, &to, parsed_kind, parsed_origin)
        .map_err(err)
}

#[tauri::command]
async fn clear_block_link(
    state: State<'_, AppState>,
    query: String,
    from: String,
    kind: String,
) -> Result<bool, String> {
    let parsed_kind = EdgeKind::parse(&kind)
        .filter(|k| k.is_block_link())
        .ok_or_else(|| format!("unknown block link kind: {kind}"))?;
    state.clear_block_link(&query, &from, parsed_kind).map_err(err)
}

#[tauri::command]
async fn confirm_block_link(
    state: State<'_, AppState>,
    query: String,
    edge_id: String,
) -> Result<BlockLinkView, String> {
    state.confirm_block_link(&query, &edge_id).map_err(err)
}

#[tauri::command]
async fn infer_block_links(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<BlockLinkView>, String> {
    state.infer_block_links(&query).map_err(err)
}

#[tauri::command]
async fn suggest_block_target(
    state: State<'_, AppState>,
    query: String,
    from: String,
    kind: String,
) -> Result<Option<aswattha_core::links::Suggestion>, String> {
    let parsed_kind = EdgeKind::parse(&kind)
        .filter(|k| k.is_block_link())
        .ok_or_else(|| format!("unknown block link kind: {kind}"))?;
    state.suggest_block_target(&query, &from, parsed_kind).map_err(err)
}

#[tauri::command]
fn infer_block_kind(text: String) -> InferredKind {
    aswattha_app::infer_block_kind(&text)
}

#[tauri::command]
async fn block_annotations(
    state: State<'_, AppState>,
    query: String,
) -> Result<std::collections::BTreeMap<String, Vec<AnnotationView>>, String> {
    state.block_annotations(&query).map_err(err)
}

#[tauri::command]
async fn suggest_relation_type(
    state: State<'_, AppState>,
    from_note: String,
    to_note: String,
) -> Result<RelationSuggestion, String> {
    state.suggest_relation_type(&from_note, &to_note).map_err(err)
}

// ----- in-app updates (W88) ------------------------------------------------

#[derive(Default)]
struct UpdateState {
    last: Mutex<Option<UpdateStatus>>,
}

#[tauri::command]
async fn update_status(
    app: tauri::AppHandle,
    prefs: State<'_, PrefsState>,
    update: State<'_, UpdateState>,
) -> Result<UpdateStatus, String> {
    let current = app.package_info().version.to_string();
    let settings = prefs.store.snapshot();
    let cached = {
        let guard = update.last.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone().filter(|s| s.current == current)
    };
    if let Some(mut status) = cached {
        status.dismissed_version = settings.update_dismissed_version.clone();
        status.auto_check = settings.update_auto_check;
        return Ok(status);
    }
    Ok(update::cached_status(
        &current,
        &settings,
        update::running_appimage().as_deref(),
    ))
}

#[tauri::command]
async fn update_check(
    app: tauri::AppHandle,
    prefs: State<'_, PrefsState>,
    update: State<'_, UpdateState>,
    force: bool,
) -> Result<UpdateStatus, String> {
    let current = app.package_info().version.to_string();
    let settings = prefs.store.snapshot();
    if !force && !settings.update_auto_check {
        return Ok(update::cached_status(
            &current,
            &settings,
            update::running_appimage().as_deref(),
        ));
    }
    let endpoint = update::endpoint();
    let current_task = current.clone();
    let settings_task = settings.clone();
    let fetched = tauri::async_runtime::spawn_blocking(move || {
        update::check_with(&endpoint, &current_task, &settings_task)
    })
    .await;
    let status = match fetched {
        Ok(Ok(status)) => {
            let _ = prefs
                .store
                .mutate(|s| s.update_last_check_ms = status.checked_at_ms);
            status
        }
        Ok(Err(e)) => {
            let prev = {
                let guard = update.last.lock().unwrap_or_else(|e| e.into_inner());
                guard.clone().filter(|s| s.current == current)
            };
            let mut status = prev.unwrap_or_else(|| {
                update::cached_status(
                    &current,
                    &prefs.store.snapshot(),
                    update::running_appimage().as_deref(),
                )
            });
            status.note = Some(e.to_string());
            status
        }
        Err(e) => {
            let mut status = update::cached_status(
                &current,
                &prefs.store.snapshot(),
                update::running_appimage().as_deref(),
            );
            status.note = Some(format!("background task failed: {e}"));
            status
        }
    };
    *update.last.lock().unwrap_or_else(|e| e.into_inner()) = Some(status.clone());
    Ok(status)
}

#[tauri::command]
async fn update_dismiss(prefs: State<'_, PrefsState>, version: String) -> Result<AppSettings, String> {
    let version = version.trim().to_string();
    prefs
        .store
        .mutate(|s| {
            s.update_dismissed_version = if version.is_empty() { None } else { Some(version) };
        })
        .map_err(err)
}

#[tauri::command]
async fn update_install(
    app: tauri::AppHandle,
    update: State<'_, UpdateState>,
) -> Result<String, String> {
    let status = {
        let guard = update.last.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone()
    };
    let release = status
        .as_ref()
        .and_then(|s| s.release.clone())
        .ok_or_else(|| "No update has been checked yet — check for updates first".to_string())?;
    if !status.as_ref().map(|s| s.available).unwrap_or(false) {
        return Err("Aswattha is already on the latest version".into());
    }
    let current = update::running_appimage().ok_or_else(update::no_install_reason)?;
    let candidates = update::link_candidates(&current);
    let handle = app.clone();
    let plan = tauri::async_runtime::spawn_blocking(move || {
        update::install_release(&release, &current, &candidates, &mut |progress| {
            let _ = handle.emit("aswattha:update-progress", &progress);
        })
    })
    .await
    .map_err(|e| format!("background task failed: {e}"))?
    .map_err(err)?;
    let target = plan.relaunch_as.clone();
    match std::process::Command::new(&target).spawn() {
        Ok(_) => {
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(300));
                handle.exit(0);
            });
            Ok(target.display().to_string())
        }
        Err(e) => Err(format!(
            "Update installed, but relaunch failed ({e}) — restart Aswattha to use the new version"
        )),
    }
}

fn main() {
    tauri::Builder::default()
        // External links open in the system browser (no in-app webview).
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            app.manage(AppState::new());
            app.manage(SettingsState::load(config_dir.join("settings.json")));
            app.manage(UpdateState::default());
            app.manage(PrefsState {
                store: Arc::new(SettingsStore::load(config_dir.join("app-settings.json"))),
            });
            app.manage(Arc::new(SyncService::new()));
            let composited = desktop_composited();
            let window = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Aswattha")
            .inner_size(1440.0, 900.0)
            .min_inner_size(1100.0, 700.0)
            .decorations(false)
            .resizable(true)
            .center()
            .zoom_hotkeys_enabled(false)
            // W101 — a composited desktop can show the desktop behind the
            // window; without one (bare X11, Xvfb) keep the window opaque so
            // the webview still paints.
            .transparent(composited)
            .background_color(if composited {
                tauri::window::Color(0, 0, 0, 0)
            } else {
                tauri::window::Color(7, 7, 12, 255)
            })
            .build()?;
            #[cfg(target_os = "linux")]
            webview_lock::lock_zoom(&window);
            let transparent = app
                .state::<PrefsState>()
                .store
                .snapshot()
                .window_transparency;
            apply_window_transparency(&window, transparent);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            vault_open,
            vault_create,
            vault_close,
            pick_folder,
            notes_list,
            app_snapshot,
            graph_home,
            note_read,
            note_write,
            export_asw,
            export_asw_vault,
            note_create,
            note_rename,
            note_move,
            note_set_tags,
            tags_list,
            tag_rename,
            tag_delete,
            notes_with_tag,
            folders_list,
            folder_create,
            folder_rename,
            note_resolve,
            search,
            semantic_status,
            semantic_install,
            semantic_vectorise,
            semantic_search,
            semantic_tag_suggestions,
            bond_weight_set,
            concepts,
            concept_suggestions,
            concept_detail,
            concepts_recompute,
            concepts_tick,
            concept_promote,
            concept_add_note,
            concept_remove_note,
            concept_rename,
            concept_set_color,
            concept_merge,
            concept_dissolve,
            concept_dismiss,
            concept_accept,
            gemini_status,
            gemini_suggest_tags,
            graph,
            note_backlinks,
            note_links,
            note_history,
            version_save,
            restore_moment,
            restore_version,
            note_at,
            compare_versions,
            compare_moments,
            block_commit,
            quiet_capture,
            take_branch,
            take_new_blank,
            take_choose,
            take_label,
            lenses_list,
            lens_save,
            lens_apply,
            note_fork,
            note_forks,
            save_diff_note,
            thoughts_list,
            thought_keep,
            thought_delete,
            thought_crystallize,
            thought_crystallize_preview,
            thought_update,
            thought_fork,
            thought_restore,
            note_set_state,
            note_set_relations,
            note_set_extra,
            flow_drafts_list,
            flow_draft_save,
            flow_draft_delete,
            flow_commit,
            practice_state,
            practice_add_highlight,
            practice_remove_highlight,
            practice_record_attempt,
            practice_record_judgement,
            practice_set_highlight_verdict,
            practice_dismiss_collision,
            thought_tree,
            thought_branch,
            thought_set_kind,
            thought_indent,
            thought_outdent,
            thought_split_block,
            thought_split_sentences,
            thought_edit_block,
            thought_delete_block,
            thought_restore_block,
            thought_fold,
            thought_mark,
            thought_mark_link,
            thought_unmark,
            thought_embeds,
            thought_resolve,
            thought_suggest,
            thought_insert,
            thought_library,
            thought_refs,
            section_create,
            section_rename,
            section_delete,
            section_assign,
            thought_promote,
            thought_synthesize,
            thought_promote_into,
            thought_set_synthesis,
            quote_match,
            quote_insert,
            quote_convert,
            youtube_state,
            youtube_add_channel,
            youtube_remove_channel,
            youtube_refresh,
            youtube_transcript,
            youtube_set_intent,
            youtube_set_watched,
            life_state,
            life_capture,
            life_todo_add,
            life_todo_set,
            life_goal_add,
            life_goal_next,
            life_count_add,
            life_habit_add,
            life_habit_toggle,
            life_workout_add,
            life_weight_add,
            reading_state,
            reading_add_book,
            reading_set_book,
            reading_add_highlight,
            reading_delete_highlight,
            reading_keep_highlight,
            reading_archive_highlight,
            life_reset_save,
            vision_state,
            vision_add,
            vision_update,
            vision_remove,
            vision_set_photo,
            vision_photo,
            plugins_list,
            plugins_create_example,
            plugins_open_folder,
            question_state,
            question_add,
            question_delete,
            question_record_attempt,
            question_dismiss,
            question_generate,
            web_state,
            web_fetch,
            web_search,
            web_keep,
            web_set_intent,
            web_remove,
            reddit_state,
            reddit_add_subreddit,
            reddit_remove_subreddit,
            reddit_refresh,
            reddit_save,
            reddit_set_intent,
            reddit_set_read,
            reddit_remove_saved,
            essays_state,
            essays_add_subscription,
            essays_remove_subscription,
            essays_refresh,
            essays_content,
            essays_set_intent,
            essays_set_synthesis,
            essays_set_read,
            home_summary,
            boards_list,
            board_read,
            board_save,
            board_create,
            board_delete,
            window_action,
            settings_get,
            settings_update,
            update_status,
            update_check,
            update_dismiss,
            update_install,
            vault_reindex,
            publish_overview,
            publish_note_detail,
            publish_note,
            publish_preview,
            publish_unpublish,
            publish_rollback,
            sync_status,
            sync_now,
            github_connect,
            github_disconnect,
            github_push,
            github_pull,
            github_sync,
            sync_init_keys,
            sync_revoke_device,
            sync_rotate_key,
            sync_pair_start,
            sync_pair_join,
            sync_pair_confirm,
            sync_pair_cancel,
            sync_pairing_status,
            sync_export_recovery,
            book_pick_files,
            books_view,
            book_detail,
            book_import_paths,
            book_import_file,
            book_import_cancel,
            book_update,
            book_set_status,
            book_set_progress,
            book_read,
            book_page_image,
            book_file,
            book_add_highlight,
            book_update_highlight,
            book_delete_highlight,
            book_collection_create,
            book_collection_delete,
            book_set_collections,
            book_remove,
            book_cover,
            book_rescan,
            shelf_ocr,
            shelf_match,
            shelf_save_books,
            library_overview,
            source_create,
            source_import_file,
            source_get,
            source_update,
            source_set_reading,
            source_delete,
            source_annotate,
            source_update_annotation,
            source_resolve_annotation,
            source_delete_annotation,
            source_pdf_layout,
            source_pdf_rects,
            source_image,
            source_transcript,
            source_save_transcript,
            source_quote_to_note,
            source_mirror,
            source_dna,
            source_rebuild_dna,
            shelf_create,
            shelf_delete,
            vocabulary_growth,
            lexicon_overview,
            lexicon_word,
            lexicon_lookup,
            lexicon_add,
            lexicon_set_gloss,
            lexicon_review,
            lexicon_set_ignored,
            lexicon_graph,
            lexicon_index,
            voice_note,
            voice_vault,
            sheet_template,
            capture_ocr,
            capture_commit,
            capture_discard,
            capture_list,
            capture_get,
            capture_update_blocks,
            block_links,
            set_block_link,
            clear_block_link,
            confirm_block_link,
            infer_block_links,
            suggest_block_target,
            infer_block_kind,
            block_annotations,
            suggest_relation_type,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aswattha");
}
