//! Aswattha's vault model: the trunk of the tree.
//!
//! Owns the on-disk truth of the vault — notes as plain Markdown with a
//! JSON sidecar per note — plus wiki-links, backlinks, and the knowledge
//! graph derived from them. Every other crate reads and writes the vault
//! through this one.
//!
//! v0 skeleton: intentionally empty of code. The shape is being set by the
//! research threads; see docs/architecture.md.
