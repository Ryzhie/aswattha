//! iroh 1.x transport for `aswattha/sync/1`.
//!
//! One QUIC connection carries a bidirectional session: both peers send
//! `Hello` with per-doc version vectors, then `Update`/`Snapshot` batches for
//! whatever the other lacks, each acked per batch. A periodic catch-up round
//! (default 30 s) re-runs the same exchange to heal anything missed; optional
//! live mode keeps the stream open after catch-up and streams local commits.
//!
//! Sync status is exposed through [`StatusBoard`]: `synced / syncing /
//! offline / error`.

use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use iroh::endpoint::{presets, Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointAddr, RelayMode, TransportAddr};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::{watch, Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;

use crate::crypto::KeyRing;
use crate::docstore::SyncStore;
use crate::error::{Result, SyncError};
use crate::identity::DeviceIdentity;
use crate::ids::DocId;
use crate::pairing;
use crate::protocol::{
    fragment_batch, read_frame, write_frame, Ack, AckStatus, BatchAssembler, BatchKind, BatchStart,
    Done, FrameHeader, Hello, ALPN, PROTOCOL_VERSION,
};
use crate::status::{StatusBoard, SyncState};
use crate::vv::VvSummary;

/// Callback that confirms or rejects a pairing SAS code.
pub type PairingConfirm = Arc<dyn Fn(&crate::identity::SasCode) -> bool + Send + Sync>;

/// Default catch-up cadence (~30 s, matching any-sync's head-sync cadence).
pub const DEFAULT_CATCHUP_INTERVAL: Duration = Duration::from_secs(30);

/// Network mode for an endpoint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetworkMode {
    /// n0 relay + DNS discovery (internet, hole-punched direct or relayed).
    Online,
    /// No relays, no discovery: direct UDP addresses only (LAN/offline and
    /// localhost tests).
    Local,
}

/// Transport and cadence settings.
#[derive(Clone, Debug)]
pub struct SyncConfig {
    pub catchup_interval: Duration,
    pub poll_interval: Duration,
    pub connect_timeout: Duration,
    pub network_mode: NetworkMode,
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            catchup_interval: DEFAULT_CATCHUP_INTERVAL,
            poll_interval: Duration::from_millis(150),
            connect_timeout: Duration::from_secs(10),
            network_mode: NetworkMode::Online,
        }
    }
}

/// Outcome of one sync session.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SyncReport {
    pub peer: Option<String>,
    pub sent_batches: usize,
    pub received_batches: usize,
    pub acked: usize,
    pub applied_docs: Vec<DocId>,
    pub permission_denied: Vec<DocId>,
    pub rejected: Vec<(DocId, String)>,
    pub live: bool,
}

/// One node's sync state: store + identity + status, independent of the
/// transport endpoint.
pub struct SyncNode {
    store: SyncStore,
    identity: DeviceIdentity,
    status: StatusBoard,
    config: SyncConfig,
    pairing_confirm: Option<PairingConfirm>,
}

impl std::fmt::Debug for SyncNode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SyncNode")
            .field("vault_id", &self.store.vault_id())
            .field("device_id", &self.identity.device_id)
            .field("status", &self.status.vault_status())
            .finish()
    }
}

impl SyncNode {
    pub fn new(store: SyncStore, identity: DeviceIdentity, config: SyncConfig) -> Self {
        Self {
            store,
            identity,
            status: StatusBoard::new(),
            config,
            pairing_confirm: None,
        }
    }

    /// Open a node over a vault directory, loading or creating the device
    /// identity in `.aswattha/sync/local/`.
    pub fn open(vault_root: impl AsRef<std::path::Path>, config: SyncConfig) -> Result<Self> {
        let store = SyncStore::open(vault_root)?;
        let identity = DeviceIdentity::load_or_create(
            &store.local_dir(),
            &default_device_name(),
            crate::now_ms(),
        )?;
        Ok(Self::new(store, identity, config))
    }

    /// Set the human-confirmation callback used when this node is the host
    /// side of a pairing (the SAS code is shown on both screens; returning
    /// true accepts).
    pub fn with_pairing_confirm(mut self, confirm: PairingConfirm) -> Self {
        self.pairing_confirm = Some(confirm);
        self
    }

    pub fn store(&self) -> &SyncStore {
        &self.store
    }

    pub fn identity(&self) -> &DeviceIdentity {
        &self.identity
    }

