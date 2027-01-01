//! W65 — writing analysis app-service methods.

use aswattha_core::voice::{VaultVoice, VoiceReport};

use crate::{AppResult, AppState};

impl AppState {
    pub fn voice_note(&self, query: &str) -> AppResult<VoiceReport> {
        self.with_vault(|v| Ok(v.voice_note(query)?))
    }

    pub fn voice_vault(&self) -> AppResult<VaultVoice> {
        self.with_vault(|v| Ok(v.voice_vault()?))
    }
}
