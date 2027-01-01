//! W55 — optional cloud tier: Gemini.
//!
//! Nothing here runs on its own. The local engine is the baseline and stays
//! complete without a key; this module only fires when the person presses a
//! button that says what will be sent, caches the answer in the derived
//! index so the same note is never sent twice, counts calls per day for the
//! free tier, and turns a 429 into a plain message the UI can fall back from.

use serde::{Deserialize, Serialize};
use serde_json::json;

use aswattha_core::Vault;

use crate::{AppError, AppResult, AppSettings};

pub const GEMINI_MODEL: &str = "gemini-2.5-flash";
const ENDPOINT: &str = "https://generativelanguage.googleapis.com/v1beta/models";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeminiStatus {
    pub configured: bool,
    pub model: String,
    pub calls_today: usize,
    pub cached: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeminiTags {
    pub note_id: String,
    pub tags: Vec<String>,
    /// `cache` (already answered for this note content) or `gemini`.
    pub source: String,
    pub sent_chars: usize,
}

pub fn status(vault: &Vault, settings: &AppSettings) -> AppResult<GeminiStatus> {
    Ok(GeminiStatus {
        configured: !settings.gemini_api_key.trim().is_empty(),
        model: GEMINI_MODEL.to_string(),
        calls_today: vault.ai_usage_today()?,
        cached: vault.ai_cache_entries()?,
    })
}

/// Ask Gemini for up to three tags for one note. Only the note's title and
/// the first ~4,000 characters of its body leave the machine.
pub fn suggest_tags(
    vault: &mut Vault,
    settings: &AppSettings,
    note_id: &str,
) -> AppResult<GeminiTags> {
    let key = settings.gemini_api_key.trim().to_string();
    if key.is_empty() {
        return Err(AppError::Invalid(
            "Gemini is not configured — the local engine is used instead".into(),
        ));
    }
    let Some((title, body, hash)) = vault.note_text_hash(note_id)? else {
        return Err(AppError::Invalid(format!("note not found: {note_id}")));
    };
    let cache_key = format!("tags:{GEMINI_MODEL}:{note_id}:{hash}");
    if let Some(cached) = vault.ai_cache_get(&cache_key)? {
        if let Ok(tags) = serde_json::from_str::<Vec<String>>(&cached) {
            return Ok(GeminiTags {
                note_id: note_id.to_string(),
                tags,
                source: "cache".into(),
                sent_chars: 0,
            });
        }
    }
    let excerpt: String = body.chars().take(4000).collect();
    let prompt = format!(
        "Give up to three short lowercase topic tags for this note. One or two words each, no punctuation. Reply as JSON: {{\"tags\": [\"...\"]}}.\n\nTitle: {title}\n\n{excerpt}"
    );
    let sent_chars = prompt.chars().count();
    let url = format!("{ENDPOINT}/{GEMINI_MODEL}:generateContent");
    let payload = json!({
        "contents": [{ "parts": [{ "text": prompt }] }],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 128,
            "responseMimeType": "application/json"
        }
    });
    let resp = ureq::post(&url)
        .header("x-goog-api-key", &key)
        .header("content-type", "application/json")
        .send_json(&payload);
    let resp = match resp {
        Ok(r) => r,
        Err(ureq::Error::StatusCode(429)) => {
            return Err(AppError::Invalid(
                "Gemini rate limit reached — local suggestions still work".into(),
            ))
        }
        Err(e) => {
            return Err(AppError::Invalid(format!(
                "Gemini request failed — local suggestions still work ({e})"
            )))
        }
    };
    let value: serde_json::Value = resp
        .into_body()
        .read_json()
        .map_err(|e| AppError::Invalid(format!("Gemini reply unreadable: {e}")))?;
    let text = value["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .unwrap_or("");
    let tags = parse_tags(text);
    if tags.is_empty() {
        return Err(AppError::Invalid(
            "Gemini returned no tags — local suggestions still work".into(),
        ));
    }
    let encoded = serde_json::to_string(&tags)?;
    vault.ai_cache_put(&cache_key, "tags", Some(note_id), &encoded)?;
    vault.ai_usage_bump()?;
    Ok(GeminiTags {
        note_id: note_id.to_string(),
        tags,
        source: "gemini".into(),
        sent_chars,
    })
}

fn push_tag(out: &mut Vec<String>, t: &str) {
    let t = t.trim().trim_matches('"').trim_start_matches('#').to_lowercase();
    if !t.is_empty() && t.len() <= 40 && !out.contains(&t) {
        out.push(t);
    }
}

fn parse_tags(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(text.trim()) {
        if let Some(arr) = v.get("tags").and_then(|t| t.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push_tag(&mut out, s);
                }
            }
        }
    }
    if out.is_empty() {
        for part in text.split([',', '\n']) {
            push_tag(&mut out, part.trim_matches(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-'));
        }
    }
    out.truncate(3);
    out
}

#[cfg(test)]
mod tests {
    use super::parse_tags;

    #[test]
    fn parses_json_and_plain_lists() {
        assert_eq!(
            parse_tags("{\"tags\": [\"Calculus\", \"#chain rule\"]}"),
            vec!["calculus".to_string(), "chain rule".to_string()]
        );
        assert_eq!(
            parse_tags("integration, area, calculus"),
            vec!["integration".to_string(), "area".to_string(), "calculus".to_string()]
        );
    }
}
