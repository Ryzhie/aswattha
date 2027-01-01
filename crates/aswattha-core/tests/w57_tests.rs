//! W57 integration tests: Lexicon frequency bands (Core / Common / Uncommon /
//! Rare) on words, stats, ordering and the highlight index.

use aswattha_core::frequency::{band_for, band_of_rank, rank_of, FrequencyBand};
use aswattha_core::model::NewNote;
use aswattha_core::{Vault, VaultOptions};
use tempfile::TempDir;

fn temp_vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let state = dir.path().join("state");
    let vault = Vault::init_with_options(
        &root,
        Some("W57 test"),
        VaultOptions {
            state_dir: Some(state),
            auto_reconcile: true,
        },
    )
    .unwrap();
    (dir, vault)
}

#[test]
fn top_thousand_words_are_core_and_common_words_are_not_worth_learning_first() {
    assert_eq!(band_for("state", &[]), FrequencyBand::Core);
    assert_eq!(band_for("link", &[]), FrequencyBand::Core);
    assert_eq!(band_for("evidence", &[]), FrequencyBand::Common);
    assert_eq!(band_for("equation", &[]), FrequencyBand::Uncommon);
    assert_eq!(band_for("invariant", &[]), FrequencyBand::Rare);
    assert_eq!(band_of_rank(1000), FrequencyBand::Core);
    assert_eq!(band_of_rank(1001), FrequencyBand::Common);
    assert_eq!(band_of_rank(3001), FrequencyBand::Uncommon);
    assert!(rank_of("state").unwrap() <= 1000);
}

#[test]
fn lexicon_words_carry_a_band_and_discovery_puts_the_rarer_words_first() {
    let (_dir, mut vault) = temp_vault();
    vault
        .create_note(NewNote {
            title: "Bands note".into(),
            body: "The invariant holds for every state. Evidence from the equation matters to every theorem.\n\nA theorem repeats when it is used twice.".into(),
            ..Default::default()
        })
        .unwrap();

    let overview = vault.lexicon_overview().unwrap();
    let band_of = |lemma: &str| {
        overview
            .words
            .iter()
            .find(|w| w.lemma == lemma)
            .unwrap_or_else(|| panic!("{lemma} should be in the lexicon"))
            .band
    };
    assert_eq!(band_of("state"), FrequencyBand::Core);
    assert_eq!(band_of("evidence"), FrequencyBand::Common);
    assert_eq!(band_of("equation"), FrequencyBand::Uncommon);
    assert_eq!(band_of("invariant"), FrequencyBand::Rare);

    // Core words are de-prioritised: the rare word comes before the common ones.
    let pos = |lemma: &str| overview.words.iter().position(|w| w.lemma == lemma).unwrap();
    assert!(pos("invariant") < pos("state"), "rare word should come before core");
    assert!(pos("equation") < pos("evidence"), "uncommon should come before common");

    assert_eq!(overview.stats.by_band.get("core").copied().unwrap_or(0) >= 1, true);
    assert_eq!(overview.stats.by_band.get("rare").copied().unwrap_or(0) >= 1, true);

    // The highlight index carries the band and the mastery (the UI keeps
    // mastered words and common words out of the underline).
    let index = vault.lexicon_index().unwrap();
    let inv = index.iter().find(|e| e.lemma == "invariant").unwrap();
    assert_eq!(inv.band, FrequencyBand::Rare);
    let state = index.iter().find(|e| e.lemma == "state").unwrap();
    assert_eq!(state.band, FrequencyBand::Core);
    let theorem = index.iter().find(|e| e.lemma == "theorem").unwrap();
    assert_eq!(theorem.mastery, aswattha_core::lexicon::Mastery::Owned);
}
