//! W81 — the folder index id: the short, readable handle a note carries on
//! its folder's index page (the branch's table of contents).
//!
//! A note id is a ULID: 10 Crockford base32 characters of millisecond time
//! followed by 16 random characters. Every note written in the same window
//! shares the leading characters, so the readable handle is the tail of the
//! id: six characters, uppercased. It depends on the note id alone, so it
//! never changes when the note is renamed, moved between folders, or when
//! other notes come and go. Mirrored in the desktop app at
//! `apps/desktop/src/lib/folderIndex.ts`.

/// Length of a note's folder index id.
pub const INDEX_ID_LEN: usize = 6;

/// The folder index id of a note: the last six alphanumeric characters of
/// its id, uppercased. Ids shorter than six characters are used whole; an
/// empty id yields `000000`.
pub fn index_id(note_id: &str) -> String {
    let clean: Vec<char> = note_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if clean.is_empty() {
        return "0".repeat(INDEX_ID_LEN);
    }
    let start = clean.len().saturating_sub(INDEX_ID_LEN);
    clean[start..].iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_tail_of_the_ulid() {
        // ULIDs share their leading timestamp characters; the tail is what
        // tells two notes apart.
        assert_eq!(index_id("01JAR4Z7M0K7F2MQ6T4W8B9X1D"), "8B9X1D");
        assert_eq!(index_id("01DEMO000000000000000001"), "000001");
        assert_eq!(index_id("01DEMO000000000000000002"), "000002");
    }

    #[test]
    fn is_uppercase_and_ignores_separators() {
        assert_eq!(index_id("01jark7f2mq"), "K7F2MQ");
        assert_eq!(index_id("note-ab_cd-ef12"), "CDEF12");
        assert_eq!(index_id("abcdef"), "ABCDEF");
    }

    #[test]
    fn short_and_empty_ids_stay_well_formed() {
        assert_eq!(index_id("ab"), "AB");
        assert_eq!(index_id(""), "000000");
        assert_eq!(index_id("---"), "000000");
    }

    #[test]
    fn is_deterministic() {
        let id = "01JAR4Z7M0K7F2MQ6T4W8B9X1D";
        assert_eq!(index_id(id), index_id(id));
    }
}
