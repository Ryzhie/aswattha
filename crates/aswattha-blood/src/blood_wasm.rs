//! Wasmi-hosted Blood WASM backend.
//!
//! The checked-in `artifacts/aswattha_blood.wasm` is a zero-import
//! wasm32-unknown-unknown cdylib. Each thread lazily instantiates one wasmi
//! interpreter, keeps reusable linear-memory blocks for the input/output
//! buffers, and calls the two exported functions through the two-call
//! size protocol. A trap drops the instance so the next call re-instantiates a
//! clean module; any error makes core fall back to the Rust reference.

use std::cell::RefCell;

use wasmi::{Engine, Func, Linker, Memory, Module, Store, Val};

use crate::{BloodError, LinkScan, RawLink, Step, WordDiff};

#[cfg(has_blood_wasm)]
const WASM: &[u8] = include_bytes!("../artifacts/aswattha_blood.wasm");
#[cfg(not(has_blood_wasm))]
const WASM: &[u8] = &[];

const ABI_VERSION: u32 = 1;

/// Whether a WASM artifact was embedded at build time.
pub fn artifact_embedded() -> bool {
    !WASM.is_empty()
}

/// Whether the Blood WASM module can be instantiated on this thread.
pub fn blood_available() -> bool {
    if WASM.is_empty() {
        return false;
    }
    SLOT.with(|cell| {
        let mut slot = match cell.try_borrow_mut() {
            Ok(slot) => slot,
            Err(_) => return false,
        };
        if slot.unavailable {
            return false;
        }
        if slot.vm.is_none() {
            match BloodVm::new() {
                Ok(vm) => slot.vm = Some(vm),
                Err(_) => {
                    slot.unavailable = true;
                    return false;
                }
            }
        }
        true
    })
}

#[derive(Debug, Clone, Copy, Default)]
struct Block {
    ptr: u32,
    len: u32,
}

const A: usize = 0;
const A_BOUNDS: usize = 1;
const B: usize = 2;
const B_BOUNDS: usize = 3;
const OUT: usize = 4;
const TEXT: usize = 5;
const BLOCKS: usize = 6;

struct BloodVm {
    store: Store<()>,
    memory: Memory,
    alloc: Func,
    free: Func,
    diff_steps: Func,
    link_scan: Func,
    blocks: [Block; BLOCKS],
}

impl BloodVm {
    fn new() -> Result<Self, BloodError> {
        let engine = Engine::default();
        let module = Module::new(&engine, WASM)
            .map_err(|e| BloodError::Trap(format!("wasmi module: {e}")))?;
        let mut store = Store::new(&engine, ());
        let linker = Linker::new(&engine);
        let instance = linker
            .instantiate_and_start(&mut store, &module)
            .map_err(|e| BloodError::Trap(format!("wasmi instantiate: {e}")))?;
        if let Some(ctors) = instance.get_func(&store, "__wasm_call_ctors") {
            ctors
                .call(&mut store, &[], &mut [])
                .map_err(|e| BloodError::Trap(format!("blood ctors: {e}")))?;
        }
        let abi = instance
            .get_func(&store, "blood_abi_version")
            .ok_or_else(|| BloodError::BadOutput("missing blood_abi_version".into()))?;
        let mut out = [Val::I32(0)];
        abi.call(&mut store, &[], &mut out)
            .map_err(|e| BloodError::Trap(format!("blood_abi_version: {e}")))?;
        let version = match out[0] {
            Val::I32(v) => v as u32,
            _ => return Err(BloodError::BadOutput("bad blood_abi_version result".into())),
        };
        if version != ABI_VERSION {
            return Err(BloodError::BadOutput(format!(
                "unsupported blood abi {version} (expected {ABI_VERSION})"
            )));
        }
        let memory = instance
            .get_memory(&store, "memory")
            .ok_or_else(|| BloodError::BadOutput("missing memory export".into()))?;
        let alloc = instance
            .get_func(&store, "blood_alloc")
            .ok_or_else(|| BloodError::BadOutput("missing blood_alloc".into()))?;
        let free = instance
            .get_func(&store, "blood_free")
            .ok_or_else(|| BloodError::BadOutput("missing blood_free".into()))?;
        let diff_steps = instance
            .get_func(&store, "blood_diff_steps")
            .ok_or_else(|| BloodError::BadOutput("missing blood_diff_steps".into()))?;
        let link_scan = instance
            .get_func(&store, "blood_link_scan")
            .ok_or_else(|| BloodError::BadOutput("missing blood_link_scan".into()))?;
        Ok(Self {
            store,
            memory,
            alloc,
            free,
            diff_steps,
            link_scan,
            blocks: [Block::default(); BLOCKS],
        })
    }

