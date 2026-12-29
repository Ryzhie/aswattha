//! Capture, restore, and pruning rules for takes, moments, and note-moments
//! (the Variorum model, pure functions over a `NoteDoc`).

use std::collections::{BTreeMap, HashSet};

use crate::doc::NoteDoc;
use crate::error::Result;
use crate::model::{Moment, MomentKind, NoteMoment, NoteMomentEntry};
use crate::ulid::new_prefixed;

/// Quiet (automatic) moments older than 90 days beyond the newest 10 per take
/// are prunable.
pub const QUIET_RETENTION_MS: i64 = 90 * 24 * 60 * 60 * 1000;
/// Newest automatic moments per take that pruning always keeps.
pub const KEEP_AUTO_MOMENTS: usize = 10;

/// The chosen take id for a placed block.
pub fn chosen_take(
    blocks: &BTreeMap<String, crate::model::BlockMeta>,
    choices: &BTreeMap<String, String>,
    block_id: &str,
) -> Option<String> {
    let meta = blocks.get(block_id)?;
    let take = choices
        .get(block_id)
        .filter(|t| meta.take(t).is_some())
        .cloned()
        .unwrap_or_else(|| meta.default_take.clone());
    Some(take)
}

/// Latest moment of a take, ordered by `(created_at, id)`.
pub fn latest_moment_for_take(doc: &NoteDoc, take_id: &str) -> Option<Moment> {
    doc.moments()
        .into_iter()
        .filter(|m| m.take_id == take_id)
        .max_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        })
}

/// A take is dirty when its working text differs from its latest moment.
pub fn take_is_dirty(doc: &NoteDoc, take_id: &str) -> bool {
    let current = doc.take_text(take_id).unwrap_or_default();
    match latest_moment_for_take(doc, take_id) {
        Some(m) => m.text != current,
        None => !current.is_empty(),
    }
}

/// Append a full-text moment to a take.
pub fn append_take_moment(
    doc: &NoteDoc,
    block_id: &str,
    take_id: &str,
    text: &str,
    kind: MomentKind,
    label: Option<&str>,
    created_at: i64,
) -> Result<Moment> {
    let moment = Moment {
        id: new_prefixed("mom_"),
        take_id: take_id.to_string(),
        block_id: block_id.to_string(),
        text: text.to_string(),
        kind,
        label: label.map(|s| s.to_string()),
        created_at,
    };
    doc.append_moment(&moment)?;
    Ok(moment)
}

/// Quiet capture ("leaving the note"): append one `auto` moment for every
/// placed block whose chosen take is dirty. Clean takes gain nothing.
pub fn capture_quiet(doc: &NoteDoc, now_ms: i64) -> Result<Vec<Moment>> {
    let order = doc.order();
    let choices = doc.choices();
    let blocks = doc.blocks();
    let mut out = Vec::new();
    for block_id in order {
        let Some(take_id) = chosen_take(&blocks, &choices, &block_id) else {
            continue;
        };
        if take_is_dirty(doc, &take_id) {
            let text = doc.take_text(&take_id).unwrap_or_default();
            let moment = append_take_moment(
                doc,
                &block_id,
                &take_id,
                &text,
                MomentKind::Auto,
                None,
                now_ms,
            )?;
            out.push(moment);
        }
    }
    Ok(out)
}

