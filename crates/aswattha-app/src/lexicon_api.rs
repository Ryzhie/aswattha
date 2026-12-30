//! Lexicon app-service methods.

use aswattha_core::lexicon::{
    LexiconLookupInput, LexiconOverview, LexiconReviewInput, WordCard,
};

use serde::Deserialize;

use crate::{AppResult, AppState};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct LexiconAddInput {
    pub word: String,
    #[serde(default)]
    pub gloss: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct LexiconGlossInput {
    pub word_id: String,
    #[serde(default)]
    pub gloss: Option<String>,
}

impl AppState {
    pub fn lexicon_overview(&self) -> AppResult<LexiconOverview> {
        self.with_vault(|v| Ok(v.lexicon_overview()?))
    }

    pub fn lexicon_word(&self, query: &str) -> AppResult<WordCard> {
        self.with_vault(|v| Ok(v.lexicon_word_card(query)?))
    }

    pub fn lexicon_lookup(&self, input: LexiconLookupInput) -> AppResult<WordCard> {
        self.with_vault(|v| Ok(v.lexicon_lookup(input)?))
    }

    pub fn lexicon_add(&self, input: LexiconAddInput) -> AppResult<WordCard> {
        self.with_vault(|v| Ok(v.lexicon_add(&input.word, input.gloss.as_deref())?))
    }

    pub fn lexicon_set_gloss(&self, input: LexiconGlossInput) -> AppResult<WordCard> {
        self.with_vault(|v| Ok(v.lexicon_set_gloss(&input.word_id, input.gloss.as_deref())?))
    }

    pub fn lexicon_review(&self, input: LexiconReviewInput) -> AppResult<WordCard> {
        self.with_vault(|v| Ok(v.lexicon_review(input)?))
    }
}
