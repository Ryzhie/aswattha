//! W115 — Input · Reddit: the subreddits a person follows, their top posts of
//! the week as a feed, one post on a paper page, and a shelf of posts kept in
//! the vault at `.aswattha/input/reddit.json`.
//!
//! Reddit's public listing JSON is read with the app's plain descriptive
//! User-Agent — no login, no API key, no telemetry. When Reddit refuses
//! (rate limit, blocked, offline) the caller gets one plain line, never a
//! stack trace. X/Twitter is not here: its API is paid.

use std::path::{Path, PathBuf};
use std::time::Duration;

use aswattha_core::ulid::now_ms;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::essays::http_get;
use crate::{AppError, AppResult, AppState};

pub const REDDIT_SCHEMA: u32 = 1;

const LISTING_TIMEOUT: Duration = Duration::from_secs(25);
const LISTING_LIMIT: u32 = 50;

/// Where listings are read from: Reddit's own public JSON. A self-hosted
/// mirror (or a local fixture, for the built-app check) can be named with
/// ASWATTHA_REDDIT_BASE.
pub fn listing_base() -> String {
    std::env::var("ASWATTHA_REDDIT_BASE")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://www.reddit.com".to_string())
}

fn default_schema() -> u32 {
    REDDIT_SCHEMA
}

/// A subreddit the person follows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedditSub {
    pub id: String,
    /// The subreddit's name without `r/` (lower-case).
    pub name: String,
    /// `r/askphilosophy`, as the surface shows it.
    pub display: String,
    /// What the person typed to add it.
    #[serde(default)]
    pub input: String,
    pub added_at: i64,
    #[serde(default)]
    pub last_refreshed_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

/// One post in the feed: the listing's own data, kept with what the person
/// made of it (read, and the one line of what they want from it).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedditPost {
    pub id: String,
    pub reddit_id: String,
    pub subreddit_id: String,
    pub subreddit: String,
    pub title: String,
    pub author: String,
    /// The thread's address on reddit.com.
    pub url: String,
    /// For a link post: where it points. Empty for a self post.
    #[serde(default)]
    pub link_url: Option<String>,
    /// The post's own text (markdown, as Reddit carries it). Empty for a link post.
    #[serde(default)]
    pub self_text: String,
    #[serde(default)]
    pub score: i64,
    #[serde(default)]
    pub comments: i64,
    /// When it was posted, epoch seconds.
    #[serde(default)]
    pub created_ts: i64,
    #[serde(default)]
    pub flair: Option<String>,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub intent: Option<String>,
    #[serde(default)]
    pub saved: bool,
    pub fetched_at: i64,
}

/// A post kept on the shelf: title, subreddit, url, text and the one line of
/// what the person wants from it — self-contained, so it reads offline.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedditSaved {
    pub id: String,
    #[serde(default)]
    pub reddit_id: String,
    pub subreddit: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    pub url: String,
    #[serde(default)]
    pub link_url: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub intent: Option<String>,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub score: i64,
    #[serde(default)]
    pub comments: i64,
    #[serde(default)]
    pub created_ts: i64,
    pub saved_at: i64,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedditState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub subreddits: Vec<RedditSub>,
    #[serde(default)]
    pub posts: Vec<RedditPost>,
    #[serde(default)]
    pub saved: Vec<RedditSaved>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RefreshResult {
    pub subreddit_id: String,
    pub name: String,
    pub fetched: usize,
    pub added: usize,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedditRefresh {
    pub state: RedditState,
    pub results: Vec<RefreshResult>,
}

// ----- what was typed ------------------------------------------------------

/// Turn what the person typed — `r/askphilosophy`, `askphilosophy`, or a
/// pasted link — into the subreddit's name.
pub fn normalize_subreddit(input: &str) -> Result<String, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Type a subreddit — for example r/askphilosophy.".to_string());
    }
    let after_scheme = raw.split_once("://").map(|(_, r)| r).unwrap_or(raw);
    let segments: Vec<&str> = after_scheme
        .split(['/', '#', '?'])
        .filter(|s| !s.is_empty())
        .collect();
    let mut candidate = "";
    for (i, seg) in segments.iter().enumerate() {
        if seg.eq_ignore_ascii_case("r") {
            if let Some(next) = segments.get(i + 1) {
                candidate = next;
                break;
            }
        }
    }
    if candidate.is_empty() {
        candidate = segments
            .iter()
            .find(|s| !s.contains('.') && !s.contains(':'))
            .copied()
            .unwrap_or("");
    }
    let name = candidate.trim().trim_start_matches('@').to_ascii_lowercase();
    let valid = (2..=21).contains(&name.len())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !valid {
        return Err("That is not a subreddit name — try r/askphilosophy.".to_string());
    }
    Ok(name)
}

