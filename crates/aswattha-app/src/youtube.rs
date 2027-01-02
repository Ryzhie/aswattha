//! W107 — Input · YouTube: reference channels → recent videos → transcript →
//! quote into a stream.
//!
//! The channel list and the videos fetched from them live in the vault at
//! `.aswattha/input/youtube.json`; transcripts are cached per video under
//! `.aswattha/input/transcripts/<video_id>.json`. Fetching is done by yt-dlp
//! on the machine: `--flat-playlist --dump-json` for a channel's videos (no
//! media is downloaded) and `--write-auto-subs --sub-format vtt` for the
//! transcript. Nothing is fetched until the person asks for it.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use aswattha_core::ulid::now_ms;
use serde::{Deserialize, Serialize};

use crate::{AppError, AppResult, AppState};

pub const YOUTUBE_SCHEMA: u32 = 1;

const CHANNEL_LIMIT: &str = "40";
const FETCH_TIMEOUT: Duration = Duration::from_secs(90);
const TRANSCRIPT_TIMEOUT: Duration = Duration::from_secs(120);

fn default_schema() -> u32 {
    YOUTUBE_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YouTubeChannel {
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub handle: Option<String>,
    pub added_at: i64,
    #[serde(default)]
    pub last_refreshed_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YTVideo {
    pub id: String,
    pub title: String,
    pub channel_id: String,
    #[serde(default)]
    pub channel_name: String,
    /// `YYYY-MM-DD` when YouTube gave an exact (or approximate) date.
    #[serde(default)]
    pub published: Option<String>,
    /// Seconds since the epoch for the same date, for sorting.
    #[serde(default)]
    pub published_ts: Option<i64>,
    #[serde(default)]
    pub duration_s: u64,
    #[serde(default)]
    pub views: u64,
    /// What the person wants from this video, in their own line.
    #[serde(default)]
    pub intent: Option<String>,
    #[serde(default)]
    pub watched: bool,
    pub added_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct YouTubeState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub channels: Vec<YouTubeChannel>,
    #[serde(default)]
    pub videos: Vec<YTVideo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshChannelResult {
    pub channel_id: String,
    pub name: String,
    pub fetched: usize,
    pub added: usize,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YouTubeRefresh {
    pub state: YouTubeState,
    pub results: Vec<RefreshChannelResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YTSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YTTranscript {
    pub video_id: String,
    #[serde(default)]
    pub lang: String,
    pub fetched_at: i64,
    pub segments: Vec<YTSegment>,
}

// ----- storage -------------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("youtube.json")
}

pub fn transcripts_dir(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("transcripts")
}

fn transcript_path(root: &Path, video_id: &str) -> PathBuf {
    transcripts_dir(root).join(format!("{video_id}.json"))
}

pub fn load_state(root: &Path) -> YouTubeState {
    let mut state: YouTubeState = std::fs::read_to_string(store_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if state.schema == 0 {
        state.schema = YOUTUBE_SCHEMA;
    }
    state
}

pub fn save_state(root: &Path, state: &YouTubeState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn load_cached_transcript(root: &Path, video_id: &str) -> Option<YTTranscript> {
    let text = std::fs::read_to_string(transcript_path(root, video_id)).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_transcript(root: &Path, transcript: &YTTranscript) -> Result<(), String> {
    let dir = transcripts_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let path = transcript_path(root, &transcript.video_id);
    let text = serde_json::to_string(transcript).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

// ----- channel input -------------------------------------------------------

/// Turn what the person pasted (a channel link, an @handle or a channel id)
/// into the channel's `/videos` URL. Plain, non-youtube links are refused.
pub fn normalize_channel_url(input: &str) -> Result<String, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Paste a channel link, @handle or channel id.".into());
    }
    if raw.starts_with('@') {
        let handle = raw.split_whitespace().next().unwrap_or(raw).trim_end_matches('/');
        return Ok(format!("https://www.youtube.com/{handle}/videos"));
    }
    if raw.starts_with("UC")
        && raw.len() >= 20
        && raw.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Ok(format!("https://www.youtube.com/channel/{raw}/videos"));
    }
    let lower = raw.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(format!("“{raw}” is not a YouTube channel link, @handle or channel id."));
    }
    if !(lower.contains("youtube.com") || lower.contains("youtu.be")) {
        return Err("That link is not a YouTube channel.".into());
    }
    let without_query = raw.split(['?', '#']).next().unwrap_or(raw).trim_end_matches('/');
    let after_host = match without_query.find("youtube.com/") {
        Some(i) => &without_query[i + "youtube.com/".len()..],
        None => return Err("That link is not a YouTube channel.".into()),
    };
    let segs: Vec<&str> = after_host.split('/').filter(|s| !s.is_empty()).collect();
    if let Some(handle) = segs.iter().find(|s| s.starts_with('@')) {
        return Ok(format!("https://www.youtube.com/{handle}/videos"));
    }
    if let Some(i) = segs.iter().position(|s| *s == "channel") {
        if let Some(id) = segs.get(i + 1) {
            return Ok(format!("https://www.youtube.com/channel/{id}/videos"));
        }
    }
    if let Some(i) = segs.iter().position(|s| *s == "c" || *s == "user") {
        if let Some(name) = segs.get(i + 1) {
            return Ok(format!("https://www.youtube.com/{}/{name}/videos", segs[i]));
        }
    }
    Ok(format!("https://www.youtube.com/{}/videos", segs.join("/")))
}

fn channel_id_from_url(url: &str) -> String {
    let after = match url.find("youtube.com/") {
        Some(i) => &url[i + "youtube.com/".len()..],
        None => url,
    };
    let segs: Vec<&str> = after.split('/').filter(|s| !s.is_empty()).collect();
    if let Some(i) = segs.iter().position(|s| *s == "channel") {
        if let Some(id) = segs.get(i + 1) {
            return (*id).to_string();
        }
    }
    if let Some(handle) = segs.iter().find(|s| s.starts_with('@')) {
        return (*handle).to_string();
    }
    url.to_string()
}

// ----- yt-dlp --------------------------------------------------------------

struct CmdOut {
    ok: bool,
    stdout: String,
    stderr: String,
}

fn run_yt_dlp(args: &[String], timeout: Duration) -> Result<CmdOut, String> {
    let mut cmd = Command::new("yt-dlp");
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "yt-dlp is not installed on this machine.".to_string()
        } else {
            format!("Could not run yt-dlp: {e}")
        }
    })?;
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(p) = out_pipe.as_mut() {
            let _ = p.read_to_string(&mut s);
        }
        s
    });
    let err_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(p) = err_pipe.as_mut() {
            let _ = p.read_to_string(&mut s);
        }
        s
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("yt-dlp failed: {e}"));
            }
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    let Some(st) = status else {
        return Err(format!("yt-dlp took longer than {}s — try again.", timeout.as_secs()));
    };
    Ok(CmdOut {
        ok: st.success(),
        stdout,
        stderr,
    })
}