/// Capture a whole-note moment: for each placed block, pin the chosen take's
/// current text to a moment (appending an `auto` snapshot moment when the take
/// is dirty), then append the note-moment (ids + positions, no words).
pub fn capture_note_moment(
    doc: &NoteDoc,
    kind: MomentKind,
    label: Option<&str>,
    now_ms: i64,
) -> Result<NoteMoment> {
    let order = doc.order();
    let choices = doc.choices();
    let blocks = doc.blocks();
    let mut entries = Vec::with_capacity(order.len());
    for (position, block_id) in order.iter().enumerate() {
        let Some(take_id) = chosen_take(&blocks, &choices, block_id) else {
            continue;
        };
        let text = doc.take_text(&take_id).unwrap_or_default();
        let moment_id = match latest_moment_for_take(doc, &take_id) {
            Some(m) if m.text == text => m.id,
            _ => {
                append_take_moment(
                    doc,
                    block_id,
                    &take_id,
                    &text,
                    MomentKind::Auto,
                    Some("snapshot"),
                    now_ms,
                )?
                .id
            }
        };
        entries.push(NoteMomentEntry {
            block_id: block_id.clone(),
            take_id,
            position,
            moment_id,
        });
    }
    let note_moment = NoteMoment {
        id: new_prefixed("nmo_"),
        kind,
        label: label.map(|s| s.to_string()),
        created_at: now_ms,
        entries,
    };
    doc.append_note_moment(&note_moment)?;
    Ok(note_moment)
}

