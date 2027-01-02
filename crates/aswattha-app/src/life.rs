//! W110 — Life: the rest of a life beside the thinking. One capture line
//! files calendar events, todos, money, water and reading into the vault at
//! `.aswattha/life.json`.
//!
//! The line itself is read by the same deterministic local parser the app
//! shows its preview with (`apps/desktop/src/lib/life.ts` — plain rules, no
//! AI); this store keeps what was filed, per vault, and answers the small
//! mutations the surface makes: a todo ticked, a goal's next step, a glass of
//! water counted.
//!
//! W113 — the Sunday reset lives here too: the three answers become one stream
//! note ("Weekly review — 2 Jan", tagged `review`) in the vault and a record
//! in `reviews` so the surface can point back at it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use aswattha_core::model::{NewNote, NoteSummary};
use aswattha_core::ulid::{new_prefixed, now_ms};
use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::{note_path_for, AppError, AppResult, AppState};

pub const LIFE_SCHEMA: u32 = 1;

fn default_schema() -> u32 {
    LIFE_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LifeEvent {
    pub id: String,
    pub title: String,
    /// `YYYY-MM-DD`
    pub date: String,
    /// `HH:MM` when the line named a time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LifeTodo {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    /// `YYYY-MM-DD` when the line named a day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MoneyEntry {
    pub id: String,
    pub label: String,
    /// Signed minor units (pence / cents) — a spend is positive.
    pub amount_cents: i64,
    /// `YYYY-MM-DD`
    pub date: String,
    pub created_at: i64,
}

/// One day's running count — water glasses, pages read.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DayCount {
    pub date: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LifeGoal {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_step: Option<String>,
    pub created_at: i64,
}

/// W113 — one Sunday reset: the review note it wrote into the vault.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LifeReviewRecord {
    pub note_id: String,
    pub title: String,
    /// `YYYY-MM-DD` — the day the reset was written.
    pub date: String,
    pub saved_at: i64,
}

/// A habit — a small thing done most days. `days` holds the ISO days it was
/// shown; `target` is the soft per-day line ("2 glasses"), never a quota.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Habit {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default)]
    pub days: Vec<String>,
    pub created_at: i64,
}

/// One workout: a short name, its minutes and an optional note.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Workout {
    pub id: String,
    pub name: String,
    pub minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// `YYYY-MM-DD`
    pub date: String,
    pub created_at: i64,
}

/// One body weigh-in, in kilograms.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WeightEntry {
    pub id: String,
    /// `YYYY-MM-DD`
    pub date: String,
    pub kg: f64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LifeState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default)]
    pub events: Vec<LifeEvent>,
    #[serde(default)]
    pub todos: Vec<LifeTodo>,
    #[serde(default)]
    pub money: Vec<MoneyEntry>,
    #[serde(default)]
    pub water: Vec<DayCount>,
    #[serde(default)]
    pub pages: Vec<DayCount>,
    #[serde(default)]
    pub goals: Vec<LifeGoal>,
    #[serde(default)]
    pub reviews: Vec<LifeReviewRecord>,
    #[serde(default)]
    pub habits: Vec<Habit>,
    #[serde(default)]
    pub workouts: Vec<Workout>,
    #[serde(default)]
    pub weights: Vec<WeightEntry>,
}

impl Default for LifeState {
    fn default() -> Self {
        LifeState {
            schema: LIFE_SCHEMA,
            events: Vec::new(),
            todos: Vec::new(),
            money: Vec::new(),
            water: Vec::new(),
            pages: Vec::new(),
            goals: Vec::new(),
            reviews: Vec::new(),
            habits: Vec::new(),
            workouts: Vec::new(),
            weights: Vec::new(),        }
    }
}

/// The three answers of the Sunday reset. Any of them may be left empty
/// (skipped) — the note carries the ones that were written.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ResetAnswers {
    #[serde(default)]
    pub went_well: String,
    #[serde(default)]
    pub can_wait: String,
    #[serde(default)]
    pub next: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LifeResetSaved {
    pub note: NoteSummary,
    pub state: LifeState,
}