fn one_line_error(stderr: &str) -> String {
    let line = stderr
        .lines()
        .map(str::trim)
        .rev()
        .find(|l| !l.is_empty() && l.starts_with("ERROR"))
        .or_else(|| stderr.lines().map(str::trim).rev().find(|l| !l.is_empty()))
        .unwrap_or("yt-dlp failed");
    line.trim_start_matches("ERROR:").trim().to_string()
}

struct ChannelFetch {
    channel_id: Option<String>,
    channel_name: Option<String>,
    handle: Option<String>,
    videos: Vec<FetchedVideo>,
}

struct FetchedVideo {
    id: String,
    title: String,
    published: Option<String>,
    published_ts: Option<i64>,
    duration_s: u64,
    views: u64,
}

fn iso_date(raw: &str) -> Option<String> {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() != 8 {
        return None;
    }
    Some(format!("{}-{}-{}", &digits[0..4], &digits[4..6], &digits[6..8]))
}

fn fetch_channel(url: &str) -> Result<ChannelFetch, String> {
    let args = vec![
        "--flat-playlist".to_string(),
        "--dump-json".to_string(),
        "--playlist-end".to_string(),
        CHANNEL_LIMIT.to_string(),
        "--no-warnings".to_string(),
        "--extractor-args".to_string(),
        "youtubetab:approximate_date".to_string(),
        url.to_string(),
    ];
    let out = run_yt_dlp(&args, FETCH_TIMEOUT)?;
    if out.stdout.trim().is_empty() {
        let msg = one_line_error(&out.stderr);
        return Err(if msg.is_empty() {
            "YouTube returned no videos for that channel.".to_string()
        } else {
            msg
        });
    }
    let mut channel_id: Option<String> = None;
    let mut channel_name: Option<String> = None;
    let mut handle: Option<String> = None;
    let mut videos = Vec::new();
    for line in out.stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(id) = v.get("id").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) else {
            continue;
        };
        if channel_id.is_none() {
            channel_id = v
                .get("playlist_channel_id")
                .and_then(|x| x.as_str())
                .map(str::to_string);
        }
        if channel_name.is_none() {
            channel_name = v
                .get("playlist_channel")
                .and_then(|x| x.as_str())
                .or_else(|| v.get("playlist_uploader").and_then(|x| x.as_str()))
                .map(str::to_string);
        }
        if handle.is_none() {
            handle = v
                .get("playlist_uploader_id")
                .and_then(|x| x.as_str())
                .filter(|s| s.starts_with('@'))
                .map(str::to_string);
        }
        let published = v
            .get("upload_date")
            .and_then(|x| x.as_str())
            .and_then(iso_date);
        let published_ts = v.get("timestamp").and_then(|x| x.as_i64());
        videos.push(FetchedVideo {
            id: id.to_string(),
            title: v
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("Untitled")
                .to_string(),
            published,
            published_ts,
            duration_s: v.get("duration").and_then(|x| x.as_u64()).unwrap_or(0),
            views: v.get("view_count").and_then(|x| x.as_u64()).unwrap_or(0),
        });
    }
    if videos.is_empty() && !out.ok {
        return Err(one_line_error(&out.stderr));
    }
    Ok(ChannelFetch {
        channel_id,
        channel_name,
        handle,
        videos,
    })
}

