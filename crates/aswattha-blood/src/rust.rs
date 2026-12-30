//! Pure-Rust reference implementations of the two Blood traits. They mirror
//! `aswattha-core`'s bounded Myers and `extract_wikilinks` scanner exactly and
//! serve as the fallback whenever the Blood WASM module is unavailable.

use crate::{BloodError, LinkScan, RawLink, Step, WordDiff};

/// Rust reference for [`WordDiff`] (same algorithm and tie-breaking as
/// `aswattha-core::diff`).
#[derive(Debug, Clone, Copy, Default)]
pub struct RustWordDiff;

impl WordDiff for RustWordDiff {
    fn steps(
        &self,
        a: &[&str],
        b: &[&str],
        max_d: usize,
        work_limit: usize,
    ) -> Result<Option<Vec<Step>>, BloodError> {
        Ok(myers(a, b, max_d, work_limit))
    }
}

/// Bounded Myers shortest edit script over token slices. Returns `None` when
/// the edit distance exceeds `max_d` or the work limit is hit.
pub fn myers(a: &[&str], b: &[&str], max_d: usize, work_limit: usize) -> Option<Vec<Step>> {
    let n = a.len();
    let m = b.len();
    if n == 0 && m == 0 {
        return Some(Vec::new());
    }
    let max = n + m;
    let d_limit = max_d.min(max);
    let size = 2 * max + 3;
    let offset = (max + 1) as isize;
    let mut v = vec![0isize; size];
    let mut trace: Vec<Vec<isize>> = Vec::with_capacity(d_limit + 1);
    let mut work = 0usize;

    for d in 0..=d_limit {
        trace.push(v.clone());
        let di = d as isize;
        let mut k = -di;
        while k <= di {
            work += 1;
            if work > work_limit {
                return None;
            }
            let idx = (k + offset) as usize;
            let mut x = if k == -di || (k != di && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x >= 0
                && y >= 0
                && (x as usize) < n
                && (y as usize) < m
                && a[x as usize] == b[y as usize]
            {
                x += 1;
                y += 1;
                work += 1;
                if work > work_limit {
                    return None;
                }
            }
            v[idx] = x;
            if x as usize >= n && y as usize >= m {
                let mut steps = Vec::new();
                let mut bx = n as isize;
                let mut by = m as isize;
                for back_d in (0..=d).rev() {
                    let vd = &trace[back_d];
                    let bk = bx - by;
                    let bdi = back_d as isize;
                    let prev_k = if bk == -bdi
                        || (bk != bdi
                            && vd[(bk - 1 + offset) as usize] < vd[(bk + 1 + offset) as usize])
                    {
                        bk + 1
                    } else {
                        bk - 1
                    };
                    let prev_x = vd[(prev_k + offset) as usize];
                    let prev_y = prev_x - prev_k;
                    while bx > prev_x && by > prev_y && bx > 0 && by > 0 {
                        bx -= 1;
                        by -= 1;
                        steps.push(Step::Equal(bx as usize, by as usize));
                    }
                    if back_d > 0 {
                        if bx == prev_x {
                            by -= 1;
                            steps.push(Step::Insert(by as usize));
                        } else {
                            bx -= 1;
                            steps.push(Step::Delete(bx as usize));
                        }
                    }
                }
                steps.reverse();
                return Some(steps);
            }
            k += 2;
        }
    }
    None
}

/// Rust reference for [`LinkScan`] (same fence/code-span/target rules as
/// `aswattha-core::markdown::extract_wikilinks`).
#[derive(Debug, Clone, Copy, Default)]
pub struct RustLinkScan;

impl LinkScan for RustLinkScan {
    fn scan(&self, text: &str) -> Result<Vec<RawLink>, BloodError> {
        Ok(scan_raw(text))
    }
}

fn fence_info(line: &str) -> Option<(char, usize)> {
    let trimmed = line.trim_start();
    let mut chars = trimmed.chars();
    let first = chars.next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let mut len = 1;
    for c in chars {
        if c == first {
            len += 1;
        } else {
            break;
        }
    }
    if len < 3 {
        return None;
    }
    if first == '`' && trimmed[len..].contains('`') {
        return None;
    }
    Some((first, len))
}

fn is_closing_fence(line: &str, ch: char, min_len: usize) -> bool {
    let trimmed = line.trim();
    if trimmed.len() < min_len {
        return false;
    }
    let mut len = 0;
    for c in trimmed.chars() {
        if c == ch {
            len += 1;
        } else {
            break;
        }
    }
    len >= min_len && trimmed[len..].trim().is_empty()
}

/// Raw wikilink inner spans over LF-normalized text. Each line first strips
/// the thought-stream branch indentation (leading spaces in pairs), matching
/// `aswattha-core::markdown::extract_references`.
pub fn scan_raw(text: &str) -> Vec<RawLink> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut line_start = 0usize;
    for line in text.split('\n') {
        let line_end = line_start + line.len();
        let spaces = line.bytes().take_while(|b| *b == b' ').count();
        let strip = (spaces / 2) * 2;
        let content_start = line_start + strip;
        let content = &line[strip..];
        if let Some((ch, len)) = fence {
            if is_closing_fence(content, ch, len) {
                fence = None;
            }
            line_start = line_end + 1;
            continue;
        }
        if let Some(fl) = fence_info(content) {
            fence = Some(fl);
            line_start = line_end + 1;
            continue;
        }
        let chars: Vec<(usize, char)> = content.char_indices().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i].1 == '`' {
                let mut run = 0;
                while i + run < chars.len() && chars[i + run].1 == '`' {
                    run += 1;
                }
                i += run;
                let mut found = false;
                while i < chars.len() {
                    if chars[i].1 == '`' {
                        let mut close = 0;
                        while i + close < chars.len() && chars[i + close].1 == '`' {
                            close += 1;
                        }
                        if close == run {
                            i += close;
                            found = true;
                            break;
                        }
                        i += close;
                    } else {
                        i += 1;
                    }
                }
                if !found {
                    break;
                }
                continue;
            }
            if chars[i].1 == '[' && i + 1 < chars.len() && chars[i + 1].1 == '[' {
                let mut end = None;
                let mut j = i + 2;
                while j + 1 < chars.len() {
                    if chars[j].1 == ']' && chars[j + 1].1 == ']' {
                        end = Some(j);
                        break;
                    }
                    j += 1;
                }
                if let Some(end) = end {
                    let inner_start = content_start + chars[i + 2].0;
                    let inner_end = content_start + chars[end].0;
                    let embed = i > 0 && chars[i - 1].1 == '!';
                    out.push(RawLink {
                        start: inner_start,
                        end: inner_end,
                        embed,
                    });
                    i = end + 2;
                    continue;
                }
            }
            i += 1;
        }
        line_start = line_end + 1;
    }
    out
}
