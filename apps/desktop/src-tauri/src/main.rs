#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Aswattha desktop shell: Tauri 2.11 command layer over `aswattha-app`.
//!
//! Every command here is a thin adapter — validation, settings persistence,
//! and window actions live here; vault logic lives in `aswattha-app` and
//! `aswattha-core`.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use aswattha_app::{
    AppState, BoardFile, BoardSummary, HomeSummary, NewNoteInput, NoteRead, NoteWriteResult,
    Thought, VaultInfo,
};
use aswattha_core::model::{
    Backlink, Graph, HistoryView, LinkRef, NoteAtView, NoteMoment, NoteSummary, SearchHit,
};
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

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

#[tauri::command]
async fn bootstrap(state: State<'_, AppState>, settings: State<'_, SettingsState>) -> Result<Bootstrap, String> {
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
            match state.open(&path) {
                Ok(info) => {
                    if from_env {
                        settings.remember(&info.path);
                    }
                }
                Err(e) => boot_error = Some(format!("Could not open {path}: {e}")),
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
    state: State<'_, AppState>,
    settings: State<'_, SettingsState>,
    path: String,
) -> Result<VaultInfo, String> {
    let info = state.open(&path).map_err(err)?;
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

/// Native folder picker. Synchronous on purpose: Tauri runs sync commands on
/// the main thread, which is where GTK dialogs must live.
#[tauri::command]
fn pick_folder() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Choose a vault folder")
        .pick_folder()
        .map(|p| p.display().to_string())
}

#[tauri::command]
async fn notes_list(state: State<'_, AppState>) -> Result<Vec<NoteSummary>, String> {
    state.list_notes().map_err(err)
}

#[tauri::command]
async fn note_read(state: State<'_, AppState>, query: String) -> Result<NoteRead, String> {
    state.read_note(&query).map_err(err)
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
    state.search(&query, limit.unwrap_or(20)).map_err(err)
}

#[tauri::command]
async fn graph(state: State<'_, AppState>) -> Result<Graph, String> {
    state.graph().map_err(err)
}

#[tauri::command]
async fn note_backlinks(state: State<'_, AppState>, query: String) -> Result<Vec<Backlink>, String> {
    state.backlinks(&query).map_err(err)
}

#[tauri::command]
async fn note_links(state: State<'_, AppState>, query: String) -> Result<Vec<LinkRef>, String> {
    state.links(&query).map_err(err)
}

#[tauri::command]
async fn note_history(state: State<'_, AppState>, query: String) -> Result<HistoryView, String> {
    state.history(&query).map_err(err)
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
) -> Result<NoteSummary, String> {
    state.crystallize_thought(&id, title.as_deref()).map_err(err)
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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            app.manage(AppState::new());
            app.manage(SettingsState::load(config_dir.join("settings.json")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            vault_open,
            vault_create,
            vault_close,
            pick_folder,
            notes_list,
            note_read,
            note_write,
            note_create,
            note_rename,
            note_resolve,
            search,
            graph,
            note_backlinks,
            note_links,
            note_history,
            version_save,
            restore_moment,
            restore_version,
            note_at,
            thoughts_list,
            thought_keep,
            thought_delete,
            thought_crystallize,
            home_summary,
            boards_list,
            board_read,
            board_save,
            board_create,
            board_delete,
            window_action,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aswattha");
}
