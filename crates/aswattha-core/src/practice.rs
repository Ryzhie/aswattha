//! W109 — Practice: questions as their own object.
//!
//! A question is not a note: it is a prompt, an optional answer or mark
//! scheme, a topic, where it came from (manual, generated, imported), a
//! difficulty, the attempts made against it (date, self-grade, seconds) and
//! a spaced-repetition schedule derived from the streak and the last grade.
//! Questions live in `<vault>/.aswattha/practice/questions.json`.
//!
//! The generator is deterministic and local: no model is called. It reads a
//! note's blocks (definitions, claims, questions and plain statements) and
//! turns each into one or two prompts the person can accept or dismiss.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AswatthaError, Result};
use crate::model::BlockKind;
use crate::ulid::new_prefixed;

pub const QUESTIONS_SCHEMA: u32 = 1;
pub const MAX_QUESTIONS_PER_NOTE: usize = 5;

/// Days until the next review after a pass, indexed by the new streak.
pub const INTERVALS_DAYS: [u32; 6] = [1, 3, 7, 16, 35, 75];
const DAY_MS: i64 = 86_400_000;
const HALF_DAY_MS: i64 = DAY_MS / 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuestionSource {
    #[default]
    Manual,
    Generated,
    Imported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Grade {
    Pass,
    Part,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionAttempt {
    /// Milliseconds since the epoch.
    pub at: i64,
    pub grade: Grade,
    #[serde(default)]
    pub seconds: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark_scheme: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub source: QuestionSource,
    /// 1 (gentle) … 5 (hard).
    #[serde(default = "default_difficulty")]
    pub difficulty: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub streak: u32,
    /// Milliseconds since the epoch when this question is next due.
    #[serde(default)]
    pub next_due: i64,
    #[serde(default)]
    pub attempts: Vec<QuestionAttempt>,
}

fn default_difficulty() -> u8 {
    3
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NewQuestion {
    pub prompt: String,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub mark_scheme: Option<String>,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub source: QuestionSource,
    #[serde(default)]
    pub difficulty: Option<u8>,
    #[serde(default)]
    pub note_id: Option<String>,
    #[serde(default)]
    pub note_title: Option<String>,
    #[serde(default)]
    pub block_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionStore {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub questions: Vec<Question>,
    /// Candidate keys the person dismissed; never proposed again.
    #[serde(default)]
    pub dismissed: Vec<String>,
}

fn default_schema() -> u32 {
    QUESTIONS_SCHEMA
}

impl Default for QuestionStore {
    fn default() -> Self {
        Self {
            schema: QUESTIONS_SCHEMA,
            questions: Vec::new(),
            dismissed: Vec::new(),
        }
    }
}

// ----- storage --------------------------------------------------------------

pub fn questions_path(root: &Path) -> PathBuf {
    root.join(".aswattha")
        .join("practice")
        .join("questions.json")
}

pub fn load_questions(root: &Path) -> Result<QuestionStore> {
    let path = questions_path(root);
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(QuestionStore::default()),
        Err(e) => return Err(e.into()),
    };
    let mut store: QuestionStore = serde_json::from_str(&raw).unwrap_or_default();
    if store.schema == 0 {
        store.schema = QUESTIONS_SCHEMA;
    }
    Ok(store)
}

pub fn save_questions(root: &Path, store: &QuestionStore) -> Result<()> {
    let path = questions_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string_pretty(store)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

// ----- scheduling -----------------------------------------------------------

/// Days until the next review after a pass, from the streak it reaches.
pub fn interval_days(streak: u32) -> u32 {
    if streak == 0 {
        return 0;
    }
    let idx = (streak as usize - 1).min(INTERVALS_DAYS.len() - 1);
    INTERVALS_DAYS[idx]
}

/// The next due time for a grade. Pass grows the streak and stretches the
/// interval through 1, 3, 7, 16, 35, 75 days; part keeps the streak and halves
/// the interval (at least half a day); fail resets the streak and makes the
/// question due at once.
pub fn schedule(streak: u32, grade: Grade, now_ms: i64) -> (u32, i64) {
    match grade {
        Grade::Pass => {
            let next = streak.saturating_add(1);
            (next, now_ms + interval_days(next) as i64 * DAY_MS)
        }
        Grade::Part => {
            let base = interval_days(streak.max(1)) as i64 * DAY_MS;
            (streak, now_ms + (base / 2).max(HALF_DAY_MS))
        }
        Grade::Fail => (0, now_ms),
    }
}

/// Consecutive days with at least one attempt, counting today when practised.
pub fn day_streak(store: &QuestionStore, now_ms: i64) -> u32 {
    let mut days: Vec<i64> = store
        .questions
        .iter()
        .flat_map(|q| q.attempts.iter().map(|a| day_of(a.at)))
        .collect();
    if days.is_empty() {
        return 0;
    }
    days.sort_unstable();
    days.dedup();
    let today = day_of(now_ms);
    let yesterday = today - 1;
    let last = *days.last().unwrap();
    if last != today && last != yesterday {
        return 0;
    }
    let mut streak = 0u32;
    let mut cursor = last;
    for day in days.iter().rev() {
        if *day == cursor {
            streak += 1;
            cursor -= 1;
        } else if *day < cursor {
            break;
        }
    }
    streak
}

fn day_of(ms: i64) -> i64 {
    ms.div_euclid(DAY_MS)
}

// ----- store operations -----------------------------------------------------

pub fn add_question(root: &Path, input: NewQuestion, now_ms: i64) -> Result<Question> {
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AswatthaError::InvalidArgument(
            "a question needs a prompt".into(),
        ));
    }
    let answer = input
        .answer
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mark_scheme = input
        .mark_scheme
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let topic = input
        .topic
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut store = load_questions(root)?;
    let question = Question {
        id: new_prefixed("q_"),
        prompt,
        answer,
        mark_scheme,
        topic,
        tags: input.tags,
        source: input.source,
        difficulty: input.difficulty.unwrap_or(3).clamp(1, 5),
        note_id: input.note_id,
        note_title: input.note_title,
        block_id: input.block_id,
        created_at: now_ms,
        streak: 0,
        next_due: now_ms,
        attempts: Vec::new(),
    };
    store.questions.push(question.clone());
    save_questions(root, &store)?;
    Ok(question)
}

pub fn delete_question(root: &Path, id: &str) -> Result<bool> {
    let mut store = load_questions(root)?;
    let before = store.questions.len();
    store.questions.retain(|q| q.id != id);
    let removed = store.questions.len() != before;
    if removed {
        save_questions(root, &store)?;
    }
    Ok(removed)
}

pub fn record_attempt(
    root: &Path,
    id: &str,
    grade: Grade,
    seconds: u32,
    now_ms: i64,
) -> Result<(Question, QuestionAttempt)> {
    let mut store = load_questions(root)?;
    let question = store
        .questions
        .iter_mut()
        .find(|q| q.id == id)
        .ok_or_else(|| AswatthaError::Other(format!("question not found: {id}")))?;
    let attempt = QuestionAttempt {
        at: now_ms,
        grade,
        seconds,
    };
    let (streak, due) = schedule(question.streak, grade, now_ms);
    question.streak = streak;
    question.next_due = due;
    question.attempts.push(attempt.clone());
    let out = question.clone();
    save_questions(root, &store)?;
    Ok((out, attempt))
}

pub fn dismiss_candidate(root: &Path, key: &str) -> Result<QuestionStore> {
    let mut store = load_questions(root)?;
    let key = key.trim();
    if !key.is_empty() && !store.dismissed.iter().any(|k| k == key) {
        store.dismissed.push(key.to_string());
        save_questions(root, &store)?;
    }
    Ok(store)
}

/// Questions due at `now_ms`, soonest first, never-attempted first.
pub fn due_questions(store: &QuestionStore, now_ms: i64) -> Vec<&Question> {
    let mut due: Vec<&Question> = store
        .questions
        .iter()
        .filter(|q| q.next_due <= now_ms)
        .collect();
    due.sort_by_key(|q| (q.next_due, q.created_at));
    due
}

// ----- the generator --------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceBlock {
    pub id: String,
    pub kind: BlockKind,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeneratedQuestion {
    /// Stable identity of the candidate: note, block and template.
    pub key: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    pub topic: String,
    pub note_id: String,
    pub note_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    pub difficulty: u8,
    /// `definition` | `claim` | `question` | `statement`
    pub from: String,
}

pub fn candidate_key(note_id: &str, block_id: Option<&str>, prompt: &str) -> String {
    format!("{note_id}|{}|{}", block_id.unwrap_or(""), prompt.trim())
}

fn clean_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_sigil(text: &str) -> &str {
    let t = text.trim_start();
    for sigil in ["? ", "! ", "= ", "+ ", "/ ", "> ", ">> ", "~ ", "\\ "] {
        if let Some(rest) = t.strip_prefix(sigil) {
            return rest.trim_start();
        }
    }
    t
}

fn strip_end(text: &str) -> &str {
    text.trim_end_matches(['.', '?', '!', ':', ';', ' '])
}

fn lower_first(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_lowercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn natural_subject(subject: &str) -> String {
    let first = subject.split_whitespace().next().unwrap_or("");
    let acronym = first.chars().count() > 1
        && first
            .chars()
            .all(|c| c.is_uppercase() || c.is_numeric() || c == '-');
    if acronym {
        strip_end(subject).to_string()
    } else {
        lower_first(strip_end(subject))
    }
}

fn split_definition(text: &str) -> Option<(String, String)> {
    let text = strip_end(text.trim());
    for cue in [" is ", " are ", " means ", " refers to ", " is defined as ", ": "] {
        if let Some(pos) = text.find(cue) {
            let subject = text[..pos].trim();
            let body = text[pos + cue.len()..].trim();
            let words = subject.split_whitespace().count();
            if (1..=10).contains(&words) && body.split_whitespace().count() >= 2 {
                let subject = subject.trim_matches(|c| c == '"' || c == '“' || c == '”').to_string();
                return Some((subject, body.to_string()));
            }
        }
    }
    None
}

fn looks_like_claim(text: &str) -> bool {
    let lower = text.to_lowercase();
    const CUES: [&str; 14] = [
        " because ", " therefore ", " thus ", " leads to ", " causes ", " must ", " always ",
        " never ", " cannot ", " proves ", " shows that ", " implies ", " it follows ", " depends on ",
    ];
    CUES.iter().any(|c| lower.contains(c))
        || lower.starts_with("because ")
        || lower.starts_with("if ")
        || lower.starts_with("every ")
        || lower.starts_with("all ")
}

fn ensure_question(text: &str) -> String {
    let t = text.trim();
    if t.ends_with('?') {
        t.to_string()
    } else {
        format!("{t}?")
    }
}

fn question_for_block(block: &SourceBlock) -> Vec<(&'static str, String, Option<String>, u8, &'static str)> {
    let text = clean_text(strip_sigil(&block.text));
    if text.is_empty() {
        return Vec::new();
    }
    let words = text.split_whitespace().count();
    match block.kind {
        BlockKind::Heading | BlockKind::Quote | BlockKind::Branch | BlockKind::BranchSpan
        | BlockKind::Aside | BlockKind::Fleeting | BlockKind::Step => Vec::new(),
        BlockKind::Definition => definition_prompts(&text),
        BlockKind::Claim => claim_prompts(&text),
        BlockKind::Question => {
            if words < 3 {
                Vec::new()
            } else {
                vec![("question", ensure_question(&text), None, 3, "question")]
            }
        }
        _ => {
            if text.ends_with('?') && words >= 3 {
                return vec![("question", ensure_question(&text), None, 3, "question")];
            }
            if words < 4 {
                return Vec::new();
            }
            if split_definition(&text).is_some() {
                return definition_prompts(&text);
            }
            if looks_like_claim(&text) {
                return claim_prompts(&text);
            }
            vec![(
                "explain",
                format!("Explain in your own words: {}", strip_end(&text)),
                Some(text.clone()),
                3,
                "statement",
            )]
        }
    }
}

fn definition_prompts(text: &str) -> Vec<(&'static str, String, Option<String>, u8, &'static str)> {
    match split_definition(text) {
        Some((subject, _)) => vec![
            (
                "define",
                format!("What is {}?", natural_subject(&subject)),
                Some(text.to_string()),
                2,
                "definition",
            ),
            (
                "apply",
                format!(
                    "Give an example of {}, or explain how it works.",
                    lower_first(strip_end(&subject))
                ),
                Some(text.to_string()),
                3,
                "definition",
            ),
        ],
        None => vec![(
            "define",
            format!("Explain the meaning of this: {}", strip_end(text)),
            Some(text.to_string()),
            2,
            "definition",
        )],
    }
}

fn claim_prompts(text: &str) -> Vec<(&'static str, String, Option<String>, u8, &'static str)> {
    let core = strip_end(text);
    vec![
        (
            "why",
            ensure_question(&format!("Why is this true: {}", lower_first(core))),
            Some(text.to_string()),
            3,
            "claim",
        ),
        (
            "explain",
            format!("Explain in your own words: {}", core),
            Some(text.to_string()),
            3,
            "claim",
        ),
    ]
}

/// Deterministically derive questions from one note's blocks: definitions
/// become define/apply prompts, claims become why/explain prompts, questions
/// stay questions, and plain statements become explain prompts. At most
/// [`MAX_QUESTIONS_PER_NOTE`] are returned, in block order.
pub fn generate_from_blocks(
    note_id: &str,
    note_title: &str,
    blocks: &[SourceBlock],
) -> Vec<GeneratedQuestion> {
    let mut out = Vec::new();
    for block in blocks {
        for (variant, prompt, answer, difficulty, from) in question_for_block(block) {
            if out.len() >= MAX_QUESTIONS_PER_NOTE {
                return out;
            }
            let key = candidate_key(note_id, Some(&block.id), &prompt);
            let _ = variant;
            out.push(GeneratedQuestion {
                key,
                prompt,
                answer,
                topic: note_title.to_string(),
                note_id: note_id.to_string(),
                note_title: note_title.to_string(),
                block_id: Some(block.id.clone()),
                difficulty,
                from: from.to_string(),
            });
        }
    }
    out
}

/// Drop candidates whose prompt is already a question in the store, or whose
/// key was dismissed.
pub fn filter_candidates(
    store: &QuestionStore,
    candidates: Vec<GeneratedQuestion>,
) -> Vec<GeneratedQuestion> {
    candidates
        .into_iter()
        .filter(|c| {
            if store.dismissed.iter().any(|k| k == &c.key) {
                return false;
            }
            !store.questions.iter().any(|q| {
                q.note_id.as_deref() == Some(c.note_id.as_str())
                    && q.prompt.trim() == c.prompt.trim()
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pass_walks_the_intervals_and_a_fail_resets() {
        let now = 1_000_000;
        let (s1, d1) = schedule(0, Grade::Pass, now);
        assert_eq!(s1, 1);
        assert_eq!(d1, now + DAY_MS);
        let (s2, d2) = schedule(s1, Grade::Pass, now);
        assert_eq!(s2, 2);
        assert_eq!(d2, now + 3 * DAY_MS);
        let (s3, d3) = schedule(s2, Grade::Pass, now);
        assert_eq!((s3, d3), (3, now + 7 * DAY_MS));
        let (s6, d6) = schedule(100, Grade::Pass, now);
        assert_eq!((s6, d6), (101, now + 75 * DAY_MS));

        let (part_streak, part_due) = schedule(3, Grade::Part, now);
        assert_eq!(part_streak, 3);
        assert_eq!(part_due, now + (7 * DAY_MS) / 2);

        let (fail_streak, fail_due) = schedule(4, Grade::Fail, now);
        assert_eq!(fail_streak, 0);
        assert_eq!(fail_due, now);
    }

    #[test]
    fn day_streak_counts_consecutive_days() {
        let now = 10 * DAY_MS + 5;
        let mut q = Question {
            id: "q1".into(),
            prompt: "Why?".into(),
            answer: None,
            mark_scheme: None,
            topic: None,
            tags: Vec::new(),
            source: QuestionSource::Manual,
            difficulty: 3,
            note_id: None,
            note_title: None,
            block_id: None,
            created_at: 0,
            streak: 0,
            next_due: 0,
            attempts: vec![
                QuestionAttempt { at: 8 * DAY_MS, grade: Grade::Pass, seconds: 5 },
                QuestionAttempt { at: 9 * DAY_MS, grade: Grade::Pass, seconds: 5 },
                QuestionAttempt { at: 10 * DAY_MS, grade: Grade::Pass, seconds: 5 },
            ],
        };
        let store = QuestionStore {
            schema: 1,
            questions: vec![q.clone()],
            dismissed: Vec::new(),
        };
        assert_eq!(day_streak(&store, now), 3);
        // A day with nothing breaks the run.
        q.attempts.remove(1);
        let store = QuestionStore { questions: vec![q], ..Default::default() };
        assert_eq!(day_streak(&store, now), 1);
    }

    fn block(id: &str, kind: BlockKind, text: &str) -> SourceBlock {
        SourceBlock { id: id.into(), kind, text: text.into() }
    }

    #[test]
    fn definitions_claims_and_questions_derive_prompts() {
        let blocks = vec![
            block("b1", BlockKind::Definition, "An integral is a running total of small pieces."),
            block("b2", BlockKind::Claim, "Entropy always increases in a closed system."),
            block("b3", BlockKind::Question, "Why does a wave bend at a boundary"),
            block("b4", BlockKind::Heading, "Chapter 3"),
        ];
        let out = generate_from_blocks("n1", "Calculus", &blocks);
        assert_eq!(out.len(), 5);
        assert_eq!(out[0].prompt, "What is an integral?");
        assert_eq!(out[0].from, "definition");
        assert!(out[0].answer.as_deref().unwrap().contains("running total"));
        assert!(out[1].prompt.starts_with("Give an example of"));
        assert_eq!(out[2].from, "claim");
        assert!(out[2].prompt.starts_with("Why is this true"));
        assert_eq!(out[3].from, "claim");
        assert_eq!(out[4].prompt, "Why does a wave bend at a boundary?");
        assert_eq!(out[4].from, "question");
        assert_eq!(out[4].topic, "Calculus");
        assert!(out.iter().all(|q| q.note_id == "n1" && q.block_id.is_some()));
        // Deterministic: same input, same output.
        assert_eq!(out, generate_from_blocks("n1", "Calculus", &blocks));
    }

    #[test]
    fn plain_statements_become_one_explain_prompt_and_tiny_blocks_are_skipped() {
        let blocks = vec![
            block("b1", BlockKind::Plain, "Limits let us talk about approaching without arriving."),
            block("b2", BlockKind::Plain, "Too short"),
            block("b3", BlockKind::Plain, "What if the limit does not exist?"),
        ];
        let out = generate_from_blocks("n2", "Limits", &blocks);
        assert_eq!(out.len(), 2);
        assert!(out[0].prompt.starts_with("Explain in your own words: Limits let us"));
        assert_eq!(out[0].from, "statement");
        assert_eq!(out[1].prompt, "What if the limit does not exist?");
        assert_eq!(out[1].from, "question");
    }

    #[test]
    fn the_generator_caps_at_five_per_note() {
        let blocks: Vec<SourceBlock> = (0..8)
            .map(|i| block(&format!("b{i}"), BlockKind::Definition, &format!("Term{i} is a meaning of some thing.")))
            .collect();
        let out = generate_from_blocks("n3", "Big", &blocks);
        assert_eq!(out.len(), MAX_QUESTIONS_PER_NOTE);
    }

    #[test]
    fn candidates_filter_out_existing_and_dismissed() {
        let blocks = vec![block("b1", BlockKind::Question, "What is a derivative?")];
        let candidates = generate_from_blocks("n1", "Calc", &blocks);
        let store = QuestionStore::default();
        assert_eq!(filter_candidates(&store, candidates.clone()).len(), 1);
        let dismissed = QuestionStore {
            dismissed: vec![candidates[0].key.clone()],
            ..Default::default()
        };
        assert!(filter_candidates(&dismissed, candidates.clone()).is_empty());
    }

    #[test]
    fn store_round_trips_and_records_attempts() {
        let dir = std::env::temp_dir().join(format!("aswattha-q-{}", new_prefixed("t")));
        std::fs::create_dir_all(&dir).unwrap();
        let q = add_question(
            &dir,
            NewQuestion {
                prompt: "What is entropy?".into(),
                answer: Some("A measure of disorder.".into()),
                topic: Some("Thermodynamics".into()),
                source: QuestionSource::Manual,
                ..Default::default()
            },
            1000,
        )
        .unwrap();
        assert!(q.id.starts_with("q_"));
        assert_eq!(q.next_due, 1000);
        let (q2, _) = record_attempt(&dir, &q.id, Grade::Pass, 12, 2000).unwrap();
        assert_eq!(q2.streak, 1);
        assert_eq!(q2.next_due, 2000 + DAY_MS);
        assert_eq!(q2.attempts.len(), 1);
        let loaded = load_questions(&dir).unwrap();
        assert_eq!(loaded.questions.len(), 1);
        assert!(due_questions(&loaded, 3000).is_empty());
        assert_eq!(due_questions(&loaded, 2000 + DAY_MS).len(), 1);
        assert!(delete_question(&dir, &q.id).unwrap());
        assert!(!delete_question(&dir, &q.id).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

