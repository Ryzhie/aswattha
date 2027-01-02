//! Local practice loops: claim / wager / highlight returns, blind recall,
//! collisions, and "which arrow did I not have?".
//!
//! Everything here works offline with no AI: deterministic matching, self
//! grading, and a record of every verdict. Every suggestion is a proposal
//! and each accept / modify / reject / not-now verdict is persisted in
//! `<vault>/.aswattha/practice.json`.

use std::fs;
use std::path::{Path, PathBuf};

use aswattha_core::ulid::{new_prefixed, now_ms};
use serde::{Deserialize, Serialize};

fn default_version() -> u32 {
    1
}

pub const ATTEMPT_KINDS: [&str; 6] = [
    "claim_return",
    "wager_return",
    "highlight_return",
    "blind_recall",
    "collision",
    "which_arrow",
];

pub const VERDICTS: [&str; 4] = ["accepted", "modified", "rejected", "not_now"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Highlight {
    pub id: String,
    pub note_id: String,
    pub note_title: String,
    pub quote: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_return_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attempt {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrow: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coverage: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Judgement {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub proposal: String,
    pub verdict: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollisionDismissal {
    pub a: String,
    pub b: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PracticeStore {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub highlights: Vec<Highlight>,
    #[serde(default)]
    pub attempts: Vec<Attempt>,
    #[serde(default)]
    pub judgements: Vec<Judgement>,
    #[serde(default)]
    pub dismissed_collisions: Vec<CollisionDismissal>,
}

impl Default for PracticeStore {
    fn default() -> Self {
        Self {
            version: default_version(),
            highlights: Vec::new(),
            attempts: Vec::new(),
            judgements: Vec::new(),
            dismissed_collisions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AttemptInput {
    pub kind: String,
    #[serde(default)]
    pub note_id: Option<String>,
    #[serde(default)]
    pub note_title: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub grade: Option<String>,
    #[serde(default)]
    pub arrow: Option<String>,
    #[serde(default)]
    pub coverage: Option<f64>,
    #[serde(default)]
    pub confidence: Option<u8>,
    #[serde(default)]
    pub highlight_id: Option<String>,
    #[serde(default)]
    pub target_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct JudgementInput {
    pub kind: String,
    #[serde(default)]
    pub target: Option<String>,
    pub proposal: String,
    pub verdict: String,
    #[serde(default)]
    pub note: Option<String>,
}

pub fn practice_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".aswattha").join("practice.json")
}

fn invalid(msg: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, msg)
}

pub fn load(vault_root: &Path) -> std::io::Result<PracticeStore> {
    let path = practice_path(vault_root);
    if !path.exists() {
        return Ok(PracticeStore::default());
    }
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(PracticeStore::default());
    }
    serde_json::from_str(&raw).map_err(std::io::Error::other)
}

pub fn save(vault_root: &Path, store: &PracticeStore) -> std::io::Result<()> {
    let path = practice_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(store).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn add_highlight(
    vault_root: &Path,
    note_id: &str,
    note_title: &str,
    quote: &str,
) -> std::io::Result<Highlight> {
    let quote = quote.trim();
    if quote.is_empty() {
        return Err(invalid("a highlight needs a passage"));
    }
    let mut store = load(vault_root)?;
    if let Some(existing) = store
        .highlights
        .iter()
        .find(|h| h.note_id == note_id && h.quote == quote)
    {
        return Ok(existing.clone());
    }
    let highlight = Highlight {
        id: new_prefixed("hlt_"),
        note_id: note_id.to_string(),
        note_title: note_title.to_string(),
        quote: quote.to_string(),
        created_at: now_ms(),
        verdict: None,
        last_return_at: None,
    };
    store.highlights.push(highlight.clone());
    save(vault_root, &store)?;
    Ok(highlight)
}

pub fn remove_highlight(vault_root: &Path, id: &str) -> std::io::Result<bool> {
    let mut store = load(vault_root)?;
    let before = store.highlights.len();
    store.highlights.retain(|h| h.id != id);
    if store.highlights.len() == before {
        return Ok(false);
    }
    save(vault_root, &store)?;
    Ok(true)
}

pub fn set_highlight_verdict(
    vault_root: &Path,
    id: &str,
    verdict: &str,
) -> std::io::Result<Option<Highlight>> {
    if !matches!(verdict, "still_true" | "changed_mind") {
        return Err(invalid(&format!("unknown highlight verdict: {verdict}")));
    }
    let mut store = load(vault_root)?;
    let Some(h) = store.highlights.iter_mut().find(|h| h.id == id) else {
        return Ok(None);
    };
    h.verdict = Some(verdict.to_string());
    h.last_return_at = Some(now_ms());
    let updated = h.clone();
    save(vault_root, &store)?;
    Ok(Some(updated))
}

pub fn record_attempt(vault_root: &Path, input: AttemptInput) -> std::io::Result<Attempt> {
    if !ATTEMPT_KINDS.contains(&input.kind.as_str()) {
        return Err(invalid(&format!("unknown practice loop: {}", input.kind)));
    }
    if let Some(c) = input.confidence {
        if !(1..=5).contains(&c) {
            return Err(invalid("confidence is 1 to 5"));
        }
    }
    let mut store = load(vault_root)?;
    let attempt = Attempt {
        id: new_prefixed("att_"),
        kind: input.kind,
        note_id: input.note_id.filter(|s| !s.trim().is_empty()),
        note_title: input.note_title.filter(|s| !s.trim().is_empty()),
        prompt: input.prompt.filter(|s| !s.trim().is_empty()),
        answer: input.answer.filter(|s| !s.trim().is_empty()),
        grade: input.grade.filter(|s| !s.trim().is_empty()),
        arrow: input.arrow.filter(|s| !s.trim().is_empty()),
        coverage: input.coverage,
        confidence: input.confidence,
        highlight_id: input.highlight_id.filter(|s| !s.trim().is_empty()),
        target_id: input.target_id.filter(|s| !s.trim().is_empty()),
        created_at: now_ms(),
    };
    if let Some(hid) = &attempt.highlight_id {
        if let Some(h) = store.highlights.iter_mut().find(|h| &h.id == hid) {
            h.last_return_at = Some(attempt.created_at);
            if let Some(g) = attempt.grade.as_deref() {
                if matches!(g, "still_true" | "changed_mind") {
                    h.verdict = Some(g.to_string());
                }
            }
        }
    }
    store.attempts.push(attempt.clone());
    save(vault_root, &store)?;
    Ok(attempt)
}

pub fn record_judgement(vault_root: &Path, input: JudgementInput) -> std::io::Result<Judgement> {
    if input.kind.trim().is_empty() {
        return Err(invalid("a judgement needs a kind"));
    }
    if input.proposal.trim().is_empty() {
        return Err(invalid("a judgement needs a proposal"));
    }
    if !VERDICTS.contains(&input.verdict.as_str()) {
        return Err(invalid(&format!("unknown verdict: {}", input.verdict)));
    }
    let mut store = load(vault_root)?;
    let judgement = Judgement {
        id: new_prefixed("jdg_"),
        kind: input.kind.trim().to_string(),
        target: input.target.filter(|s| !s.trim().is_empty()),
        proposal: input.proposal.trim().to_string(),
        verdict: input.verdict,
        note: input.note.filter(|s| !s.trim().is_empty()),
        created_at: now_ms(),
    };
    store.judgements.push(judgement.clone());
    save(vault_root, &store)?;
    Ok(judgement)
}

pub fn dismiss_collision(vault_root: &Path, a: &str, b: &str) -> std::io::Result<()> {
    if a.trim().is_empty() || b.trim().is_empty() || a == b {
        return Err(invalid("a collision needs two different notes"));
    }
    let (a, b) = if a <= b { (a, b) } else { (b, a) };
    let mut store = load(vault_root)?;
    if !store
        .dismissed_collisions
        .iter()
        .any(|d| d.a == a && d.b == b)
    {
        store.dismissed_collisions.push(CollisionDismissal {
            a: a.to_string(),
            b: b.to_string(),
            at: now_ms(),
        });
        save(vault_root, &store)?;
    }
    Ok(())
}

/// Whether a note has passed a spaced Return in Practice (a confirmed or
/// modified claim/wager return, or a blind recall graded unchanged).
pub fn return_passed(store: &PracticeStore, note_id: &str) -> bool {
    store.attempts.iter().any(|a| {
        a.note_id.as_deref() == Some(note_id)
            && match a.kind.as_str() {
                "claim_return" | "wager_return" => {
                    matches!(a.grade.as_deref(), Some("confirmed" | "modified"))
                }
                "blind_recall" => matches!(a.grade.as_deref(), Some("unchanged")),
                _ => false,
            }
    })
}

// ----- W109: questions as their own object ----------------------------------

pub use aswattha_core::practice::{
    GeneratedQuestion, Grade, NewQuestion, Question, QuestionAttempt, QuestionSource,
    QuestionStore, SourceBlock,
};

/// What to make questions from: one stream (a note), a folder of them, or a
/// concept (its member notes).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuestionScope {
    /// `note` | `folder` | `concept`
    pub kind: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestionGeneration {
    pub scope: QuestionScope,
    pub note_count: usize,
    pub candidates: Vec<GeneratedQuestion>,
}

const MAX_GENERATED: usize = 60;

pub fn question_note_ids(vault: &mut aswattha_core::Vault, scope: &QuestionScope) -> Result<Vec<String>, aswattha_core::AswatthaError> {
    use aswattha_core::AswatthaError;
    match scope.kind.as_str() {
        "note" => {
            let id = vault.resolve_note_id(&scope.value)?;
            Ok(vec![id])
        }
        "folder" => {
            let folder = scope
                .value
                .trim()
                .trim_matches('/')
                .trim_start_matches("notes/")
                .to_string();
            let notes = vault.list_notes()?;
            Ok(notes
                .into_iter()
                .filter(|n| {
                    let rel = n.path.strip_prefix("notes/").unwrap_or(&n.path);
                    folder.is_empty()
                        || rel.starts_with(&format!("{folder}/"))
                        || rel == folder
                })
                .map(|n| n.id)
                .collect())
        }
        "concept" => {
            let wanted = scope.value.trim();
            let concepts = vault.concepts()?;
            let concept = concepts
                .into_iter()
                .find(|c| c.id == wanted || c.name.eq_ignore_ascii_case(wanted))
                .ok_or_else(|| AswatthaError::ConceptNotFound(wanted.to_string()))?;
            Ok(concept.members)
        }
        other => Err(AswatthaError::InvalidArgument(format!(
            "unknown question scope: {other}"
        ))),
    }
}

/// Deterministically derive candidate questions from the notes in `scope`,
/// dropping anything already asked or dismissed before.
pub fn generate_questions(
    vault: &mut aswattha_core::Vault,
    scope: &QuestionScope,
) -> Result<QuestionGeneration, aswattha_core::AswatthaError> {
    let ids = question_note_ids(vault, scope)?;
    let store = aswattha_core::practice::load_questions(vault.root())?;
    let mut candidates = Vec::new();
    for id in &ids {
        let view = vault.read_note(id)?;
        let blocks: Vec<SourceBlock> = view
            .blocks
            .iter()
            .map(|b| SourceBlock {
                id: b.id.clone(),
                kind: b.kind,
                text: b.text.clone(),
            })
            .collect();
        candidates.extend(aswattha_core::practice::generate_from_blocks(
            &view.note.id,
            &view.note.title,
            &blocks,
        ));
        if candidates.len() >= MAX_GENERATED {
            break;
        }
    }
    candidates.truncate(MAX_GENERATED);
    let candidates = aswattha_core::practice::filter_candidates(&store, candidates);
    Ok(QuestionGeneration {
        scope: scope.clone(),
        note_count: ids.len(),
        candidates,
    })
}