/// What the parser made of one capture line — the shape the surface previews
/// and then hands to `life_capture`.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct LifeDraft {
    /// `event` | `todo` | `money` | `water` | `pages` | `goal` | `workout` | `habit`
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub amount_cents: Option<i64>,
    #[serde(default)]
    pub count: Option<u32>,
    /// Workout length, or the habit's soft target when the line carried one.
    #[serde(default)]
    pub minutes: Option<u32>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LifeCapture {
    pub state: LifeState,
    pub id: String,
}

// ----- storage -------------------------------------------------------------

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".aswattha").join("life.json")
}

pub fn load_state(root: &Path) -> LifeState {
    let mut state: LifeState = std::fs::read_to_string(store_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if state.schema == 0 {
        state.schema = LIFE_SCHEMA;
    }
    state
}

pub fn save_state(root: &Path, state: &LifeState) -> Result<(), String> {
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

fn local_today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn day_count_mut<'a>(days: &'a mut Vec<DayCount>, date: &str) -> &'a mut DayCount {
    if let Some(i) = days.iter().position(|d| d.date == date) {
        return &mut days[i];
    }
    days.push(DayCount { date: date.to_string(), count: 0 });
    days.last_mut().expect("just pushed")
}

// ----- filing --------------------------------------------------------------

/// File one parsed line into the list it belongs to. Returns the new entry's
/// id (the day's date for the counters).
pub fn file_draft(state: &mut LifeState, draft: &LifeDraft, today: &str, now: i64) -> Result<String, String> {
    let date = draft
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| today.to_string());
    let title = draft.title.trim();
    match draft.kind.as_str() {
        "event" => {
            if title.is_empty() {
                return Err("A calendar entry needs a name — try “dentist friday 3pm”.".into());
            }
            let id = new_prefixed("evt_");
            state.events.push(LifeEvent {
                id: id.clone(),
                title: title.to_string(),
                date,
                time: draft.time.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                created_at: now,
            });
            Ok(id)
        }
        "todo" => {
            if title.is_empty() {
                return Err("A todo needs words — try “todo: renew passport”.".into());
            }
            let id = new_prefixed("td_");
            state.todos.push(LifeTodo {
                id: id.clone(),
                text: title.to_string(),
                done: false,
                due: draft.date.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                created_at: now,
                done_at: None,
            });
            Ok(id)
        }
        "money" => {
            let cents = draft.amount_cents.filter(|c| *c > 0).ok_or(
                "A money entry needs an amount — try “groceries $42”.",
            )?;
            let id = new_prefixed("mny_");
            state.money.push(MoneyEntry {
                id: id.clone(),
                label: if title.is_empty() { "Spent".to_string() } else { title.to_string() },
                amount_cents: cents,
                date,
                created_at: now,
            });
            Ok(id)
        }
        "water" => {
            let n = draft.count.unwrap_or(1);
            let day = day_count_mut(&mut state.water, &date);
            day.count = day.count.saturating_add(n);
            Ok(date)
        }
        "pages" => {
            let n = draft.count.unwrap_or(1);
            let day = day_count_mut(&mut state.pages, &date);
            day.count = day.count.saturating_add(n);
            Ok(date)
        }
        "goal" => {
            if title.is_empty() {
                return Err("A goal needs words — try “goal: run a 10k”.".into());
            }
            let id = new_prefixed("gol_");
            state.goals.push(LifeGoal {
                id: id.clone(),
                title: title.to_string(),
                next_step: None,
                created_at: now,
            });
            Ok(id)
        }
        "workout" => {
            let minutes = draft
                .minutes
                .filter(|m| *m > 0)
                .ok_or("A workout needs its minutes — try “gym 45min”.")?;
            let id = new_prefixed("wkt_");
            state.workouts.push(Workout {
                id: id.clone(),
                name: if title.is_empty() { "Workout".to_string() } else { title.to_string() },
                minutes,
                note: draft.note.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                date,
                created_at: now,
            });
            Ok(id)
        }
        "habit" => {
            if title.is_empty() {
                return Err("A habit needs a name — try “habit: read 20min”.".into());
            }
            let soft = draft.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let id = match state.habits.iter_mut().find(|h| h.name.eq_ignore_ascii_case(title)) {
                Some(h) => {
                    if h.target.is_none() {
                        h.target = soft.map(str::to_string);
                    }
                    h.id.clone()
                }
                None => {
                    let id = new_prefixed("hbt_");
                    state.habits.push(Habit {
                        id: id.clone(),
                        name: title.to_string(),
                        target: soft.map(str::to_string),
                        days: vec![date.clone()],
                        created_at: now,
                    });
                    return Ok(id);
                }
            };
            if let Some(h) = state.habits.iter_mut().find(|h| h.id == id) {
                if !h.days.iter().any(|d| d == &date) {
                    h.days.push(date);
                    h.days.sort();
                }
            }
            Ok(id)
        }
        other => Err(format!("That is not something Life files: {other}")),
    }
}

