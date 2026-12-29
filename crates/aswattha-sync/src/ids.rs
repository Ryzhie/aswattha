//! Document identities: one vault doc, one doc per note, one doc per board.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::{Result, SyncError};

/// The unit of CRDT replication: the vault doc, a note doc, or a board doc.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum DocId {
    Vault,
    Note(String),
    Board(String),
}

impl DocId {
    pub fn key(&self) -> String {
        match self {
            DocId::Vault => "vault".to_string(),
            DocId::Note(id) => format!("note:{id}"),
            DocId::Board(id) => format!("board:{id}"),
        }
    }

    pub fn parse_key(s: &str) -> Option<Self> {
        if s == "vault" {
            Some(DocId::Vault)
        } else if let Some(id) = s.strip_prefix("note:") {
            (!id.is_empty()).then(|| DocId::Note(id.to_string()))
        } else if let Some(id) = s.strip_prefix("board:") {
            (!id.is_empty()).then(|| DocId::Board(id.to_string()))
        } else {
            None
        }
    }

    pub fn note_id(&self) -> Option<&str> {
        match self {
            DocId::Note(id) => Some(id),
            _ => None,
        }
    }

    pub fn board_id(&self) -> Option<&str> {
        match self {
            DocId::Board(id) => Some(id),
            _ => None,
        }
    }

    pub fn is_vault(&self) -> bool {
        matches!(self, DocId::Vault)
    }
}

impl fmt::Display for DocId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.key())
    }
}

impl FromStr for DocId {
    type Err = SyncError;

    fn from_str(s: &str) -> Result<Self> {
        DocId::parse_key(s)
            .ok_or_else(|| SyncError::InvalidArgument(format!("invalid doc id: {s}")))
    }
}

impl Serialize for DocId {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.key())
    }
}

impl<'de> Deserialize<'de> for DocId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        DocId::parse_key(&s).ok_or_else(|| serde::de::Error::custom(format!("invalid doc id: {s}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_id_keys_roundtrip() {
        for id in [
            DocId::Vault,
            DocId::Note("01JABC".into()),
            DocId::Board("canvas-one".into()),
        ] {
            assert_eq!(DocId::parse_key(&id.key()), Some(id.clone()));
            assert_eq!(id.to_string(), id.key());
        }
        assert_eq!(DocId::parse_key("note:"), None);
        assert_eq!(DocId::parse_key("unknown"), None);
    }
}
