//! Version-vector summaries: the only thing that decides what to exchange.
//!
//! Wall-clock timestamps never participate in merge or delta decisions. A
//! version vector maps Loro peer ids to exclusive end counters; two docs are
//! in sync when their vectors cover each other.

use std::collections::BTreeMap;

use loro::{VersionVector, ID};
use serde::{Deserialize, Serialize};

/// JSON-friendly version vector (`peer id -> exclusive end counter`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct VvSummary(pub BTreeMap<String, i32>);

impl VvSummary {
    pub fn from_vv(vv: &VersionVector) -> Self {
        let mut map = BTreeMap::new();
        for (peer, counter) in vv.iter() {
            if *counter > 0 {
                map.insert(peer.to_string(), *counter);
            }
        }
        Self(map)
    }

    pub fn to_vv(&self) -> VersionVector {
        let mut vv = VersionVector::new();
        for (peer, end) in &self.0 {
            if *end <= 0 {
                continue;
            }
            if let Ok(peer) = peer.parse::<u64>() {
                vv.set_end(ID {
                    peer,
                    counter: *end,
                });
            }
        }
        vv
    }

    /// True when `self` contains every op in `other`.
    pub fn covers(&self, other: &VvSummary) -> bool {
        other
            .0
            .iter()
            .all(|(peer, end)| self.0.get(peer).copied().unwrap_or(0) >= *end)
    }

    /// Pointwise maximum of two version vectors.
    pub fn merge(&mut self, other: &VvSummary) {
        for (peer, end) in &other.0 {
            let slot = self.0.entry(peer.clone()).or_insert(0);
            if *end > *slot {
                *slot = *end;
            }
        }
    }

    pub fn merged(&self, other: &VvSummary) -> VvSummary {
        let mut out = self.clone();
        out.merge(other);
        out
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn peers(&self) -> usize {
        self.0.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_roundtrips_to_loro_vv() {
        let mut vv = VersionVector::new();
        vv.set_end(ID {
            peer: 42,
            counter: 7,
        });
        vv.set_end(ID {
            peer: 9,
            counter: 3,
        });
        let summary = VvSummary::from_vv(&vv);
        assert_eq!(summary.0.get("42"), Some(&7));
        assert_eq!(summary.0.get("9"), Some(&3));
        let back = summary.to_vv();
        assert_eq!(back.get(&42), Some(&7));
        assert_eq!(back.get(&9), Some(&3));
    }

    #[test]
    fn cover_and_merge() {
        let a = VvSummary(BTreeMap::from([("1".into(), 5), ("2".into(), 1)]));
        let b = VvSummary(BTreeMap::from([("1".into(), 3)]));
        assert!(a.covers(&b));
        assert!(!b.covers(&a));
        let mut c = b.clone();
        c.merge(&a);
        assert_eq!(c, a);
        assert!(a.merged(&b).covers(&b));
    }
}