// ----- the Sunday reset ----------------------------------------------------

/// The title the weekly close writes into the stream — "Weekly review — 2 Jan".
pub fn review_title_for(day: NaiveDate) -> String {
    format!("Weekly review — {}", day.format("%-d %b"))
}

/// The review note's body: one block per answered step, the skipped ones left
/// out — never an empty heading.
pub fn review_body(answers: &ResetAnswers) -> Option<String> {
    let mut blocks: Vec<String> = Vec::new();
    for (label, answer) in [
        ("What went well", &answers.went_well),
        ("What can wait", &answers.can_wait),
        ("What's next", &answers.next),
    ] {
        let text = answer.trim();
        if !text.is_empty() {
            blocks.push(format!("{label}: {text}"));
        }
    }
    if blocks.is_empty() {
        None
    } else {
        Some(blocks.join("\n\n"))
    }
}

/// Show (or take back) a habit on one ISO day.
pub fn toggle_habit_day(state: &mut LifeState, id: &str, day: &str) -> Result<(), String> {
    let habit = state
        .habits
        .iter_mut()
        .find(|h| h.id == id)
        .ok_or_else(|| format!("habit not found: {id}"))?;
    match habit.days.iter().position(|d| d == day) {
        Some(i) => {
            habit.days.remove(i);
        }
        None => {
            habit.days.push(day.to_string());
            habit.days.sort();
        }
    }
    Ok(())
}

// ----- the app surface -----------------------------------------------------