    pub fn status(&self) -> &StatusBoard {
        &self.status
    }

    pub fn config(&self) -> &SyncConfig {
        &self.config
    }

    pub(crate) fn pairing_confirm(&self) -> Option<&PairingConfirm> {
        self.pairing_confirm.as_ref()
    }

    pub fn key_epoch(&self) -> u32 {
        KeyRing::load(&self.store.local_dir().join("keyring.json"))
            .ok()
            .flatten()
            .map(|r| r.current_epoch)
            .unwrap_or(0)
    }

    /// Bind an iroh endpoint for this device. The Ed25519 secret key is the
    /// endpoint id and TLS identity; ALPN is `aswattha/sync/1`.
    pub async fn bind_endpoint(&self, mode: NetworkMode) -> Result<Endpoint> {
        let secret = self.identity.iroh_secret_key()?;
        let builder = match mode {
            NetworkMode::Online => Endpoint::builder(presets::N0),
            NetworkMode::Local => {
                Endpoint::builder(presets::Minimal).relay_mode(RelayMode::Disabled)
            }
        };
        let endpoint = builder
            .secret_key(secret)
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await
            .map_err(|e| SyncError::Transport(format!("bind endpoint: {e}")))?;
        Ok(endpoint)
    }

    /// Direct dialable address for a locally bound endpoint (bound UDP
    /// sockets + endpoint id), usable without any discovery service.
    /// Unspecified bind addresses (`0.0.0.0` / `[::]`) are mapped to
    /// loopback so localhost dials are deterministic.
    pub fn local_endpoint_addr(endpoint: &Endpoint) -> EndpointAddr {
        let addrs = endpoint.bound_sockets().into_iter().map(|addr| {
            let mapped = match addr.ip() {
                std::net::IpAddr::V4(v4) if v4.is_unspecified() => std::net::SocketAddr::new(
                    std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
                    addr.port(),
                ),
                std::net::IpAddr::V6(v6) if v6.is_unspecified() => std::net::SocketAddr::new(
                    std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
                    addr.port(),
                ),
                _ => addr,
            };
            TransportAddr::Ip(mapped)
        });
        EndpointAddr::from_parts(endpoint.id(), addrs)
    }

    /// One catch-up sync session with a peer (Hello -> batches -> Ack).
    pub async fn sync_with(
        self: &Arc<Self>,
        endpoint: &Endpoint,
        peer: EndpointAddr,
    ) -> Result<SyncReport> {
        self.sync_with_options(endpoint, peer, false, None).await
    }

    /// Live session: catch-up, then stream local commits until `run_for`
    /// elapses (or the peer closes). Any missed frames heal on the next
    /// catch-up round.
    pub async fn live_sync(
        self: &Arc<Self>,
        endpoint: &Endpoint,
        peer: EndpointAddr,
        run_for: Duration,
    ) -> Result<SyncReport> {
        self.sync_with_options(endpoint, peer, true, Some(run_for))
            .await
    }

    async fn sync_with_options(
        self: &Arc<Self>,
        endpoint: &Endpoint,
        peer: EndpointAddr,
        live: bool,
        live_for: Option<Duration>,
    ) -> Result<SyncReport> {
        let docs = self.store.doc_ids()?;
        let peer_label = peer.id.to_string();
        self.status.begin_sync(&docs, Some(&peer_label));
        let conn = match tokio::time::timeout(
            self.config.connect_timeout,
            endpoint.connect(peer.clone(), ALPN),
        )
        .await
        {
            Ok(Ok(conn)) => conn,
            Ok(Err(e)) => {
                let msg = format!("connect failed: {e}");
                self.status.set_offline(&msg);
                return Err(SyncError::Transport(msg));
            }
            Err(_) => {
                let msg = "connect timed out".to_string();
                self.status.set_offline(&msg);
                return Err(SyncError::Transport(msg));
            }
        };
        let (send, recv) = match conn.open_bi().await {
            Ok(pair) => pair,
            Err(e) => {
                let msg = format!("open stream failed: {e}");
                self.status.set_offline(&msg);
                return Err(SyncError::Transport(msg));
            }
        };
        let result = run_sync_session(
            Arc::clone(self),
            conn.clone(),
            send,
            recv,
            None,
            live,
            live_for,
        )
        .await;
        match result {
            Ok(mut report) => {
                let mut all = docs;
                for d in &report.applied_docs {
                    if !all.contains(d) {
                        all.push(d.clone());
                    }
                }
                self.status
                    .finish_synced(&all, crate::now_ms(), Some(&peer_label));
                report.peer = Some(peer_label);
                report.live = live;
                conn.close(0u32.into(), b"done");
                Ok(report)
            }
            Err(e) => {
                conn.close(1u32.into(), b"error");
                match &e {
                    SyncError::Transport(_) | SyncError::Io(_) => {
                        self.status.set_offline(&e.to_string())
                    }
                    _ => self.status.set_error(&e.to_string()),
                }
                Err(e)
            }
        }
    }

