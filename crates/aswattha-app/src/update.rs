//! W88 — in-app updates.
//!
//! Checks the GitHub release feed for a newer version, and installs the Linux
//! AppImage beside the running one: download to a temp file in the same folder,
//! verify the SHA-256 published with the release (fail closed), make it
//! executable, write `aswattha-<version>-x86_64.AppImage` and repoint the
//! stable `Aswattha.AppImage` symlink at it. The old file is never touched
//! until the new one has verified, so a failed update leaves the install as it
//! was. Nothing here depends on Tauri: the command layer passes the running
//! AppImage path and a callback for progress.
//!
//! Only the Linux AppImage can replace itself. Every other platform keeps the
//! check — it still says a newer release exists — but the status carries the
//! manual note and `install_release` refuses before touching anything.

use std::cmp::Ordering;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::settings::AppSettings;
use crate::{AppError, AppResult};

pub const RELEASES_LATEST: &str = "https://api.github.com/repos/Ryzhie/aswattha/releases/latest";
pub const CHECK_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
const USER_AGENT: &str = "Aswattha-updater";
const CHUNK: usize = 64 * 1024;

/// What a platform that cannot replace itself in place tells the person.
pub const WINDOWS_MANUAL_NOTE: &str =
    "Updates for Windows are manual for now — download the new installer from the GitHub release page.";
const LINUX_ONLY_NOTE: &str = "In-app updates are wired for the Linux AppImage only";

/// Where the release feed is read from. `ASWATTHA_UPDATE_ENDPOINT` overrides
/// it so the whole flow can be exercised against a local server.
pub fn endpoint() -> String {
    std::env::var("ASWATTHA_UPDATE_ENDPOINT")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| RELEASES_LATEST.to_string())
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// ----- version order -------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<String>,
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| compare_pre(&self.pre, &other.pre))
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Semver pre-release order: no pre-release outranks one; identifiers split on
/// `.`, numeric identifiers compare as numbers and sort before alphanumeric.
fn compare_pre(a: &[String], b: &[String]) -> Ordering {
    match (a.is_empty(), b.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            for (x, y) in a.iter().zip(b.iter()) {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            a.len().cmp(&b.len())
        }
    }
}

/// Parse `v1.2.3`, `1.2.3-rc.1`, `0.3.9+abc`. Build metadata is ignored.
pub fn parse_version(raw: &str) -> Option<Version> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split('+').next()?;
    let (numbers, pre) = match core.split_once('-') {
        Some((left, right)) => (left, right),
        None => (core, ""),
    };
    let parts: Vec<&str> = numbers.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let mut nums = [0u64; 3];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        nums[i] = part.parse().ok()?;
    }
    let pre: Vec<String> = if pre.is_empty() {
        Vec::new()
    } else {
        pre.split('.').map(|s| s.to_string()).collect()
    };
    Some(Version {
        major: nums[0],
        minor: nums[1],
        patch: nums[2],
        pre,
    })
}

/// `None` when either side cannot be ordered — the caller must never claim an
/// update from a version it could not understand.
pub fn compare_versions(candidate: &str, current: &str) -> Option<Ordering> {
    Some(parse_version(candidate)?.cmp(&parse_version(current)?))
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    compare_versions(candidate, current) == Some(Ordering::Greater)
}

// ----- release feed --------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReleaseInfo {
    pub tag: String,
    pub version: String,
    pub title: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub appimage: Option<ReleaseAsset>,
    pub checksum: Option<ReleaseAsset>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UpdateStatus {
    pub current: String,
    pub latest: Option<String>,
    pub available: bool,
    pub release: Option<ReleaseInfo>,
    pub checked_at_ms: Option<i64>,
    pub dismissed_version: Option<String>,
    pub auto_check: bool,
    pub can_install: bool,
    pub install_path: Option<String>,
    /// Plain sentence for the UI when something needs saying (offline, dev run).
    pub note: Option<String>,
    /// The operating system this build runs on: `linux`, `windows`, `macos`.
    #[serde(default)]
    pub platform: String,
}

/// The operating system this build runs on, as `UpdateStatus::platform` names it.
pub fn platform() -> &'static str {
    std::env::consts::OS
}

/// Whether this build can install its own updates in place (the Linux AppImage).
pub fn can_self_install() -> bool {
    platform() == "linux"
}

/// The sentence shown instead of an install button on a platform whose app is
/// replaced by hand, or `None` when the platform can self-install.
pub fn manual_update_note() -> Option<&'static str> {
    if platform() == "windows" {
        Some(WINDOWS_MANUAL_NOTE)
    } else {
        None
    }
}

