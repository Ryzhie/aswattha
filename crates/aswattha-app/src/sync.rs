//! Sync service for the desktop shell: the sync status state machine, the
//! device registry, GitHub bridge connect / pull / push / sync, SAS pairing
//! (host and joiner) and key revocation / rotation.
//!
//! All cryptographic and transport work lives in `aswattha-sync`; this module
//! keeps the state the UI renders (status board, pairing session, last
//! GitHub outcome, conflict notices) and surfaces errors instead of hiding
//! them.

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use aswattha_sync::{
    init_vault_keys, pair_as_joiner, register_local_device, rewrap_envelopes, revoke_device,
    ConfirmFn, DeviceIdentity, GitBridge, KeyRing, NetworkMode, PushOutcome, SasCode, SyncConfig,
    SyncError, SyncNode, SyncState, SyncStore, ALPN,
};
use iroh::EndpointAddr;
use serde::{Deserialize, Serialize};

use crate::settings::{validate_passphrase, AppSettings, SettingsStore};
use crate::{AppError, AppResult};

const TICKET_PREFIX: &str = "aswattha-pair-v1:";
const PAIR_TIMEOUT: Duration = Duration::from_secs(20);
const HOST_GRACE: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeviceView {
    pub device_id: String,
    pub short_id: String,
    pub name: String,
    pub wrap_recipient: String,
    pub added_at_ms: i64,
    pub revoked_at_ms: Option<i64>,
    pub key_epoch: u32,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct GithubView {
    pub connected: bool,
    pub repo: String,
    pub branch: String,
    pub remote_url: String,
    pub auto_push: bool,
    pub last_push_ms: Option<i64>,
    pub last_pull_ms: Option<i64>,
    pub last_sync_ms: Option<i64>,
    pub last_error: Option<String>,
    pub last_action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct KeyView {
    pub has_keys: bool,
    pub epoch: u32,
    pub fingerprint: String,
    pub recovery_saved_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairingView {
    pub active: bool,
    pub role: Option<String>,
    pub state: String,
    pub sas: Option<String>,
    pub ticket: Option<String>,
    pub peer_name: Option<String>,
    pub device_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncConflictView {
    pub kind: String,
    pub message: String,
    pub at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncView {
    pub state: String,
    pub configured: bool,
    pub last_synced_ms: Option<i64>,
    pub last_error: Option<String>,
    pub pending_docs: usize,
    pub peer: Option<String>,
    pub transport: String,
    pub vault_id: String,
    pub vault_name: String,
    pub this_device_id: String,
    pub this_device_name: String,
    pub devices: Vec<DeviceView>,
    pub github: GithubView,
    pub keys: KeyView,
    pub pairing: PairingView,
    pub conflict: Option<SyncConflictView>,
    pub auto_sync: bool,
    pub metered_sync: bool,
}

#[derive(Debug, Clone)]
struct StatusInner {
    state: SyncState,
    last_synced_ms: Option<i64>,
    last_error: Option<String>,
    pending_docs: usize,
    peer: Option<String>,
}

impl Default for StatusInner {
    fn default() -> Self {
        Self {
            state: SyncState::Offline,
            last_synced_ms: None,
            last_error: None,
            pending_docs: 0,
            peer: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
struct PairingInner {
    active: bool,
    role: Option<String>,
    state: String,
    sas: Option<String>,
    ticket: Option<String>,
    peer_name: Option<String>,
    device_id: Option<String>,
    error: Option<String>,
    decision: Option<bool>,
    cancelled: bool,
    finished_at: Option<Instant>,
}

/// Shared pairing session state between the UI commands and the iroh task.
#[derive(Clone, Default)]
struct PairingShared {
    inner: Arc<(Mutex<PairingInner>, Condvar)>,
}

impl PairingShared {
    fn snapshot(&self) -> PairingView {
        let (lock, _) = &*self.inner;
        let g = lock.lock().unwrap_or_else(|e| e.into_inner());
        PairingView {
            active: g.active,
            role: g.role.clone(),
            state: if g.state.is_empty() {
                "idle".to_string()
            } else {
                g.state.clone()
            },
            sas: g.sas.clone(),
            ticket: g.ticket.clone(),
            peer_name: g.peer_name.clone(),
            device_id: g.device_id.clone(),
            error: g.error.clone(),
        }
    }

    fn reset(&self, role: &str) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        *g = PairingInner {
            active: true,
            role: Some(role.to_string()),
            state: "waiting".to_string(),
            ..Default::default()
        };
        cv.notify_all();
    }

    fn set_ticket(&self, ticket: String) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.ticket = Some(ticket);
        cv.notify_all();
    }

    fn ask_confirm(&self, sas: &str) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        if g.cancelled {
            return;
        }
        g.sas = Some(sas.to_string());
        g.state = "confirm".to_string();
        g.decision = None;
        cv.notify_all();
    }

    fn wait_decision(&self) -> bool {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        while g.decision.is_none() && !g.cancelled {
            g = cv.wait(g).unwrap_or_else(|e| e.into_inner());
        }
        g.decision.unwrap_or(false)
    }

    fn confirm(&self, accept: bool) -> PairingView {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.decision = Some(accept);
        cv.notify_all();
        drop(g);
        self.snapshot()
    }

    fn cancel(&self) -> PairingView {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.cancelled = true;
        g.decision = Some(false);
        g.active = false;
        if g.state != "paired" {
            g.state = "cancelled".to_string();
        }
        g.finished_at = Some(Instant::now());
        cv.notify_all();
        drop(g);
        self.snapshot()
    }

    fn finish_paired(&self, peer_name: Option<String>, device_id: Option<String>) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.state = "paired".to_string();
        g.active = false;
        if peer_name.is_some() {
            g.peer_name = peer_name;
        }
        if device_id.is_some() {
            g.device_id = device_id;
        }
        g.finished_at = Some(Instant::now());
        cv.notify_all();
    }

    fn reject(&self, message: &str) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.state = "cancelled".to_string();
        g.error = Some(message.to_string());
        g.active = false;
        g.decision = Some(false);
        g.finished_at = Some(Instant::now());
        cv.notify_all();
    }

    fn fail(&self, message: String) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.state = "error".to_string();
        g.error = Some(message);
        g.active = false;
        g.decision = Some(false);
        g.finished_at = Some(Instant::now());
        cv.notify_all();
    }

    fn should_stop_host(&self) -> bool {
        let (lock, _) = &*self.inner;
        let g = lock.lock().unwrap_or_else(|e| e.into_inner());
        if g.cancelled || g.state == "error" {
            return true;
        }
        if g.state == "paired" {
            return g
                .finished_at
                .map(|t| t.elapsed() > HOST_GRACE)
                .unwrap_or(false);
        }
        false
    }

    fn wait_ticket(&self, timeout: Duration) -> AppResult<PairingView> {
        let (lock, cv) = &*self.inner;
        let deadline = Instant::now() + timeout;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if g.state == "error" {
                return Err(AppError::Invalid(
                    g.error
                        .clone()
                        .unwrap_or_else(|| "could not start pairing".to_string()),
                ));
            }
            if g.ticket.is_some() || g.cancelled {
                break;
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(AppError::Invalid(
                    "Timed out starting the pairing listener".into(),
                ));
            }
            let (next, _) = cv
                .wait_timeout(g, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            g = next;
        }
        drop(g);
        Ok(self.snapshot())
    }
}

pub fn device_name() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "this device".to_string())
}

