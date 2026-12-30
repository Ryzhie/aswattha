//! Fractional order keys for siblings in the sentence-block tree.
//!
//! Keys are base-62 strings ordered lexicographically (ASCII order matches the
//! alphabet order: `0-9` < `A-Z` < `a-z`). `key_between(a, b)` always returns
//! a key strictly between `a` and `b`; `None` means an open bound. A new child
//! appended after its last sibling uses `key_between(last, None)`.

const ALPHABET: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_DIGIT: u8 = 61;
const MID_DIGIT: u8 = 31; // 'V'

fn digit_index(b: u8) -> Option<u8> {
    ALPHABET.iter().position(|&c| c == b).map(|i| i as u8)
}

fn digit_char(d: u8) -> char {
    ALPHABET[(d.min(MAX_DIGIT)) as usize] as char
}

fn digits(key: &str) -> Vec<u8> {
    key.bytes()
        .map(|b| digit_index(b).unwrap_or(MAX_DIGIT))
        .collect()
}

/// A key strictly after `a` with an open upper bound: increment the rightmost
/// digit that is not maximal (truncating the rest), or extend when all digits
/// are maximal. The empty key maps to the mid digit.
fn after(a: &[u8]) -> Vec<u8> {
    if a.is_empty() {
        return vec![MID_DIGIT];
    }
    let mut out = a.to_vec();
    for i in (0..out.len()).rev() {
        if out[i] < MAX_DIGIT {
            out[i] += 1;
            out.truncate(i + 1);
            return out;
        }
    }
    out.push(MID_DIGIT);
    out
}

/// A key strictly before `b` with an open lower bound: decrement the rightmost
/// digit that is not zero (truncating the rest). Falls back to prepending the
/// mid digit when `b` is all zeroes (unreachable for keys minted here).
fn before(b: &[u8]) -> Vec<u8> {
    if b.is_empty() {
        return vec![MID_DIGIT];
    }
    let mut out = b.to_vec();
    for i in (0..out.len()).rev() {
        if out[i] > 0 {
            out[i] -= 1;
            out.truncate(i + 1);
            return out;
        }
    }
    let mut fallback = vec![MID_DIGIT];
    fallback.extend_from_slice(b);
    fallback
}

/// Return a key strictly between `a` and `b` (exclusive). `None` is an open
/// bound. If both bounds are `Some` and `a >= b` the bounds are invalid; the
/// function still returns a deterministic key after `a`.
pub fn key_between(a: Option<&str>, b: Option<&str>) -> String {
    match (a, b) {
        (None, None) => digit_char(MID_DIGIT).to_string(),
        (Some(a), None) => encode(&after(&digits(a))),
        (None, Some(b)) => encode(&before(&digits(b))),
        (Some(a), Some(b)) => encode(&between(&digits(a), &digits(b))),
    }
}

fn encode(digits: &[u8]) -> String {
    digits.iter().map(|&d| digit_char(d)).collect()
}

fn between(a: &[u8], b: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0usize;
    loop {
        let ad: i32 = a.get(i).map(|&d| d as i32).unwrap_or(-1);
        let bd: i32 = match b.get(i) {
            Some(&d) => d as i32,
            None => {
                // b is exhausted. If we got here, the bounds are invalid
                // (a >= b or a == b); fall back to something after a.
                return after(a);
            }
        };
        if ad == bd {
            out.push(ad as u8);
            i += 1;
            continue;
        }
        if ad > bd {
            return after(a);
        }
        // ad < bd
        if bd - ad > 1 {
            let mut mid = (ad + bd) / 2;
            if ad < 0 && mid == 0 {
                // Never mint a leading zero digit when the lower bound is
                // open, so `before` always has room.
                mid = 1;
                if mid >= bd {
                    // bd == 1: no digit in (open, 1); take b's digit and go
                    // below b's suffix.
                    out.push(0);
                    out.extend(before(&b[i + 1..]));
                    return out;
                }
            }
            out.push(mid as u8);
            return out;
        }
        // bd == ad + 1
        if ad >= 0 {
            out.push(ad as u8);
            out.extend(after(&a[i + 1..]));
            return out;
        }
        // ad == -1, bd == 0: take 0 and stay below b's suffix.
        out.push(0);
        out.extend(before(&b[i + 1..]));
        return out;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_bounds() {
        let k = key_between(None, None);
        assert_eq!(k, "V");
        assert!(key_between(None, Some("V")).as_str() < "V");
        assert!(key_between(Some("V"), None).as_str() > "V");
    }

    #[test]
    fn between_is_strict_and_monotonic() {
        let mut keys = Vec::new();
        let mut prev: Option<String> = None;
        for _ in 0..50 {
            let k = key_between(prev.as_deref(), None);
            if let Some(p) = &prev {
                assert!(p.as_str() < k.as_str(), "{p} !< {k}");
            }
            keys.push(k.clone());
            prev = Some(k);
        }
        for w in keys.windows(2) {
            let mid = key_between(Some(&w[0]), Some(&w[1]));
            assert!(
                w[0].as_str() < mid.as_str() && mid.as_str() < w[1].as_str(),
                "{} < {} < {} failed",
                w[0],
                mid,
                w[1]
            );
        }
    }

    #[test]
    fn repeated_insertion_in_the_same_gap_terminates_and_orders() {
        let mut lo = "V".to_string();
        let hi = "W".to_string();
        for _ in 0..30 {
            let mid = key_between(Some(&lo), Some(&hi));
            assert!(lo.as_str() < mid.as_str(), "{lo} !< {mid}");
            assert!(mid.as_str() < hi.as_str(), "{mid} !< {hi}");
            lo = mid;
        }
        let mut hi = "W".to_string();
        let lo = "V".to_string();
        for _ in 0..30 {
            let mid = key_between(Some(&lo), Some(&hi));
            assert!(lo.as_str() < mid.as_str(), "{lo} !< {mid}");
            assert!(mid.as_str() < hi.as_str(), "{mid} !< {hi}");
            hi = mid;
        }
    }

    #[test]
    fn prepend_never_produces_a_leading_zero() {
        let mut hi = key_between(None, None);
        for _ in 0..25 {
            let k = key_between(None, Some(&hi));
            assert!(!k.starts_with('0'), "leading zero in {k}");
            assert!(k.as_str() < hi.as_str(), "{k} !< {hi}");
            hi = k;
        }
    }
}
