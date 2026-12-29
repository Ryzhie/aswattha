//! Device identity and short authentication strings (SAS).
//!
//! One Ed25519 keypair per device is the iroh `EndpointId` (the key is both
//! address and TLS identity). The same device also owns an age post-quantum
//! identity (`age1pq1…`) used to wrap `K_vault` to it. Local secret material
//! lives in `.aswattha/sync/local/` and is never committed by the bridge.

use std::path::{Path, PathBuf};

use age::secrecy::ExposeSecret;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::crypto::{random_bytes, restrict_dir, restrict_file};
use crate::error::{Result, SyncError};
use crate::vaultdoc::DeviceRecord;

const IDENTITY_FILE: &str = "identity.json";

/// Per-device identity: iroh endpoint key + age PQ wrap identity.
#[derive(Clone, Serialize, Deserialize)]
pub struct DeviceIdentity {
    /// iroh endpoint id (Ed25519 public key string).
    pub device_id: String,
    pub iroh_secret_hex: String,
    /// age PQ identity secret (`AGE-SECRET-KEY-PQ-…`); never logged.
    pub pq_identity: String,
    /// age PQ recipient (`age1pq1…`) for this device.
    pub pq_recipient: String,
    pub display_name: String,
    pub created_at_ms: i64,
}

impl std::fmt::Debug for DeviceIdentity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DeviceIdentity")
            .field("device_id", &self.device_id)
            .field("pq_recipient", &self.pq_recipient)
            .field("display_name", &self.display_name)
            .field("secret", &"<redacted>")
            .finish()
    }
}

impl DeviceIdentity {
    pub fn generate(display_name: &str, now_ms: i64) -> Result<Self> {
        let secret = iroh::SecretKey::generate();
        let device_id = secret.public().to_string();
        let pq = age::pq::Identity::generate();
        let pq_identity = pq.to_string().expose_secret().to_string();
        let pq_recipient = pq.to_public().to_string();
        Ok(Self {
            device_id,
            iroh_secret_hex: hex::encode(secret.to_bytes()),
            pq_identity,
            pq_recipient,
            display_name: display_name.to_string(),
            created_at_ms: now_ms,
        })
    }

    pub fn identity_path(local_dir: &Path) -> PathBuf {
        local_dir.join(IDENTITY_FILE)
    }

    pub fn load(local_dir: &Path) -> Result<Option<Self>> {
        let path = Self::identity_path(local_dir);
        if !path.exists() {
            return Ok(None);
        }
        let text = std::fs::read_to_string(&path)?;
        let id: DeviceIdentity = serde_json::from_str(&text)?;
        Ok(Some(id))
    }

    pub fn load_or_create(local_dir: &Path, display_name: &str, now_ms: i64) -> Result<Self> {
        if let Some(id) = Self::load(local_dir)? {
            return Ok(id);
        }
        let id = Self::generate(display_name, now_ms)?;
        id.save(local_dir)?;
        Ok(id)
    }

    pub fn save(&self, local_dir: &Path) -> Result<()> {
        std::fs::create_dir_all(local_dir)?;
        restrict_dir(local_dir);
        let path = Self::identity_path(local_dir);
        let text = serde_json::to_string_pretty(self)?;
        std::fs::write(&path, text)?;
        restrict_file(&path);
        Ok(())
    }

    pub fn iroh_secret_key(&self) -> Result<iroh::SecretKey> {
        let bytes = hex::decode(&self.iroh_secret_hex)
            .map_err(|e| SyncError::Crypto(format!("invalid iroh secret hex: {e}")))?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| SyncError::Crypto("iroh secret must be 32 bytes".into()))?;
        Ok(iroh::SecretKey::from_bytes(&arr))
    }

    pub fn iroh_public_key(&self) -> Result<iroh::PublicKey> {
        Ok(self.iroh_secret_key()?.public())
    }

    pub fn pq_identity(&self) -> Result<age::pq::Identity> {
        self.pq_identity
            .parse()
            .map_err(|e| SyncError::Crypto(format!("invalid PQ identity: {e}")))
    }

    pub fn pq_recipient(&self) -> Result<age::pq::Recipient> {
        self.pq_recipient
            .parse()
            .map_err(|e| SyncError::Crypto(format!("invalid PQ recipient: {e}")))
    }

    /// First 8 characters of the endpoint id, for commit messages and logs.
    pub fn short_id(&self) -> String {
        self.device_id.chars().take(8).collect()
    }

    pub fn device_record(&self, now_ms: i64, epoch: u32) -> DeviceRecord {
        DeviceRecord {
            device_id: self.device_id.clone(),
            name: self.display_name.clone(),
            wrap_recipient: self.pq_recipient.clone(),
            added_at_ms: now_ms,
            revoked_at_ms: None,
            key_epoch: epoch,
        }
    }
}

