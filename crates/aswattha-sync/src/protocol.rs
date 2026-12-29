//! Wire protocol for `aswattha/sync/1`.
//!
//! Message model: `Hello(docs -> VV summary) -> Update/Snapshot batches ->
//! Ack`, with `Done` closing the catch-up phase and pairing messages sharing
//! the same framing. Large batches are split into fragments so no frame
//! exceeds 256 KB; the receiver reassembles and acks once per batch.
//!
//! Framing: `u32 length | u32 header_len | header_json | data`, where
//! `length = 4 + header_len + data.len()` and `length <= MAX_FRAME_BYTES`.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::error::{Result, SyncError};
use crate::ids::DocId;
use crate::vv::VvSummary;

/// ALPN for the sync transport.
pub const ALPN: &[u8] = b"aswattha/sync/1";
pub const PROTOCOL_VERSION: u32 = 1;
/// Maximum frame body size (256 KB).
pub const MAX_FRAME_BYTES: usize = 256 * 1024;
/// Payload chunk size per fragment (leaves room for the header inside a frame).
pub const FRAGMENT_CHUNK_BYTES: usize = 192 * 1024;
/// Upper bound on one reassembled batch (64 MB) to bound memory.
pub const MAX_BATCH_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AckStatus {
    Ok,
    InvalidUpdate,
    PermissionDenied,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchKind {
    Update,
    Snapshot,
}

/// Opening message: vault/device identity and per-doc version vectors.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Hello {
    pub vault_id: String,
    pub device_id: String,
    pub protocol_version: u32,
    /// DocId key -> version vector summary.
    pub docs: BTreeMap<String, VvSummary>,
    #[serde(default)]
    pub key_epoch: u32,
    /// When true, both sides keep the stream open after catch-up and stream
    /// local commits until the connection closes.
    #[serde(default)]
    pub live: bool,
}

/// Header of one Update/Snapshot batch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BatchStart {
    pub batch_id: u64,
    pub doc_id: DocId,
    pub kind: BatchKind,
    pub total_fragments: u32,
    pub total_bytes: usize,
    /// Sender's version vector for this doc after the batch, so the receiver
    /// knows what the peer already has.
    pub vv: VvSummary,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Ack {
    pub batch_id: u64,
    pub status: AckStatus,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Done {
    pub batches_sent: u32,
}

/// Pairing messages carried over the same iroh ALPN.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PairMessage {
    Hello {
        endpoint_id: String,
        wrap_recipient: String,
        nonce: Vec<u8>,
    },
    Confirm {
        accepted: bool,
    },
    Abort {
        reason: String,
    },
    KeyHandoff {
        vault_id: String,
        vault_name: String,
        epoch: u32,
        wrapped_key: Vec<u8>,
        key_check: String,
    },
    Done {
        ok: bool,
        detail: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FrameHeader {
    Hello(Hello),
    BatchStart(BatchStart),
    BatchFragment { batch_id: u64, seq: u32 },
    Ack(Ack),
    Done(Done),
    Error { code: String, message: String },
    Pair(PairMessage),
}

/// Encode one frame into bytes (length prefix included).
pub fn encode_frame(header: &FrameHeader, data: &[u8]) -> Result<Vec<u8>> {
    let header_json = serde_json::to_vec(header)?;
    let body_len = 4 + header_json.len() + data.len();
    if body_len > MAX_FRAME_BYTES {
        return Err(SyncError::Protocol(format!(
            "frame body {body_len} exceeds limit {MAX_FRAME_BYTES}"
        )));
    }
    let mut out = Vec::with_capacity(4 + body_len);
    out.extend_from_slice(&(body_len as u32).to_be_bytes());
    out.extend_from_slice(&(header_json.len() as u32).to_be_bytes());
    out.extend_from_slice(&header_json);
    out.extend_from_slice(data);
    Ok(out)
}

/// Decode one frame from a complete buffer. Returns the frame and bytes used.
pub fn decode_frame(buf: &[u8]) -> Result<(FrameHeader, Vec<u8>, usize)> {
    if buf.len() < 4 {
        return Err(SyncError::Protocol("short frame".into()));
    }
    let body_len = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    if body_len > MAX_FRAME_BYTES {
        return Err(SyncError::Protocol(format!(
            "frame body {body_len} exceeds limit {MAX_FRAME_BYTES}"
        )));
    }
    if buf.len() < 4 + body_len {
        return Err(SyncError::Protocol("truncated frame".into()));
    }
    let body = &buf[4..4 + body_len];
    if body.len() < 4 {
        return Err(SyncError::Protocol("frame body too short".into()));
    }
    let header_len = u32::from_be_bytes([body[0], body[1], body[2], body[3]]) as usize;
    if 4 + header_len > body.len() {
        return Err(SyncError::Protocol("frame header overruns body".into()));
    }
    let header: FrameHeader = serde_json::from_slice(&body[4..4 + header_len])?;
    let data = body[4 + header_len..].to_vec();
    Ok((header, data, 4 + body_len))
}

/// Write one frame to an async stream.
pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    header: &FrameHeader,
    data: &[u8],
) -> Result<()> {
    let bytes = encode_frame(header, data)?;
    writer
        .write_all(&bytes)
        .await
        .map_err(|e| SyncError::Transport(format!("write frame: {e}")))?;
    writer
        .flush()
        .await
        .map_err(|e| SyncError::Transport(format!("flush frame: {e}")))?;
    Ok(())
}

/// Read one frame from an async stream; `None` on clean EOF before a frame.
pub async fn read_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
) -> Result<Option<(FrameHeader, Vec<u8>)>> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(SyncError::Transport(format!("read frame length: {e}"))),
    }
    let body_len = u32::from_be_bytes(len_buf) as usize;
    if !(4..=MAX_FRAME_BYTES).contains(&body_len) {
        return Err(SyncError::Protocol(format!(
            "invalid frame body length {body_len}"
        )));
    }
    let mut body = vec![0u8; body_len];
    reader
        .read_exact(&mut body)
        .await
        .map_err(|e| SyncError::Transport(format!("read frame body: {e}")))?;
    let header_len = u32::from_be_bytes([body[0], body[1], body[2], body[3]]) as usize;
    if 4 + header_len > body.len() {
        return Err(SyncError::Protocol("frame header overruns body".into()));
    }
    let header: FrameHeader = serde_json::from_slice(&body[4..4 + header_len])?;
    Ok(Some((header, body[4 + header_len..].to_vec())))
}