// ----- transcripts ---------------------------------------------------------

fn parse_vtt_ts(raw: &str) -> Option<u64> {
    let parts: Vec<&str> = raw.trim().split(':').collect();
    if parts.len() < 2 {
        return None;
    }
    let (h, m, s) = match parts.len() {
        3 => (parts[0], parts[1], parts[2]),
        2 => ("0", parts[0], parts[1]),
        _ => return None,
    };
    let (sec, ms) = match s.split_once('.') {
        Some((a, b)) => (a, b),
        None => (s, "0"),
    };
    let h: u64 = h.parse().ok()?;
    let m: u64 = m.parse().ok()?;
    let sec: u64 = sec.parse().ok()?;
    let ms: u64 = {
        let digits: String = ms.chars().filter(|c| c.is_ascii_digit()).take(3).collect();
        let padded = format!("{digits:0<3}");
        padded[..3].parse().ok()?
    };
    Some((h * 3600 + m * 60 + sec) * 1000 + ms)
}

fn strip_tags(line: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in line.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn ends_sentence(text: &str) -> bool {
    let t = text.trim_end_matches(['"', '\'', ')', ']', '”', '’']);
    t.ends_with('.') || t.ends_with('!') || t.ends_with('?')
}

/// Parse a YouTube VTT subtitle file into timed sentence units. Auto-generated
/// captions roll (each cue repeats the previous line and adds the next), so a
/// line identical to the one just taken is skipped, then consecutive lines are
/// joined until a sentence ends (or the run gets too long to read as one).
pub fn parse_vtt(text: &str) -> Vec<YTSegment> {
    let mut lines: Vec<(u64, u64, String)> = Vec::new();
    let mut last: Option<String> = None;
    let mut block: Vec<&str> = Vec::new();
    let mut push_block = |block: &mut Vec<&str>, last: &mut Option<String>| {
        if block.is_empty() {
            return;
        }
        if let Some(i) = block.iter().position(|l| l.contains("-->")) {
            let times: Vec<&str> = block[i].split("-->").collect();
            if times.len() == 2 {
                let start = parse_vtt_ts(times[0].split_whitespace().last().unwrap_or(""));
                let end_raw = times[1].split_whitespace().next().unwrap_or("");
                let end = parse_vtt_ts(end_raw);
                if let (Some(start), Some(end)) = (start, end) {
                    for raw in &block[i + 1..] {
                        let cleaned = collapse_ws(&strip_tags(raw));
                        if cleaned.is_empty() {
                            continue;
                        }
                        if last.as_deref() == Some(cleaned.as_str()) {
                            continue;
                        }
                        *last = Some(cleaned.clone());
                        lines.push((start, end.max(start), cleaned));
                    }
                }
            }
        }
        block.clear();
    };
    for line in text.lines() {
        if line.is_empty() {
            push_block(&mut block, &mut last);
        } else {
            block.push(line);
        }
    }
    push_block(&mut block, &mut last);

    let mut out: Vec<YTSegment> = Vec::new();
    let mut cur: Option<YTSegment> = None;
    for (start, end, text) in lines {
        match cur.as_mut() {
            Some(seg) => {
                seg.text.push(' ');
                seg.text.push_str(&text);
                seg.end_ms = end.max(seg.start_ms);
            }
            None => {
                cur = Some(YTSegment {
                    start_ms: start,
                    end_ms: end,
                    text,
                });
            }
        }
        let done = cur
            .as_ref()
            .map(|s| ends_sentence(&s.text) || s.text.len() >= 240)
            .unwrap_or(false);
        if done {
            if let Some(seg) = cur.take() {
                out.push(seg);
            }
        }
    }
    if let Some(seg) = cur.take() {
        out.push(seg);
    }
    out
}

fn clean_lang(filename: &str, video_id: &str) -> String {
    let stem = filename.trim_end_matches(".vtt");
    let rest = stem.strip_prefix(video_id).unwrap_or(stem).trim_start_matches('.');
    if rest.is_empty() {
        "en".into()
    } else {
        rest.to_string()
    }
}

fn fetch_transcript(video_id: &str) -> Result<YTTranscript, String> {
    let dir = std::env::temp_dir().join(format!("aswattha-yt-{}-{}", std::process::id(), now_ms()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create a temp folder: {e}"))?;
    let out_tpl = dir.join("%(id)s.%(ext)s");
    let args = vec![
        "--skip-download".to_string(),
        "--write-auto-subs".to_string(),
        "--sub-langs".to_string(),
        "en.*,en".to_string(),
        "--sub-format".to_string(),
        "vtt".to_string(),
        "--no-warnings".to_string(),
        "-o".to_string(),
        out_tpl.display().to_string(),
        format!("https://www.youtube.com/watch?v={video_id}"),
    ];
    let out = run_yt_dlp(&args, TRANSCRIPT_TIMEOUT);
    let result = out.and_then(|o| {
        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.path())
                    .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("vtt"))
                    .collect()
            })
            .unwrap_or_default();
        if files.is_empty() {
            return Err(if o.ok {
                "No transcript is available for this video.".to_string()
            } else {
                let msg = one_line_error(&o.stderr);
                if msg.contains("subtitles") || msg.contains("There are no") {
                    "No transcript is available for this video.".to_string()
                } else {
                    msg
                }
            });
        }
        // Prefer the original English track, then English proper, then any English.
        let name_of = |p: &Path| p.file_name().and_then(|x| x.to_str()).unwrap_or("").to_string();
        files.sort_by_key(|p| {
            let n = name_of(p);
            if n == format!("{video_id}.en-orig.vtt") {
                0
            } else if n == format!("{video_id}.en.vtt") {
                1
            } else {
                2
            }
        });
        let file = files.first().cloned().unwrap();
        let raw = std::fs::read_to_string(&file).map_err(|e| format!("Could not read the transcript: {e}"))?;
        let segments = parse_vtt(&raw);
        if segments.is_empty() {
            return Err("No transcript is available for this video.".to_string());
        }
        Ok(YTTranscript {
            video_id: video_id.to_string(),
            lang: clean_lang(&name_of(&file), video_id),
            fetched_at: now_ms(),
            segments,
        })
    });
    let _ = std::fs::remove_dir_all(&dir);
    result
}