    fn ensure(&mut self, idx: usize, need: usize) -> Result<u32, BloodError> {
        if need == 0 {
            return Ok(0);
        }
        let block = self.blocks[idx];
        if block.ptr != 0 && block.len as usize >= need {
            return Ok(block.ptr);
        }
        let new_len = need.max(1024).next_power_of_two();
        if new_len > u32::MAX as usize {
            return Err(BloodError::TooLarge);
        }
        if block.ptr != 0 {
            self.free
                .call(
                    &mut self.store,
                    &[Val::I32(block.ptr as i32), Val::I32(block.len as i32)],
                    &mut [],
                )
                .map_err(|e| BloodError::Trap(format!("blood_free: {e}")))?;
            self.blocks[idx] = Block::default();
        }
        let mut res = [Val::I32(0)];
        self.alloc
            .call(
                &mut self.store,
                &[Val::I32(new_len as i32), Val::I32(16)],
                &mut res,
            )
            .map_err(|e| BloodError::Trap(format!("blood_alloc: {e}")))?;
        let ptr = match res[0] {
            Val::I32(p) => p as u32,
            _ => return Err(BloodError::BadOutput("bad blood_alloc result".into())),
        };
        if ptr == 0 {
            return Err(BloodError::Trap("blood_alloc returned 0".into()));
        }
        self.blocks[idx] = Block {
            ptr,
            len: new_len as u32,
        };
        Ok(ptr)
    }

    fn put(&mut self, idx: usize, bytes: &[u8]) -> Result<(u32, u32), BloodError> {
        if bytes.len() > u32::MAX as usize {
            return Err(BloodError::TooLarge);
        }
        let ptr = self.ensure(idx, bytes.len())?;
        if !bytes.is_empty() {
            self.memory
                .write(&mut self.store, ptr as usize, bytes)
                .map_err(|e| BloodError::Trap(format!("memory write: {e}")))?;
        }
        Ok((ptr, bytes.len() as u32))
    }

    fn read(&self, ptr: u32, len: u32) -> Result<Vec<u8>, BloodError> {
        let mut buf = vec![0u8; len as usize];
        if len > 0 {
            self.memory
                .read(&self.store, ptr as usize, &mut buf)
                .map_err(|e| BloodError::Trap(format!("memory read: {e}")))?;
        }
        Ok(buf)
    }