/// Automatic moments that the Standard pruning policy may purge: for each
/// take, `auto` moments older than `retention_ms` beyond the newest
/// `keep_auto`, excluding any moment pinned by a note-moment entry. Manual
/// moments are never candidates.
pub fn prune_candidates(
    doc: &NoteDoc,
    now_ms: i64,
    keep_auto: usize,
    retention_ms: i64,
) -> Vec<Moment> {
    let moments = doc.moments();
    let pinned: HashSet<String> = doc
        .note_moments()
        .into_iter()
        .flat_map(|nm| nm.entries.into_iter().map(|e| e.moment_id))
        .collect();
    let mut by_take: BTreeMap<String, Vec<Moment>> = BTreeMap::new();
    for m in moments {
        if m.kind == MomentKind::Auto {
            by_take.entry(m.take_id.clone()).or_default().push(m);
        }
    }
    let cutoff = now_ms.saturating_sub(retention_ms);
    let mut out = Vec::new();
    for (_, mut list) in by_take {
        list.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| b.id.cmp(&a.id))
        });
        for m in list.into_iter().skip(keep_auto) {
            if m.created_at < cutoff && !pinned.contains(&m.id) {
                out.push(m);
            }
        }
    }
    out.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MomentKind, NoteMeta};
    use std::collections::BTreeMap;

    fn test_doc() -> (NoteDoc, String, String) {
        let meta = NoteMeta {
            id: "01ARZ3NDEKTSV4RRFFQ69G5FAV".into(),
            title: "T".into(),
            note_type: None,
            tags: vec![],
            aliases: vec![],
            created: "2026-12-29T00:00:00Z".into(),
            updated: "2026-12-29T00:00:00Z".into(),
            created_ms: 1_000,
            updated_ms: 1_000,
            extra: BTreeMap::new(),
            path: "notes/t.md".into(),
        };
        let doc = NoteDoc::new(&meta).unwrap();
        let (block, take) = doc.create_block("hello", 1_000).unwrap();
        doc.set_order(std::slice::from_ref(&block.id)).unwrap();
        (doc, block.id, take.id)
    }

    #[test]
    fn dirty_tracking_compares_to_latest_moment() {
        let (doc, block_id, take_id) = test_doc();
        assert!(take_is_dirty(&doc, &take_id));
        append_take_moment(
            &doc,
            &block_id,
            &take_id,
            "hello",
            MomentKind::Auto,
            None,
            1_000,
        )
        .unwrap();
        assert!(!take_is_dirty(&doc, &take_id));
        doc.set_take_text(&take_id, "hello world").unwrap();
        assert!(take_is_dirty(&doc, &take_id));
    }

    #[test]
    fn quiet_capture_only_saves_dirty_chosen_takes() {
        let meta = NoteMeta {
            id: "01ARZ3NDEKTSV4RRFFQ69G5FAW".into(),
            title: "T".into(),
            note_type: None,
            tags: vec![],
            aliases: vec![],
            created: "2026-12-29T00:00:00Z".into(),
            updated: "2026-12-29T00:00:00Z".into(),
            created_ms: 1_000,
            updated_ms: 1_000,
            extra: BTreeMap::new(),
            path: "notes/t.md".into(),
        };
        let doc = NoteDoc::new(&meta).unwrap();
        let (b1, t1) = doc.add_block_at(0, "one", 1_000).unwrap();
        let (b2, t2) = doc.add_block_at(1, "two", 1_000).unwrap();
        let (b3, t3) = doc.add_block_at(2, "three", 1_000).unwrap();
        for (b, t) in [(&b1, &t1), (&b2, &t2), (&b3, &t3)] {
            append_take_moment(
                &doc,
                &b.id,
                &t.id,
                &doc.take_text(&t.id).unwrap(),
                MomentKind::Auto,
                Some("initial"),
                1_000,
            )
            .unwrap();
        }
        doc.set_take_text(&t1.id, "one edited").unwrap();
        doc.set_take_text(&t2.id, "two edited").unwrap();
        let captured = capture_quiet(&doc, 2_000).unwrap();
        assert_eq!(captured.len(), 2);
        assert!(captured.iter().all(|m| m.kind == MomentKind::Auto));
        assert!(captured.iter().any(|m| m.take_id == t1.id));
        assert!(captured.iter().any(|m| m.take_id == t2.id));
        assert!(!captured.iter().any(|m| m.take_id == t3.id));
        // a second capture inside the window adds nothing
        assert!(capture_quiet(&doc, 2_500).unwrap().is_empty());
    }

    #[test]
    fn prune_keeps_ten_newest_autos_and_never_manual() {
        let (doc, block_id, take_id) = test_doc();
        let day = 24 * 60 * 60 * 1000i64;
        let now = 200 * day;
        // 15 auto moments older than 90 days
        for i in 0..15 {
            append_take_moment(
                &doc,
                &block_id,
                &take_id,
                &format!("auto {i}"),
                MomentKind::Auto,
                None,
                10 * day + i * 1000,
            )
            .unwrap();
        }
        // 3 manual moments of any age (old, newer, very new)
        for (i, t) in [5 * day, 50 * day, 199 * day].iter().enumerate() {
            append_take_moment(
                &doc,
                &block_id,
                &take_id,
                &format!("manual {i}"),
                MomentKind::Manual,
                Some("m"),
                *t,
            )
            .unwrap();
        }
        let candidates = prune_candidates(&doc, now, KEEP_AUTO_MOMENTS, QUIET_RETENTION_MS);
        assert_eq!(candidates.len(), 5);
        assert!(candidates.iter().all(|m| m.kind == MomentKind::Auto));
        let texts: Vec<&str> = candidates.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(
            texts,
            vec!["auto 0", "auto 1", "auto 2", "auto 3", "auto 4"]
        );
    }

    #[test]
    fn prune_pins_moments_referenced_by_note_moments() {
        let (doc, block_id, take_id) = test_doc();
        let day = 24 * 60 * 60 * 1000i64;
        let now = 200 * day;
        for i in 0..15 {
            append_take_moment(
                &doc,
                &block_id,
                &take_id,
                &format!("auto {i}"),
                MomentKind::Auto,
                None,
                10 * day + i * 1000,
            )
            .unwrap();
        }
        // pin the very oldest auto moment with a note moment
        let oldest = doc
            .moments()
            .into_iter()
            .find(|m| m.text == "auto 0")
            .unwrap();
        let nm = NoteMoment {
            id: new_prefixed("nmo_"),
            kind: MomentKind::Auto,
            label: None,
            created_at: 10 * day,
            entries: vec![NoteMomentEntry {
                block_id,
                take_id,
                position: 0,
                moment_id: oldest.id.clone(),
            }],
        };
        doc.append_note_moment(&nm).unwrap();
        let candidates = prune_candidates(&doc, now, KEEP_AUTO_MOMENTS, QUIET_RETENTION_MS);
        assert_eq!(candidates.len(), 4);
        assert!(candidates.iter().all(|m| m.id != oldest.id));
    }
}