    /// One catch-up round across all known peers.
    pub async fn run_catchup_round(
        self: &Arc<Self>,
        endpoint: &Endpoint,
        peers: &[EndpointAddr],
    ) -> Vec<Result<SyncReport>> {
        let mut out = Vec::with_capacity(peers.len());
        for peer in peers {
            out.push(self.sync_with(endpoint, peer.clone()).await);
        }
        out
    }

    /// Periodic catch-up loop (~30 s by default) until `shutdown` is notified.
    pub async fn run_catchup_loop(
        self: &Arc<Self>,
        endpoint: &Endpoint,
        peers: Vec<EndpointAddr>,
        interval: Duration,
        shutdown: Arc<Notify>,
    ) {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(interval) => {}
                _ = shutdown.notified() => break,
            }
            let _ = self.run_catchup_round(endpoint, &peers).await;
        }
    }

    /// Spawn the inbound accept loop: sync sessions and pairing requests are
    /// dispatched from the first frame on the accepted bidirectional stream.
    pub fn spawn_server(self: &Arc<Self>, endpoint: &Endpoint) -> JoinHandle<()> {
        let node = Arc::clone(self);
        let ep = endpoint.clone();
        tokio::spawn(async move {
            while let Some(incoming) = ep.accept().await {
                let node = Arc::clone(&node);
                tokio::spawn(async move {
                    if let Ok(conn) = incoming.await {
                        let _ = handle_connection(node, conn).await;
                    }
                });
            }
        })
    }
}

fn default_device_name() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "aswattha-device".to_string())
}

pub(crate) fn build_hello(node: &SyncNode, live: bool) -> Result<Hello> {
    let mut docs = BTreeMap::new();
    for id in node.store.doc_ids()? {
        docs.insert(id.key(), node.store.vv_summary(&id)?);
    }
    Ok(Hello {
        vault_id: node.store.vault_id(),
        device_id: node.identity.device_id.clone(),
        protocol_version: PROTOCOL_VERSION,
        docs,
        key_epoch: node.key_epoch(),
        live,
    })
}

/// Dispatch an accepted connection by its first frame.
async fn handle_connection(node: Arc<SyncNode>, conn: Connection) -> Result<()> {
    let (mut send, mut recv) = conn
        .accept_bi()
        .await
        .map_err(|e| SyncError::Transport(format!("accept stream: {e}")))?;
    let first = read_frame(&mut recv).await?;
    match first {
        Some((FrameHeader::Hello(hello), _)) => {
            let live = hello.live;
            run_sync_session(node, conn, send, recv, Some(hello), live, None).await?;
            Ok(())
        }
        Some((FrameHeader::Pair(msg), _)) => {
            pairing::handle_pair_responder(node, conn, send, recv, msg).await?;
            Ok(())
        }
        Some((FrameHeader::Error { .. }, _)) => Ok(()),
        Some(_) => {
            let _ = write_frame(
                &mut send,
                &FrameHeader::Error {
                    code: "unexpected_frame".into(),
                    message: "expected Hello or PairHello".into(),
                },
                &[],
            )
            .await;
            let _ = send.shutdown().await;
            Ok(())
        }
        None => Ok(()),
    }
}

async fn write_header(
    send: &Arc<AsyncMutex<SendStream>>,
    header: &FrameHeader,
    data: &[u8],
) -> Result<()> {
    let mut guard = send.lock().await;
    write_frame(&mut *guard, header, data).await
}