// ----- state transitions ---------------------------------------------------

fn upsert_videos(state: &mut YouTubeState, channel: &YouTubeChannel, fetched: &[FetchedVideo], now: i64) -> usize {
    let mut added = 0;
    for f in fetched {
        if let Some(existing) = state.videos.iter_mut().find(|v| v.id == f.id) {
            existing.title = f.title.clone();
            existing.channel_id = channel.id.clone();
            existing.channel_name = channel.name.clone();
            if f.published.is_some() {
                existing.published = f.published.clone();
            }
            if f.published_ts.is_some() {
                existing.published_ts = f.published_ts;
            }
            if f.duration_s > 0 {
                existing.duration_s = f.duration_s;
            }
            if f.views > 0 {
                existing.views = f.views;
            }
            existing.updated_at = now;
        } else {
            state.videos.push(YTVideo {
                id: f.id.clone(),
                title: f.title.clone(),
                channel_id: channel.id.clone(),
                channel_name: channel.name.clone(),
                published: f.published.clone(),
                published_ts: f.published_ts,
                duration_s: f.duration_s,
                views: f.views,
                intent: None,
                watched: false,
                added_at: now,
                updated_at: now,
            });
            added += 1;
        }
    }
    added
}

impl AppState {
    fn youtube_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn youtube_state(&self) -> AppResult<YouTubeState> {
        Ok(load_state(&self.youtube_root()?))
    }