fn short_id(id: &str) -> String {
    if id.len() >= 8 {
        format!("{}·{}", &id[..4], &id[id.len() - 4..])
    } else {
        id.to_string()
    }
}

pub fn encode_ticket(addr: &EndpointAddr) -> String {
    format!(
        "{TICKET_PREFIX}{}",
        serde_json::to_string(addr).unwrap_or_default()
    )
}

pub fn decode_ticket(ticket: &str) -> AppResult<EndpointAddr> {
    let raw = ticket.trim();
    let raw = raw.strip_prefix(TICKET_PREFIX).ok_or_else(|| {
        AppError::Invalid("Pairing ticket should start with aswattha-pair-v1:".into())
    })?;
    serde_json::from_str::<EndpointAddr>(raw)
        .map_err(|e| AppError::Invalid(format!("Invalid pairing ticket: {e}")))
}

/// Normalise a repository input (`owner/repo`, an https/ssh URL, or a local
/// path) into a git remote URL.
pub fn remote_url_for(repo: &str) -> String {
    let r = repo.trim();
    if r.contains("://") || r.starts_with('/') || r.starts_with('~') || r.starts_with('.') || r.starts_with("git@") || r.ends_with(".git") {
        r.to_string()
    } else {
        format!("https://github.com/{}.git", r.trim_matches('/'))
    }
}