/// Why no in-app install can start right now.
pub fn no_install_reason() -> String {
    match manual_update_note() {
        Some(note) => note.to_string(),
        None => "This is a development run, not the installed AppImage — nothing was changed".to_string(),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UpdateProgress {
    /// `download` | `verify` | `install` | `done`
    pub phase: String,
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
}

fn parse_asset(value: &Value) -> Option<ReleaseAsset> {
    let name = value.get("name")?.as_str()?.trim().to_string();
    let url = value.get("browser_download_url")?.as_str()?.trim().to_string();
    let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    if name.is_empty() || url.is_empty() {
        return None;
    }
    Some(ReleaseAsset { name, url, size })
}

/// Parse the `/releases/latest` payload into the one release we care about.
pub fn parse_release(value: &Value) -> AppResult<ReleaseInfo> {
    let tag = value
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Invalid("The release feed has no tag to compare".into()))?;
    let version = tag.trim_start_matches(['v', 'V']).to_string();
    if parse_version(&version).is_none() {
        return Err(AppError::Invalid(format!(
            "The release tag {tag} is not a version number"
        )));
    }
    let title = value
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| tag.clone());
    let notes = value
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let published_at = value
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let assets: Vec<ReleaseAsset> = value
        .get("assets")
        .and_then(|v| v.as_array())
        .map(|list| list.iter().filter_map(parse_asset).collect())
        .unwrap_or_default();
    let appimage = assets
        .iter()
        .find(|a| a.name.ends_with(".AppImage"))
        .cloned();
    let checksum = assets
        .iter()
        .find(|a| {
            appimage
                .as_ref()
                .map(|img| a.name == format!("{}.sha256", img.name))
                .unwrap_or(false)
        })
        .or_else(|| assets.iter().find(|a| a.name.ends_with(".sha256")))
        .cloned();
    Ok(ReleaseInfo {
        tag,
        version,
        title,
        notes,
        published_at,
        appimage,
        checksum,
    })
}

/// The versioned AppImage asset name the release script cuts.
pub fn appimage_name(version: &str) -> String {
    format!("aswattha-{version}-x86_64.AppImage")
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .build()
        .new_agent()
}

fn get(url: &str, accept: &str) -> AppResult<ureq::http::Response<ureq::Body>> {
    match agent()
        .get(url)
        .header("User-Agent", USER_AGENT)
        .header("Accept", accept)
        .call()
    {
        Ok(resp) => Ok(resp),
        Err(ureq::Error::StatusCode(code)) => Err(AppError::Invalid(match code {
            404 => "No published release was found on GitHub (404)".to_string(),
            403 | 429 => "GitHub is rate limiting checks right now — try again in a little while".into(),
            other => format!("GitHub answered with HTTP {other}"),
        })),
        Err(e) => Err(AppError::Invalid(format!(
            "Could not reach GitHub — check the connection ({e})"
        ))),
    }
}

fn get_json(url: &str) -> AppResult<Value> {
    let mut resp = get(url, "application/vnd.github+json")?;
    resp.body_mut()
        .read_json::<Value>()
        .map_err(|e| AppError::Invalid(format!("GitHub sent an unreadable release (reading the reply failed: {e})")))
}

fn get_text(url: &str) -> AppResult<String> {
    let mut resp = get(url, "application/octet-stream")?;
    resp.body_mut()
        .read_to_string()
        .map_err(|e| AppError::Invalid(format!("Could not read the checksum file ({e})")))
}

/// Fetch the latest release from `endpoint`. Pure network + parse; no settings.
pub fn fetch_latest(endpoint: &str) -> AppResult<ReleaseInfo> {
    let value = get_json(endpoint)?;
    parse_release(&value)
}

fn default_install_path() -> Option<PathBuf> {
    std::env::var("APPIMAGE")
        .ok()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
}

/// The canonical path of the running AppImage, or `None` in a dev run.
pub fn running_appimage() -> Option<PathBuf> {
    let raw = default_install_path()?;
    fs::canonicalize(&raw).ok().or(Some(raw))
}

/// Status with no release attached — the state before a check, or when the
/// auto-check toggle is off.
pub fn cached_status(current: &str, settings: &AppSettings, appimage: Option<&Path>) -> UpdateStatus {
    UpdateStatus {
        current: current.to_string(),
        latest: None,
        available: false,
        release: None,
        checked_at_ms: settings.update_last_check_ms,
        dismissed_version: settings.update_dismissed_version.clone(),
        auto_check: settings.update_auto_check,
        can_install: appimage.is_some() && can_self_install(),
        install_path: appimage.map(|p| p.display().to_string()),
        note: None,
        platform: platform().to_string(),
    }
}

