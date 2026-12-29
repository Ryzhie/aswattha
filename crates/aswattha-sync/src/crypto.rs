//! Keys, envelopes and AEAD for the sync layer.
//!
//! * `K_vault` (32 random bytes) encrypts sync bundles and never leaves a
//!   device unencrypted.
//! * The two-level envelope stores `K_vault` wrapped to each device's age
//!   post-quantum recipient (`age1pq1…`) plus one passphrase recovery copy
//!   (age scrypt recipient).
//! * Bundles use XChaCha20-Poly1305 with `K_vault`; the manifest entry's
//!   `(vault_id, epoch, seq)` is bound as associated data.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;

use age::secrecy::SecretString;
use base64::Engine as _;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::error::{Result, SyncError};

const NONCE_LEN: usize = 24;

type HmacSha256 = Hmac<Sha256>;

/// 32-byte vault key. Debug output is redacted.
#[derive(Clone, PartialEq, Eq)]
pub struct VaultKey([u8; 32]);

impl std::fmt::Debug for VaultKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("VaultKey(<redacted>)")
    }
}

impl VaultKey {
    pub fn generate() -> Result<Self> {
        let bytes = random_bytes::<32>()?;
        Ok(VaultKey(bytes))
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        VaultKey(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    pub fn to_hex(&self) -> String {
        hex::encode(self.0)
    }

    pub fn from_hex(s: &str) -> Result<Self> {
        let bytes = hex::decode(s.trim())
            .map_err(|e| SyncError::Crypto(format!("invalid key hex: {e}")))?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| SyncError::Crypto("vault key must be 32 bytes".into()))?;
        Ok(VaultKey(arr))
    }
}

/// Fill `N` bytes from the OS CSPRNG.
pub fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| SyncError::Crypto(format!("rng error: {e}")))?;
    Ok(buf)
}

/// Plaintext inside a wrapped envelope copy.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvelopePayload {
    pub vault_id: String,
    pub epoch: u32,
    pub key_hex: String,
}

impl EnvelopePayload {
    pub fn new(vault_id: &str, epoch: u32, key: &VaultKey) -> Self {
        Self {
            vault_id: vault_id.to_string(),
            epoch,
            key_hex: key.to_hex(),
        }
    }

    pub fn key(&self) -> Result<VaultKey> {
        VaultKey::from_hex(&self.key_hex)
    }
}

fn age_encrypt<R: age::Recipient>(recipient: &R, plaintext: &[u8]) -> Result<Vec<u8>> {
    let encryptor = age::Encryptor::with_recipients(std::iter::once(recipient as _))
        .map_err(SyncError::crypto)?;
    let mut out = Vec::new();
    let mut writer = encryptor.wrap_output(&mut out).map_err(SyncError::crypto)?;
    writer.write_all(plaintext)?;
    writer.finish().map_err(SyncError::crypto)?;
    Ok(out)
}

fn age_decrypt<I: age::Identity>(identity: &I, ciphertext: &[u8]) -> Result<Vec<u8>> {
    let decryptor = age::Decryptor::new_buffered(ciphertext).map_err(SyncError::crypto)?;
    let mut reader = decryptor
        .decrypt(std::iter::once(identity as _))
        .map_err(SyncError::crypto)?;
    let mut out = Vec::new();
    reader.read_to_end(&mut out)?;
    Ok(out)
}

/// Wrap `K_vault` to a device's age post-quantum recipient (`age1pq1…`).
pub fn wrap_for_recipient(recipient: &str, payload: &EnvelopePayload) -> Result<Vec<u8>> {
    let recipient: age::pq::Recipient = recipient
        .parse()
        .map_err(|e| SyncError::Crypto(format!("invalid PQ recipient: {e}")))?;
    let plaintext = serde_json::to_vec(payload)?;
    age_encrypt(&recipient, &plaintext)
}

/// Unwrap a device envelope with that device's age PQ identity.
pub fn unwrap_with_identity(
    identity: &age::pq::Identity,
    ciphertext: &[u8],
) -> Result<EnvelopePayload> {
    let plaintext = age_decrypt(identity, ciphertext)?;
    let payload: EnvelopePayload = serde_json::from_slice(&plaintext)?;
    Ok(payload)
}

/// Wrap `K_vault` to the recovery passphrase using age's scrypt recipient.
pub fn wrap_recovery(passphrase: &str, payload: &EnvelopePayload) -> Result<Vec<u8>> {
    let recipient = age::scrypt::Recipient::new(SecretString::from(passphrase.to_string()));
    let plaintext = serde_json::to_vec(payload)?;
    age_encrypt(&recipient, &plaintext)
}