/// Split a batch into `BatchStart` + fragment frames (each frame <= 256 KB).
pub fn fragment_batch(header: &BatchStart, bytes: &[u8]) -> Result<Vec<(FrameHeader, Vec<u8>)>> {
    if bytes.len() > MAX_BATCH_BYTES {
        return Err(SyncError::Protocol(format!(
            "batch of {} bytes exceeds limit {MAX_BATCH_BYTES}",
            bytes.len()
        )));
    }
    let chunks: Vec<&[u8]> = if bytes.is_empty() {
        vec![&[][..]]
    } else {
        bytes.chunks(FRAGMENT_CHUNK_BYTES).collect()
    };
    let mut out = Vec::with_capacity(chunks.len() + 1);
    let mut start = header.clone();
    start.total_fragments = chunks.len() as u32;
    start.total_bytes = bytes.len();
    out.push((FrameHeader::BatchStart(start.clone()), Vec::new()));
    for (seq, chunk) in chunks.into_iter().enumerate() {
        out.push((
            FrameHeader::BatchFragment {
                batch_id: start.batch_id,
                seq: seq as u32,
            },
            chunk.to_vec(),
        ));
    }
    Ok(out)
}

struct PendingBatch {
    header: BatchStart,
    chunks: Vec<Option<Vec<u8>>>,
    received: u32,
    received_bytes: usize,
}

/// A complete reassembled batch ready to apply.
#[derive(Clone, Debug)]
pub struct CompletedBatch {
    pub header: BatchStart,
    pub bytes: Vec<u8>,
}

/// Reassembles fragmented batches from frames.
#[derive(Default)]
pub struct BatchAssembler {
    pending: HashMap<u64, PendingBatch>,
}

impl BatchAssembler {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn on_start(&mut self, header: BatchStart) -> Result<()> {
        if header.total_fragments == 0 {
            return Err(SyncError::Protocol("batch with zero fragments".into()));
        }
        if header.total_bytes > MAX_BATCH_BYTES {
            return Err(SyncError::Protocol(format!(
                "batch of {} bytes exceeds limit {MAX_BATCH_BYTES}",
                header.total_bytes
            )));
        }
        if self.pending.contains_key(&header.batch_id) {
            return Err(SyncError::Protocol(format!(
                "duplicate batch id {}",
                header.batch_id
            )));
        }
        let total = header.total_fragments as usize;
        self.pending.insert(
            header.batch_id,
            PendingBatch {
                header,
                chunks: vec![None; total],
                received: 0,
                received_bytes: 0,
            },
        );
        Ok(())
    }