pub fn validate_repo(repo: &str) -> AppResult<String> {
    let r = repo.trim();
    if r.is_empty() {
        return Err(AppError::Invalid("Enter a repository as owner/repo".into()));
    }
    if r.chars().any(char::is_whitespace) {
        return Err(AppError::Invalid(
            "Repository must be owner/repo (no spaces)".into(),
        ));
    }
    let looks_like_url = r.contains("://")
        || r.starts_with('/')
        || r.starts_with('~')
        || r.starts_with('.')
        || r.starts_with("git@")
        || r.ends_with(".git");
    if !looks_like_url {
        let parts: Vec<&str> = r.split('/').collect();
        if parts.len() != 2
            || parts[0].is_empty()
            || parts[1].is_empty()
            || parts[0] == "."
            || parts[0] == ".."
            || parts[1] == "."
            || parts[1] == ".."
        {
            return Err(AppError::Invalid("Repository must be owner/repo".into()));
        }
    }
    Ok(r.to_string())
}

fn git(vault_root: &Path, args: &[&str]) -> Result<std::process::Output, SyncError> {
    std::process::Command::new("git")
        .arg("-C")
        .arg(vault_root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| SyncError::Git(format!("failed to run git: {e}")))
}

fn ensure_origin(vault_root: &Path, remote_url: &str) -> Result<(), SyncError> {
    let existing = git(vault_root, &["remote", "get-url", "origin"])?;
    if existing.status.success() {
        let out = git(vault_root, &["remote", "set-url", "origin", remote_url])?;
        if !out.status.success() {
            return Err(SyncError::Git(format!(
                "git remote set-url failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
    } else {
        let out = git(vault_root, &["remote", "add", "origin", remote_url])?;
        if !out.status.success() {
            return Err(SyncError::Git(format!(
                "git remote add failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
    }
    Ok(())
}


/// Ensure the repository has a committer identity. System git config is
/// preferred; when the machine has none (fresh Linux user with only a
/// credential helper) we set a repository-local identity so sync commits do
/// not fail.
fn ensure_git_identity(vault_root: &Path) -> Result<(), SyncError> {
    let email = git(vault_root, &["config", "user.email"])?;
    let has_email = email.status.success() && !String::from_utf8_lossy(&email.stdout).trim().is_empty();
    if !has_email {
        let name = git(vault_root, &["config", "user.name"])?;
        let has_name = name.status.success() && !String::from_utf8_lossy(&name.stdout).trim().is_empty();
        if !has_name {
            let out = git(vault_root, &["config", "user.name", &device_name()])?;
            if !out.status.success() {
                return Err(SyncError::Git(format!(
                    "git config user.name failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                )));
            }
        }
        let out = git(vault_root, &["config", "user.email", "aswattha@localhost"])?;
        if !out.status.success() {
            return Err(SyncError::Git(format!(
                "git config user.email failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
    }
    Ok(())
}

fn state_str(state: SyncState) -> &'static str {
    match state {
        SyncState::Synced => "synced",
        SyncState::Syncing => "syncing",
        SyncState::Offline => "offline",
        SyncState::Error => "error",
    }
}

fn push_message(outcome: &PushOutcome) -> String {
    if outcome.merged_remote {
        format!(
            "Merged remote changes with the CRDT and pushed (attempt {})",
            outcome.attempts
        )
    } else if outcome.pushed {
        match &outcome.commit {
            Some(commit) if commit.len() >= 7 => format!("Pushed {}", &commit[..7]),
            _ => "Pushed".to_string(),
        }
    } else {
        "Already up to date".to_string()
    }
}

fn key_view(store: &SyncStore, settings: &AppSettings) -> KeyView {
    let ring = KeyRing::load(&store.local_dir().join("keyring.json"))
        .ok()
        .flatten();
    match ring {
        Some(ring) => {
            let fingerprint = ring
                .current_key()
                .map(|key| {
                    let hex = key.to_hex();
                    format!("{}·{}", &hex[..4], &hex[4..8])
                })
                .unwrap_or_else(|_| "—".to_string());
            KeyView {
                has_keys: true,
                epoch: ring.current_epoch,
                fingerprint,
                recovery_saved_at_ms: settings.recovery_saved_at_ms,
            }
        }
        None => KeyView {
            has_keys: false,
            epoch: 0,
            fingerprint: "not initialised".to_string(),
            recovery_saved_at_ms: settings.recovery_saved_at_ms,
        },
    }
}

pub struct SyncService {
    status: Arc<Mutex<StatusInner>>,
    conflict: Mutex<Option<SyncConflictView>>,
    github_error: Mutex<Option<String>>,
    github_action: Mutex<Option<String>>,
    pairing: PairingShared,
    network_mode: NetworkMode,
}

impl Default for SyncService {
    fn default() -> Self {
        Self::new()
    }
}

impl SyncService {
    pub fn new() -> Self {
        let local = std::env::var("ASWATTHA_SYNC_LOCAL")
            .map(|v| matches!(v.trim(), "1" | "true" | "yes"))
            .unwrap_or(false);
        Self::with_network_mode(if local {
            NetworkMode::Local
        } else {
            NetworkMode::Online
        })
    }

    pub fn with_network_mode(network_mode: NetworkMode) -> Self {
        Self {
            status: Arc::new(Mutex::new(StatusInner::default())),
            conflict: Mutex::new(None),
            github_error: Mutex::new(None),
            github_action: Mutex::new(None),
            pairing: PairingShared::default(),
            network_mode,
        }
    }

    pub fn pairing_view(&self) -> PairingView {
        self.pairing.snapshot()
    }

    pub fn pair_confirm(&self, accept: bool) -> PairingView {
        self.pairing.confirm(accept)
    }

    pub fn pair_cancel(&self) -> PairingView {
        self.pairing.cancel()
    }

    fn set_syncing(&self, pending: usize, peer: Option<String>) {
        let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
        st.state = SyncState::Syncing;
        st.pending_docs = pending;
        st.peer = peer;
        st.last_error = None;
    }

    fn finish_synced(&self, now_ms: i64, peer: Option<String>) {
        let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
        st.state = SyncState::Synced;
        st.last_synced_ms = Some(now_ms);
        st.last_error = None;
        st.pending_docs = 0;
        if peer.is_some() {
            st.peer = peer;
        }
    }

    fn fail_status(&self, error: &SyncError) {
        let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
        st.state = if matches!(error, SyncError::Transport(_)) {
            SyncState::Offline
        } else {
            SyncState::Error
        };
        st.last_error = Some(error.to_string());
        st.pending_docs = 0;
    }

    fn set_conflict(&self, kind: &str, message: &str) {
        *self.conflict.lock().unwrap_or_else(|e| e.into_inner()) = Some(SyncConflictView {
            kind: kind.to_string(),
            message: message.to_string(),
            at_ms: aswattha_sync::now_ms(),
        });
    }

    fn clear_conflict(&self) {
        *self.conflict.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Snapshot of everything the sync pill, popover and Settings need.
    pub fn status(&self, vault_root: &Path, settings: &SettingsStore) -> AppResult<SyncView> {
        let s = settings.snapshot();
        let store = SyncStore::open(vault_root)?;
        let now = aswattha_sync::now_ms();
        let identity = DeviceIdentity::load_or_create(&store.local_dir(), &device_name(), now)?;
        let vault_doc = store.vault_doc()?;
        let devices: Vec<DeviceView> = vault_doc
            .devices()
            .into_iter()
            .map(|d| DeviceView {
                short_id: short_id(&d.device_id),
                is_current: d.device_id == identity.device_id,
                device_id: d.device_id,
                name: d.name,
                wrap_recipient: d.wrap_recipient,
                added_at_ms: d.added_at_ms,
                revoked_at_ms: d.revoked_at_ms,
                key_epoch: d.key_epoch,
            })
            .collect();
        let active_other = devices
            .iter()
            .any(|d| !d.is_current && d.revoked_at_ms.is_none());
        let configured = s.github_connected || active_other;
        let st = self.status.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let github = GithubView {
            connected: s.github_connected,
            repo: s.github_repo.clone(),
            branch: s.github_branch.clone(),
            remote_url: if s.github_repo.is_empty() {
                String::new()
            } else {
                remote_url_for(&s.github_repo)
            },
            auto_push: s.github_auto_push,
            last_push_ms: s.last_push_ms,
            last_pull_ms: s.last_pull_ms,
            last_sync_ms: s.last_sync_ms,
            last_error: self
                .github_error
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            last_action: self
                .github_action
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        };
        let keys = key_view(&store, &s);
        let conflict = self
            .conflict
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        Ok(SyncView {
            state: state_str(st.state).to_string(),
            configured,
            last_synced_ms: st.last_synced_ms.or(s.last_sync_ms),
            last_error: st.last_error.clone(),
            pending_docs: st.pending_docs,
            peer: st.peer.clone(),
            transport: format!("iroh · ALPN {}", String::from_utf8_lossy(ALPN)),
            vault_id: store.vault_id(),
            vault_name: store.vault_name(),
            this_device_id: identity.device_id.clone(),
            this_device_name: identity.display_name.clone(),
            devices,
            github,
            keys,
            pairing: self.pairing.snapshot(),
            conflict,
            auto_sync: s.auto_sync,
            metered_sync: s.metered_sync,
        })
    }

    fn open_bridge(vault_root: &Path, s: &AppSettings) -> AppResult<GitBridge> {
        if !s.github_connected || s.github_repo.is_empty() {
            return Err(AppError::Invalid("Connect a GitHub repository first".into()));
        }
        if !vault_root.join(".git").exists() {
            return Err(AppError::Invalid(
                "Vault is not a git repository — reconnect the repository".into(),
            ));
        }
        Ok(GitBridge::open(vault_root, "origin", &s.github_branch)?)
    }

    fn require_keys(store: &SyncStore) -> AppResult<()> {
        if KeyRing::load(&store.local_dir().join("keyring.json"))?.is_none() {
            return Err(AppError::Invalid(
                "Vault keys are not initialised — set a recovery passphrase in Keys first."
                    .into(),
            ));
        }
        Ok(())
    }

    fn resolve_passphrase(passphrase: Option<&str>) -> AppResult<String> {
        if let Some(p) = passphrase.map(str::trim).filter(|p| !p.is_empty()) {
            return Ok(p.to_string());
        }
        if let Ok(p) = std::env::var("ASWATTHA_VAULT_PASSPHRASE") {
            if !p.trim().is_empty() {
                return Ok(p.trim().to_string());
            }
        }
        Err(AppError::Invalid(
            "Enter the recovery passphrase in Keys before rotating or revoking".into(),
        ))
    }

    /// Connect a vault to a GitHub repository: initialise git if needed,
    /// point `origin` at the repo, and push the first sync commit. Only
    /// marks the connection once that push succeeds.
    pub fn github_connect(
        &self,
        vault_root: &Path,
        settings: &SettingsStore,
        repo: &str,
        branch: &str,
    ) -> AppResult<SyncView> {
        let repo = validate_repo(repo)?;
        let branch = {
            let b = branch.trim();
            if b.is_empty() {
                "main".to_string()
            } else {
                b.to_string()
            }
        };
        let remote_url = remote_url_for(&repo);
        let store = SyncStore::open(vault_root)?;
        Self::require_keys(&store)?;
        if !vault_root.join(".git").exists() {
            aswattha_sync::init_repo(vault_root, &remote_url, &branch)?;
        } else {
            ensure_origin(vault_root, &remote_url)?;
        }
        ensure_git_identity(vault_root)?;
        self.set_syncing(0, Some("github".into()));
        let bridge = GitBridge::open(vault_root, "origin", &branch)?;
        match bridge.push() {
            Ok(outcome) => {
                let now = aswattha_sync::now_ms();
                settings.mutate(|st| {
                    st.github_connected = true;
                    st.github_repo = repo;
                    st.github_branch = branch;
                    st.last_push_ms = Some(now);
                    st.last_sync_ms = Some(now);
                })?;
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(push_message(&outcome));
                if outcome.merged_remote {
                    self.set_conflict(
                        "merged",
                        "Merged remote changes with the CRDT — no conflict files.",
                    );
                } else {
                    self.clear_conflict();
                }
                self.finish_synced(now, Some("github".into()));
                self.status(vault_root, settings)
            }
            Err(e) => {
                let _ = settings.mutate(|st| {
                    st.github_connected = false;
                    st.github_repo = repo;
                    st.github_branch = branch;
                });
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                self.fail_status(&e);
                Err(AppError::Sync(e))
            }
        }
    }

    /// Stop pushing/pulling; the local git repository is left untouched.
    pub fn github_disconnect(
        &self,
        vault_root: &Path,
        settings: &SettingsStore,
    ) -> AppResult<SyncView> {
        settings.mutate(|st| {
            st.github_connected = false;
        })?;
        *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.clear_conflict();
        self.status(vault_root, settings)
    }

    pub fn github_push(&self, vault_root: &Path, settings: &SettingsStore) -> AppResult<SyncView> {
        let s = settings.snapshot();
        let bridge = Self::open_bridge(vault_root, &s)?;
        self.set_syncing(0, Some("github".into()));
        match bridge.push() {
            Ok(outcome) => {
                let now = aswattha_sync::now_ms();
                settings.mutate(|st| {
                    st.last_push_ms = Some(now);
                    st.last_sync_ms = Some(now);
                })?;
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(push_message(&outcome));
                if outcome.merged_remote {
                    self.set_conflict(
                        "merged",
                        "Merged remote changes with the CRDT — no conflict files.",
                    );
                }
                self.finish_synced(now, Some("github".into()));
                self.status(vault_root, settings)
            }
            Err(e) => {
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                self.fail_status(&e);
                Err(AppError::Sync(e))
            }
        }
    }

    fn record_pull_conflicts(&self, report: &aswattha_sync::PullReport) {
        if !report.skipped_bundles.is_empty() {
            self.set_conflict(
                "skipped",
                &format!(
                    "{} remote bundle(s) use a key epoch this device does not hold — it may have been revoked.",
                    report.skipped_bundles.len()
                ),
            );
        } else if !report.rejected_docs.is_empty() {
            self.set_conflict(
                "rejected",
                &format!(
                    "{} remote update(s) were rejected (tombstoned or invalid).",
                    report.rejected_docs.len()
                ),
            );
        }
    }

    pub fn github_pull(&self, vault_root: &Path, settings: &SettingsStore) -> AppResult<SyncView> {
        let s = settings.snapshot();
        let bridge = Self::open_bridge(vault_root, &s)?;
        self.set_syncing(0, Some("github".into()));
        match bridge.pull() {
            Ok(report) => {
                let now = aswattha_sync::now_ms();
                settings.mutate(|st| {
                    st.last_pull_ms = Some(now);
                    st.last_sync_ms = Some(now);
                })?;
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) = Some(format!(
                    "Pulled · {} new bundle(s){}",
                    report.imported_bundles.len(),
                    if report.fast_forwarded {
                        " · fast-forwarded"
                    } else {
                        ""
                    }
                ));
                self.clear_conflict();
                self.record_pull_conflicts(&report);
                self.finish_synced(now, Some("github".into()));
                self.status(vault_root, settings)
            }
            Err(e) => {
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                self.fail_status(&e);
                Err(AppError::Sync(e))
            }
        }
    }

    pub fn github_sync(&self, vault_root: &Path, settings: &SettingsStore) -> AppResult<SyncView> {
        let s = settings.snapshot();
        let bridge = Self::open_bridge(vault_root, &s)?;
        self.set_syncing(0, Some("github".into()));
        match bridge.sync() {
            Ok(outcome) => {
                let now = aswattha_sync::now_ms();
                settings.mutate(|st| {
                    st.last_push_ms = Some(now);
                    st.last_pull_ms = Some(now);
                    st.last_sync_ms = Some(now);
                })?;
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) = Some(format!(
                    "{} · pulled {} new bundle(s)",
                    push_message(&outcome.push),
                    outcome.pull.imported_bundles.len()
                ));
                self.clear_conflict();
                self.record_pull_conflicts(&outcome.pull);
                if outcome.push.merged_remote {
                    self.set_conflict(
                        "merged",
                        "Merged remote changes with the CRDT — no conflict files.",
                    );
                }
                self.finish_synced(now, Some("github".into()));
                self.status(vault_root, settings)
            }
            Err(e) => {
                *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                self.fail_status(&e);
                Err(AppError::Sync(e))
            }
        }
    }

    /// Sync now: runs the GitHub bridge round when connected, otherwise
    /// records a clean local round.
    pub fn sync_now(&self, vault_root: &Path, settings: &SettingsStore) -> AppResult<SyncView> {
        let s = settings.snapshot();
        if s.github_connected && !s.github_repo.is_empty() {
            return self.github_sync(vault_root, settings);
        }
        self.set_syncing(0, None);
        let now = aswattha_sync::now_ms();
        settings.mutate(|st| {
            st.last_sync_ms = Some(now);
        })?;
        self.finish_synced(now, None);
        self.status(vault_root, settings)
    }

    /// Initialise the vault key ring from a recovery passphrase (first run).
    /// Idempotent: returns the existing keys when already initialised.
    pub fn init_keys(
        &self,
        vault_root: &Path,
        settings: &SettingsStore,
        passphrase: &str,
    ) -> AppResult<SyncView> {
        let pass = validate_passphrase(passphrase)?;
        let store = SyncStore::open(vault_root)?;
        let now = aswattha_sync::now_ms();
        let identity = DeviceIdentity::load_or_create(&store.local_dir(), &device_name(), now)?;
        if KeyRing::load(&store.local_dir().join("keyring.json"))?.is_none() {
            init_vault_keys(&store, &identity, &pass, now, None)?;
            register_local_device(&store, &identity, now)?;
        }
        settings.mutate(|st| {
            st.recovery_saved_at_ms = Some(now);
        })?;
        self.status(vault_root, settings)
    }

    /// Revoke a device and rotate `K_vault`; pushes a snapshot bundle when
    /// GitHub is connected.
    pub fn revoke_device(
        &self,
        vault_root: &Path,
        settings: &SettingsStore,
        device_id: &str,
        passphrase: Option<&str>,
    ) -> AppResult<SyncView> {
        let pass = Self::resolve_passphrase(passphrase)?;
        let store = SyncStore::open(vault_root)?;
        let now = aswattha_sync::now_ms();
        let identity = DeviceIdentity::load_or_create(&store.local_dir(), &device_name(), now)?;
        if identity.device_id == device_id {
            return Err(AppError::Invalid("You cannot revoke this device".into()));
        }
        let s = settings.snapshot();
        self.set_syncing(0, None);
        if s.github_connected && !s.github_repo.is_empty() && vault_root.join(".git").exists() {
            let bridge = match GitBridge::open(vault_root, "origin", &s.github_branch) {
                Ok(b) => b,
                Err(e) => {
                    self.fail_status(&e);
                    return Err(AppError::Sync(e));
                }
            };
            match bridge.revoke_device_and_push(device_id, &pass, now, None) {
                Ok(outcome) => {
                    settings.mutate(|st| {
                        st.last_push_ms = Some(now);
                        st.last_sync_ms = Some(now);
                    })?;
                    *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) =
                        Some(push_message(&outcome));
                    self.finish_synced(now, Some("github".into()));
                }
                Err(e) => {
                    *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) =
                        Some(e.to_string());
                    self.fail_status(&e);
                    return Err(AppError::Sync(e));
                }
            }
        } else {
            match revoke_device(&store, device_id, now, &pass, None) {
                Ok(_) => self.finish_synced(now, None),
                Err(e) => {
                    self.fail_status(&e);
                    return Err(AppError::Sync(e));
                }
            }
        }
        self.status(vault_root, settings)
    }

    /// Rotate the vault key without revoking a device: re-wraps the new key
    /// for every remaining device and the recovery passphrase.
    pub fn rotate_key(
        &self,
        vault_root: &Path,
        settings: &SettingsStore,
        passphrase: &str,
    ) -> AppResult<SyncView> {
        let pass = validate_passphrase(passphrase)?;
        let store = SyncStore::open(vault_root)?;
        let mut ring = KeyRing::load(&store.local_dir().join("keyring.json"))?.ok_or_else(|| {
            AppError::Invalid("Vault keys are not initialised — set a recovery passphrase first.".into())
        })?;
        let (epoch, _key) = ring.rotate()?;
        let vault_doc = store.vault_doc()?;
        vault_doc.set_key_epoch(epoch)?;
        store.save_vault_doc(&vault_doc)?;
        ring.save(&store.local_dir().join("keyring.json"))?;
        rewrap_envelopes(&store, &ring, Some(&pass), None)?;
        let now = aswattha_sync::now_ms();
        let s = settings.snapshot();
        if s.github_connected && !s.github_repo.is_empty() && vault_root.join(".git").exists() {
            if let Ok(bridge) = GitBridge::open(vault_root, "origin", &s.github_branch) {
                match bridge.push() {
                    Ok(outcome) => {
                        settings.mutate(|st| {
                            st.last_push_ms = Some(now);
                            st.last_sync_ms = Some(now);
                        })?;
                        *self.github_action.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(push_message(&outcome));
                        if outcome.merged_remote {
                            self.set_conflict(
                                "merged",
                                "Merged remote changes with the CRDT — no conflict files.",
                            );
                        }
                    }
                    Err(e) => {
                        *self.github_error.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(e.to_string());
                    }
                }
            }
        }
        settings.mutate(|st| {
            st.recovery_saved_at_ms = Some(now);
        })?;
        self.finish_synced(now, None);
        self.status(vault_root, settings)
    }

    /// Read the age-encrypted recovery envelope (`keys/recovery.age`) so the
    /// user can keep an offline copy. The bytes are useless without the
    /// recovery passphrase.
    pub fn recovery_bundle(&self, vault_root: &Path) -> AppResult<Vec<u8>> {
        let store = SyncStore::open(vault_root)?;
        let path = store.keys_dir().join("recovery.age");
        std::fs::read(&path).map_err(|e| {
            AppError::Invalid(format!(
                "No recovery bundle yet — save a recovery passphrase first ({e})"
            ))
        })
    }

    /// Start hosting a pairing session: bind the iroh endpoint, publish a
    /// ticket for the other device to paste, and wait for it to connect. The
    /// SAS appears in `pairing_view()` once the joiner arrives; confirm it
    /// with `pair_confirm(true)`.
    pub fn pair_start(&self, vault_root: &Path) -> AppResult<PairingView> {
        let store = SyncStore::open(vault_root)?;
        Self::require_keys(&store)?;
        self.pairing.reset("host");
        let confirm_shared = self.pairing.clone();
        let confirm: ConfirmFn = Arc::new(move |sas: &SasCode| {
            confirm_shared.ask_confirm(sas.as_str());
            let accepted = confirm_shared.wait_decision();
            if accepted {
                confirm_shared.finish_paired(None, None);
            } else {
                confirm_shared.reject("Pairing rejected on this device");
            }
            accepted
        });
        let mode = self.network_mode;
        let root = vault_root.to_path_buf();
        let pair_clone = self.pairing.clone();
        std::thread::spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    pair_clone.fail(format!("pairing runtime: {e}"));
                    return;
                }
            };
            rt.block_on(async move {
                let cfg = SyncConfig {
                    network_mode: mode,
                    ..Default::default()
                };
                let node = match SyncNode::open(&root, cfg) {
                    Ok(n) => Arc::new(n.with_pairing_confirm(confirm)),
                    Err(e) => {
                        pair_clone.fail(e.to_string());
                        return;
                    }
                };
                let ep = match node.bind_endpoint(mode).await {
                    Ok(ep) => ep,
                    Err(e) => {
                        pair_clone.fail(e.to_string());
                        return;
                    }
                };
                let addr = match mode {
                    NetworkMode::Local => SyncNode::local_endpoint_addr(&ep),
                    NetworkMode::Online => {
                        let a = ep.addr();
                        if a.is_empty() {
                            SyncNode::local_endpoint_addr(&ep)
                        } else {
                            a
                        }
                    }
                };
                let ticket = encode_ticket(&addr);
                let server = node.spawn_server(&ep);
                pair_clone.set_ticket(ticket);
                loop {
                    if pair_clone.should_stop_host() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
                server.abort();
                ep.close().await;
            });
        });
        self.pairing.wait_ticket(PAIR_TIMEOUT)
    }

    /// Join a host vault from its pairing ticket. Returns immediately; poll
    /// `pairing_view()` for the SAS (`state == "confirm"`), confirm it with
    /// `pair_confirm(true)`, and the joiner adopts the vault and pulls it.
    pub fn pair_join(&self, vault_root: &Path, ticket: &str) -> AppResult<PairingView> {
        let host = decode_ticket(ticket)?;
        self.pairing.reset("joiner");
        let confirm_shared = self.pairing.clone();
        let confirm: ConfirmFn = Arc::new(move |sas: &SasCode| {
            confirm_shared.ask_confirm(sas.as_str());
            confirm_shared.wait_decision()
        });
        let mode = self.network_mode;
        let root = vault_root.to_path_buf();
        let pair_clone = self.pairing.clone();
        let status = Arc::clone(&self.status);
        std::thread::spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    pair_clone.fail(format!("pairing runtime: {e}"));
                    return;
                }
            };
            rt.block_on(async move {
                let cfg = SyncConfig {
                    network_mode: mode,
                    ..Default::default()
                };
                let node = match SyncNode::open(&root, cfg) {
                    Ok(n) => Arc::new(n),
                    Err(e) => {
                        pair_clone.fail(e.to_string());
                        return;
                    }
                };
                let ep = match node.bind_endpoint(mode).await {
                    Ok(ep) => ep,
                    Err(e) => {
                        pair_clone.fail(e.to_string());
                        return;
                    }
                };
                match pair_as_joiner(&node, &ep, host.clone(), confirm).await {
                    Ok(outcome) => {
                        pair_clone.finish_paired(
                            Some(outcome.vault_name.clone()),
                            Some(outcome.peer_device_id.clone()),
                        );
                        match node.sync_with(&ep, host).await {
                            Ok(_) => {
                                let now = aswattha_sync::now_ms();
                                let mut st = status.lock().unwrap_or_else(|e| e.into_inner());
                                st.state = SyncState::Synced;
                                st.last_synced_ms = Some(now);
                                st.last_error = None;
                                st.pending_docs = 0;
                                st.peer = Some(outcome.peer_device_id.clone());
                            }
                            Err(e) => {
                                let mut st = status.lock().unwrap_or_else(|e| e.into_inner());
                                st.state = if matches!(e, SyncError::Transport(_)) {
                                    SyncState::Offline
                                } else {
                                    SyncState::Error
                                };
                                st.last_error = Some(e.to_string());
                            }
                        }
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("rejected") || msg.contains("aborted") {
                            pair_clone.reject("Pairing rejected");
                        } else {
                            pair_clone.fail(msg);
                        }
                    }
                }
                ep.close().await;
            });
        });
        Ok(self.pairing.snapshot())
    }
}
