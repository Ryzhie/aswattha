//! ULID generation and time helpers.
//!
//! Note ids are ULIDs (26 Crockford base32 characters, 48-bit millisecond
//! timestamp + 80 bits of randomness). Internal entity ids are a short prefix
//! plus a ULID (`blk_`, `tak_`, `mom_`, `nmo_`, `edg_`).

use std::sync::{Mutex, OnceLock};

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// Current wall-clock time in milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Format a Unix millisecond timestamp as RFC 3339 UTC (`2026-12-29T15:00:00Z`).
pub fn format_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| ms.to_string())
}

struct GenState {
    last_ms: u64,
    last_rand: u128,
}

static GEN: OnceLock<Mutex<GenState>> = OnceLock::new();

/// Generate a ULID for the current time.
pub fn ulid() -> String {
    ulid_at(now_ms())
}

/// Generate a ULID for an explicit millisecond timestamp. Monotonic within a
/// process: two calls in the same millisecond increment the random component.
pub fn ulid_at(ms: i64) -> String {
    let ms = ms.max(0) as u64;
    let state = GEN.get_or_init(|| {
        Mutex::new(GenState {
            last_ms: 0,
            last_rand: 0,
        })
    });
    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
    let (time, rand) = if ms > st.last_ms {
        (ms, random_80())
    } else {
        let next = st.last_rand + 1;
        if next >> 80 == 0 {
            (st.last_ms, next)
        } else {
            (st.last_ms.saturating_add(1), 0)
        }
    };
    st.last_ms = time;
    st.last_rand = rand;
    encode(time, rand)
}

fn random_80() -> u128 {
    let mut buf = [0u8; 10];
    if getrandom::fill(&mut buf).is_err() {
        let fallback = now_ms() as u128 ^ (std::process::id() as u128) << 32;
        return fallback & ((1u128 << 80) - 1);
    }
    let mut value = 0u128;
    for b in buf {
        value = (value << 8) | b as u128;
    }
    value
}

fn encode(time_ms: u64, rand: u128) -> String {
    let value = ((time_ms as u128 & 0xFFFF_FFFF_FFFF) << 80) | (rand & ((1u128 << 80) - 1));
    let mut out = String::with_capacity(26);
    for i in 0..26 {
        let shift = 125 - 5 * i;
        let idx = ((value >> shift) & 31) as usize;
        out.push(ALPHABET[idx] as char);
    }
    out
}

/// Whether `s` is a canonical 26-character ULID (uppercase Crockford base32).
pub fn is_ulid(s: &str) -> bool {
    s.len() == 26 && s.bytes().all(|b| ALPHABET.contains(&b))
}

/// Generate a prefixed internal id, e.g. `new_prefixed("blk_")`.
pub fn new_prefixed(prefix: &str) -> String {
    format!("{prefix}{}", ulid())
}

/// Extract the millisecond timestamp encoded in a canonical ULID, if valid.
pub fn ulid_timestamp(s: &str) -> Option<i64> {
    if !is_ulid(s) {
        return None;
    }
    let mut value: u128 = 0;
    for b in s.bytes() {
        let idx = ALPHABET.iter().position(|c| *c == b)? as u128;
        value = (value << 5) | idx;
    }
    Some(((value >> 80) & 0xFFFF_FFFF_FFFF) as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_canonical_ulids() {
        let a = ulid();
        let b = ulid();
        assert_eq!(a.len(), 26);
        assert!(is_ulid(&a));
        assert!(is_ulid(&b));
        assert_ne!(a, b);
        let ts = ulid_timestamp(&a).unwrap();
        assert!((now_ms() - ts).abs() < 5_000);
    }

    #[test]
    fn monotonic_within_same_millisecond() {
        let ids: Vec<String> = (0..100).map(|_| ulid_at(1_700_000_000_000)).collect();
        for pair in ids.windows(2) {
            assert!(pair[0] < pair[1], "ULIDs must sort in creation order");
        }
        assert!(ids.iter().all(|s| is_ulid(s)));
    }

    #[test]
    fn sorts_by_time_across_milliseconds() {
        let a = ulid_at(1_700_000_000_000);
        let b = ulid_at(1_700_000_000_001);
        assert!(a < b);
    }

    #[test]
    fn prefixed_ids_keep_ulid_core() {
        let id = new_prefixed("blk_");
        assert!(id.starts_with("blk_"));
        assert!(is_ulid(&id[4..]));
    }

    #[test]
    fn rejects_bad_ulids() {
        assert!(!is_ulid(""));
        assert!(!is_ulid("01ARZ3NDEKTSV4RRFFQ69G5FA"));
        assert!(!is_ulid("01arz3ndektsv4rrffq69g5fav"));
        assert!(!is_ulid("01ARZ3NDEKTSV4RRFFQ69G5FAI"));
    }

    #[test]
    fn formats_rfc3339_utc() {
        assert_eq!(format_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_rfc3339(1_700_000_000_000), "2023-11-14T22:13:20Z");
    }
}