impl AppState {
    fn life_root(&self) -> AppResult<PathBuf> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let vault = guard.as_ref().ok_or(AppError::NoVault)?;
        Ok(vault.root().to_path_buf())
    }

    pub fn life_state(&self) -> AppResult<LifeState> {
        Ok(load_state(&self.life_root()?))
    }

    /// File a parsed capture line into its list and save.
    pub fn life_capture(&self, draft: LifeDraft) -> AppResult<LifeCapture> {
        let root = self.life_root()?;
        let mut state = load_state(&root);
        let id = file_draft(&mut state, &draft, &local_today(), now_ms()).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(LifeCapture { state, id })
    }

    pub fn life_todo_add(&self, text: &str) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let text = text.trim();
        if text.is_empty() {
            return Err(AppError::Invalid("A todo needs words.".into()));
        }
        let mut state = load_state(&root);
        state.todos.push(LifeTodo {
            id: new_prefixed("td_"),
            text: text.to_string(),
            done: false,
            due: None,
            created_at: now_ms(),
            done_at: None,
        });
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn life_todo_set(&self, id: &str, done: bool) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let mut state = load_state(&root);
        let now = now_ms();
        let todo = state
            .todos
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| AppError::Invalid(format!("todo not found: {id}")))?;
        todo.done = done;
        todo.done_at = if done { Some(now) } else { None };
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn life_goal_add(&self, title: &str, next_step: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let title = title.trim();
        if title.is_empty() {
            return Err(AppError::Invalid("A goal needs words.".into()));
        }
        let mut state = load_state(&root);
        state.goals.push(LifeGoal {
            id: new_prefixed("gol_"),
            title: title.to_string(),
            next_step: next_step.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            created_at: now_ms(),
        });
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    pub fn life_goal_next(&self, id: &str, next_step: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let mut state = load_state(&root);
        let goal = state
            .goals
            .iter_mut()
            .find(|g| g.id == id)
            .ok_or_else(|| AppError::Invalid(format!("goal not found: {id}")))?;
        goal.next_step = next_step.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// W113 — the Sunday reset: write the weekly close into the stream as one
    /// note ("Weekly review — <date>", tagged `review`) and remember it in the
    /// life store so the surface can point back at it.
    pub fn life_reset_save(&self, answers: ResetAnswers) -> AppResult<LifeResetSaved> {
        let body = review_body(&answers)
            .ok_or_else(|| AppError::Invalid("Nothing to write yet — a line in any step is enough.".into()))?;
        let root = self.vault_root()?;
        let now = Local::now();
        let title = review_title_for(now.date_naive());
        let date = now.format("%Y-%m-%d").to_string();
        let mut state = load_state(&root);
        let note = self.with_vault(|v| {
            let path = note_path_for(v, None, &title);
            Ok(v.create_note(NewNote {
                title: title.clone(),
                body,
                note_type: Some("permanent".to_string()),
                tags: vec!["review".to_string()],
                aliases: Vec::new(),
                extra: BTreeMap::new(),
                path,
            })?)
        })?;
        state.reviews.push(LifeReviewRecord {
            note_id: note.id.clone(),
            title: note.title.clone(),
            date,
            saved_at: now_ms(),
        });
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(LifeResetSaved { note, state })
    }

    /// Add (or take back) glasses / pages on a day — today when no day is given.
    pub fn life_count_add(&self, kind: &str, delta: i64, date: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let mut state = load_state(&root);
        let day = date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(local_today);
        let list = match kind {
            "water" => &mut state.water,
            "pages" => &mut state.pages,
            other => return Err(AppError::Invalid(format!("not a counter: {other}"))),
        };
        let entry = day_count_mut(list, &day);
        let next = (entry.count as i64 + delta).max(0);
        entry.count = next.min(u32::MAX as i64) as u32;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Add a habit (name, optional soft per-day target). Names are unique
    /// case-insensitively — adding the one that exists hands it back.
    pub fn life_habit_add(&self, name: &str, target: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::Invalid("A habit needs a name.".into()));
        }
        let mut state = load_state(&root);
        if !state.habits.iter().any(|h| h.name.eq_ignore_ascii_case(name)) {
            state.habits.push(Habit {
                id: new_prefixed("hbt_"),
                name: name.to_string(),
                target: target.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                days: Vec::new(),
                created_at: now_ms(),
            });
            save_state(&root, &state).map_err(AppError::Invalid)?;
        }
        Ok(state)
    }

    /// Show (or take back) a habit on one day — today when no day is given.
    pub fn life_habit_toggle(&self, id: &str, date: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        let mut state = load_state(&root);
        let day = date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(local_today);
        toggle_habit_day(&mut state, id, &day).map_err(AppError::Invalid)?;
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Log one workout (a name and its minutes, optional note).
    pub fn life_workout_add(
        &self,
        name: &str,
        minutes: u32,
        note: Option<&str>,
        date: Option<&str>,
    ) -> AppResult<LifeState> {
        let root = self.life_root()?;
        if minutes == 0 {
            return Err(AppError::Invalid("A workout needs minutes.".into()));
        }
        let name = name.trim();
        let mut state = load_state(&root);
        state.workouts.push(Workout {
            id: new_prefixed("wkt_"),
            name: if name.is_empty() { "Workout".to_string() } else { name.to_string() },
            minutes,
            note: note.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            date: date
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(local_today),
            created_at: now_ms(),
        });
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }

    /// Log one weigh-in (kilograms).
    pub fn life_weight_add(&self, kg: f64, date: Option<&str>) -> AppResult<LifeState> {
        let root = self.life_root()?;
        if !kg.is_finite() || kg <= 0.0 || kg > 500.0 {
            return Err(AppError::Invalid("A weight needs a sensible number of kilos.".into()));
        }
        let mut state = load_state(&root);
        let date = date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(local_today);
        state.weights.retain(|w| w.date != date);
        state.weights.push(WeightEntry {
            id: new_prefixed("wgt_"),
            date,
            kg: (kg * 10.0).round() / 10.0,
            created_at: now_ms(),
        });
        state.weights.sort_by(|a, b| a.date.cmp(&b.date));
        save_state(&root, &state).map_err(AppError::Invalid)?;
        Ok(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(kind: &str, title: &str) -> LifeDraft {
        LifeDraft { kind: kind.into(), title: title.into(), ..Default::default() }
    }

    #[test]
    fn store_round_trips_every_list() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        file_draft(
            &mut state,
            &LifeDraft {
                kind: "event".into(),
                title: "Dentist".into(),
                date: Some("2027-01-08".into()),
                time: Some("15:00".into()),
                ..Default::default()
            },
            "2027-01-02",
            1,
        )
        .unwrap();
        file_draft(&mut state, &draft("todo", "Renew passport"), "2027-01-02", 2).unwrap();
        file_draft(
            &mut state,
            &LifeDraft { kind: "money".into(), title: "Groceries".into(), amount_cents: Some(4200), ..Default::default() },
            "2027-01-02",
            3,
        )
        .unwrap();
        file_draft(
            &mut state,
            &LifeDraft { kind: "water".into(), count: Some(2), ..Default::default() },
            "2027-01-02",
            4,
        )
        .unwrap();
        file_draft(
            &mut state,
            &LifeDraft { kind: "pages".into(), count: Some(10), ..Default::default() },
            "2027-01-02",
            5,
        )
        .unwrap();
        file_draft(&mut state, &draft("goal", "Run a 10k"), "2027-01-02", 6).unwrap();
        save_state(root, &state).unwrap();

        let back = load_state(root);
        assert_eq!(back.schema, LIFE_SCHEMA);
        assert_eq!(back.events.len(), 1);
        assert_eq!(back.events[0].title, "Dentist");
        assert_eq!(back.events[0].date, "2027-01-08");
        assert_eq!(back.events[0].time.as_deref(), Some("15:00"));
        assert_eq!(back.todos[0].text, "Renew passport");
        assert!(!back.todos[0].done);
        assert_eq!(back.money[0].amount_cents, 4200);
        assert_eq!(back.money[0].date, "2027-01-02");
        assert_eq!(back.water, vec![DayCount { date: "2027-01-02".into(), count: 2 }]);
        assert_eq!(back.pages, vec![DayCount { date: "2027-01-02".into(), count: 10 }]);
        assert_eq!(back.goals[0].title, "Run a 10k");
        // the file is where the brief says it is
        assert!(root.join(".aswattha").join("life.json").exists());
    }

    #[test]
    fn a_missing_or_corrupt_file_is_an_empty_vault() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_state(dir.path()), LifeState::default());
        std::fs::create_dir_all(dir.path().join(".aswattha")).unwrap();
        std::fs::write(store_path(dir.path()), "{ not json").unwrap();
        assert_eq!(load_state(dir.path()), LifeState::default());
    }

    #[test]
    fn filing_the_same_day_accumulates_counts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        file_draft(&mut state, &LifeDraft { kind: "water".into(), count: Some(2), ..Default::default() }, "2027-01-02", 1).unwrap();
        file_draft(&mut state, &LifeDraft { kind: "water".into(), count: Some(1), ..Default::default() }, "2027-01-02", 2).unwrap();
        file_draft(&mut state, &LifeDraft { kind: "water".into(), count: Some(3), ..Default::default() }, "2027-01-03", 3).unwrap();
        assert_eq!(state.water[0], DayCount { date: "2027-01-02".into(), count: 3 });
        assert_eq!(state.water[1], DayCount { date: "2027-01-03".into(), count: 3 });
        save_state(root, &state).unwrap();
        let back = load_state(root);
        assert_eq!(back.water.len(), 2);
    }

    #[test]
    fn money_without_an_amount_and_empty_titles_are_refused() {
        let mut state = LifeState::default();
        assert!(file_draft(&mut state, &draft("money", "Groceries"), "2027-01-02", 1).is_err());
        assert!(file_draft(&mut state, &draft("event", "   "), "2027-01-02", 1).is_err());
        assert!(file_draft(&mut state, &draft("todo", ""), "2027-01-02", 1).is_err());
        assert!(file_draft(&mut state, &draft("goal", ""), "2027-01-02", 1).is_err());
        assert!(file_draft(&mut state, &draft("nonsense", "x"), "2027-01-02", 1).is_err());
        assert!(state.events.is_empty() && state.todos.is_empty() && state.money.is_empty() && state.goals.is_empty());
    }

    #[test]
    fn a_todo_can_be_ticked_and_unticked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        let id = file_draft(&mut state, &draft("todo", "Renew passport"), "2027-01-02", 1).unwrap();
        save_state(root, &state).unwrap();
        let mut stored = load_state(root);
        stored.todos[0].done = true;
        stored.todos[0].done_at = Some(9);
        save_state(root, &stored).unwrap();
        let back = load_state(root);
        assert!(back.todos[0].done);
        assert_eq!(back.todos[0].id, id);
        assert_eq!(back.todos[0].done_at, Some(9));
    }

    #[test]
    fn a_goal_keeps_its_next_step() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        file_draft(&mut state, &draft("goal", "Run a 10k"), "2027-01-02", 1).unwrap();
        state.goals[0].next_step = Some("Book a track session".into());
        save_state(root, &state).unwrap();
        let back = load_state(root);
        assert_eq!(back.goals[0].next_step.as_deref(), Some("Book a track session"));
    }

    #[test]
    fn the_review_title_reads_like_the_vaults_own_reviews() {
        assert_eq!(review_title_for(NaiveDate::from_ymd_opt(2026, 12, 29).unwrap()), "Weekly review — 29 Dec");
        assert_eq!(review_title_for(NaiveDate::from_ymd_opt(2027, 1, 2).unwrap()), "Weekly review — 2 Jan");
    }

    #[test]
    fn the_review_body_keeps_only_the_answered_steps_as_blocks() {
        let body = review_body(&ResetAnswers {
            went_well: "The stream filled out.".into(),
            can_wait: "   ".into(),
            next: "Write the essay.".into(),
        })
        .unwrap();
        assert_eq!(body, "What went well: The stream filled out.\n\nWhat's next: Write the essay.");
        assert!(review_body(&ResetAnswers::default()).is_none());
    }

    #[test]
    fn the_life_store_keeps_the_reviews_it_wrote() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        state.reviews.push(LifeReviewRecord {
            note_id: "n1".into(),
            title: "Weekly review — 2 Jan".into(),
            date: "2027-01-02".into(),
            saved_at: 7,
        });
        save_state(root, &state).unwrap();
        assert_eq!(load_state(root).reviews.len(), 1);
        assert_eq!(load_state(root).reviews[0].note_id, "n1");
    }

    #[test]
    fn habits_are_created_once_and_toggled_by_day() {
        let mut state = LifeState::default();
        let first = file_draft(&mut state, &draft("habit", "Read"), "2027-01-02", 1).unwrap();
        assert_eq!(state.habits.len(), 1);
        assert_eq!(state.habits[0].days, vec!["2027-01-02".to_string()]);
        // the same habit by another spelling is the same habit, another day
        let again = file_draft(
            &mut state,
            &LifeDraft { kind: "habit".into(), title: "read".into(), note: Some("20min".into()), ..Default::default() },
            "2027-01-03",
            2,
        )
        .unwrap();
        assert_eq!(state.habits.len(), 1);
        assert_eq!(again, first);
        assert_eq!(state.habits[0].name, "Read");
        assert_eq!(state.habits[0].target.as_deref(), Some("20min"));
        assert_eq!(state.habits[0].days, vec!["2027-01-02".to_string(), "2027-01-03".to_string()]);
        // filing the same day twice is still one day
        file_draft(&mut state, &draft("habit", "Read"), "2027-01-03", 3).unwrap();
        assert_eq!(state.habits[0].days.len(), 2);
    }

    #[test]
    fn toggle_takes_back_a_day_and_leaves_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        file_draft(&mut state, &draft("habit", "Read"), "2027-01-02", 1).unwrap();
        file_draft(&mut state, &draft("habit", "Read"), "2027-01-03", 2).unwrap();
        let id = state.habits[0].id.clone();
        save_state(root, &state).unwrap();
        toggle_habit_day(&mut state, &id, "2027-01-02").unwrap();
        assert_eq!(state.habits[0].days, vec!["2027-01-03".to_string()]);
        toggle_habit_day(&mut state, &id, "2027-01-02").unwrap();
        assert_eq!(state.habits[0].days, vec!["2027-01-02".to_string(), "2027-01-03".to_string()]);
        assert!(toggle_habit_day(&mut state, "hbt_missing", "2027-01-02").is_err());
        save_state(root, &state).unwrap();
        let back = load_state(root);
        assert_eq!(back.habits[0].id, id);
        assert_eq!(back.habits[0].days.len(), 2);
    }

    #[test]
    fn a_workout_needs_minutes_and_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut state = LifeState::default();
        let id = file_draft(
            &mut state,
            &LifeDraft { kind: "workout".into(), title: "Gym".into(), minutes: Some(45), note: Some("legs".into()), ..Default::default() },
            "2027-01-02",
            1,
        )
        .unwrap();
        save_state(root, &state).unwrap();
        let back = load_state(root);
        assert_eq!(back.workouts.len(), 1);
        assert_eq!(back.workouts[0].id, id);
        assert_eq!(back.workouts[0].name, "Gym");
        assert_eq!(back.workouts[0].minutes, 45);
        assert_eq!(back.workouts[0].note.as_deref(), Some("legs"));
        assert_eq!(back.workouts[0].date, "2027-01-02");
        assert!(file_draft(&mut state, &draft("workout", "Gym"), "2027-01-02", 2).is_err());
        assert!(file_draft(&mut state, &LifeDraft { kind: "workout".into(), title: "Gym".into(), minutes: Some(0), ..Default::default() }, "2027-01-02", 3).is_err());
        assert!(file_draft(&mut state, &draft("habit", "   "), "2027-01-02", 4).is_err());
    }

    #[test]
    fn an_old_life_file_without_habits_or_workouts_still_loads() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".aswattha")).unwrap();
        std::fs::write(
            store_path(root),
            r#"{"schema":1,"events":[],"todos":[{"id":"td_1","text":"Renew passport","created_at":1}],"money":[],"water":[],"pages":[],"goals":[]}"#,
        )
        .unwrap();
        let back = load_state(root);
        assert_eq!(back.todos.len(), 1);
        assert!(back.habits.is_empty());
        assert!(back.workouts.is_empty());
        assert!(back.weights.is_empty());    }
}
