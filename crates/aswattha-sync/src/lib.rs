//! Encrypted P2P sync for the Aswattha vault.
//!
//! Two layers: GitHub sync as the always-available base transport and
//! history, with end-to-end encrypted peer-to-peer replication layered on
//! top. Only the document scope of app state crosses devices; presence and
//! session state stay local.
//!
//! v0 skeleton: intentionally empty of code. See docs/architecture.md.
