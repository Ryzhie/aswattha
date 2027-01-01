//! Offline English frequency bands for the Lexicon (W57).
//!
//! The dataset (`data/word_frequency_10k.txt`) is the top 10,000 English
//! words ranked by frequency
//! count of the Google Web Trillion Word Corpus (Norvig's count_1w, compiled
//! by first20hours/google-10000-english). One word per line; line number =
//! rank (1-based). See `docs/lexicon-frequency.md` for the licence note.
//! Loaded on first use, not at startup.
//!
//! Bands: Core ≤ 1000 · Common 1001–3000 · Uncommon 3001–10000 · Rare
//! (rank beyond the list, or not listed at all). A word's band comes from
//! the most common rank among its lemma and its forms.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

const LIST_TXT: &str = include_str!("../../../data/word_frequency_10k.txt");

pub const CORE_MAX_RANK: u32 = 1000;
pub const COMMON_MAX_RANK: u32 = 3000;
pub const UNCOMMON_MAX_RANK: u32 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrequencyBand {
    Core,
    Common,
    Uncommon,
    Rare,
}

impl Default for FrequencyBand {
    fn default() -> Self {
        FrequencyBand::Rare
    }
}

impl FrequencyBand {
    pub fn as_str(&self) -> &'static str {
        match self {
            FrequencyBand::Core => "core",
            FrequencyBand::Common => "common",
            FrequencyBand::Uncommon => "uncommon",
            FrequencyBand::Rare => "rare",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "core" => Some(FrequencyBand::Core),
            "common" => Some(FrequencyBand::Common),
            "uncommon" => Some(FrequencyBand::Uncommon),
            "rare" => Some(FrequencyBand::Rare),
            _ => None,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            FrequencyBand::Core => "Core",
            FrequencyBand::Common => "Common",
            FrequencyBand::Uncommon => "Uncommon",
            FrequencyBand::Rare => "Rare",
        }
    }

    /// 0 = Core … 3 = Rare — the "how worth learning" axis.
    pub fn index(&self) -> u8 {
        match self {
            FrequencyBand::Core => 0,
            FrequencyBand::Common => 1,
            FrequencyBand::Uncommon => 2,
            FrequencyBand::Rare => 3,
        }
    }
}

fn ranks() -> &'static HashMap<&'static str, u32> {
    static RANKS: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    RANKS.get_or_init(|| {
        let mut map = HashMap::with_capacity(10_000);
        for (i, line) in LIST_TXT.lines().enumerate() {
            let word = line.trim();
            if word.is_empty() {
                continue;
            }
            map.entry(word).or_insert(i as u32 + 1);
        }
        map
    })
}

/// The 1-based rank of a word in the frequency list, if it is in the top 10k.
pub fn rank_of(word: &str) -> Option<u32> {
    let w = word.trim().to_lowercase();
    ranks().get(w.as_str()).copied()
}

pub fn band_of_rank(rank: u32) -> FrequencyBand {
    if rank <= CORE_MAX_RANK {
        FrequencyBand::Core
    } else if rank <= COMMON_MAX_RANK {
        FrequencyBand::Common
    } else if rank <= UNCOMMON_MAX_RANK {
        FrequencyBand::Uncommon
    } else {
        FrequencyBand::Rare
    }
}

/// The most common rank among the lemma and its forms.
pub fn best_rank(lemma: &str, forms: &[String]) -> Option<u32> {
    let mut best = rank_of(lemma);
    for form in forms {
        if let Some(rank) = rank_of(form) {
            best = Some(match best {
                Some(current) => current.min(rank),
                None => rank,
            });
        }
    }
    best
}

pub fn band_for(lemma: &str, forms: &[String]) -> FrequencyBand {
    match best_rank(lemma, forms) {
        Some(rank) => band_of_rank(rank),
        None => FrequencyBand::Rare,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn top_thousand_words_are_core() {
        for word in ["the", "state", "link", "time", "people", "work", "links"] {
            assert_eq!(band_for(word, &[]), FrequencyBand::Core, "{word} should be Core");
        }
    }

    #[test]
    fn band_boundaries_match_the_brief() {
        assert_eq!(band_of_rank(1), FrequencyBand::Core);
        assert_eq!(band_of_rank(1000), FrequencyBand::Core);
        assert_eq!(band_of_rank(1001), FrequencyBand::Common);
        assert_eq!(band_of_rank(3000), FrequencyBand::Common);
        assert_eq!(band_of_rank(3001), FrequencyBand::Uncommon);
        assert_eq!(band_of_rank(10_000), FrequencyBand::Uncommon);
        assert_eq!(band_of_rank(10_001), FrequencyBand::Rare);
    }

    #[test]
    fn unlisted_words_are_rare_and_forms_choose_the_best_rank() {
        assert_eq!(band_for("zyzzogeton", &[]), FrequencyBand::Rare);
        assert_eq!(rank_of("notawordinthecorpus"), None);
        // A rare lemma with a common inflection takes the inflection's band.
        let forms = vec!["link".to_string()];
        assert_eq!(band_for("zyzzogeton", &forms), FrequencyBand::Core);
    }

    #[test]
    fn rank_and_band_round_trip() {
        for band in [
            FrequencyBand::Core,
            FrequencyBand::Common,
            FrequencyBand::Uncommon,
            FrequencyBand::Rare,
        ] {
            assert_eq!(FrequencyBand::parse(band.as_str()), Some(band));
            assert!(!band.label().is_empty());
        }
        assert!(rank_of("the").unwrap() <= CORE_MAX_RANK);
    }
}
