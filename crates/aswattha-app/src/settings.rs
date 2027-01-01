//! Persistent app preferences for the desktop shell: appearance, editor
//! prefs, sync/GitHub connection intent and publish settings.
//!
//! The file lives in the OS config directory (`settings.json` next to the
//! vault list) and holds the publish token, so it is written atomically with
//! owner-only permissions on Unix.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppError, AppResult};

pub const THEME_MODES: &[&str] = &["night", "day", "auto"];
pub const NIGHT_STYLES: &[&str] = &["onyx", "ink"];
pub const ACCENTS: &[&str] = &["indigo", "sky", "violet", "amber", "emerald", "rose"];
pub const GLASS_LEVELS: &[&str] = &["off", "subtle", "regular", "strong"];
/// W101 — the window transparency slider runs 0..=30 percent.
pub const WINDOW_TRANSPARENCY_MAX: u32 = 30;
pub const EDITOR_MODES: &[&str] = &["stream", "document"];
pub const VISIBILITIES: &[&str] = &["private", "unlisted", "public"];
pub const DEFAULT_PUBLISH_SITE: &str = "https://study.ryzhe.me";
pub const DEFAULT_BRANCH: &str = "main";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    // Appearance
    pub theme_mode: String,
    pub night_style: String,
    pub accent: String,
    pub glass: String,
    pub font_size: u32,
    pub grain: bool,
    pub reduced_motion: bool,
    pub serif_face: bool,
    /// W101 — window transparency, percent of the app plate that turns to glass (0 = solid).
    pub window_transparency: u32,
    // Editor
    pub editor_mode: String,
    pub indent_guides: bool,
    pub show_rail: bool,
    pub link_autocomplete: bool,
    pub embeds_live: bool,
    pub lexicon_highlight: bool,
    /// W57 — which frequency bands get underlined: `rare` | `uncommon` | `all`.
    pub lexicon_highlight_band: String,
    // Sync & GitHub
    pub auto_sync: bool,
    pub metered_sync: bool,
    pub github_repo: String,
    pub github_branch: String,
    pub github_auto_push: bool,
    pub github_connected: bool,
    // Publishing
    pub publish_site: String,
    pub publish_token: String,
    pub default_visibility: String,
    pub auto_publish: bool,
    // Optional cloud tier (W55) — Gemini, used only on an explicit action
    pub gemini_api_key: String,
    // W55 — weight of the semantic cosine in the Gardener bond blend (0..1)
    pub bond_semantic_weight: f32,
    // Updates (W88)
    pub update_auto_check: bool,
    pub update_last_check_ms: Option<i64>,
    pub update_dismissed_version: Option<String>,
    // Bookkeeping (display only; never used for merge order)
    pub recovery_saved_at_ms: Option<i64>,
    pub last_sync_ms: Option<i64>,
    pub last_push_ms: Option<i64>,
    pub last_pull_ms: Option<i64>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_mode: "night".into(),
            night_style: "onyx".into(),
            accent: "indigo".into(),
            glass: "regular".into(),
            font_size: 100,
            grain: false,
            reduced_motion: false,
            serif_face: false,
            window_transparency: 0,
            editor_mode: "stream".into(),
            indent_guides: true,
            show_rail: true,
            link_autocomplete: true,
            embeds_live: true,
            lexicon_highlight: true,
            lexicon_highlight_band: "rare".into(),
            auto_sync: true,
            metered_sync: false,
            github_repo: String::new(),
            github_branch: DEFAULT_BRANCH.into(),
            github_auto_push: false,
            github_connected: false,
            publish_site: DEFAULT_PUBLISH_SITE.into(),
            publish_token: String::new(),
            gemini_api_key: String::new(),
            bond_semantic_weight: 0.30,
            default_visibility: "unlisted".into(),
            auto_publish: false,
            update_auto_check: true,
            update_last_check_ms: None,
            update_dismissed_version: None,
            recovery_saved_at_ms: None,
            last_sync_ms: None,
            last_push_ms: None,
            last_pull_ms: None,
        }
    }
}

fn pick(value: &str, allowed: &[&str], fallback: &str) -> String {
    let v = value.trim().to_ascii_lowercase();
    if allowed.contains(&v.as_str()) {
        v
    } else {
        fallback.to_string()
    }
}