pub fn listing_url(name: &str) -> String {
    format!(
        "{}/r/{}/top.json?t=week&limit={LISTING_LIMIT}&raw_json=1",
        listing_base(),
        name
    )
}

// ----- the listing ---------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
struct Listing {
    #[serde(default)]
    data: ListingData,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct ListingData {
    #[serde(default)]
    children: Vec<Child>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct Child {
    #[serde(default)]
    data: PostData,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct PostData {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    subreddit: Option<String>,
    #[serde(default)]
    score: Option<i64>,
    #[serde(default)]
    num_comments: Option<i64>,
    #[serde(default)]
    created_utc: Option<f64>,
    #[serde(default)]
    permalink: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    selftext: Option<String>,
    #[serde(default)]
    is_self: Option<bool>,
    #[serde(default)]
    stickied: Option<bool>,
    #[serde(default)]
    link_flair_text: Option<String>,
    #[serde(default)]
    removed_by_category: Option<String>,
}

/// One post read from a listing JSON, before it becomes a `RedditPost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPost {
    pub reddit_id: String,
    pub subreddit: String,
    pub title: String,
    pub author: String,
    pub url: String,
    pub link_url: Option<String>,
    pub self_text: String,
    pub score: i64,
    pub comments: i64,
    pub created_ts: i64,
    pub flair: Option<String>,
}

/// Read Reddit's listing JSON (the `top.json` / `hot.json` shape) into posts.
/// Pinned and removed posts are left out. Anything that is not a listing —
/// an HTML block page, a `{"message": "Forbidden"}` refusal — is one plain
/// line.
pub fn parse_listing(json: &str, fallback_sub: &str) -> Result<Vec<ParsedPost>, String> {
    let value: serde_json::Value = match serde_json::from_str(json) {
        Ok(v) => v,
        Err(_) => {
            return Err(
                "Reddit refused the request — its public listing blocked this connection right now. Try again in a little while.".to_string(),
            )
        }
    };
    let Some(data) = value.get("data") else {
        return Err("Reddit refused the listing — that subreddit may be private or blocked.".to_string());
    };
    let listing: Listing = match serde_json::from_value(serde_json::json!({ "data": data })) {
        Ok(l) => l,
        Err(_) => return Err("Reddit answered, but not with a listing — try again in a little while.".to_string()),
    };
    let mut out: Vec<ParsedPost> = Vec::new();
    for child in listing.data.children {
        let p = child.data;
        if p.stickied.unwrap_or(false) || p.removed_by_category.is_some() {
            continue;
        }
        let id = p.id.as_deref().unwrap_or("").trim().to_string();
        let title = p.title.as_deref().unwrap_or("").trim().to_string();
        if title.is_empty() || id.is_empty() {
            continue;
        }
        if out.iter().any(|x| x.reddit_id == id) {
            continue;
        }
        let raw_sub = p.subreddit.as_deref().unwrap_or("").trim().to_ascii_lowercase();
        let subreddit = if raw_sub.is_empty() { fallback_sub.to_string() } else { raw_sub };
        let permalink = p.permalink.as_deref().unwrap_or("").trim();
        let url = if permalink.is_empty() {
            format!("https://www.reddit.com/r/{subreddit}/comments/{id}/")
        } else {
            format!("https://www.reddit.com{permalink}")
        };
        let out_url = p.url.as_deref().unwrap_or("").trim();
        let link_url = if !p.is_self.unwrap_or(false) && !out_url.is_empty() && out_url != url {
            Some(out_url.to_string())
        } else {
            None
        };
        let self_text = p.selftext.as_deref().unwrap_or("").trim().to_string();
        out.push(ParsedPost {
            reddit_id: id,
            subreddit,
            title,
            author: p.author.as_deref().unwrap_or("").trim().to_string(),
            url,
            link_url,
            self_text,
            score: p.score.unwrap_or(0),
            comments: p.num_comments.unwrap_or(0),
            created_ts: p.created_utc.unwrap_or(0.0) as i64,
            flair: p.link_flair_text.filter(|f| !f.trim().is_empty()),
        });
    }
    Ok(out)
}

/// One plain sentence for a failed listing fetch — never a raw error.
pub fn listing_error(name: &str, message: &str) -> String {
    let m = message.to_ascii_lowercase();
    if m.contains("404") {
        return format!("There is no subreddit called r/{name}.");
    }
    if m.contains("429") {
        return "Reddit is rate-limiting requests right now — try again in a little while.".to_string();
    }
    if m.contains("403") {
        return "Reddit refused the request (HTTP 403) — its public listing is blocking this connection right now.".to_string();
    }
    if m.contains("could not reach") || m.contains("could not find that site") || m.contains("could not read") {
        return "Could not reach Reddit — check the connection, then try again.".to_string();
    }
    message.to_string()
}

/// Fetch one subreddit's top posts of the week from Reddit's public JSON.
pub fn fetch_listing(name: &str) -> Result<Vec<ParsedPost>, String> {
    let url = listing_url(name);
    let body = http_get(&url, "application/json", LISTING_TIMEOUT).map_err(|e| listing_error(name, &e))?;
    parse_listing(&body, name)
}

// ----- the store -----------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("input").join("reddit.json")
}

pub fn load_state(root: &Path) -> RedditState {
    let path = store_path(root);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return RedditState {
            schema: REDDIT_SCHEMA,
            subreddits: Vec::new(),
            posts: Vec::new(),
            saved: Vec::new(),
        };
    };
    match serde_json::from_str::<RedditState>(&text) {
        Ok(mut state) => {
            state.schema = REDDIT_SCHEMA;
            state
        }
        Err(_) => RedditState {
            schema: REDDIT_SCHEMA,
            subreddits: Vec::new(),
            posts: Vec::new(),
            saved: Vec::new(),
        },
    }
}