/// Send a protocol error, half-close the stream and briefly drain the peer
/// so the error frame is delivered before the connection is dropped.
async fn send_error_and_drain(
    send: &Arc<AsyncMutex<SendStream>>,
    recv: &mut RecvStream,
    code: &str,
    message: &str,
) {
    let _ = write_header(
        send,
        &FrameHeader::Error {
            code: code.to_string(),
            message: message.to_string(),
        },
        &[],
    )
    .await;
    {
        let mut guard = send.lock().await;
        let _ = guard.shutdown().await;
    }
    let _ = tokio::time::timeout(Duration::from_millis(300), read_frame(recv)).await;
}

async fn send_batch(
    send: &Arc<AsyncMutex<SendStream>>,
    start: &BatchStart,
    bytes: &[u8],
) -> Result<()> {
    let frames = fragment_batch(start, bytes)?;
    for (header, data) in frames {
        write_header(send, &header, &data).await?;
    }
    Ok(())
}

fn plan_batches(
    store: &SyncStore,
    peer_docs: &BTreeMap<String, VvSummary>,
) -> Result<Vec<(BatchStart, Vec<u8>)>> {
    let mut ids = store.doc_ids()?;
    ids.sort_by_key(|id| match id {
        DocId::Vault => 0,
        DocId::Board(_) => 1,
        DocId::Note(_) => 2,
    });
    let mut out = Vec::new();
    let mut batch_id = 1u64;
    for id in ids {
        let key = id.key();
        let local = store.vv_summary(&id)?;
        let (kind, bytes) = match peer_docs.get(&key) {
            None => (BatchKind::Snapshot, store.export_snapshot(&id)?),
            Some(peer_vv) if peer_vv.covers(&local) => continue,
            Some(peer_vv) if peer_vv.is_empty() => {
                (BatchKind::Snapshot, store.export_snapshot(&id)?)
            }
            Some(peer_vv) => {
                let bytes = store.export_updates(&id, &peer_vv.to_vv())?;
                if bytes.is_empty() {
                    continue;
                }
                (BatchKind::Update, bytes)
            }
        };
        if bytes.is_empty() {
            continue;
        }
        out.push((
            BatchStart {
                batch_id,
                doc_id: id,
                kind,
                total_fragments: 0,
                total_bytes: 0,
                vv: local,
            },
            bytes,
        ));
        batch_id += 1;
    }
    Ok(out)
}

#[derive(Default)]
struct SendSummary {
    sent_batches: usize,
}

#[derive(Default)]
struct RecvSummary {
    received_batches: usize,
    applied_docs: Vec<DocId>,
    permission_denied: Vec<DocId>,
    rejected: Vec<(DocId, String)>,
}