/// Build the status from a fetched release and the running version.
pub fn status_from(
    release: &ReleaseInfo,
    current: &str,
    settings: &AppSettings,
    now: i64,
    appimage: Option<&Path>,
) -> UpdateStatus {
    status_on(release, current, settings, now, appimage, platform())
}

/// `status_from` for a named platform, so the Windows answer can be tested
/// from every host.
fn status_on(
    release: &ReleaseInfo,
    current: &str,
    settings: &AppSettings,
    now: i64,
    appimage: Option<&Path>,
    os: &str,
) -> UpdateStatus {
    let available = is_newer(&release.version, current);
    let manual = os != "linux";
    let mut note = None;
    if available {
        if os == "windows" {
            note = Some(WINDOWS_MANUAL_NOTE.to_string());
        } else if manual {
            note = Some(LINUX_ONLY_NOTE.to_string());
        } else if release.appimage.is_none() {
            note = Some("This release has no Linux AppImage asset".to_string());
        }
    }
    UpdateStatus {
        current: current.to_string(),
        latest: Some(release.version.clone()),
        available,
        release: Some(release.clone()),
        checked_at_ms: Some(now),
        dismissed_version: settings.update_dismissed_version.clone(),
        auto_check: settings.update_auto_check,
        can_install: !manual && appimage.is_some() && release.appimage.is_some(),
        install_path: appimage.map(|p| p.display().to_string()),
        note,
        platform: os.to_string(),
    }
}

/// Is a scheduled check due (never checked, auto-check on, or 24 h elapsed)?
pub fn check_due(settings: &AppSettings, now: i64) -> bool {
    if !settings.update_auto_check {
        return false;
    }
    match settings.update_last_check_ms {
        None => true,
        Some(last) => now.saturating_sub(last) >= CHECK_INTERVAL_MS,
    }
}

/// Ask GitHub for the latest release and compare it with the running version.
pub fn check_with(endpoint: &str, current: &str, settings: &AppSettings) -> AppResult<UpdateStatus> {
    let release = fetch_latest(endpoint)?;
    let appimage = running_appimage();
    Ok(status_from(&release, current, settings, now_ms(), appimage.as_deref()))
}

// ----- checksum ------------------------------------------------------------

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// Parse `sha256sum` output (`<hex>  <filename>`); the hex digest alone works too.
pub fn parse_checksum(text: &str) -> AppResult<String> {
    let token = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .and_then(|line| line.split_whitespace().next())
        .unwrap_or("");
    let lower = token.to_ascii_lowercase();
    if !is_sha256_hex(&lower) {
        return Err(AppError::Invalid(
            "The published checksum is not a SHA-256 digest — refusing to install".into(),
        ));
    }
    Ok(lower)
}

pub fn sha256_file(path: &Path) -> AppResult<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Fail closed: a malformed digest or a mismatch is an error.
pub fn verify_sha256(path: &Path, expected: &str) -> AppResult<()> {
    let want = expected.trim().to_ascii_lowercase();
    if !is_sha256_hex(&want) {
        return Err(AppError::Invalid(
            "The published checksum is not a SHA-256 digest — refusing to install".into(),
        ));
    }
    let got = sha256_file(path)?;
    if got != want {
        return Err(AppError::Invalid(format!(
            "The downloaded update did not match its SHA-256 (expected {want}, got {got}) — nothing was changed"
        )));
    }
    Ok(())
}

// ----- install plan + replace ----------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InstallTarget {
    /// The AppImage that is running now; left in place as a rollback.
    pub current: PathBuf,
    /// Where the verified download is written.
    pub new_file: PathBuf,
    /// The stable symlink to repoint, when the install is symlink-managed.
    pub symlink: Option<PathBuf>,
    /// What to launch after installing.
    pub relaunch_as: PathBuf,
}

/// Stable links that may point at the running AppImage.
pub fn link_candidates(current: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(link) = std::env::var("ASWATTHA_APPIMAGE_LINK") {
        let link = link.trim();
        if !link.is_empty() {
            out.push(PathBuf::from(link));
        }
    }
    if let Some(dir) = current.parent() {
        if let Some(parent) = dir.parent() {
            out.push(parent.join("Aswattha.AppImage"));
        }
    }
    if let Some(home) = aswattha_core::paths::home_dir() {
        out.push(home.join("Applications/Aswattha.AppImage"));
    }
    out.dedup();
    out
}

