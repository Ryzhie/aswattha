mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use aswattha_sync::protocol::{read_frame, write_frame};
use aswattha_sync::*;
use common::*;
use iroh::endpoint::presets;
use iroh::{Endpoint, RelayMode, SecretKey};
use tempfile::TempDir;

const PASSPHRASE: &str = "correct horse battery staple";

fn recording_confirm() -> (ConfirmFn, Arc<Mutex<Option<String>>>) {
    let slot = Arc::new(Mutex::new(None));
    let slot2 = Arc::clone(&slot);
    let cb: ConfirmFn = Arc::new(move |sas: &SasCode| {
        *slot2.lock().unwrap() = Some(sas.to_string());
        true
    });
    (cb, slot)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn envelope_roundtrip_recovery_and_no_plaintext_key() {
    let tmp = TempDir::new().unwrap();
    let dir = tmp.path().join("vault");
    let _ = init_vault(&dir, "Envelope Vault");
    let node = make_node(&dir);
    let ring =
        init_vault_keys(node.store(), node.identity(), PASSPHRASE, now_ms(), Some(8)).unwrap();
    let key = ring.current_key().unwrap();

    // Device envelope unwraps with the device's PQ identity.
    let device_env = std::fs::read(
        node.store()
            .keys_dir()
            .join(format!("device-{}.age", node.identity().device_id)),
    )
    .unwrap();
    let payload =
        unwrap_with_identity(&node.identity().pq_identity().unwrap(), &device_env).unwrap();
    assert_eq!(payload.vault_id, node.store().vault_id());
    assert_eq!(payload.epoch, 1);
    assert_eq!(payload.key().unwrap(), key);

    // Recovery copy unwraps with the passphrase, fails with a wrong one.
    let recovery = std::fs::read(node.store().keys_dir().join("recovery.age")).unwrap();
    let rec_payload = unwrap_recovery(PASSPHRASE, &recovery).unwrap();
    assert_eq!(rec_payload, payload);
    assert!(unwrap_recovery("wrong passphrase", &recovery).is_err());

    // No plaintext key or passphrase inside either envelope file.
    let key_hex = key.to_hex();
    for (name, bytes) in [("device", &device_env), ("recovery", &recovery)] {
        assert!(
            !bytes
                .windows(key_hex.len())
                .any(|w| w == key_hex.as_bytes()),
            "{name} envelope leaked key hex"
        );
        assert!(
            !bytes
                .windows(PASSPHRASE.len())
                .any(|w| w == PASSPHRASE.as_bytes()),
            "{name} envelope leaked passphrase"
        );
    }
    // A different PQ identity cannot unwrap the device copy.
    let stranger = age::pq::Identity::generate();
    assert!(unwrap_with_identity(&stranger, &device_env).is_err());

    // The vault doc records the device and key epoch.
    let vault = node.store().vault_doc().unwrap();
    assert_eq!(vault.key_epoch(), 1);
    assert!(vault.device(&node.identity().device_id).is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pairing_sas_key_handoff_then_sync() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_a, "Pair Vault");
    let note_id = create_note(&dir_a, "Secret Note", "paired phrase\n\nsecond block");
    let _ = init_vault(&dir_b, "Fresh Device");

    let (confirm_a, sas_a) = recording_confirm();
    let node_a = Arc::new(
        SyncNode::open(&dir_a, local_config())
            .unwrap()
            .with_pairing_confirm(confirm_a),
    );
    let ring_a = init_vault_keys(
        node_a.store(),
        node_a.identity(),
        PASSPHRASE,
        now_ms(),
        Some(8),
    )
    .unwrap();
    let key_a = ring_a.current_key().unwrap();
    let node_b = make_node(&dir_b);
    let original_vault_b = node_b.store().vault_id();

    let ep_a = node_a.bind_endpoint(NetworkMode::Local).await.unwrap();
    let ep_b = node_b.bind_endpoint(NetworkMode::Local).await.unwrap();
    let addr_a = SyncNode::local_endpoint_addr(&ep_a);
    let server_a = node_a.spawn_server(&ep_a);

    let (confirm_b, sas_b) = recording_confirm();
    let outcome = pair_as_joiner(&node_b, &ep_b, addr_a.clone(), confirm_b)
        .await
        .unwrap();

    // Both humans saw the same SAS code; MITM identity change was unit-tested.
    let shown_a = sas_a.lock().unwrap().clone().unwrap();
    let shown_b = sas_b.lock().unwrap().clone().unwrap();
    assert_eq!(shown_a, shown_b);
    assert_eq!(outcome.sas.as_str(), shown_a);
    assert_ne!(original_vault_b, outcome.vault_id);
    assert_eq!(outcome.vault_id, node_a.store().vault_id());
    assert_eq!(outcome.epoch, 1);
    assert_eq!(outcome.vault_name, "Pair Vault");

    // Joiner received K_vault and adopted the vault identity.
    let ring_b = KeyRing::load(&node_b.store().local_dir().join("keyring.json"))
        .unwrap()
        .unwrap();
    assert_eq!(ring_b.current_key().unwrap(), key_a);
    assert_eq!(node_b.store().vault_id(), node_a.store().vault_id());

    // Host registered the joiner and wrote its wrapped envelope.
    let vault_a = node_a.store().vault_doc().unwrap();
    let rec_b = vault_a.device(&node_b.identity().device_id).unwrap();
    assert_eq!(rec_b.wrap_recipient, node_b.identity().pq_recipient);
    assert!(rec_b.revoked_at_ms.is_none());
    let env_b = std::fs::read(
        node_a
            .store()
            .keys_dir()
            .join(format!("device-{}.age", node_b.identity().device_id)),
    )
    .unwrap();
    let payload_b =
        unwrap_with_identity(&node_b.identity().pq_identity().unwrap(), &env_b).unwrap();
    assert_eq!(payload_b.key().unwrap(), key_a);

    // Joiner syncs the vault over iroh from the host (snapshots for new docs).
    let report = node_b.sync_with(&ep_b, addr_a.clone()).await.unwrap();
    assert!(report.received_batches >= 1);
    assert!(report.rejected.is_empty());
    assert_eq!(node_b.status().vault_status().state, SyncState::Synced);
    assert_eq!(
        render_note_on_disk(&dir_b, &note_id),
        render_note_on_disk(&dir_a, &note_id)
    );
    let vault_b = node_b.store().vault_doc().unwrap();
    assert!(vault_b.device(&node_a.identity().device_id).is_some());
    assert!(vault_b.device(&node_b.identity().device_id).is_some());

    ep_a.close().await;
    ep_b.close().await;
    server_a.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pairing_host_reject_sends_no_key_and_joiner_reject_aborts() {
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let _ = init_vault(&dir_a, "Host Vault");
    let node_a = Arc::new(
        SyncNode::open(&dir_a, local_config())
            .unwrap()
            .with_pairing_confirm(Arc::new(|_| false)),
    );
    let ring_a = init_vault_keys(
        node_a.store(),
        node_a.identity(),
        PASSPHRASE,
        now_ms(),
        Some(8),
    )
    .unwrap();
    let key_a = ring_a.current_key().unwrap();
    let ep_a = node_a.bind_endpoint(NetworkMode::Local).await.unwrap();
    let addr_a = SyncNode::local_endpoint_addr(&ep_a);
    let server_a = node_a.spawn_server(&ep_a);

    // Host rejects: joiner gets no key.
    let dir_b1 = tmp.path().join("b1");
    let _ = init_vault(&dir_b1, "Fresh B1");
    let node_b1 = make_node(&dir_b1);
    let vault_b1_before = node_b1.store().vault_id();
    let ep_b1 = node_b1.bind_endpoint(NetworkMode::Local).await.unwrap();
    let err = pair_as_joiner(&node_b1, &ep_b1, addr_a.clone(), Arc::new(|_| true))
        .await
        .unwrap_err();
    assert!(matches!(err, SyncError::PermissionDenied(_)), "{err:?}");
    assert!(
        KeyRing::load(&node_b1.store().local_dir().join("keyring.json"))
            .unwrap()
            .is_none()
    );
    assert_eq!(node_b1.store().vault_id(), vault_b1_before);
    assert!(!node_a
        .store()
        .keys_dir()
        .join(format!("device-{}.age", node_b1.identity().device_id))
        .exists());
    assert!(node_a
        .store()
        .vault_doc()
        .unwrap()
        .device(&node_b1.identity().device_id)
        .is_none());
    ep_b1.close().await;

    // Joiner rejects: host must not register it and no envelope is written.
    let dir_b2 = tmp.path().join("b2");
    let _ = init_vault(&dir_b2, "Fresh B2");
    let node_b2 = make_node(&dir_b2);
    let ep_b2 = node_b2.bind_endpoint(NetworkMode::Local).await.unwrap();
    let err = pair_as_joiner(&node_b2, &ep_b2, addr_a.clone(), Arc::new(|_| false))
        .await
        .unwrap_err();
    assert!(matches!(err, SyncError::PermissionDenied(_)), "{err:?}");
    assert!(
        KeyRing::load(&node_b2.store().local_dir().join("keyring.json"))
            .unwrap()
            .is_none()
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(node_a
        .store()
        .vault_doc()
        .unwrap()
        .device(&node_b2.identity().device_id)
        .is_none());
    assert!(!node_a
        .store()
        .keys_dir()
        .join(format!("device-{}.age", node_b2.identity().device_id))
        .exists());
    // The host key never changed.
    assert_eq!(
        KeyRing::load(&node_a.store().local_dir().join("keyring.json"))
            .unwrap()
            .unwrap()
            .current_key()
            .unwrap(),
        key_a
    );

    ep_b2.close().await;
    ep_a.close().await;
    server_a.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pairing_rejects_spoofed_identity_and_tampered_handoff() {
    // 1. SAS changes when a MITM key pair sits in the middle: the attacker
    //    sees different codes on its two legs, and the human sees a mismatch.
    let n_a = [1u8; 32];
    let n_b = [2u8; 32];
    let n_m1 = [3u8; 32];
    let n_m2 = [4u8; 32];
    let sas_ab = derive_sas("device-a", &n_a, "device-b", &n_b);
    let sas_am = derive_sas("device-a", &n_a, "device-m", &n_m1);
    let sas_mb = derive_sas("device-b", &n_b, "device-m", &n_m2);
    assert_ne!(sas_ab, sas_am);
    assert_ne!(sas_ab, sas_mb);
    assert_ne!(sas_am, sas_mb);

    // 2. Host rejects a PairHello whose endpoint id does not match the TLS
    //    connection identity.
    let tmp = TempDir::new().unwrap();
    let dir_a = tmp.path().join("a");
    let _ = init_vault(&dir_a, "Host Vault");
    let (confirm_a, _) = recording_confirm();
    let node_a = Arc::new(
        SyncNode::open(&dir_a, local_config())
            .unwrap()
            .with_pairing_confirm(confirm_a),
    );
    let _ = init_vault_keys(
        node_a.store(),
        node_a.identity(),
        PASSPHRASE,
        now_ms(),
        Some(8),
    )
    .unwrap();
    let ep_a = node_a.bind_endpoint(NetworkMode::Local).await.unwrap();
    let addr_a = SyncNode::local_endpoint_addr(&ep_a);
    let server_a = node_a.spawn_server(&ep_a);

    let attacker = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .secret_key(SecretKey::generate())
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .unwrap();
    let conn = attacker.connect(addr_a.clone(), ALPN).await.unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    let spoof_recipient = age::pq::Identity::generate().to_public().to_string();
    write_frame(
        &mut send,
        &FrameHeader::Pair(PairMessage::Hello {
            endpoint_id: "someone-elses-endpoint-id".into(),
            wrap_recipient: spoof_recipient,
            nonce: vec![7u8; 32],
        }),
        &[],
    )
    .await
    .unwrap();
    let reply = read_frame(&mut recv).await.unwrap();
    match reply {
        Some((FrameHeader::Pair(PairMessage::Abort { reason }), _)) => {
            assert!(reason.contains("identity"), "{reason}");
        }
        other => panic!("expected Abort, got {other:?}"),
    }
    let _ = send.finish();
    attacker.close().await;
    ep_a.close().await;
    server_a.abort();

    // 3. A fake host that completes the SAS exchange but hands over a key
    //    with a bad confirmation tag is rejected; the joiner stores nothing.
    let dir_b = tmp.path().join("b");
    let _ = init_vault(&dir_b, "Joiner");
    let node_b = make_node(&dir_b);
    let vault_b_before = node_b.store().vault_id();
    let ep_b = node_b.bind_endpoint(NetworkMode::Local).await.unwrap();

    let fake_sk = SecretKey::generate();
    let fake_id = fake_sk.public().to_string();
    let fake_pq = age::pq::Identity::generate();
    let fake_recipient = fake_pq.to_public().to_string();
    let fake_ep = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .secret_key(fake_sk)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .unwrap();
    let fake_addr = SyncNode::local_endpoint_addr(&fake_ep);
    let fake_task = tokio::spawn(async move {
        let incoming = fake_ep.accept().await.unwrap();
        let conn = incoming.await.unwrap();
        let (mut send, mut recv) = conn.accept_bi().await.unwrap();
        let first = read_frame(&mut recv).await.unwrap().unwrap();
        let joiner_recipient = match first.0 {
            FrameHeader::Pair(PairMessage::Hello {
                endpoint_id: _,
                wrap_recipient,
                nonce: _,
            }) => wrap_recipient,
            other => panic!("expected PairHello, got {other:?}"),
        };
        write_frame(
            &mut send,
            &FrameHeader::Pair(PairMessage::Hello {
                endpoint_id: fake_id.clone(),
                wrap_recipient: fake_recipient.clone(),
                nonce: vec![9u8; 32],
            }),
            &[],
        )
        .await
        .unwrap();
        let confirm = read_frame(&mut recv).await.unwrap().unwrap();
        match confirm.0 {
            FrameHeader::Pair(PairMessage::Confirm { accepted: true }) => {}
            other => panic!("expected accepted Confirm, got {other:?}"),
        }
        // Handoff with a real wrapped key but a key-check tag for another key.
        let handed_key = VaultKey::from_bytes([7u8; 32]);
        let wrong_key = VaultKey::from_bytes([8u8; 32]);
        let payload = EnvelopePayload::new("fake-vault", 1, &handed_key);
        let wrapped = wrap_for_recipient(&joiner_recipient, &payload).unwrap();
        let bad_check = key_check(&wrong_key, "fake-vault", 1);
        write_frame(
            &mut send,
            &FrameHeader::Pair(PairMessage::KeyHandoff {
                vault_id: "fake-vault".into(),
                vault_name: "Fake".into(),
                epoch: 1,
                wrapped_key: wrapped,
                key_check: bad_check,
            }),
            &[],
        )
        .await
        .unwrap();
        let done = read_frame(&mut recv).await.unwrap().unwrap();
        match done.0 {
            FrameHeader::Pair(PairMessage::Done { ok: false, .. }) => {}
            other => panic!("expected rejected Done, got {other:?}"),
        }
        let _ = send.finish();
        conn.close(0u32.into(), b"done");
    });

    let err = pair_as_joiner(&node_b, &ep_b, fake_addr, Arc::new(|_| true))
        .await
        .unwrap_err();
    assert!(matches!(err, SyncError::Crypto(_)), "{err:?}");
    assert!(
        KeyRing::load(&node_b.store().local_dir().join("keyring.json"))
            .unwrap()
            .is_none()
    );
    assert_eq!(node_b.store().vault_id(), vault_b_before);
    fake_task.await.unwrap();
    ep_b.close().await;
}