async fn run_sync_session(
    node: Arc<SyncNode>,
    conn: Connection,
    send: SendStream,
    mut recv: RecvStream,
    peer_hello: Option<Hello>,
    live: bool,
    live_for: Option<Duration>,
) -> Result<SyncReport> {
    let send = Arc::new(AsyncMutex::new(send));
    let local_hello = build_hello(&node, live)?;
    write_header(&send, &FrameHeader::Hello(local_hello.clone()), &[]).await?;

    let is_responder = peer_hello.is_some();
    let peer_hello = match peer_hello {
        Some(h) => h,
        None => match read_frame(&mut recv).await? {
            Some((FrameHeader::Hello(h), _)) => h,
            Some((FrameHeader::Error { code, message }, _)) => {
                return Err(SyncError::Protocol(format!("{code}: {message}")));
            }
            Some(_) => return Err(SyncError::Protocol("expected Hello frame".into())),
            None => return Err(SyncError::Transport("peer closed before Hello".into())),
        },
    };

    if peer_hello.protocol_version != PROTOCOL_VERSION {
        let msg = format!(
            "unsupported protocol version {} (this device speaks {})",
            peer_hello.protocol_version, PROTOCOL_VERSION
        );
        send_error_and_drain(&send, &mut recv, "unsupported_version", &msg).await;
        node.status.set_error(&msg);
        return Err(SyncError::Protocol(msg));
    }
    if peer_hello.vault_id != local_hello.vault_id {
        let msg = format!(
            "vault mismatch: peer has {}, local vault is {}",
            peer_hello.vault_id, local_hello.vault_id
        );
        send_error_and_drain(&send, &mut recv, "vault_mismatch", &msg).await;
        node.status.set_error(&msg);
        return Err(SyncError::Protocol(msg));
    }

    let planned = plan_batches(&node.store, &peer_hello.docs)?;
    let peer_known = Arc::new(std::sync::Mutex::new(peer_hello.docs.clone()));
    let sent_map: Arc<std::sync::Mutex<BTreeMap<u64, (DocId, VvSummary)>>> =
        Arc::new(std::sync::Mutex::new(BTreeMap::new()));
    for (start, _) in &planned {
        sent_map
            .lock()
            .expect("sent map")
            .insert(start.batch_id, (start.doc_id.clone(), start.vv.clone()));
    }
    let acked: Arc<std::sync::Mutex<HashSet<u64>>> =
        Arc::new(std::sync::Mutex::new(HashSet::new()));
    let next_batch_id = Arc::new(AtomicU64::new(planned.len() as u64 + 1));
    let (stop_tx, stop_rx) = watch::channel(false);
    let mut stop_rx_send = stop_rx.clone();
    let mut stop_rx_recv = stop_rx;

    let send_fut = async {
        let mut summary = SendSummary::default();
        for (start, bytes) in &planned {
            if *stop_rx_send.borrow() {
                break;
            }
            send_batch(&send, start, bytes).await?;
            peer_known
                .lock()
                .expect("peer known")
                .insert(start.doc_id.key(), start.vv.clone());
            summary.sent_batches += 1;
        }
        write_header(
            &send,
            &FrameHeader::Done(Done {
                batches_sent: summary.sent_batches as u32,
            }),
            &[],
        )
        .await?;
        if live {
            let deadline = live_for.map(|d| tokio::time::Instant::now() + d);
            loop {
                if *stop_rx_send.borrow() {
                    break;
                }
                tokio::select! {
                    _ = tokio::time::sleep(node.config.poll_interval) => {}
                    _ = stop_rx_send.changed() => { break; }
                }
                if let Some(dl) = deadline {
                    if tokio::time::Instant::now() >= dl {
                        let _ = stop_tx.send(true);
                        break;
                    }
                }
                let ids = node.store.doc_ids()?;
                for id in ids {
                    if *stop_rx_send.borrow() {
                        break;
                    }
                    let key = id.key();
                    let local = node.store.vv_summary(&id)?;
                    let known = peer_known
                        .lock()
                        .expect("peer known")
                        .get(&key)
                        .cloned()
                        .unwrap_or_default();
                    if !known.is_empty() && known.covers(&local) {
                        continue;
                    }
                    let (kind, bytes) = if known.is_empty() {
                        (BatchKind::Snapshot, node.store.export_snapshot(&id)?)
                    } else {
                        let bytes = node.store.export_updates(&id, &known.to_vv())?;
                        if bytes.is_empty() {
                            continue;
                        }
                        (BatchKind::Update, bytes)
                    };
                    if bytes.is_empty() {
                        continue;
                    }
                    let bid = next_batch_id.fetch_add(1, Ordering::SeqCst);
                    let start = BatchStart {
                        batch_id: bid,
                        doc_id: id.clone(),
                        kind,
                        total_fragments: 0,
                        total_bytes: 0,
                        vv: local,
                    };
                    sent_map
                        .lock()
                        .expect("sent map")
                        .insert(bid, (id.clone(), start.vv.clone()));
                    send_batch(&send, &start, &bytes).await?;
                    peer_known
                        .lock()
                        .expect("peer known")
                        .insert(key, start.vv.clone());
                    summary.sent_batches += 1;
                }
            }
        }
        Ok::<SendSummary, SyncError>(summary)
    };

    let recv_fut = async {
        let mut summary = RecvSummary::default();
        let mut assembler = BatchAssembler::new();
        let mut peer_done = false;
        loop {
            if *stop_rx_recv.borrow() {
                break;
            }
            let frame = if live {
                tokio::select! {
                    biased;
                    _ = stop_rx_recv.changed() => { break; }
                    r = read_frame(&mut recv) => r,
                }
            } else {
                read_frame(&mut recv).await
            };
            let (header, data) = match frame {
                Ok(Some(f)) => f,
                Ok(None) => {
                    let _ = stop_tx.send(true);
                    break;
                }
                Err(e) => {
                    let _ = stop_tx.send(true);
                    return Err(e);
                }
            };
            match header {
                FrameHeader::BatchStart(start) => {
                    if let Err(e) = assembler.on_start(start) {
                        let _ = stop_tx.send(true);
                        return Err(e);
                    }
                }
                FrameHeader::BatchFragment { batch_id, seq } => {
                    let completed = match assembler.on_fragment(batch_id, seq, data) {
                        Ok(c) => c,
                        Err(e) => {
                            let _ = stop_tx.send(true);
                            return Err(e);
                        }
                    };
                    if let Some(done) = completed {
                        let (status, detail) =
                            node.store.apply_incoming(&done.header.doc_id, &done.bytes);
                        write_header(
                            &send,
                            &FrameHeader::Ack(Ack {
                                batch_id: done.header.batch_id,
                                status,
                                detail: detail.clone(),
                            }),
                            &[],
                        )
                        .await?;
                        peer_known
                            .lock()
                            .expect("peer known")
                            .entry(done.header.doc_id.key())
                            .or_default()
                            .merge(&done.header.vv);
                        summary.received_batches += 1;
                        match status {
                            AckStatus::Ok => {
                                if !summary.applied_docs.contains(&done.header.doc_id) {
                                    summary.applied_docs.push(done.header.doc_id.clone());
                                }
                            }
                            AckStatus::PermissionDenied => {
                                summary.permission_denied.push(done.header.doc_id.clone());
                            }
                            AckStatus::InvalidUpdate => {
                                summary.rejected.push((
                                    done.header.doc_id.clone(),
                                    detail.unwrap_or_else(|| "invalid update".into()),
                                ));
                            }
                        }
                    }
                }
                FrameHeader::Ack(ack) => {
                    acked.lock().expect("acked").insert(ack.batch_id);
                    if ack.status != AckStatus::Ok {
                        if let Some((doc, _)) = sent_map
                            .lock()
                            .expect("sent map")
                            .get(&ack.batch_id)
                            .cloned()
                        {
                            match ack.status {
                                AckStatus::PermissionDenied => {
                                    if !summary.permission_denied.contains(&doc) {
                                        summary.permission_denied.push(doc);
                                    }
                                }
                                _ => summary.rejected.push((
                                    doc,
                                    format!(
                                        "peer rejected batch {}: {:?} {}",
                                        ack.batch_id,
                                        ack.status,
                                        ack.detail.unwrap_or_default()
                                    ),
                                )),
                            }
                        }
                    }
                }
                FrameHeader::Done(_) => {
                    peer_done = true;
                }
                FrameHeader::Error { code, message } => {
                    let _ = stop_tx.send(true);
                    return Err(SyncError::Protocol(format!("{code}: {message}")));
                }
                FrameHeader::Hello(_) | FrameHeader::Pair(_) => {
                    let _ = stop_tx.send(true);
                    return Err(SyncError::Protocol(
                        "unexpected frame during session".into(),
                    ));
                }
            }
            if !live && peer_done {
                let sent = sent_map.lock().expect("sent map");
                let acked_set = acked.lock().expect("acked");
                if sent.keys().all(|id| acked_set.contains(id)) {
                    break;
                }
            }
        }
        Ok::<RecvSummary, SyncError>(summary)
    };

    let (send_res, recv_res) = tokio::join!(send_fut, recv_fut);
    {
        let mut guard = send.lock().await;
        let _ = guard.shutdown().await;
    }
    if is_responder && send_res.is_ok() && recv_res.is_ok() {
        // Keep the connection alive until the dialer has seen our acks/Done
        // and half-closed its send stream; dropping the responder's
        // connection earlier would abort in-flight frames.
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Ok(Some(_)) = read_frame(&mut recv).await {}
        })
        .await;
    }
    let send_summary = send_res?;
    let recv_summary = recv_res?;
    let acked_count = acked.lock().expect("acked").len();
    let _ = conn;
    Ok(SyncReport {
        peer: None,
        sent_batches: send_summary.sent_batches,
        received_batches: recv_summary.received_batches,
        acked: acked_count,
        applied_docs: recv_summary.applied_docs,
        permission_denied: recv_summary.permission_denied,
        rejected: recv_summary.rejected,
        live,
    })
}

/// True when a status is in the middle of a sync.
pub fn is_syncing(board: &StatusBoard) -> bool {
    board.vault_status().state == SyncState::Syncing
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_catchup_is_thirty_seconds() {
        assert_eq!(DEFAULT_CATCHUP_INTERVAL, Duration::from_secs(30));
        let cfg = SyncConfig::default();
        assert_eq!(cfg.catchup_interval, Duration::from_secs(30));
        assert_eq!(cfg.network_mode, NetworkMode::Online);
    }
}