fn is_symlink_to(link: &Path, target: &Path) -> bool {
    match (fs::symlink_metadata(link), fs::canonicalize(link)) {
        (Ok(meta), Ok(resolved)) => meta.file_type().is_symlink() && resolved == target && fs::canonicalize(target).is_ok(),
        _ => false,
    }
}

/// Work out what an install of `version` will do, without touching anything.
pub fn plan_install(current: &Path, version: &str, candidates: &[PathBuf]) -> AppResult<InstallTarget> {
    let current = fs::canonicalize(current)
        .map_err(|e| AppError::Invalid(format!("The running AppImage was not found ({e})")))?;
    if !current.is_file() {
        return Err(AppError::Invalid(
            "The running AppImage is not a file — nothing to update".into(),
        ));
    }
    let symlink = candidates
        .iter()
        .find(|c| is_symlink_to(c, &current))
        .cloned();
    let dir = current
        .parent()
        .ok_or_else(|| AppError::Invalid("The AppImage has no folder to install into".into()))?;
    let new_file = if symlink.is_some() {
        dir.join(appimage_name(version))
    } else {
        current.clone()
    };
    let relaunch_as = symlink.clone().unwrap_or_else(|| current.clone());
    Ok(InstallTarget {
        current,
        new_file,
        symlink,
        relaunch_as,
    })
}

#[cfg(unix)]
fn make_executable(path: &Path) -> AppResult<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
    Ok(())
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) -> AppResult<()> {
    Err(AppError::Invalid(match manual_update_note() {
        Some(note) => note.to_string(),
        None => LINUX_ONLY_NOTE.to_string(),
    }))
}

/// Move a verified download into place: make it executable, write the new
/// versioned file, and repoint the stable symlink atomically (new link, then
/// rename over the old one). The running file is never removed.
pub fn apply_install(plan: &InstallTarget, payload: &Path) -> AppResult<()> {
    make_executable(payload)?;
    let staged = if payload == plan.new_file {
        payload.to_path_buf()
    } else {
        fs::rename(payload, &plan.new_file)
            .map_err(|e| AppError::Invalid(format!("Could not write the new AppImage ({e})")))?;
        plan.new_file.clone()
    };
    if let Some(link) = &plan.symlink {
        #[cfg(unix)]
        {
            let name = link
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "Aswattha.AppImage".into());
            let tmp = link.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
            let _ = fs::remove_file(&tmp);
            std::os::unix::fs::symlink(&staged, &tmp)
                .map_err(|e| AppError::Invalid(format!("Could not write the new link ({e})")))?;
            fs::rename(&tmp, link)
                .map_err(|e| AppError::Invalid(format!("Could not repoint the app link ({e})")))?;
        }
        #[cfg(not(unix))]
        {
            let _ = (link, staged);
            return Err(AppError::Invalid(match manual_update_note() {
                Some(note) => note.to_string(),
                None => LINUX_ONLY_NOTE.to_string(),
            }));
        }
    }
    Ok(())
}

// ----- download + install ---------------------------------------------------

fn download_to(
    url: &str,
    destination: &Path,
    expected_size: u64,
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> AppResult<u64> {
    let resp = get(url, "application/octet-stream")?;
    let header_size = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let total = if expected_size > 0 {
        expected_size
    } else {
        header_size.unwrap_or(0)
    };
    let mut reader = resp.into_body().into_reader();
    let mut file = fs::File::create(destination)
        .map_err(|e| AppError::Invalid(format!("Could not start the download ({e})")))?;
    let mut buf = vec![0u8; CHUNK];
    let mut downloaded: u64 = 0;
    let mut last_percent: u8 = 0;
    on_progress(UpdateProgress {
        phase: "download".into(),
        downloaded: 0,
        total,
        percent: 0,
    });
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::Invalid(format!("The download was interrupted ({e})")))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| AppError::Invalid(format!("Could not save the download ({e})")))?;
        downloaded += n as u64;
        let percent = downloaded
            .min(total)
            .saturating_mul(100)
            .checked_div(total)
            .unwrap_or(0) as u8;
        if percent != last_percent || n < CHUNK {
            last_percent = percent;
            on_progress(UpdateProgress {
                phase: "download".into(),
                downloaded,
                total,
                percent,
            });
        }
    }
    file.flush()?;
    Ok(downloaded)
}

fn temp_download_path(new_file: &Path) -> PathBuf {
    let mut name = new_file
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "aswattha-download".into());
    name.push_str(&format!(".{}.part", std::process::id()));
    new_file.with_file_name(name)
}