/// A short authentication string shown on both devices during pairing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SasCode(String);

impl SasCode {
    /// Formatted as `XXXX-XXXX` (8 Crockford base32 characters = 40 bits).
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for SasCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn hash_len_prefixed(h: &mut Sha256, bytes: &[u8]) {
    h.update((bytes.len() as u32).to_be_bytes());
    h.update(bytes);
}

/// Derive the SAS from both endpoint ids and both nonces. The transcript is
/// canonicalised by sorting the two `(endpoint_id, nonce)` pairs so initiator
/// and responder derive the same code. A MITM terminating the connection with
/// a different key pair necessarily produces a different SAS.
pub fn derive_sas(endpoint_a: &str, nonce_a: &[u8], endpoint_b: &str, nonce_b: &[u8]) -> SasCode {
    let mut pair_a = (endpoint_a.as_bytes().to_vec(), nonce_a.to_vec());
    let mut pair_b = (endpoint_b.as_bytes().to_vec(), nonce_b.to_vec());
    if pair_b < pair_a {
        std::mem::swap(&mut pair_a, &mut pair_b);
    }
    let mut h = Sha256::new();
    h.update(b"aswattha-pair-sas-v1");
    hash_len_prefixed(&mut h, &pair_a.0);
    hash_len_prefixed(&mut h, &pair_a.1);
    hash_len_prefixed(&mut h, &pair_b.0);
    hash_len_prefixed(&mut h, &pair_b.1);
    let digest = h.finalize();
    let mut chars = String::with_capacity(9);
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for byte in digest.iter().take(5) {
        acc = (acc << 8) | (*byte as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((acc >> bits) & 0x1f) as usize;
            chars.push(CROCKFORD[idx] as char);
        }
    }
    // 5 bytes = 40 bits = exactly 8 chars.
    SasCode(format!("{}-{}", &chars[..4], &chars[4..8]))
}

/// Generate a 32-byte pairing nonce.
pub fn pairing_nonce() -> Result<[u8; 32]> {
    random_bytes::<32>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sas_is_order_independent_and_key_dependent() {
        let n1 = [1u8; 32];
        let n2 = [2u8; 32];
        let a = derive_sas("device-a", &n1, "device-b", &n2);
        let b = derive_sas("device-b", &n2, "device-a", &n1);
        assert_eq!(a, b);
        assert_eq!(a.as_str().len(), 9);
        assert_eq!(&a.as_str()[4..5], "-");
        // Different nonce or MITM key pair changes the code.
        let c = derive_sas("device-a", &n1, "device-m", &n2);
        assert_ne!(a, c);
        let d = derive_sas("device-a", &[3u8; 32], "device-b", &n2);
        assert_ne!(a, d);
    }

    #[test]
    fn identity_roundtrips_keys() {
        let dir = tempfile::tempdir().unwrap();
        let id = DeviceIdentity::load_or_create(dir.path(), "laptop", 10).unwrap();
        let loaded = DeviceIdentity::load(dir.path()).unwrap().unwrap();
        assert_eq!(loaded.device_id, id.device_id);
        assert_eq!(loaded.pq_recipient, id.pq_recipient);
        assert!(id.pq_recipient.starts_with("age1pq1"));
        assert!(id.iroh_secret_key().is_ok());
        assert!(id.pq_identity().is_ok());
        assert_eq!(id.iroh_public_key().unwrap().to_string(), id.device_id);
    }
}