pub fn save_state(root: &Path, state: &RedditState) -> Result<(), String> {
    let path = store_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not make {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(state).map_err(|e| format!("Could not encode the shelf: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

fn short_hash(key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    let digest = hasher.finalize();
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn subreddit_id(name: &str) -> String {
    format!("rsub_{}", short_hash(name))
}

fn post_id(subreddit: &str, reddit_id: &str) -> String {
    format!("rd_{}", short_hash(&format!("{subreddit}/{reddit_id}")))
}

fn to_post(parsed: ParsedPost, sub_id: &str, now: i64) -> RedditPost {
    let id = post_id(&parsed.subreddit, &parsed.reddit_id);
    RedditPost {
        id,
        reddit_id: parsed.reddit_id,
        subreddit_id: sub_id.to_string(),
        subreddit: parsed.subreddit,
        title: parsed.title,
        author: parsed.author,
        url: parsed.url,
        link_url: parsed.link_url,
        self_text: parsed.self_text,
        score: parsed.score,
        comments: parsed.comments,
        created_ts: parsed.created_ts,
        flair: parsed.flair,
        read: false,
        intent: None,
        saved: false,
        fetched_at: now,
    }
}

/// Put one subreddit's fresh listing into the state, keeping what the person
/// already marked on the posts that are still there. Returns how many posts
/// were new.
fn merge_listing(state: &mut RedditState, sub: &RedditSub, parsed: Vec<ParsedPost>, now: i64) -> usize {
    let before: Vec<String> = state
        .posts
        .iter()
        .filter(|p| p.subreddit_id == sub.id)
        .map(|p| p.id.clone())
        .collect();
    let mut fresh: Vec<RedditPost> = Vec::new();
    for p in parsed {
        let mut post = to_post(p, &sub.id, now);
        if let Some(old) = state.posts.iter().find(|x| x.id == post.id) {
            post.read = old.read;
            post.intent = old.intent.clone();
            post.saved = old.saved;
        }
        fresh.push(post);
    }
    let added = fresh.iter().filter(|p| !before.contains(&p.id)).count();
    state.posts.retain(|p| p.subreddit_id != sub.id);
    state.posts.extend(fresh);
    added
}

fn refresh_sub(state: &mut RedditState, sub_id: &str, name: &str) -> RefreshResult {
    let now = now_ms();
    match fetch_listing(name) {
        Ok(parsed) => {
            let fetched = parsed.len();
            let sub = state
                .subreddits
                .iter_mut()
                .find(|s| s.id == sub_id)
                .expect("subreddit was just found");
            sub.last_refreshed_at = Some(now);
            sub.last_error = None;
            let sub_snapshot = sub.clone();
            let added = merge_listing(state, &sub_snapshot, parsed, now);
            RefreshResult {
                subreddit_id: sub_id.to_string(),
                name: name.to_string(),
                fetched,
                added,
                error: None,
            }
        }
        Err(e) => {
            if let Some(sub) = state.subreddits.iter_mut().find(|s| s.id == sub_id) {
                sub.last_error = Some(e.clone());
            }
            RefreshResult {
                subreddit_id: sub_id.to_string(),
                name: name.to_string(),
                fetched: 0,
                added: 0,
                error: Some(e),
            }
        }
    }
}

// ----- the shelf and the lists ---------------------------------------------

/// Keep a post from the feed on the shelf (or refresh the copy already
/// there, keeping its line for what you want from it).
pub fn save_post(root: &Path, id: &str) -> Result<RedditState, String> {
    let mut state = load_state(root);
    let now = now_ms();
    let Some(post) = state.posts.iter().find(|p| p.id == id).cloned() else {
        let already = state.saved.iter().any(|s| s.id == id);
        return if already {
            Err("That post is already on your shelf.".to_string())
        } else {
            Err("That post is no longer in the feed — refresh the subreddit and open it again.".to_string())
        };
    };
    match state.saved.iter_mut().find(|s| s.id == id) {
        Some(existing) => {
            existing.title = post.title.clone();
            existing.subreddit = post.subreddit.clone();
            existing.author = post.author.clone();
            existing.url = post.url.clone();
            existing.link_url = post.link_url.clone();
            existing.text = post.self_text.clone();
            existing.score = post.score;
            existing.comments = post.comments;
            existing.updated_at = Some(now);
        }
        None => state.saved.insert(
            0,
            RedditSaved {
                id: id.to_string(),
                reddit_id: post.reddit_id.clone(),
                subreddit: post.subreddit.clone(),
                title: post.title.clone(),
                author: post.author.clone(),
                url: post.url.clone(),
                link_url: post.link_url.clone(),
                text: post.self_text.clone(),
                intent: post.intent.clone(),
                read: post.read,
                score: post.score,
                comments: post.comments,
                created_ts: post.created_ts,
                saved_at: now,
                updated_at: None,
            },
        ),
    }
    if let Some(p) = state.posts.iter_mut().find(|p| p.id == id) {
        p.saved = true;
    }
    save_state(root, &state)?;
    Ok(state)
}

pub fn remove_saved(root: &Path, id: &str) -> Result<RedditState, String> {
    let mut state = load_state(root);
    state.saved.retain(|s| s.id != id);
    if let Some(p) = state.posts.iter_mut().find(|p| p.id == id) {
        p.saved = false;
    }
    save_state(root, &state)?;
    Ok(state)
}

/// One line of what the person wants from a post — kept on the feed post and
/// on the shelf copy when it is there.
pub fn set_intent(root: &Path, id: &str, intent: Option<&str>) -> Result<RedditState, String> {
    let mut state = load_state(root);
    let next = intent.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let mut found = false;
    if let Some(p) = state.posts.iter_mut().find(|p| p.id == id) {
        p.intent = next.clone();
        found = true;
    }
    if let Some(s) = state.saved.iter_mut().find(|s| s.id == id) {
        s.intent = next;
        s.updated_at = Some(now_ms());
        found = true;
    }
    if !found {
        return Err("That post is no longer here — refresh the subreddit.".to_string());
    }
    save_state(root, &state)?;
    Ok(state)
}

/// Read mark, on the feed post and on the shelf copy when it is there.
pub fn set_read(root: &Path, id: &str, read: bool) -> Result<RedditState, String> {
    let mut state = load_state(root);
    let mut found = false;
    if let Some(p) = state.posts.iter_mut().find(|p| p.id == id) {
        p.read = read;
        found = true;
    }
    if let Some(s) = state.saved.iter_mut().find(|s| s.id == id) {
        s.read = read;
        s.updated_at = Some(now_ms());
        found = true;
    }
    if !found {
        return Err("That post is no longer here — refresh the subreddit.".to_string());
    }
    save_state(root, &state)?;
    Ok(state)
}

// ----- AppState ------------------------------------------------------------

impl AppState {
    fn reddit_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn reddit_state(&self) -> AppResult<RedditState> {
        Ok(load_state(&self.reddit_root()?))
    }

    /// Add a subreddit, fetched now — so it is only added when its listing
    /// actually answered.
    pub fn reddit_add_subreddit(&self, input: &str) -> AppResult<RedditState> {
        let root = self.reddit_root()?;
        let name = normalize_subreddit(input).map_err(AppError::Invalid)?;
        let parsed = fetch_listing(&name).map_err(AppError::Invalid)?;
        let now = now_ms();
        let mut state = load_state(&root);
        let id = subreddit_id(&name);
        let sub = match state.subreddits.iter_mut().find(|s| s.id == id) {
            Some(s) => {
                s.input = input.trim().to_string();
                s.last_refreshed_at = Some(now);
                s.last_error = None;
                s.clone()
            }
            None => {
                let s = RedditSub {
                    id: id.clone(),
                    name: name.clone(),
                    display: format!("r/{name}"),
                    input: input.trim().to_string(),
                    added_at: now,
                    last_refreshed_at: Some(now),
                    last_error: None,
                };
                state.subreddits.push(s.clone());
                s
            }
        };
        merge_listing(&mut state, &sub, parsed, now);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Drop a subreddit and its feed posts. Posts kept on the shelf stay.
    pub fn reddit_remove_subreddit(&self, id: &str) -> AppResult<RedditState> {
        let root = self.reddit_root()?;
        let mut state = load_state(&root);
        state.subreddits.retain(|s| s.id != id);
        state.posts.retain(|p| p.subreddit_id != id);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Refresh every subreddit (or one): fetch its week's top posts, merge
    /// them in, and keep what is already there when a fetch fails.
    pub fn reddit_refresh(&self, subreddit: Option<String>) -> AppResult<RedditRefresh> {
        let root = self.reddit_root()?;
        let mut state = load_state(&root);
        let targets: Vec<(String, String)> = state
            .subreddits
            .iter()
            .filter(|s| match &subreddit {
                Some(want) => &s.id == want || &s.name == want,
                None => true,
            })
            .map(|s| (s.id.clone(), s.name.clone()))
            .collect();
        let mut results = Vec::new();
        for (id, name) in targets {
            results.push(refresh_sub(&mut state, &id, &name));
        }
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(RedditRefresh { state, results })
    }

    pub fn reddit_save(&self, id: &str) -> AppResult<RedditState> {
        save_post(&self.reddit_root()?, id).map_err(AppError::Invalid)
    }

    pub fn reddit_remove_saved(&self, id: &str) -> AppResult<RedditState> {
        remove_saved(&self.reddit_root()?, id).map_err(AppError::Invalid)
    }

    pub fn reddit_set_intent(&self, id: &str, intent: Option<&str>) -> AppResult<RedditState> {
        set_intent(&self.reddit_root()?, id, intent).map_err(AppError::Invalid)
    }

    pub fn reddit_set_read(&self, id: &str, read: bool) -> AppResult<RedditState> {
        set_read(&self.reddit_root()?, id, read).map_err(AppError::Invalid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aswattha-reddit-{tag}-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const LISTING_FIXTURE: &str = r#"{
      "kind": "Listing",
      "data": {
        "after": "t3_ccc333",
        "children": [
          { "kind": "t3", "data": {
              "id": "aaa111",
              "title": "Is there a good argument for moral realism that does not assume it?",
              "author": "ada_example",
              "subreddit": "askphilosophy",
              "score": 231,
              "num_comments": 48,
              "created_utc": 1767225600.0,
              "permalink": "/r/askphilosophy/comments/aaa111/is_there_a_good_argument_for_moral_realism/",
              "url": "https://www.reddit.com/r/askphilosophy/comments/aaa111/is_there_a_good_argument_for_moral_realism/",
              "selftext": "I keep running into the same loop.\n\nAny argument seems to assume what it sets out to prove.",
              "is_self": true,
              "stickied": false,
              "link_flair_text": "Ethics"
          }},
          { "kind": "t3", "data": {
              "id": "bbb222",
              "title": "On the value of reading Aristotle slowly",
              "author": "grace_h",
              "subreddit": "askphilosophy",
              "score": 57,
              "num_comments": 9,
              "created_utc": 1767139200.0,
              "permalink": "/r/askphilosophy/comments/bbb222/on_the_value_of_reading_aristotle_slowly/",
              "url": "https://example.org/aristotle-slowly",
              "selftext": "",
              "is_self": false,
              "stickied": false
          }},
          { "kind": "t3", "data": {
              "id": "pin000",
              "title": "Open Discussion Thread",
              "author": "AutoModerator",
              "subreddit": "askphilosophy",
              "score": 1,
              "num_comments": 120,
              "created_utc": 1767225600.0,
              "permalink": "/r/askphilosophy/comments/pin000/open_discussion_thread/",
              "url": "https://www.reddit.com/r/askphilosophy/comments/pin000/open_discussion_thread/",
              "selftext": "Welcome to the open discussion thread.",
              "is_self": true,
              "stickied": true
          }},
          { "kind": "t3", "data": {
              "id": "rmv000",
              "title": "[removed]",
              "author": null,
              "subreddit": "askphilosophy",
              "score": 1,
              "num_comments": 0,
              "created_utc": 1767225600.0,
              "permalink": "/r/askphilosophy/comments/rmv000/removed/",
              "url": "https://www.reddit.com/r/askphilosophy/comments/rmv000/removed/",
              "selftext": "",
              "is_self": true,
              "stickied": false,
              "removed_by_category": "moderator"
          }},
          { "kind": "t3", "data": {
              "id": "aaa111",
              "title": "Is there a good argument for moral realism that does not assume it?",
              "author": "ada_example",
              "subreddit": "askphilosophy",
              "score": 231,
              "num_comments": 48,
              "created_utc": 1767225600.0,
              "permalink": "/r/askphilosophy/comments/aaa111/is_there_a_good_argument_for_moral_realism/",
              "url": "https://www.reddit.com/r/askphilosophy/comments/aaa111/is_there_a_good_argument_for_moral_realism/",
              "selftext": "I keep running into the same loop.\n\nAny argument seems to assume what it sets out to prove.",
              "is_self": true,
              "stickied": false
          }}
        ]
      }
    }"#;

    #[test]
    fn subreddits_are_read_from_what_was_typed() {
        assert_eq!(normalize_subreddit("r/askphilosophy").unwrap(), "askphilosophy");
        assert_eq!(normalize_subreddit("  AskPhilosophy ").unwrap(), "askphilosophy");
        assert_eq!(normalize_subreddit("askphilosophy").unwrap(), "askphilosophy");
        assert_eq!(normalize_subreddit("/r/askphilosophy/").unwrap(), "askphilosophy");
        assert_eq!(
            normalize_subreddit("https://www.reddit.com/r/askphilosophy/top.json?t=week").unwrap(),
            "askphilosophy"
        );
        assert_eq!(normalize_subreddit("reddit.com/r/Stoicism").unwrap(), "stoicism");
        assert!(normalize_subreddit("").is_err());
        assert!(normalize_subreddit("r/").is_err());
        assert!(normalize_subreddit("a subreddit with spaces").is_err());
        assert!(normalize_subreddit("https://www.reddit.com/").is_err());
        assert!(normalize_subreddit("r/nope!").is_err());
    }

    #[test]
    fn a_listing_reads_into_posts() {
        let posts = parse_listing(LISTING_FIXTURE, "askphilosophy").unwrap();
        assert_eq!(posts.len(), 2, "pinned and removed posts are left out");
        let a = &posts[0];
        assert_eq!(a.reddit_id, "aaa111");
        assert_eq!(a.title, "Is there a good argument for moral realism that does not assume it?");
        assert_eq!(a.author, "ada_example");
        assert_eq!(a.subreddit, "askphilosophy");
        assert_eq!(a.score, 231);
        assert_eq!(a.comments, 48);
        assert_eq!(a.created_ts, 1767225600);
        assert_eq!(
            a.url,
            "https://www.reddit.com/r/askphilosophy/comments/aaa111/is_there_a_good_argument_for_moral_realism/"
        );
        assert!(a.link_url.is_none());
        assert!(a.self_text.starts_with("I keep running into the same loop."));
        assert_eq!(a.flair.as_deref(), Some("Ethics"));

        let b = &posts[1];
        assert_eq!(b.title, "On the value of reading Aristotle slowly");
        assert_eq!(b.link_url.as_deref(), Some("https://example.org/aristotle-slowly"));
        assert_eq!(b.self_text, "");
    }

    #[test]
    fn a_block_page_or_refusal_is_one_plain_line() {
        let html = "<!DOCTYPE html><html><body>You've been blocked by network security.</body></html>";
        let err = parse_listing(html, "askphilosophy").unwrap_err();
        assert!(err.contains("Reddit refused the request"), "{err}");
        assert!(!err.contains('<'));
        let refused = r#"{"message": "Forbidden", "error": 403}"#;
        let err = parse_listing(refused, "askphilosophy").unwrap_err();
        assert!(err.contains("may be private or blocked"), "{err}");
        assert_eq!(
            listing_error("askphilosophy", "the page was not found (HTTP 404)"),
            "There is no subreddit called r/askphilosophy."
        );
        assert!(listing_error("x", "the site is rate-limiting requests right now (HTTP 429) — try again in a little while")
            .contains("rate-limiting"));
        assert!(listing_error("x", "the site refused the fetch (HTTP 403)").contains("HTTP 403"));
        assert!(listing_error("x", "could not reach the site — check the connection (dns)").contains("Could not reach Reddit"));
    }

    fn seed_state(dir: &Path, posts: Vec<RedditPost>) -> RedditSub {
        let now = now_ms();
        let sub = RedditSub {
            id: subreddit_id("askphilosophy"),
            name: "askphilosophy".into(),
            display: "r/askphilosophy".into(),
            input: "r/askphilosophy".into(),
            added_at: now,
            last_refreshed_at: Some(now),
            last_error: None,
        };
        let state = RedditState {
            schema: REDDIT_SCHEMA,
            subreddits: vec![sub.clone()],
            posts,
            saved: Vec::new(),
        };
        save_state(dir, &state).unwrap();
        sub
    }

    #[test]
    fn the_shelf_keeps_text_intent_and_read_and_deletes() {
        let dir = temp_dir("shelf");
        let parsed = parse_listing(LISTING_FIXTURE, "askphilosophy").unwrap();
        let sub = seed_state(
            &dir,
            vec![
                to_post(parsed[0].clone(), &subreddit_id("askphilosophy"), now_ms()),
                to_post(parsed[1].clone(), &subreddit_id("askphilosophy"), now_ms()),
            ],
        );
        assert_eq!(sub.name, "askphilosophy");
        assert!(store_path(&dir).exists());

        let state = load_state(&dir);
        let post = &state.posts[0];
        let id = post.id.clone();

        let state = set_intent(&dir, &id, Some("  what makes a moral claim true  ")).unwrap();
        assert_eq!(state.posts[0].intent.as_deref(), Some("what makes a moral claim true"));

        let state = save_post(&dir, &id).unwrap();
        assert_eq!(state.saved.len(), 1);
        assert_eq!(state.saved[0].title, post.title);
        assert_eq!(state.saved[0].subreddit, "askphilosophy");
        assert_eq!(state.saved[0].url, post.url);
        assert!(state.saved[0].text.starts_with("I keep running into the same loop."));
        assert_eq!(state.saved[0].intent.as_deref(), Some("what makes a moral claim true"));
        assert!(state.posts[0].saved);

        let state = set_read(&dir, &id, true).unwrap();
        assert!(state.posts[0].read);
        assert!(state.saved[0].read);

        // Saving again refreshes the copy and keeps the line.
        let state = save_post(&dir, &id).unwrap();
        assert_eq!(state.saved.len(), 1);
        assert_eq!(state.saved[0].intent.as_deref(), Some("what makes a moral claim true"));
        assert!(save_post(&dir, &id).is_ok());
        assert!(save_post(&dir, "rd_missing").unwrap_err().contains("no longer in the feed"));

        let state = remove_saved(&dir, &id).unwrap();
        assert!(state.saved.is_empty());
        assert!(state.posts[0].read, "the read mark stays on the feed post");
        assert!(!state.posts[0].saved);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_store_falls_back_to_empty() {
        let dir = temp_dir("corrupt");
        std::fs::create_dir_all(dir.join(".aswattha").join("input")).unwrap();
        std::fs::write(store_path(&dir), "{ not json").unwrap();
        let state = load_state(&dir);
        assert!(state.subreddits.is_empty());
        assert!(state.posts.is_empty());
        assert!(state.saved.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_fresh_listing_keeps_the_marks_on_posts_that_are_still_there() {
        let dir = temp_dir("merge");
        let parsed = parse_listing(LISTING_FIXTURE, "askphilosophy").unwrap();
        let sub = seed_state(
            &dir,
            vec![
                to_post(parsed[0].clone(), &subreddit_id("askphilosophy"), now_ms()),
                to_post(parsed[1].clone(), &subreddit_id("askphilosophy"), now_ms()),
            ],
        );
        let mut state = load_state(&dir);
        let keep_id = state.posts[0].id.clone();
        state.posts[0].read = true;
        state.posts[0].intent = Some("the moral realist's move".into());
        state.posts[0].saved = true;

        // A fresh listing with one new post and one of the old ones gone.
        let mut fresh = parse_listing(LISTING_FIXTURE, "askphilosophy").unwrap();
        fresh.remove(1);
        let next = ParsedPost {
            reddit_id: "ddd444".into(),
            subreddit: "askphilosophy".into(),
            title: "A brand new question".into(),
            author: "new_person".into(),
            url: "https://www.reddit.com/r/askphilosophy/comments/ddd444/a_brand_new_question/".into(),
            link_url: None,
            self_text: "New text.".into(),
            score: 12,
            comments: 1,
            created_ts: 1767312000,
            flair: None,
        };
        fresh.insert(0, next);
        let added = merge_listing(&mut state, &sub, fresh, now_ms());
        assert_eq!(added, 1);
        assert_eq!(state.posts.len(), 2, "the removed post is gone, the new one is here");
        let kept = state.posts.iter().find(|p| p.id == keep_id).unwrap();
        assert!(kept.read);
        assert_eq!(kept.intent.as_deref(), Some("the moral realist's move"));
        assert!(kept.saved);
        assert!(state.posts.iter().any(|p| p.title == "A brand new question"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn live_listing_reads_real_posts() {
        let posts = fetch_listing("askphilosophy").expect("live listing");
        assert!(!posts.is_empty());
        for p in &posts {
            assert!(!p.title.is_empty());
            assert!(p.url.starts_with("https://www.reddit.com/r/"));
        }
    }
}