pub fn normalize_site(raw: &str) -> String {
    let mut site = raw.trim().to_string();
    if site.is_empty() {
        return DEFAULT_PUBLISH_SITE.to_string();
    }
    if !site.starts_with("http://") && !site.starts_with("https://") {
        site = format!("https://{site}");
    }
    while site.ends_with('/') {
        site.pop();
    }
    site
}

impl AppSettings {
    /// Clamp and canonicalise every field so a bad patch can never leave the
    /// settings in a state the UI cannot render.
    pub fn normalize(&mut self) {
        self.theme_mode = pick(&self.theme_mode, THEME_MODES, "night");
        self.night_style = pick(&self.night_style, NIGHT_STYLES, "onyx");
        self.accent = pick(&self.accent, ACCENTS, "indigo");
        self.glass = pick(&self.glass, GLASS_LEVELS, "regular");
        self.font_size = self.font_size.clamp(80, 160);
        self.window_transparency = self.window_transparency.min(WINDOW_TRANSPARENCY_MAX);
        self.editor_mode = pick(&self.editor_mode, EDITOR_MODES, "stream");
        self.default_visibility = pick(&self.default_visibility, VISIBILITIES, "unlisted");
        self.publish_site = normalize_site(&self.publish_site);
        self.publish_token = self.publish_token.trim().to_string();
        self.gemini_api_key = self.gemini_api_key.trim().to_string();
        self.bond_semantic_weight = self.bond_semantic_weight.clamp(0.0, 1.0);
        self.github_repo = self.github_repo.trim().to_string();
        self.update_dismissed_version = self
            .update_dismissed_version
            .take()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let branch = self.github_branch.trim().to_string();
        self.github_branch = if branch.is_empty() {
            DEFAULT_BRANCH.to_string()
        } else {
            branch
        };
    }

    /// Site without scheme for display (`study.ryzhe.me`).
    pub fn site_display(&self) -> String {
        self.publish_site
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_string()
    }
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<AppSettings>,
}

impl SettingsStore {
    /// Load settings from `path`; a missing or corrupt file falls back to
    /// defaults instead of failing the app boot.
    pub fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let mut settings = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
            .unwrap_or_default();
        settings.normalize();
        Self {
            path,
            inner: Mutex::new(settings),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn snapshot(&self) -> AppSettings {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Merge a partial JSON object into the current settings, normalise, and
    /// persist. Unknown keys are ignored.
    pub fn update(&self, patch: &Value) -> AppResult<AppSettings> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut base = serde_json::to_value(&*guard)?;
        if let (Some(map), Some(patch_map)) = (base.as_object_mut(), patch.as_object()) {
            for (key, value) in patch_map {
                if map.contains_key(key) {
                    map.insert(key.clone(), value.clone());
                }
            }
        }
        let mut next: AppSettings = serde_json::from_value(base)?;
        next.normalize();
        self.write(&next)?;
        *guard = next.clone();
        Ok(next)
    }

    /// Mutate the in-memory settings from trusted service code (timestamps,
    /// connection state) and persist.
    pub fn mutate(&self, f: impl FnOnce(&mut AppSettings)) -> AppResult<AppSettings> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        f(&mut next);
        next.normalize();
        self.write(&next)?;
        *guard = next.clone();
        Ok(next)
    }

    fn write(&self, settings: &AppSettings) -> AppResult<()> {
        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let json = serde_json::to_string_pretty(settings)?;
        aswattha_core::projector::write_atomic(&self.path, json.as_bytes())?;
        restrict_permissions(&self.path);
        Ok(())
    }

    /// Resolve the publish bearer token: settings first, then the
    /// environment / conventional token files through `aswattha-publish`.
    /// Returns `(token, source)`.
    pub fn effective_publish_token(&self) -> Option<(String, &'static str)> {
        let settings = self.snapshot();
        let from_settings = settings.publish_token.trim();
        if !from_settings.is_empty() {
            return Some((from_settings.to_string(), "settings"));
        }
        let token = aswattha_publish::resolve_token(None, None).ok()?;
        let from_env = std::env::var("ASWATTHA_PUBLISH_TOKEN")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false);
        let source = if from_env { "env" } else { "file" };
        Some((token, source))
    }
}

#[cfg(unix)]
fn restrict_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) {}

pub fn validate_passphrase(passphrase: &str) -> AppResult<String> {
    let trimmed = passphrase.trim();
    if trimmed.len() < 8 {
        return Err(AppError::Invalid(
            "Recovery passphrase needs at least 8 characters".into(),
        ));
    }
    Ok(trimmed.to_string())
}