/// Same as [`wrap_recovery`] with an explicit scrypt work factor (`N = 2^log_n`).
pub fn wrap_recovery_with_work_factor(
    passphrase: &str,
    payload: &EnvelopePayload,
    log_n: u8,
) -> Result<Vec<u8>> {
    let mut recipient = age::scrypt::Recipient::new(SecretString::from(passphrase.to_string()));
    recipient.set_work_factor(log_n);
    let plaintext = serde_json::to_vec(payload)?;
    age_encrypt(&recipient, &plaintext)
}

/// Unwrap the recovery copy with the user's passphrase.
pub fn unwrap_recovery(passphrase: &str, ciphertext: &[u8]) -> Result<EnvelopePayload> {
    let identity = age::scrypt::Identity::new(SecretString::from(passphrase.to_string()));
    let plaintext = age_decrypt(&identity, ciphertext)?;
    let payload: EnvelopePayload = serde_json::from_slice(&plaintext)?;
    Ok(payload)
}

/// Associated data for a bundle ciphertext: binds vault, epoch and sequence.
pub fn bundle_aad(vault_id: &str, epoch: u32, seq: u64) -> String {
    format!("aswattha-bundle-v1|{vault_id}|{epoch}|{seq}")
}

/// Encrypt a bundle payload with XChaCha20-Poly1305 (`nonce || ciphertext`).
pub fn encrypt_bundle(key: &VaultKey, aad: &str, plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_bytes()));
    let nonce_bytes = random_bytes::<NONCE_LEN>()?;
    let nonce = XNonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(SyncError::crypto)?;
    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypt a bundle payload; fails on wrong key, wrong AAD or tampering.
pub fn decrypt_bundle(key: &VaultKey, aad: &str, ciphertext: &[u8]) -> Result<Vec<u8>> {
    if ciphertext.len() <= NONCE_LEN {
        return Err(SyncError::Crypto("bundle ciphertext too short".into()));
    }
    let (nonce_bytes, ct) = ciphertext.split_at(NONCE_LEN);
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_bytes()));
    let nonce = XNonce::from_slice(nonce_bytes);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: ct,
                aad: aad.as_bytes(),
            },
        )
        .map_err(SyncError::crypto)?;
    Ok(plaintext)
}

/// Key-confirmation tag proving possession of `K_vault` for a vault/epoch.
pub fn key_check(key: &VaultKey, vault_id: &str, epoch: u32) -> String {
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(key.as_bytes()).expect("hmac accepts any key size");
    mac.update(b"aswattha-key-check-v1|");
    mac.update(vault_id.as_bytes());
    mac.update(b"|");
    mac.update(&epoch.to_be_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Constant-time verification of a key-confirmation tag.
pub fn verify_key_check(key: &VaultKey, vault_id: &str, epoch: u32, tag_hex: &str) -> bool {
    let Ok(tag) = hex::decode(tag_hex) else {
        return false;
    };
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(key.as_bytes()).expect("hmac accepts any key size");
    mac.update(b"aswattha-key-check-v1|");
    mac.update(vault_id.as_bytes());
    mac.update(b"|");
    mac.update(&epoch.to_be_bytes());
    mac.verify_slice(&tag).is_ok()
}

/// The bundle decrypt step sits behind one `KeyProvider` trait so multi-user
/// key distribution (MLS/Keyhive) can replace the slice-1 vault-key envelope
/// without changing the bundle format.
pub trait KeyProvider: Send + Sync {
    fn vault_key(&self, epoch: u32) -> Result<VaultKey>;
    fn current_epoch(&self) -> u32;
}

/// Local key ring: current `K_vault` plus older epoch keys kept so this
/// device can still read bundles written before a rotation (forward-looking
/// revocation: the removed device never receives the new epoch key).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyRing {
    pub current_epoch: u32,
    /// epoch -> vault key hex.
    pub keys: BTreeMap<u32, String>,
}

impl KeyRing {
    pub fn new(key: VaultKey) -> Self {
        let mut keys = BTreeMap::new();
        keys.insert(1, key.to_hex());
        Self {
            current_epoch: 1,
            keys,
        }
    }

    pub fn insert(&mut self, epoch: u32, key: VaultKey) {
        self.keys.insert(epoch, key.to_hex());
        if epoch > self.current_epoch {
            self.current_epoch = epoch;
        }
    }

    /// Generate a new `K_vault` at `current_epoch + 1` and keep the old key
    /// for reading existing bundles.
    pub fn rotate(&mut self) -> Result<(u32, VaultKey)> {
        let next = self.current_epoch.saturating_add(1);
        let key = VaultKey::generate()?;
        self.insert(next, key.clone());
        self.current_epoch = next;
        Ok((next, key))
    }

    pub fn epochs(&self) -> Vec<u32> {
        self.keys.keys().copied().collect()
    }

    pub fn key(&self, epoch: u32) -> Result<VaultKey> {
        let hex = self
            .keys
            .get(&epoch)
            .ok_or_else(|| SyncError::Crypto(format!("no vault key for epoch {epoch}")))?;
        VaultKey::from_hex(hex)
    }

    pub fn current_key(&self) -> Result<VaultKey> {
        self.key(self.current_epoch)
    }

    /// Load from a local JSON file; `None` if absent.
    pub fn load(path: &Path) -> Result<Option<Self>> {
        if !path.exists() {
            return Ok(None);
        }
        let text = std::fs::read_to_string(path)?;
        let ring: KeyRing = serde_json::from_str(&text)?;
        Ok(Some(ring))
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
            restrict_dir(parent);
        }
        let text = serde_json::to_string_pretty(self)?;
        std::fs::write(path, text)?;
        restrict_file(path);
        Ok(())
    }
}

