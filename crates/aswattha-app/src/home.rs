//! Home-screen summary computed from the real vault and thought layer.

use std::collections::{HashMap, HashSet};

use aswattha_core::model::{Graph, GraphNode, NoteMeta, NoteSummary};
use aswattha_core::ulid::now_ms;
use aswattha_core::Vault;
use chrono::{Datelike, Days, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};

use crate::thoughts::Thought;
use crate::AppResult;

const DAY_MS: i64 = 86_400_000;
const WEEK_MS: i64 = 7 * DAY_MS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LastNote {
    pub id: String,
    pub title: String,
    pub path: String,
    pub updated_ms: i64,
    pub backlinks: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TendIdea {
    pub id: String,
    pub title: String,
    pub path: String,
    pub state: String,
    pub links: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HomeSummary {
    pub notes: usize,
    pub written_this_week: usize,
    pub new_this_week: usize,
    pub thoughts_kept: usize,
    pub versions_this_week: usize,
    pub streak_days: usize,
    pub last_note: Option<LastNote>,
    pub tends: Vec<TendIdea>,
    pub week: Vec<String>,
}

/// Lifecycle state for a note. `type` is the canonical carrier
/// (`fleeting` / `literature` / `developing` / `permanent` / `evergreen` /
/// `archived`); anything else is a permanent note.
pub fn note_state(meta: &NoteMeta) -> &'static str {
    match meta.note_type.as_deref().map(str::trim) {
        Some("fleeting") => "fleeting",
        Some("literature") => "literature",
        Some("developing") => "developing",
        Some("evergreen") => "evergreen",
        Some("archived") => "archived",
        _ => "permanent",
    }
}

fn local_date(ms: i64) -> Option<NaiveDate> {
    Local.timestamp_millis_opt(ms).single().map(|d| d.date_naive())
}

fn fmt_date(d: NaiveDate) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn streak_from(dates: &HashSet<NaiveDate>, today: NaiveDate) -> usize {
    let mut cursor = if dates.contains(&today) {
        today
    } else {
        match today.checked_sub_days(Days::new(1)) {
            Some(y) if dates.contains(&y) => y,
            _ => return 0,
        }
    };
    let mut streak = 0;
    while dates.contains(&cursor) {
        streak += 1;
        match cursor.checked_sub_days(Days::new(1)) {
            Some(prev) => cursor = prev,
            None => break,
        }
    }
    streak
}

/// Compute the Home summary from one pass over the note documents plus the
/// graph export and the thought list.
pub fn summary(vault: &mut Vault, thoughts: &[Thought]) -> AppResult<HomeSummary> {
    let graph = vault.graph()?;
    summary_with_graph(vault, thoughts, &graph)
}

/// Compute the Home summary from a graph that was already built (so callers
/// that need both pay for the graph export once).
pub fn summary_with_graph(
    vault: &mut Vault,
    thoughts: &[Thought],
    graph: &Graph,
) -> AppResult<HomeSummary> {
    let now = now_ms();
    let week_ago = now - WEEK_MS;
    let nodes: HashMap<&str, &GraphNode> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();

    let mut notes = 0usize;
    let mut written_this_week = 0usize;
    let mut new_this_week = 0usize;
    let mut versions_this_week = 0usize;
    let mut activity: HashSet<NaiveDate> = HashSet::new();
    let mut week: Vec<String> = Vec::new();
    let mut last: Option<(i64, NoteSummary)> = None;
    let mut fleeting: Vec<(usize, i64, NoteSummary)> = Vec::new();
    let mut hubs: Vec<(usize, i64, NoteSummary)> = Vec::new();

    for id in vault.all_doc_ids()? {
        let Ok(doc) = vault.load_doc(&id) else {
            continue;
        };
        let Ok(meta) = doc.meta() else {
            continue;
        };
        if meta.note_type.as_deref() == Some("source") || meta.path.starts_with("notes/sources/") {
            continue;
        }
        let summary = NoteSummary::from_meta(&meta, doc.order().len());
        notes += 1;
        if meta.updated_ms >= week_ago {
            written_this_week += 1;
        }
        if meta.created_ms >= week_ago {
            new_this_week += 1;
        }
        versions_this_week += doc
            .note_moments()
            .iter()
            .filter(|m| m.created_at >= week_ago)
            .count();
        if let Some(d) = local_date(meta.updated_ms) {
            activity.insert(d);
        }
        if last.as_ref().is_none_or(|(ms, _)| meta.updated_ms > *ms) {
            last = Some((meta.updated_ms, summary.clone()));
        }
        let node = nodes.get(meta.id.as_str());
        let links = node.map_or(0, |n| n.link_count + n.backlink_count);
        let state = note_state(&meta);
        if state == "fleeting" {
            fleeting.push((links, meta.updated_ms, summary.clone()));
        } else if state != "archived" {
            hubs.push((links, meta.updated_ms, summary));
        }
    }

    for t in thoughts {
        if let Some(d) = local_date(t.at) {
            activity.insert(d);
        }
    }

    let today = local_date(now).unwrap_or_default();
    for back in (0..7).rev() {
        if let Some(d) = today.checked_sub_days(Days::new(back)) {
            week.push(fmt_date(d));
        }
    }

    let last_note = last.map(|(_, n)| LastNote {
        backlinks: nodes.get(n.id.as_str()).map_or(0, |g| g.backlink_count),
        updated_ms: n.updated_ms,
        id: n.id,
        title: n.title,
        path: n.path,
    });

    let mut tends: Vec<TendIdea> = Vec::new();
    fleeting.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for (links, _, n) in fleeting.into_iter().take(5) {
        tends.push(TendIdea {
            id: n.id,
            title: n.title,
            path: n.path,
            state: "fleeting".to_string(),
            links,
        });
    }
    if tends.len() < 5 {
        hubs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        for (links, _, n) in hubs.into_iter().take(5 - tends.len()) {
            tends.push(TendIdea {
                id: n.id,
                title: n.title,
                path: n.path,
                state: "permanent".to_string(),
                links,
            });
        }
    }

    Ok(HomeSummary {
        notes,
        written_this_week,
        new_this_week,
        thoughts_kept: thoughts.len(),
        versions_this_week,
        streak_days: streak_from(&activity, today),
        last_note,
        tends,
        week,
    })
}