    fn call_diff(
        &mut self,
        a: &[u8],
        a_bounds: &[u8],
        b: &[u8],
        b_bounds: &[u8],
        max_d: u64,
        work_limit: u64,
    ) -> Result<Option<Vec<u8>>, BloodError> {
        let (a_ptr, a_len) = self.put(A, a)?;
        let (ab_ptr, ab_len) = self.put(A_BOUNDS, a_bounds)?;
        let (b_ptr, b_len) = self.put(B, b)?;
        let (bb_ptr, bb_len) = self.put(B_BOUNDS, b_bounds)?;
        let out_ptr = self.blocks[OUT].ptr;
        let out_len = self.blocks[OUT].len;
        let mut res = [Val::I64(0)];
        self.diff_steps
            .call(
                &mut self.store,
                &[
                    Val::I32(a_ptr as i32),
                    Val::I32(a_len as i32),
                    Val::I32(ab_ptr as i32),
                    Val::I32(ab_len as i32),
                    Val::I32(b_ptr as i32),
                    Val::I32(b_len as i32),
                    Val::I32(bb_ptr as i32),
                    Val::I32(bb_len as i32),
                    Val::I64(max_d as i64),
                    Val::I64(work_limit as i64),
                    Val::I32(out_ptr as i32),
                    Val::I32(out_len as i32),
                ],
                &mut res,
            )
            .map_err(|e| BloodError::Trap(format!("blood_diff_steps: {e}")))?;
        let mut ret = match res[0] {
            Val::I64(v) => v,
            _ => return Err(BloodError::BadOutput("bad blood_diff_steps result".into())),
        };
        if ret == -1 {
            return Ok(None);
        }
        if ret < -1 {
            let need = ret
                .checked_neg()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| BloodError::BadOutput("bad required size".into()))?;
            if need == 0 {
                return Err(BloodError::BadOutput("zero required size".into()));
            }
            let ptr = self.ensure(OUT, need as usize)?;
            let cap = self.blocks[OUT].len;
            let mut res2 = [Val::I64(0)];
            self.diff_steps
                .call(
                    &mut self.store,
                    &[
                        Val::I32(a_ptr as i32),
                        Val::I32(a_len as i32),
                        Val::I32(ab_ptr as i32),
                        Val::I32(ab_len as i32),
                        Val::I32(b_ptr as i32),
                        Val::I32(b_len as i32),
                        Val::I32(bb_ptr as i32),
                        Val::I32(bb_len as i32),
                        Val::I64(max_d as i64),
                        Val::I64(work_limit as i64),
                        Val::I32(ptr as i32),
                        Val::I32(cap as i32),
                    ],
                    &mut res2,
                )
                .map_err(|e| BloodError::Trap(format!("blood_diff_steps: {e}")))?;
            ret = match res2[0] {
                Val::I64(v) => v,
                _ => return Err(BloodError::BadOutput("bad blood_diff_steps result".into())),
            };
            if ret != need as i64 {
                return Err(BloodError::BadOutput(format!(
                    "second diff call returned {ret}, expected {need}"
                )));
            }
            let ptr = self.blocks[OUT].ptr;
            return Ok(Some(self.read(ptr, need)?));
        }
        let ptr = self.blocks[OUT].ptr;
        Ok(Some(self.read(ptr, ret as u32)?))
    }

    fn call_scan(&mut self, text: &[u8]) -> Result<Vec<u8>, BloodError> {
        let (text_ptr, text_len) = self.put(TEXT, text)?;
        let out_ptr = self.blocks[OUT].ptr;
        let out_len = self.blocks[OUT].len;
        let mut res = [Val::I64(0)];
        self.link_scan
            .call(
                &mut self.store,
                &[
                    Val::I32(text_ptr as i32),
                    Val::I32(text_len as i32),
                    Val::I32(out_ptr as i32),
                    Val::I32(out_len as i32),
                ],
                &mut res,
            )
            .map_err(|e| BloodError::Trap(format!("blood_link_scan: {e}")))?;
        let mut ret = match res[0] {
            Val::I64(v) => v,
            _ => return Err(BloodError::BadOutput("bad blood_link_scan result".into())),
        };
        if ret < 0 {
            let need = ret
                .checked_neg()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| BloodError::BadOutput("bad required size".into()))?;
            let ptr = self.ensure(OUT, need as usize)?;
            let cap = self.blocks[OUT].len;
            let mut res2 = [Val::I64(0)];
            self.link_scan
                .call(
                    &mut self.store,
                    &[
                        Val::I32(text_ptr as i32),
                        Val::I32(text_len as i32),
                        Val::I32(ptr as i32),
                        Val::I32(cap as i32),
                    ],
                    &mut res2,
                )
                .map_err(|e| BloodError::Trap(format!("blood_link_scan: {e}")))?;
            ret = match res2[0] {
                Val::I64(v) => v,
                _ => return Err(BloodError::BadOutput("bad blood_link_scan result".into())),
            };
            if ret != need as i64 {
                return Err(BloodError::BadOutput(format!(
                    "second scan call returned {ret}, expected {need}"
                )));
            }
            let ptr = self.blocks[OUT].ptr;
            return self.read(ptr, need);
        }
        let ptr = self.blocks[OUT].ptr;
        self.read(ptr, ret as u32)
    }
}

struct Slot {
    vm: Option<BloodVm>,
    unavailable: bool,
}

thread_local! {
    static SLOT: RefCell<Slot> = const {
        RefCell::new(Slot {
            vm: None,
            unavailable: false,
        })
    };
}

fn with_vm<T>(
    f: impl FnOnce(&mut BloodVm) -> Result<T, BloodError>,
) -> Result<T, BloodError> {
    if WASM.is_empty() {
        return Err(BloodError::Unavailable);
    }
    SLOT.with(|cell| {
        let mut slot = cell.try_borrow_mut().map_err(|_| BloodError::Unavailable)?;
        if slot.unavailable {
            return Err(BloodError::Unavailable);
        }
        if slot.vm.is_none() {
            match BloodVm::new() {
                Ok(vm) => slot.vm = Some(vm),
                Err(e) => {
                    slot.unavailable = true;
                    return Err(e);
                }
            }
        }
        let result = {
            let vm = slot.vm.as_mut().expect("vm present");
            f(vm)
        };
        if matches!(result, Err(BloodError::Trap(_))) {
            slot.vm = None;
        }
        result
    })
}

/// Blood-backed [`WordDiff`]. If the artifact is missing or fails, `steps`
/// returns `Err` and core falls back to [`crate::RustWordDiff`].
#[derive(Debug, Clone, Copy, Default)]
pub struct BloodWordDiff;