    /// Add a reference channel: fetch its recent videos now, so the channel is
    /// only added when YouTube actually answered.
    pub fn youtube_add_channel(&self, input: &str) -> AppResult<YouTubeState> {
        let root = self.youtube_root()?;
        let url = normalize_channel_url(input).map_err(AppError::Invalid)?;
        let fetch = fetch_channel(&url).map_err(AppError::Invalid)?;
        let now = now_ms();
        let mut state = load_state(&root);
        let id = fetch
            .channel_id
            .clone()
            .unwrap_or_else(|| channel_id_from_url(&url));
        let name = fetch
            .channel_name
            .clone()
            .or_else(|| fetch.handle.clone())
            .unwrap_or_else(|| id.clone());
        let idx = state.channels.iter().position(|c| c.id == id || c.url == url);
        let channel = match idx {
            Some(i) => {
                let c = &mut state.channels[i];
                c.url = url.clone();
                c.name = name.clone();
                if fetch.handle.is_some() {
                    c.handle = fetch.handle.clone();
                }
                c.last_refreshed_at = Some(now);
                c.last_error = None;
                c.clone()
            }
            None => {
                let c = YouTubeChannel {
                    id: id.clone(),
                    url: url.clone(),
                    name: name.clone(),
                    handle: fetch.handle.clone(),
                    added_at: now,
                    last_refreshed_at: Some(now),
                    last_error: None,
                };
                state.channels.push(c.clone());
                c
            }
        };
        upsert_videos(&mut state, &channel, &fetch.videos, now);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn youtube_remove_channel(&self, channel_id: &str) -> AppResult<YouTubeState> {
        let root = self.youtube_root()?;
        let mut state = load_state(&root);
        state.channels.retain(|c| c.id != channel_id);
        state.videos.retain(|v| v.channel_id != channel_id);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Refresh every channel (or one): fetch the recent list, merge the new
    /// videos in, keep everything already there when a fetch fails.
    pub fn youtube_refresh(&self, channel_id: Option<String>) -> AppResult<YouTubeRefresh> {
        let root = self.youtube_root()?;
        let now = now_ms();
        let snapshot = load_state(&root);
        let targets: Vec<YouTubeChannel> = snapshot
            .channels
            .iter()
            .filter(|c| channel_id.as_deref().map(|id| id == c.id).unwrap_or(true))
            .cloned()
            .collect();
        let mut results = Vec::new();
        let mut updates: Vec<(String, Result<ChannelFetch, String>)> = Vec::new();
        for c in &targets {
            let fetched = fetch_channel(&c.url);
            results.push(RefreshChannelResult {
                channel_id: c.id.clone(),
                name: c.name.clone(),
                fetched: fetched.as_ref().map(|f| f.videos.len()).unwrap_or(0),
                added: 0,
                error: fetched.as_ref().err().cloned(),
            });
            updates.push((c.id.clone(), fetched));
        }
        let mut state = load_state(&root);
        for (idx, (cid, fetched)) in updates.into_iter().enumerate() {
            let Some(channel) = state.channels.iter_mut().find(|c| c.id == cid) else {
                continue;
            };
            match fetched {
                Ok(f) => {
                    if let Some(name) = f.channel_name {
                        channel.name = name;
                    }
                    channel.last_refreshed_at = Some(now);
                    channel.last_error = None;
                    let ch = channel.clone();
                    let added = upsert_videos(&mut state, &ch, &f.videos, now);
                    if let Some(r) = results.get_mut(idx) {
                        r.added = added;
                        r.name = ch.name;
                    }
                }
                Err(e) => {
                    channel.last_error = Some(e);
                }
            }
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(YouTubeRefresh { state, results })
    }

    /// The transcript of a video, fetched once and cached in the vault.
    pub fn youtube_transcript(&self, video_id: &str) -> AppResult<YTTranscript> {
        let root = self.youtube_root()?;
        let id = video_id.trim();
        if id.is_empty() {
            return Err(AppError::Invalid("a video id is required".into()));
        }
        if let Some(cached) = load_cached_transcript(&root, id) {
            return Ok(cached);
        }
        let transcript = fetch_transcript(id).map_err(AppError::Invalid)?;
        let _ = save_transcript(&root, &transcript);
        Ok(transcript)
    }

    pub fn youtube_set_intent(&self, video_id: &str, intent: Option<&str>) -> AppResult<YTVideo> {
        let root = self.youtube_root()?;
        let mut state = load_state(&root);
        let next = intent
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_ms();
        let video = state
            .videos
            .iter_mut()
            .find(|v| v.id == video_id)
            .ok_or_else(|| AppError::Invalid(format!("video not found: {video_id}")))?;
        video.intent = next;
        video.updated_at = now;
        let out = video.clone();
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(out)
    }

    pub fn youtube_set_watched(&self, video_id: &str, watched: bool) -> AppResult<YTVideo> {
        let root = self.youtube_root()?;
        let mut state = load_state(&root);
        let now = now_ms();
        let video = state
            .videos
            .iter_mut()
            .find(|v| v.id == video_id)
            .ok_or_else(|| AppError::Invalid(format!("video not found: {video_id}")))?;
        video.watched = watched;
        video.updated_at = now;
        let out = video.clone();
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_input_normalises_links_handles_and_ids() {
        assert_eq!(
            normalize_channel_url("https://www.youtube.com/@3blue1brown/videos").unwrap(),
            "https://www.youtube.com/@3blue1brown/videos"
        );
        assert_eq!(
            normalize_channel_url("https://www.youtube.com/@3blue1brown").unwrap(),
            "https://www.youtube.com/@3blue1brown/videos"
        );
        assert_eq!(
            normalize_channel_url("@veritasium").unwrap(),
            "https://www.youtube.com/@veritasium/videos"
        );
        assert_eq!(
            normalize_channel_url("https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw/featured").unwrap(),
            "https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw/videos"
        );
        assert_eq!(
            normalize_channel_url("UCYO_jab_esuFRV4b17AJtAw").unwrap(),
            "https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw/videos"
        );
        assert!(normalize_channel_url("https://vimeo.com/someone").is_err());
        assert!(normalize_channel_url("   ").is_err());
    }

    #[test]
    fn vtt_rolling_captions_become_sentence_units() {
        let vtt = "WEBVTT\nKind: captions\nLanguage: en\n\n\
00:00:00.140 --> 00:00:01.530 align:start position:0%\n \nThroughout<00:00:00.460><c> this</c><00:00:00.620><c> year,</c><00:00:00.820><c> I've</c><00:00:01.020><c> been</c><00:00:01.220><c> posting</c>\n\n\
00:00:01.530 --> 00:00:01.540 align:start position:0%\nThroughout this year, I've been posting\n \n\n\
00:00:01.540 --> 00:00:02.930 align:start position:0%\nThroughout this year, I've been posting\nmonthly<00:00:01.860><c> puzzles</c><00:00:02.420><c> as</c><00:00:02.580><c> part</c><00:00:02.740><c> of</c><00:00:02.820><c> a</c>\n\n\
00:00:02.930 --> 00:00:02.940 align:start position:0%\nmonthly puzzles as part of a\n \n\n\
00:00:02.940 --> 00:00:04.570 align:start position:0%\nmonthly puzzles as part of a\ncollaboration<00:00:03.580><c> with</c><00:00:03.860><c> MoMath</c>.\n";
        let segs = parse_vtt(vtt);
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].start_ms, 140);
        assert_eq!(segs[0].end_ms, 4570);
        assert_eq!(
            segs[0].text,
            "Throughout this year, I've been posting monthly puzzles as part of a collaboration with MoMath."
        );
    }

    /// Live check against YouTube (manual: `--ignored --nocapture`). Proves the
    /// yt-dlp listing and the caption fetch still answer in this machine's
    /// environment; the gate never runs it.
    #[test]
    #[ignore]
    fn live_fetch_channel_and_transcript() {
        let url = normalize_channel_url("@3blue1brown").unwrap();
        let ch = fetch_channel(&url).expect("channel fetch");
        assert!(ch.videos.len() >= 5, "expected recent videos");
        assert!(ch.channel_name.is_some());
        let first = &ch.videos[0];
        eprintln!("channel {:?} videos {} first {:?} {:?}", ch.channel_name, ch.videos.len(), first.title, first.published);
        let t = fetch_transcript(&first.id).expect("transcript fetch");
        assert!(t.segments.len() > 5);
        eprintln!("transcript segments {} first {:?}", t.segments.len(), t.segments[0]);
    }

    #[test]
    fn store_round_trips_and_keeps_intent_and_watched() {
        let dir = std::env::temp_dir().join(format!("aswattha-yt-test-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = YouTubeState::default();
        state.channels.push(YouTubeChannel {
            id: "UC1".into(),
            url: "https://www.youtube.com/channel/UC1/videos".into(),
            name: "Test".into(),
            handle: None,
            added_at: 1,
            last_refreshed_at: None,
            last_error: None,
        });
        state.videos.push(YTVideo {
            id: "abc".into(),
            title: "One".into(),
            channel_id: "UC1".into(),
            channel_name: "Test".into(),
            published: Some("2026-12-20".into()),
            published_ts: Some(1_797_724_800),
            duration_s: 100,
            views: 5,
            intent: Some("how the proof works".into()),
            watched: true,
            added_at: 1,
            updated_at: 1,
        });
        save_state(&dir, &state).unwrap();
        let back = load_state(&dir);
        assert_eq!(back.schema, YOUTUBE_SCHEMA);
        assert_eq!(back.channels.len(), 1);
        assert_eq!(back.videos[0].intent.as_deref(), Some("how the proof works"));
        assert!(back.videos[0].watched);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
