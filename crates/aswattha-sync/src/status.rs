//! Sync status as a first-class state machine, per vault and per doc.
//!
//! States: `synced / syncing / offline / error`, with `last_synced` and
//! `last_error`. This is the value the loopback API / SSE layer exposes to
//! the app (the UI shows a dot, never a dialog).

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::ids::DocId;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncState {
    Synced,
    Syncing,
    Offline,
    Error,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SyncStatus {
    pub state: SyncState,
    #[serde(default)]
    pub last_synced_ms: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub pending_docs: usize,
    #[serde(default)]
    pub peer: Option<String>,
}

impl SyncStatus {
    pub fn initial() -> Self {
        Self {
            state: SyncState::Offline,
            last_synced_ms: None,
            last_error: None,
            pending_docs: 0,
            peer: None,
        }
    }
}

#[derive(Debug)]
struct Inner {
    vault: SyncStatus,
    docs: BTreeMap<String, SyncStatus>,
}

impl Inner {
    fn fail_in_flight(&mut self, state: SyncState, error: &str) {
        for entry in self.docs.values_mut() {
            if entry.state == SyncState::Syncing {
                entry.state = state;
                entry.last_error = Some(error.to_string());
                entry.pending_docs = 0;
            }
        }
    }
}

/// Thread-safe holder for vault and per-doc sync statuses.
#[derive(Debug)]
pub struct StatusBoard {
    inner: Mutex<Inner>,
}

impl Default for StatusBoard {
    fn default() -> Self {
        Self::new()
    }
}

impl StatusBoard {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                vault: SyncStatus::initial(),
                docs: BTreeMap::new(),
            }),
        }
    }

    pub fn vault_status(&self) -> SyncStatus {
        self.inner.lock().expect("status lock").vault.clone()
    }

    pub fn doc_status(&self, id: &DocId) -> SyncStatus {
        self.inner
            .lock()
            .expect("status lock")
            .docs
            .get(&id.key())
            .cloned()
            .unwrap_or_else(SyncStatus::initial)
    }

    pub fn all_doc_statuses(&self) -> BTreeMap<String, SyncStatus> {
        self.inner.lock().expect("status lock").docs.clone()
    }

    /// Serializable snapshot for the local API.
    pub fn snapshot_json(&self) -> serde_json::Value {
        let inner = self.inner.lock().expect("status lock");
        serde_json::json!({
            "vault": inner.vault,
            "docs": inner.docs,
        })
    }

    pub fn begin_sync(&self, docs: &[DocId], peer: Option<&str>) {
        let mut inner = self.inner.lock().expect("status lock");
        inner.vault.state = SyncState::Syncing;
        inner.vault.last_error = None;
        inner.vault.pending_docs = docs.len();
        inner.vault.peer = peer.map(|s| s.to_string());
        for id in docs {
            let entry = inner
                .docs
                .entry(id.key())
                .or_insert_with(SyncStatus::initial);
            entry.state = SyncState::Syncing;
            entry.last_error = None;
            entry.peer = peer.map(|s| s.to_string());
        }
    }

    pub fn finish_synced(&self, docs: &[DocId], now_ms: i64, peer: Option<&str>) {
        let mut inner = self.inner.lock().expect("status lock");
        inner.vault.state = SyncState::Synced;
        inner.vault.last_synced_ms = Some(now_ms);
        inner.vault.last_error = None;
        inner.vault.pending_docs = 0;
        inner.vault.peer = peer.map(|s| s.to_string());
        for id in docs {
            let entry = inner
                .docs
                .entry(id.key())
                .or_insert_with(SyncStatus::initial);
            entry.state = SyncState::Synced;
            entry.last_synced_ms = Some(now_ms);
            entry.last_error = None;
            entry.pending_docs = 0;
            entry.peer = peer.map(|s| s.to_string());
        }
    }

    /// Connection-level failure: we could not reach any peer. In-flight docs
    /// fail with the vault, so a doc is never left `Syncing` under an
    /// `Offline` vault.
    pub fn set_offline(&self, error: &str) {
        let mut inner = self.inner.lock().expect("status lock");
        inner.vault.state = SyncState::Offline;
        inner.vault.last_error = Some(error.to_string());
        inner.vault.pending_docs = 0;
        inner.fail_in_flight(SyncState::Offline, error);
    }

    /// Protocol / apply failure while a peer was connected. In-flight docs
    /// fail with the vault, so a doc is never left `Syncing` under an
    /// `Error` vault.
    pub fn set_error(&self, error: &str) {
        let mut inner = self.inner.lock().expect("status lock");
        inner.vault.state = SyncState::Error;
        inner.vault.last_error = Some(error.to_string());
        inner.vault.pending_docs = 0;
        inner.fail_in_flight(SyncState::Error, error);
    }

    pub fn mark_doc_error(&self, id: &DocId, error: &str) {
        let mut inner = self.inner.lock().expect("status lock");
        let entry = inner
            .docs
            .entry(id.key())
            .or_insert_with(SyncStatus::initial);
        entry.state = SyncState::Error;
        entry.last_error = Some(error.to_string());
    }

    pub fn mark_doc_synced(&self, id: &DocId, now_ms: i64) {
        let mut inner = self.inner.lock().expect("status lock");
        let entry = inner
            .docs
            .entry(id.key())
            .or_insert_with(SyncStatus::initial);
        entry.state = SyncState::Synced;
        entry.last_synced_ms = Some(now_ms);
        entry.last_error = None;
        entry.pending_docs = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_machine_transitions() {
        let board = StatusBoard::new();
        assert_eq!(board.vault_status().state, SyncState::Offline);
        let docs = vec![DocId::Vault, DocId::Note("n1".into())];
        board.begin_sync(&docs, Some("peer-a"));
        assert_eq!(board.vault_status().state, SyncState::Syncing);
        assert_eq!(board.doc_status(&docs[1]).state, SyncState::Syncing);
        board.set_offline("no route");
        assert_eq!(board.vault_status().state, SyncState::Offline);
        assert_eq!(board.vault_status().last_error.as_deref(), Some("no route"));
        board.begin_sync(&docs, Some("peer-a"));
        board.finish_synced(&docs, 1234, Some("peer-a"));
        let v = board.vault_status();
        assert_eq!(v.state, SyncState::Synced);
        assert_eq!(v.last_synced_ms, Some(1234));
        assert_eq!(board.doc_status(&docs[0]).last_synced_ms, Some(1234));
        board.set_error("bad vault id");
        assert_eq!(board.vault_status().state, SyncState::Error);
        board.mark_doc_error(&docs[1], "invalid update");
        assert_eq!(board.doc_status(&docs[1]).state, SyncState::Error);
        let snap = board.snapshot_json();
        assert_eq!(snap["vault"]["state"], "error");
        assert_eq!(snap["docs"]["note:n1"]["state"], "error");
    }

    #[test]
    fn begin_sync_then_set_offline_clears_in_flight_docs() {
        let board = StatusBoard::new();
        let synced = DocId::Note("synced".into());
        let in_flight = vec![DocId::Vault, DocId::Note("n1".into())];

        board.begin_sync(std::slice::from_ref(&synced), Some("peer-a"));
        board.finish_synced(std::slice::from_ref(&synced), 1000, Some("peer-a"));
        board.begin_sync(&in_flight, Some("peer-a"));
        assert_eq!(board.vault_status().pending_docs, 2);
        assert_eq!(board.doc_status(&in_flight[1]).state, SyncState::Syncing);

        board.set_offline("no route");

        let vault = board.vault_status();
        assert_eq!(vault.state, SyncState::Offline);
        assert_eq!(vault.last_error.as_deref(), Some("no route"));
        assert_eq!(vault.pending_docs, 0);
        for id in &in_flight {
            let doc = board.doc_status(id);
            assert_eq!(doc.state, SyncState::Offline, "in-flight doc {id:?}");
            assert_eq!(doc.last_error.as_deref(), Some("no route"));
            assert_eq!(doc.pending_docs, 0);
        }
        // Docs that were not in flight keep their last status.
        let kept = board.doc_status(&synced);
        assert_eq!(kept.state, SyncState::Synced);
        assert_eq!(kept.last_synced_ms, Some(1000));
    }

    #[test]
    fn begin_sync_then_set_error_clears_in_flight_docs() {
        let board = StatusBoard::new();
        let docs = vec![
            DocId::Vault,
            DocId::Note("n1".into()),
            DocId::Note("n2".into()),
        ];
        board.begin_sync(&docs, Some("peer-a"));
        assert_eq!(board.vault_status().state, SyncState::Syncing);
        assert_eq!(board.vault_status().pending_docs, 3);

        board.set_error("bad vault id");

        let vault = board.vault_status();
        assert_eq!(vault.state, SyncState::Error);
        assert_eq!(vault.last_error.as_deref(), Some("bad vault id"));
        assert_eq!(vault.pending_docs, 0);
        for id in &docs {
            let doc = board.doc_status(id);
            assert_eq!(doc.state, SyncState::Error, "in-flight doc {id:?}");
            assert_eq!(doc.last_error.as_deref(), Some("bad vault id"));
            assert_eq!(doc.pending_docs, 0);
        }
    }
}