impl WordDiff for BloodWordDiff {
    fn steps(
        &self,
        a: &[&str],
        b: &[&str],
        max_d: usize,
        work_limit: usize,
    ) -> Result<Option<Vec<Step>>, BloodError> {
        let (a_buf, a_bounds) = encode_tokens(a)?;
        let (b_buf, b_bounds) = encode_tokens(b)?;
        let bytes = with_vm(|vm| {
            vm.call_diff(
                &a_buf,
                &a_bounds,
                &b_buf,
                &b_bounds,
                max_d as u64,
                work_limit as u64,
            )
        })?;
        match bytes {
            None => Ok(None),
            Some(bytes) => Ok(Some(parse_steps(&bytes, a, b)?)),
        }
    }
}

/// Blood-backed [`LinkScan`].
#[derive(Debug, Clone, Copy, Default)]
pub struct BloodLinkScan;

impl LinkScan for BloodLinkScan {
    fn scan(&self, text: &str) -> Result<Vec<RawLink>, BloodError> {
        let bytes = with_vm(|vm| vm.call_scan(text.as_bytes()))?;
        parse_links(&bytes, text.len())
    }
}

fn encode_tokens(tokens: &[&str]) -> Result<(Vec<u8>, Vec<u8>), BloodError> {
    let n = tokens.len();
    if n >= u32::MAX as usize {
        return Err(BloodError::TooLarge);
    }
    let total: usize = tokens.iter().map(|t| t.len()).sum();
    if total > u32::MAX as usize {
        return Err(BloodError::TooLarge);
    }
    let mut buf = Vec::with_capacity(total);
    let mut bounds = Vec::with_capacity((n + 1) * 4);
    bounds.extend_from_slice(&0u32.to_le_bytes());
    let mut off: u32 = 0;
    for t in tokens {
        buf.extend_from_slice(t.as_bytes());
        off = off
            .checked_add(u32::try_from(t.len()).map_err(|_| BloodError::TooLarge)?)
            .ok_or(BloodError::TooLarge)?;
        bounds.extend_from_slice(&off.to_le_bytes());
    }
    Ok((buf, bounds))
}

fn parse_steps(bytes: &[u8], a: &[&str], b: &[&str]) -> Result<Vec<Step>, BloodError> {
    if !bytes.len().is_multiple_of(12) {
        return Err(BloodError::BadOutput(
            "diff output length is not a multiple of 12".into(),
        ));
    }
    let (chunks, _) = bytes.as_chunks::<12>();
    let mut out = Vec::with_capacity(chunks.len());
    let mut ai = 0usize;
    let mut bi = 0usize;
    for chunk in chunks {
        let tag = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        let x = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as usize;
        let y = u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]) as usize;
        match tag {
            0 => {
                if x != ai || y != bi {
                    return Err(BloodError::BadOutput("equal step out of order".into()));
                }
                match (a.get(x), b.get(y)) {
                    (Some(ax), Some(by)) if ax == by => {}
                    _ => {
                        return Err(BloodError::BadOutput(
                            "equal step token mismatch".into(),
                        ))
                    }
                }
                out.push(Step::Equal(x, y));
                ai += 1;
                bi += 1;
            }
            1 => {
                if x != ai || x >= a.len() {
                    return Err(BloodError::BadOutput("delete step out of order".into()));
                }
                out.push(Step::Delete(x));
                ai += 1;
            }
            2 => {
                if y != bi || y >= b.len() {
                    return Err(BloodError::BadOutput("insert step out of order".into()));
                }
                out.push(Step::Insert(y));
                bi += 1;
            }
            _ => return Err(BloodError::BadOutput(format!("unknown step tag {tag}"))),
        }
    }
    if ai != a.len() || bi != b.len() {
        return Err(BloodError::BadOutput(
            "steps do not cover both token lists".into(),
        ));
    }
    Ok(out)
}

fn parse_links(bytes: &[u8], text_len: usize) -> Result<Vec<RawLink>, BloodError> {
    if !bytes.len().is_multiple_of(12) {
        return Err(BloodError::BadOutput(
            "scan output length is not a multiple of 12".into(),
        ));
    }
    let (chunks, _) = bytes.as_chunks::<12>();
    let mut out = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let start = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as usize;
        let end = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as usize;
        let flags = u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]);
        if start > end || end > text_len || flags & !1 != 0 {
            return Err(BloodError::BadOutput("scan record out of range".into()));
        }
        out.push(RawLink {
            start,
            end,
            embed: flags & 1 != 0,
        });
    }
    Ok(out)
}