/// Download, verify and install `release` over `current_appimage`. Returns the
/// target to relaunch. Any failure removes the temp file and leaves the
/// existing install untouched.
pub fn install_release(
    release: &ReleaseInfo,
    current_appimage: &Path,
    candidates: &[PathBuf],
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> AppResult<InstallTarget> {
    if !can_self_install() {
        return Err(AppError::Invalid(match manual_update_note() {
            Some(note) => note.to_string(),
            None => LINUX_ONLY_NOTE.to_string(),
        }));
    }
    let asset = release.appimage.as_ref().ok_or_else(|| {
        AppError::Invalid("This release has no Linux AppImage asset to install".into())
    })?;
    let checksum_asset = release.checksum.as_ref().ok_or_else(|| {
        AppError::Invalid(
            "This release has no SHA-256 checksum published — refusing to install an unverified download"
                .into(),
        )
    })?;
    let plan = plan_install(current_appimage, &release.version, candidates)?;
    let temp = temp_download_path(&plan.new_file);
    let result = (|| -> AppResult<()> {
        download_to(&asset.url, &temp, asset.size, on_progress)?;
        let checksum_text = get_text(&checksum_asset.url)?;
        let expected = parse_checksum(&checksum_text)?;
        on_progress(UpdateProgress {
            phase: "verify".into(),
            downloaded: 0,
            total: 0,
            percent: 0,
        });
        verify_sha256(&temp, &expected)?;
        on_progress(UpdateProgress {
            phase: "install".into(),
            downloaded: 0,
            total: 0,
            percent: 100,
        });
        apply_install(&plan, &temp)
    })();
    match result {
        Ok(()) => {
            on_progress(UpdateProgress {
                phase: "done".into(),
                downloaded: 0,
                total: 0,
                percent: 100,
            });
            Ok(plan)
        }
        Err(e) => {
            let _ = fs::remove_file(&temp);
            Err(e)
        }
    }
}

// ----- tests ---------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn release_json(tag: &str, appimage: &str, body: &str) -> Value {
        serde_json::json!({
            "tag_name": tag,
            "name": format!("Aswattha {tag}"),
            "body": body,
            "published_at": "2027-01-01T12:00:00Z",
            "assets": [
                { "name": appimage, "browser_download_url": format!("https://example.test/{appimage}"), "size": 108_000_000u64 },
                { "name": format!("{appimage}.sha256"), "browser_download_url": format!("https://example.test/{appimage}.sha256"), "size": 90u64 }
            ]
        })
    }

    #[test]
    fn version_compare_orders_semver() {
        assert_eq!(compare_versions("0.3.9", "0.3.6"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.3.10", "0.3.9"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.4.0", "0.3.99"), Some(Ordering::Greater));
        assert_eq!(compare_versions("1.0.0", "0.9.9"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.3.6", "0.3.6"), Some(Ordering::Equal));
        assert_eq!(compare_versions("0.3.2", "0.3.6"), Some(Ordering::Less));
        assert_eq!(compare_versions("0.3.6", "0.3.6"), Some(Ordering::Equal));
    }

    #[test]
    fn version_compare_strips_prefix_and_orders_prerelease() {
        assert!(is_newer("v0.3.9", "v0.3.6"));
        assert!(!is_newer("v0.3.6", "0.3.6"));
        assert_eq!(compare_versions("0.4.0-rc.1", "0.4.0"), Some(Ordering::Less));
        assert_eq!(compare_versions("0.4.0", "0.4.0-rc.1"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.4.0-rc.2", "0.4.0-rc.1"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.4.0-rc.10", "0.4.0-rc.2"), Some(Ordering::Greater));
        assert_eq!(compare_versions("0.4.0+build.7", "0.4.0"), Some(Ordering::Equal));
    }

    #[test]
    fn unparseable_versions_never_claim_an_update() {
        assert!(!is_newer("nightly", "0.3.6"));
        assert!(!is_newer("0.3.9", "dev"));
        assert_eq!(compare_versions("1.2", "1.2.0"), Some(Ordering::Equal));
        assert_eq!(compare_versions("", "0.1.0"), None);
    }

    #[test]
    fn parse_release_reads_tag_notes_and_assets() {
        let value = release_json("v0.3.9", "aswattha-0.3.9-x86_64.AppImage", "## What changed\n- one click updates");
        let release = parse_release(&value).expect("release");
        assert_eq!(release.tag, "v0.3.9");
        assert_eq!(release.version, "0.3.9");
        assert_eq!(release.title, "Aswattha v0.3.9");
        assert!(release.notes.starts_with("## What changed"));
        assert_eq!(
            release.appimage.expect("appimage").name,
            "aswattha-0.3.9-x86_64.AppImage"
        );
        assert_eq!(
            release.checksum.expect("checksum").name,
            "aswattha-0.3.9-x86_64.AppImage.sha256"
        );
    }

    #[test]
    fn parse_release_requires_a_version_tag() {
        assert!(parse_release(&serde_json::json!({ "name": "no tag" })).is_err());
        assert!(parse_release(&serde_json::json!({ "tag_name": "latest" })).is_err());
    }

    #[test]
    fn status_marks_a_newer_release_available() {
        let value = release_json("v0.3.9", "aswattha-0.3.9-x86_64.AppImage", "notes");
        let release = parse_release(&value).unwrap();
        let settings = AppSettings::default();
        let status = status_from(&release, "0.3.6", &settings, 1_700_000_000_000, Some(Path::new("/tmp/x.AppImage")));
        assert!(status.available);
        assert_eq!(status.current, "0.3.6");
        assert_eq!(status.latest.as_deref(), Some("0.3.9"));
        assert!(status.can_install);
        assert_eq!(status.checked_at_ms, Some(1_700_000_000_000));
        let same = status_from(&release, "0.3.9", &settings, 1, None);
        assert!(!same.available);
        assert!(!same.can_install);
    }

    #[test]
    fn auto_check_due_every_day() {
        let mut settings = AppSettings::default();
        assert!(check_due(&settings, 10_000));
        settings.update_last_check_ms = Some(10_000);
        assert!(!check_due(&settings, 10_000 + CHECK_INTERVAL_MS - 1));
        assert!(check_due(&settings, 10_000 + CHECK_INTERVAL_MS));
        settings.update_auto_check = false;
        assert!(!check_due(&settings, 10_000 + CHECK_INTERVAL_MS * 3));
    }

    #[test]
    fn checksum_parser_reads_sha256sum_output() {
        let digest = "A".repeat(64);
        let parsed = parse_checksum(&format!("{}  aswattha-0.3.9-x86_64.AppImage\n", digest.to_lowercase()))
            .expect("parsed");
        assert_eq!(parsed, "a".repeat(64));
        assert_eq!(parse_checksum(&digest).unwrap(), "a".repeat(64));
        assert!(parse_checksum("not a digest").is_err());
        assert!(parse_checksum(&"a".repeat(63)).is_err());
    }

    #[test]
    fn sha256_verify_accepts_a_match_and_fails_closed_on_a_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("payload");
        fs::write(&file, b"aswattha bytes").unwrap();
        let good = sha256_file(&file).unwrap();
        verify_sha256(&file, &good).expect("match");
        let err = verify_sha256(&file, &"0".repeat(64)).unwrap_err().to_string();
        assert!(err.contains("did not match its SHA-256"), "{err}");
        assert!(verify_sha256(&file, "zzzz").is_err());
        assert_eq!(fs::read(&file).unwrap(), b"aswattha bytes");
    }

    #[cfg(unix)]
    #[test]
    fn plan_install_finds_the_stable_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let appimage_dir = dir.path().join("appimage");
        fs::create_dir_all(&appimage_dir).unwrap();
        let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&old, b"old").unwrap();
        let link = dir.path().join("Aswattha.AppImage");
        std::os::unix::fs::symlink(&old, &link).unwrap();

        let plan = plan_install(&old, "0.3.9", std::slice::from_ref(&link)).unwrap();
        assert_eq!(plan.symlink.as_deref(), Some(link.as_path()));
        assert_eq!(plan.new_file, appimage_dir.join("aswattha-0.3.9-x86_64.AppImage"));
        assert_eq!(plan.relaunch_as, link);
        assert_eq!(plan.current, fs::canonicalize(&old).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn apply_install_dry_run_writes_the_new_version_and_repoints_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let appimage_dir = dir.path().join("appimage");
        fs::create_dir_all(&appimage_dir).unwrap();
        let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&old, b"old binary").unwrap();
        let link = dir.path().join("Aswattha.AppImage");
        std::os::unix::fs::symlink(&old, &link).unwrap();

        let payload = appimage_dir.join("aswattha-0.3.9-x86_64.AppImage.123.part");
        fs::write(&payload, b"new binary").unwrap();
        let plan = plan_install(&old, "0.3.9", std::slice::from_ref(&link)).unwrap();
        apply_install(&plan, &payload).unwrap();

        let new_file = appimage_dir.join("aswattha-0.3.9-x86_64.AppImage");
        assert_eq!(fs::read(&new_file).unwrap(), b"new binary");
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&new_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        assert_eq!(fs::canonicalize(&link).unwrap(), fs::canonicalize(&new_file).unwrap());
        assert!(!payload.exists());
        assert_eq!(fs::read(&old).unwrap(), b"old binary");
        assert_eq!(plan.relaunch_as, link);
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp link left behind: {leftovers:?}");
    }

    #[cfg(unix)]
    #[test]
    fn apply_install_without_a_symlink_replaces_the_file_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&current, b"old binary").unwrap();
        let payload = dir.path().join("download.part");
        fs::write(&payload, b"new binary").unwrap();
        let plan = plan_install(&current, "0.3.9", &[]).unwrap();
        assert!(plan.symlink.is_none());
        assert_eq!(plan.new_file, plan.current);
        apply_install(&plan, &payload).unwrap();
        assert_eq!(fs::read(&current).unwrap(), b"new binary");
        assert_eq!(plan.relaunch_as, current);
    }

    type Routes = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

    // A tiny single-purpose HTTP server for the update flow tests.
    fn serve(routes: Routes) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut line = String::new();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                        break;
                    }
                }
                let body = routes
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|(p, _)| *p == path)
                    .map(|(_, b)| b.clone());
                let (status, payload) = match body {
                    Some(bytes) => ("200 OK".to_string(), bytes),
                    None => ("404 Not Found".to_string(), b"not found".to_vec()),
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&payload);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn check_fetches_and_compares_against_a_feed() {
        let json = release_json("v0.3.9", "aswattha-0.3.9-x86_64.AppImage", "notes").to_string();
        let routes = Arc::new(Mutex::new(vec![("/latest".to_string(), json.into_bytes())]));
        let url = serve(routes);
        let release = fetch_latest(&format!("{url}/latest")).unwrap();
        assert_eq!(release.version, "0.3.9");
        let settings = AppSettings::default();
        let status = check_with(&format!("{url}/latest"), "0.3.6", &settings).unwrap();
        assert!(status.available);
        assert_eq!(status.latest.as_deref(), Some("0.3.9"));

        let missing = fetch_latest(&format!("{url}/nope"));
        assert!(missing.unwrap_err().to_string().contains("404"));
    }

    #[cfg(unix)]
    #[test]
    fn install_release_downloads_verifies_and_repoints() {
        let dir = tempfile::tempdir().unwrap();
        let appimage_dir = dir.path().join("appimage");
        fs::create_dir_all(&appimage_dir).unwrap();
        let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&old, b"old binary").unwrap();
        let link = dir.path().join("Aswattha.AppImage");
        std::os::unix::fs::symlink(&old, &link).unwrap();

        let payload = b"new binary \x00\x01\x02".to_vec();
        let digest = {
            let mut h = Sha256::new();
            h.update(&payload);
            hex::encode(h.finalize())
        };
        let asset_name = "aswattha-0.3.9-x86_64.AppImage";
        let routes = Arc::new(Mutex::new(vec![
            (
                format!("/{asset_name}"),
                payload.clone(),
            ),
            (
                format!("/{asset_name}.sha256"),
                format!("{digest}  {asset_name}\n").into_bytes(),
            ),
        ]));
        let url = serve(routes);
        let release = ReleaseInfo {
            tag: "v0.3.9".into(),
            version: "0.3.9".into(),
            title: "Aswattha v0.3.9".into(),
            notes: "notes".into(),
            published_at: None,
            appimage: Some(ReleaseAsset {
                name: asset_name.into(),
                url: format!("{url}/{asset_name}"),
                size: payload.len() as u64,
            }),
            checksum: Some(ReleaseAsset {
                name: format!("{asset_name}.sha256"),
                url: format!("{url}/{asset_name}.sha256"),
                size: 90,
            }),
        };
        let mut phases = Vec::new();
        let plan = install_release(&release, &old, std::slice::from_ref(&link), &mut |p| phases.push(p))
            .expect("installed");
        assert!(phases.iter().any(|p| p.phase == "download" && p.percent == 100));
        assert!(phases.iter().any(|p| p.phase == "verify"));
        assert!(phases.last().unwrap().phase == "done");
        let new_file = appimage_dir.join(asset_name);
        assert_eq!(fs::read(&new_file).unwrap(), payload);
        assert_eq!(fs::canonicalize(&link).unwrap(), fs::canonicalize(&new_file).unwrap());
        assert_eq!(fs::read(&old).unwrap(), b"old binary");
        assert_eq!(plan.relaunch_as, link);
        let leftovers: Vec<_> = fs::read_dir(&appimage_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".part"))
            .collect();
        assert!(leftovers.is_empty(), "download temp left behind: {leftovers:?}");
    }

    #[cfg(unix)]
    #[test]
    fn install_release_refuses_a_bad_hash_and_leaves_the_install_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let appimage_dir = dir.path().join("appimage");
        fs::create_dir_all(&appimage_dir).unwrap();
        let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&old, b"old binary").unwrap();
        let link = dir.path().join("Aswattha.AppImage");
        std::os::unix::fs::symlink(&old, &link).unwrap();

        let asset_name = "aswattha-0.3.9-x86_64.AppImage";
        let routes = Arc::new(Mutex::new(vec![
            (format!("/{asset_name}"), b"tampered".to_vec()),
            (
                format!("/{asset_name}.sha256"),
                format!("{}  {asset_name}\n", "0".repeat(64)).into_bytes(),
            ),
        ]));
        let url = serve(routes);
        let release = ReleaseInfo {
            tag: "v0.3.9".into(),
            version: "0.3.9".into(),
            title: "Aswattha v0.3.9".into(),
            notes: String::new(),
            published_at: None,
            appimage: Some(ReleaseAsset {
                name: asset_name.into(),
                url: format!("{url}/{asset_name}"),
                size: 8,
            }),
            checksum: Some(ReleaseAsset {
                name: format!("{asset_name}.sha256"),
                url: format!("{url}/{asset_name}.sha256"),
                size: 90,
            }),
        };
        let mut phases = Vec::new();
        let err = install_release(&release, &old, std::slice::from_ref(&link), &mut |p| phases.push(p))
            .unwrap_err()
            .to_string();
        assert!(err.contains("did not match its SHA-256"), "{err}");
        assert_eq!(fs::canonicalize(&link).unwrap(), fs::canonicalize(&old).unwrap());
        assert_eq!(fs::read(&old).unwrap(), b"old binary");
        assert!(!appimage_dir.join(asset_name).exists());
        let leftovers: Vec<_> = fs::read_dir(&appimage_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".part"))
            .collect();
        assert!(leftovers.is_empty(), "failed download left behind: {leftovers:?}");
    }

    #[test]
    fn install_release_needs_a_checksum_asset() {
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("aswattha-0.3.6-x86_64.AppImage");
        fs::write(&current, b"old").unwrap();
        let release = ReleaseInfo {
            tag: "v0.3.9".into(),
            version: "0.3.9".into(),
            title: "x".into(),
            notes: String::new(),
            published_at: None,
            appimage: Some(ReleaseAsset {
                name: "aswattha-0.3.9-x86_64.AppImage".into(),
                url: "http://127.0.0.1:1/x".into(),
                size: 3,
            }),
            checksum: None,
        };
        let err = install_release(&release, &current, &[], &mut |_| {})
            .unwrap_err()
            .to_string();
        assert!(err.contains("no SHA-256"), "{err}");
    }

    #[test]
    fn windows_status_says_updates_are_manual_and_offers_no_install() {
        let value = release_json("v0.3.9", "aswattha-0.3.9-x86_64.AppImage", "notes");
        let release = parse_release(&value).unwrap();
        let settings = AppSettings::default();
        let status = status_on(&release, "0.3.6", &settings, 1_700_000_000_000, None, "windows");
        assert!(status.available);
        assert_eq!(status.platform, "windows");
        assert!(!status.can_install);
        assert_eq!(status.note.as_deref(), Some(WINDOWS_MANUAL_NOTE));
        assert!(WINDOWS_MANUAL_NOTE.contains("Updates for Windows are manual for now"));
    }

    #[test]
    fn linux_status_keeps_the_in_app_install_and_other_platforms_do_not() {
        let value = release_json("v0.3.9", "aswattha-0.3.9-x86_64.AppImage", "notes");
        let release = parse_release(&value).unwrap();
        let settings = AppSettings::default();
        let appimage = Path::new("/tmp/x.AppImage");
        let linux = status_on(&release, "0.3.6", &settings, 1, Some(appimage), "linux");
        assert!(linux.can_install);
        assert_eq!(linux.note, None);
        assert_eq!(linux.platform, "linux");
        let mac = status_on(&release, "0.3.6", &settings, 1, None, "macos");
        assert!(!mac.can_install);
        assert_eq!(mac.note.as_deref(), Some(LINUX_ONLY_NOTE));
        assert_eq!(can_self_install(), platform() == "linux");
        assert_eq!(platform(), std::env::consts::OS);
    }
}
