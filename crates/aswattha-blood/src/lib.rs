//! Optional Blood 0.0.26 backend for Aswattha.
//!
//! The Blood module in `blood/lib.blood` is vendored in this crate and compiled
//! to a small zero-import WASM artifact (`artifacts/aswattha_blood.wasm`,
//! checked in; rebuild with `scripts/build-wasm.sh`). Normal `cargo build` never
//! needs the Blood toolchain: the artifact is embedded at compile time and
//! interpreted by [`wasmi`], a pure-Rust WebAssembly runtime with no host
//! imports.
//!
//! Two traits describe what `aswattha-core` needs:
//!
//! * [`WordDiff`] — the bounded Myers edit script over token slices
//!   (`aswattha-core` owns Unicode tokenization and rendering; Blood runs the
//!   search and returns the exact same step sequence as the Rust reference).
//! * [`LinkScan`] — the markdown wikilink scanner (code fences, inline code
//!   spans, `[[target|alias]]`, `[[target#heading]]`, `[[target^block]]`,
//!   `![[embed]]`), returning raw byte spans that core trims.
//!
//! Both traits have a Rust reference implementation ([`RustWordDiff`],
//! [`RustLinkScan`]) and a Blood implementation ([`BloodWordDiff`],
//! [`BloodLinkScan`]). [`word_diff`] / [`link_scan`] pick Blood when the
//! artifact loads and fall back to Rust otherwise. If the artifact is missing
//! at build time the crate still compiles (`build.rs` simply leaves the
//! `has_blood_wasm` cfg off) and every call falls back to Rust at runtime.
//! Set `ASWATTHA_BLOOD=0` (or `off`/`rust`) to force the Rust path.

mod blood_wasm;
mod rust;

use std::fmt;
use std::sync::OnceLock;

pub use blood_wasm::{artifact_embedded, blood_available, BloodLinkScan, BloodWordDiff};
pub use rust::{RustLinkScan, RustWordDiff};

/// One step of an edit script between two token lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
}

/// A raw wikilink occurrence: `start..end` is the byte span of the target part
/// of `[[...]]` (between `[[` and the earliest of `|`, `#`, `^`, or `]]`),
/// before Unicode trimming; `embed` is true for `![[...]]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawLink {
    pub start: usize,
    pub end: usize,
    pub embed: bool,
}

/// Why a Blood backend call could not produce an answer. Callers fall back to
/// the Rust reference on any error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BloodError {
    /// The WASM artifact is absent or failed to load.
    Unavailable,
    /// An input exceeds the 32-bit WASM address space.
    TooLarge,
    /// The module trapped (or was rejected by the runtime).
    Trap(String),
    /// The module returned records that do not form a valid answer.
    BadOutput(String),
}

impl fmt::Display for BloodError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BloodError::Unavailable => write!(f, "blood backend unavailable"),
            BloodError::TooLarge => write!(f, "input too large for the blood wasm module"),
            BloodError::Trap(msg) => write!(f, "blood trap: {msg}"),
            BloodError::BadOutput(msg) => write!(f, "blood bad output: {msg}"),
        }
    }
}

impl std::error::Error for BloodError {}

/// Bounded Myers over token slices. `Ok(None)` means the edit budget or work
/// limit was exceeded (callers fall back to one coarse change); `Err` means the
/// backend itself could not answer and the caller should use Rust.
pub trait WordDiff {
    fn steps(
        &self,
        a: &[&str],
        b: &[&str],
        max_d: usize,
        work_limit: usize,
    ) -> Result<Option<Vec<Step>>, BloodError>;
}

/// Markdown wikilink scan over LF-normalized UTF-8 text. Spans are byte
/// offsets into `text`; targets are not yet trimmed.
pub trait LinkScan {
    fn scan(&self, text: &str) -> Result<Vec<RawLink>, BloodError>;
}

static BLOOD_WORD_DIFF: BloodWordDiff = BloodWordDiff;
static RUST_WORD_DIFF: RustWordDiff = RustWordDiff;
static BLOOD_LINK_SCAN: BloodLinkScan = BloodLinkScan;
static RUST_LINK_SCAN: RustLinkScan = RustLinkScan;

fn force_rust() -> bool {
    static FORCE: OnceLock<bool> = OnceLock::new();
    *FORCE.get_or_init(|| {
        matches!(
            std::env::var("ASWATTHA_BLOOD").as_deref(),
            Ok("0") | Ok("off") | Ok("rust") | Ok("false")
        )
    })
}

/// Name of the backend [`word_diff`] and [`link_scan`] select right now:
/// `"blood"` or `"rust"`.
pub fn active_backend() -> &'static str {
    if !force_rust() && blood_available() {
        "blood"
    } else {
        "rust"
    }
}

/// The active word-diff backend: Blood when the embedded artifact loads, else
/// the Rust reference.
pub fn word_diff() -> &'static dyn WordDiff {
    if !force_rust() && blood_available() {
        &BLOOD_WORD_DIFF
    } else {
        &RUST_WORD_DIFF
    }
}

/// The active link-scan backend: Blood when the embedded artifact loads, else
/// the Rust reference.
pub fn link_scan() -> &'static dyn LinkScan {
    if !force_rust() && blood_available() {
        &BLOOD_LINK_SCAN
    } else {
        &RUST_LINK_SCAN
    }
}