    pub fn on_fragment(
        &mut self,
        batch_id: u64,
        seq: u32,
        data: Vec<u8>,
    ) -> Result<Option<CompletedBatch>> {
        let Some(pending) = self.pending.get_mut(&batch_id) else {
            return Err(SyncError::Protocol(format!(
                "fragment for unknown batch {batch_id}"
            )));
        };
        let total = pending.chunks.len();
        if seq as usize >= total {
            return Err(SyncError::Protocol(format!(
                "fragment {seq} out of range for batch {batch_id}"
            )));
        }
        if pending.chunks[seq as usize].is_none() {
            pending.received_bytes += data.len();
            if pending.received_bytes > pending.header.total_bytes {
                return Err(SyncError::Protocol(format!(
                    "batch {batch_id} exceeded declared size"
                )));
            }
            pending.chunks[seq as usize] = Some(data);
            pending.received += 1;
        }
        if pending.received < pending.header.total_fragments {
            return Ok(None);
        }
        let done = self
            .pending
            .remove(&batch_id)
            .expect("pending batch exists");
        let mut bytes = Vec::with_capacity(done.header.total_bytes);
        for chunk in done.chunks.into_iter() {
            bytes.extend_from_slice(&chunk.unwrap_or_default());
        }
        if bytes.len() != done.header.total_bytes {
            return Err(SyncError::Protocol(format!(
                "batch {batch_id} reassembled to {} bytes, expected {}",
                bytes.len(),
                done.header.total_bytes
            )));
        }
        Ok(Some(CompletedBatch {
            header: done.header,
            bytes,
        }))
    }

    pub fn pending_batches(&self) -> usize {
        self.pending.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_roundtrip_and_limit() {
        let header = FrameHeader::Ack(Ack {
            batch_id: 7,
            status: AckStatus::Ok,
            detail: None,
        });
        let bytes = encode_frame(&header, b"payload").unwrap();
        let (decoded, data, used) = decode_frame(&bytes).unwrap();
        assert_eq!(decoded, header);
        assert_eq!(data, b"payload");
        assert_eq!(used, bytes.len());

        let too_big = vec![0u8; MAX_FRAME_BYTES];
        assert!(encode_frame(&header, &too_big).is_err());
    }

    #[test]
    fn large_batch_fragments_and_reassembles() {
        let payload: Vec<u8> = (0..600_000u32)
            .map(|i| (i.wrapping_mul(2654435761) >> 13) as u8)
            .collect();
        let start = BatchStart {
            batch_id: 1,
            doc_id: DocId::Note("n1".into()),
            kind: BatchKind::Update,
            total_fragments: 0,
            total_bytes: 0,
            vv: VvSummary::default(),
        };
        let frames = fragment_batch(&start, &payload).unwrap();
        assert!(frames.len() > 2);
        for (h, data) in &frames {
            let encoded = encode_frame(h, data).unwrap();
            assert!(encoded.len() <= 4 + MAX_FRAME_BYTES);
        }
        let mut asm = BatchAssembler::new();
        let mut completed = None;
        for (h, data) in frames {
            match h {
                FrameHeader::BatchStart(s) => asm.on_start(s).unwrap(),
                FrameHeader::BatchFragment { batch_id, seq } => {
                    if let Some(c) = asm.on_fragment(batch_id, seq, data).unwrap() {
                        completed = Some(c);
                    }
                }
                _ => panic!("unexpected frame"),
            }
        }
        let completed = completed.unwrap();
        assert_eq!(completed.header.total_fragments as usize, 4);
        assert_eq!(completed.bytes, payload);
    }

    #[test]
    fn fragment_order_and_duplicates_are_tolerated() {
        let payload: Vec<u8> = (0..300_000u32).map(|i| i as u8).collect();
        let start = BatchStart {
            batch_id: 2,
            doc_id: DocId::Vault,
            kind: BatchKind::Snapshot,
            total_fragments: 0,
            total_bytes: 0,
            vv: VvSummary::default(),
        };
        let frames = fragment_batch(&start, &payload).unwrap();
        let mut start_hdr = None;
        let mut frags: Vec<_> = frames
            .into_iter()
            .filter_map(|(h, d)| match h {
                FrameHeader::BatchStart(s) => {
                    assert_eq!(s.batch_id, 2);
                    start_hdr = Some(s);
                    None
                }
                FrameHeader::BatchFragment { batch_id, seq } => Some((batch_id, seq, d)),
                _ => None,
            })
            .collect();
        let start = start_hdr.unwrap();
        assert!(start.total_fragments > 1);
        frags.reverse();
        let mut asm = BatchAssembler::new();
        asm.on_start(start).unwrap();
        let mut out = None;
        // Duplicate first fragment then all in reverse.
        let dup = frags[0].clone();
        for (b, s, d) in std::iter::once(dup).chain(frags) {
            out = asm.on_fragment(b, s, d).unwrap().or(out);
        }
        assert_eq!(out.unwrap().bytes, payload);
    }
}