impl KeyProvider for KeyRing {
    fn vault_key(&self, epoch: u32) -> Result<VaultKey> {
        self.key(epoch)
    }

    fn current_epoch(&self) -> u32 {
        self.current_epoch
    }
}

/// Restrict a file to the current user (best effort on Unix).
pub fn restrict_file(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Restrict a directory to the current user (best effort on Unix).
pub fn restrict_dir(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Base64 helper used by bundles and frames.
pub fn b64_encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

pub fn b64_decode(s: &str) -> Result<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(s)
        .map_err(|e| SyncError::Protocol(format!("invalid base64: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pq_envelope_roundtrip_and_wrong_identity_fails() {
        let identity = age::pq::Identity::generate();
        let recipient = identity.to_public().to_string();
        assert!(recipient.starts_with("age1pq1"));
        let key = VaultKey::from_bytes([7u8; 32]);
        let payload = EnvelopePayload::new("vault-1", 1, &key);
        let wrapped = wrap_for_recipient(&recipient, &payload).unwrap();
        assert!(!wrapped.windows(3).any(|w| w == b"vau"));
        let opened = unwrap_with_identity(&identity, &wrapped).unwrap();
        assert_eq!(opened, payload);
        assert_eq!(opened.key().unwrap(), key);

        let other = age::pq::Identity::generate();
        assert!(unwrap_with_identity(&other, &wrapped).is_err());
    }

    #[test]
    fn recovery_copy_roundtrip_and_wrong_passphrase_fails() {
        let key = VaultKey::from_bytes([9u8; 32]);
        let payload = EnvelopePayload::new("vault-1", 2, &key);
        let wrapped = wrap_recovery_with_work_factor("correct horse", &payload, 8).unwrap();
        let opened = unwrap_recovery("correct horse", &wrapped).unwrap();
        assert_eq!(opened, payload);
        assert!(unwrap_recovery("wrong horse", &wrapped).is_err());
    }

    #[test]
    fn bundle_aead_binds_metadata() {
        let key = VaultKey::from_bytes([3u8; 32]);
        let aad = bundle_aad("v", 1, 4);
        let ct = encrypt_bundle(&key, &aad, b"hello bundle").unwrap();
        assert_eq!(decrypt_bundle(&key, &aad, &ct).unwrap(), b"hello bundle");
        // Wrong sequence, epoch or vault fails authentication.
        assert!(decrypt_bundle(&key, &bundle_aad("v", 1, 5), &ct).is_err());
        assert!(decrypt_bundle(&key, &bundle_aad("v", 2, 4), &ct).is_err());
        assert!(decrypt_bundle(&key, &bundle_aad("w", 1, 4), &ct).is_err());
        // Wrong key fails.
        let other = VaultKey::from_bytes([4u8; 32]);
        assert!(decrypt_bundle(&other, &aad, &ct).is_err());
        // Tampering fails.
        let mut bad = ct.clone();
        bad[30] ^= 0x01;
        assert!(decrypt_bundle(&key, &aad, &bad).is_err());
    }

    #[test]
    fn key_check_and_keyring_rotation() {
        let mut ring = KeyRing::new(VaultKey::from_bytes([1u8; 32]));
        let k1 = ring.current_key().unwrap();
        assert!(verify_key_check(&k1, "v", 1, &key_check(&k1, "v", 1)));
        assert!(!verify_key_check(&k1, "v", 2, &key_check(&k1, "v", 1)));
        let (epoch, k2) = ring.rotate().unwrap();
        assert_eq!(epoch, 2);
        assert_ne!(k1, k2);
        assert_eq!(ring.key(1).unwrap(), k1);
        assert_eq!(ring.current_key().unwrap(), k2);
        let provider: &dyn KeyProvider = &ring;
        assert_eq!(provider.current_epoch(), 2);
        assert!(provider.vault_key(1).is_ok());
        assert!(provider.vault_key(9).is_err());
    }
}
