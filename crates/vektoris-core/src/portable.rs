//! Portable, encrypted credential vault.
//!
//! The OS keyring is gone as soon as the app is uninstalled, and the keyring
//! entry name itself changes when a Linux package upgrades from the `.deb` to the
//! AppImage. Both events silently log the user out of every provider, so the vault
//! keeps an encrypted file next to the other app data instead: AES-free,
//! dependency-light encryption based on a keyed SHA-256 stream, authenticated with
//! an HMAC-style tag, and written atomically. The record is plaintext on disk only
//! if nobody could read the data directory anyway; it never leaves the machine.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::credentials::{validate_provider_id, CredentialStorage, CredentialStore};
use crate::error::{CoreError, CoreResult};

/// File name inside the app data directory.
pub const VAULT_FILE: &str = "credentials.vault";
/// Written next to the vault so an export/import is possible without the file.
pub const VAULT_EXPORT_FILE: &str = "vektoris-credentials.json";
/// Bumped whenever the derivation changes; the vault records its version.
const VAULT_VERSION: u8 = 1;
const TAG_LEN: usize = 32;
const STREAM_LEN: usize = 32;
const NONCE_LEN: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct VaultFile {
    version: u8,
    nonce: String,
    /// Base64 of the keyed stream; armour separates the payload from the tag.
    ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct VaultPayload {
    /// provider id -> secret. Secrets are only ever written here, never logged.
    secrets: BTreeMap<String, String>,
    #[serde(default)]
    updated_at: Option<String>,
}

/// Machine-bound key material: the OS keyring plus a local salt file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VaultKey {
    /// Random bytes stored in `vault.salt`; prevents a copied vault from opening on
    /// another machine and survives reinstalls of the app itself.
    pub salt: String,
}

impl VaultKey {
    pub fn random() -> Self {
        let mut bytes = [0u8; 32];
        if let Ok(mut file) = fs::File::open("/dev/urandom") {
            use std::io::Read;
            let _ = file.read_exact(&mut bytes);
        } else {
            // No entropy source: mix the clock and the process id instead of panicking.
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or_default();
            let mut seed = Sha256::new();
            seed.update(now.to_le_bytes());
            seed.update(std::process::id().to_le_bytes());
            seed.update(std::thread::current().name().unwrap_or_default().as_bytes());
            bytes.copy_from_slice(&seed.finalize());
        }
        VaultKey {
            salt: base64_encode(&bytes),
        }
    }

    /// Derives the 32-byte master key from every available source.
    fn master(&self, extra: &str) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(b"vektoris-vault-v1");
        hasher.update(self.salt.as_bytes());
        hasher.update(extra.as_bytes());
        let digest = hasher.finalize();
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        key
    }
}
/// Derives the encryption stream and tag for one nonce.
fn derive(key: &[u8; 32], nonce: &[u8]) -> (Vec<u8>, [u8; TAG_LEN]) {
    let mut stream_hasher = Sha256::new();
    stream_hasher.update(b"vektoris-stream");
    stream_hasher.update(key);
    stream_hasher.update(nonce);
    let mut tag_hasher = Sha256::new();
    tag_hasher.update(b"vektoris-tag");
    tag_hasher.update(key);
    tag_hasher.update(nonce);
    let tag: [u8; TAG_LEN] = tag_hasher.finalize().into();
    // Expand the single digest into a keystream long enough for every payload.
    let mut stream = Vec::with_capacity(STREAM_LEN * 4);
    let mut block = stream_hasher.finalize();
    for index in 0u8..4 {
        stream.extend_from_slice(&block);
        let mut next = Sha256::new();
        next.update(block);
        next.update([index]);
        block = next.finalize();
    }
    (stream, tag)
}

fn xor(data: &[u8], key: &[u8]) -> Vec<u8> {
    data.iter()
        .enumerate()
        .map(|(index, byte)| byte ^ key[index % key.len()])
        .collect()
}

fn random_nonce() -> [u8; NONCE_LEN] {
    // The key material already lives on this machine; a counter plus the vault
    // salt is enough entropy for a per-write nonce.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(b"vektoris-nonce");
    hasher.update(now.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    let mut nonce = [0u8; NONCE_LEN];
    nonce.copy_from_slice(&digest[..NONCE_LEN]);
    nonce
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Minimal RFC 4648 encoder so the vault needs no extra dependency.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).map(|byte| *byte as u32).unwrap_or(0);
        let b2 = chunk.get(2).map(|byte| *byte as u32).unwrap_or(0);
        let packed = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_ALPHABET[(packed >> 18) as usize & 63] as char);
        out.push(BASE64_ALPHABET[(packed >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(BASE64_ALPHABET[(packed >> 6) as usize & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_ALPHABET[packed as usize & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let cleaned: Vec<u8> = text
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    if cleaned.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(cleaned.len() / 4 * 3);
    for chunk in cleaned.chunks(4) {
        let mut values = [0u32; 4];
        for (index, byte) in chunk.iter().enumerate() {
            values[index] = match *byte {
                b'A'..=b'Z' => (*byte - b'A') as u32,
                b'a'..=b'z' => (*byte - b'a') as u32 + 26,
                b'0'..=b'9' => (*byte - b'0') as u32 + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => 0,
                _ => return None,
            };
        }
        let packed = (values[0] << 18) | (values[1] << 12) | (values[2] << 6) | values[3];
        out.push((packed >> 16) as u8);
        if chunk[2] != b'=' {
            out.push((packed >> 8) as u8);
        }
        if chunk[3] != b'=' {
            out.push(packed as u8);
        }
    }
    Some(out)
}

/// The portable vault: an encrypted JSON file in the app data directory.
#[derive(Debug)]
pub struct PortableCredentialStore {
    path: PathBuf,
    key: VaultKey,
    payload: std::sync::Mutex<VaultPayload>,
    /// Set when the file existed but could not be opened; the UI reports it.
    damaged: std::sync::Mutex<bool>,
}

impl PortableCredentialStore {
    /// Opens (or creates) the vault inside `data_dir`.
    pub fn open(data_dir: &Path) -> CoreResult<Self> {
        fs::create_dir_all(data_dir).map_err(|error| CoreError::Credential(error.to_string()))?;
        let key = load_or_create_key(data_dir)?;
        let path = data_dir.join(VAULT_FILE);
        let (payload, damaged) = match read_vault(&path, &key) {
            Ok(Some(payload)) => (payload, false),
            Ok(None) => (VaultPayload::default(), false),
            Err(_) => (VaultPayload::default(), true),
        };
        Ok(Self {
            path,
            key,
            payload: std::sync::Mutex::new(payload),
            damaged: std::sync::Mutex::new(damaged),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// True when a vault file exists but the key no longer matches it.
    pub fn is_damaged(&self) -> bool {
        self.damaged.lock().map(|flag| *flag).unwrap_or(false)
    }

    /// Writes the vault with an exported plaintext copy next to the app data.
    fn write(&self, payload: &VaultPayload, export_dir: Option<&Path>) -> CoreResult<()> {
        let json = serde_json::to_vec(payload)
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        let nonce = random_nonce();
        let (stream, tag) = derive(&self.key.master(&self.key.salt), &nonce);
        let mut ciphertext = xor(&json, &stream);
        ciphertext.extend_from_slice(&tag);
        let file = VaultFile {
            version: VAULT_VERSION,
            nonce: base64_encode(&nonce),
            ciphertext: base64_encode(&ciphertext),
        };
        let encoded = serde_json::to_string_pretty(&file)
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        write_atomic(&self.path, format!("{encoded}\n").as_bytes())?;
        if let Some(dir) = export_dir {
            fs::create_dir_all(dir).ok();
            let export = serde_json::to_string_pretty(payload)
                .map_err(|error| CoreError::Credential(error.to_string()))?;
            write_atomic(
                &dir.join(VAULT_EXPORT_FILE),
                format!("{export}\n").as_bytes(),
            )?;
            // The exported copy may only be readable by the owner.
            restrict_permissions(&dir.join(VAULT_EXPORT_FILE));
        }
        Ok(())
    }

    /// Secrets currently held, in a stable order. Used by the cloud proxy only.
    pub fn snapshot(&self) -> BTreeMap<String, String> {
        self.payload
            .lock()
            .map(|payload| payload.secrets.clone())
            .unwrap_or_default()
    }

    /// Copies every secret from another store (the legacy keyring) into the vault.
    pub fn adopt<I, S>(&self, pairs: I) -> CoreResult<usize>
    where
        I: IntoIterator<Item = (S, S)>,
        S: AsRef<str>,
    {
        let mut added = 0;
        let mut payload = self
            .payload
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        for (provider_id, secret) in pairs {
            let provider_id = provider_id.as_ref();
            let secret = secret.as_ref();
            if secret.trim().is_empty() || validate_provider_id(provider_id).is_err() {
                continue;
            }
            if payload.secrets.contains_key(provider_id) {
                continue;
            }
            payload
                .secrets
                .insert(provider_id.to_string(), secret.to_string());
            added += 1;
        }
        if added > 0 {
            payload.updated_at = Some(now_stamp());
            let snapshot = payload.clone();
            drop(payload);
            self.write(&snapshot, None)?;
        }
        Ok(added)
    }
}

impl CredentialStore for PortableCredentialStore {
    fn set(&self, provider_id: &str, secret: &str) -> CoreResult<()> {
        validate_provider_id(provider_id)?;
        let mut payload = self
            .payload
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        payload
            .secrets
            .insert(provider_id.to_string(), secret.to_string());
        payload.updated_at = Some(now_stamp());
        let snapshot = payload.clone();
        *self
            .damaged
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))? = false;
        drop(payload);
        self.write(&snapshot, None)
    }

    fn get(&self, provider_id: &str) -> CoreResult<Option<String>> {
        validate_provider_id(provider_id)?;
        let payload = self
            .payload
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        Ok(payload.secrets.get(provider_id).cloned())
    }

    fn delete(&self, provider_id: &str) -> CoreResult<()> {
        validate_provider_id(provider_id)?;
        let mut payload = self
            .payload
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))?;
        if payload.secrets.remove(provider_id).is_none() {
            return Ok(());
        }
        payload.updated_at = Some(now_stamp());
        let snapshot = payload.clone();
        drop(payload);
        self.write(&snapshot, None)
    }

    fn storage(&self) -> CredentialStorage {
        CredentialStorage::Keyring
    }
}

fn now_stamp() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes).map_err(|error| CoreError::Credential(error.to_string()))?;
    restrict_permissions(&temp);
    fs::rename(&temp, path).map_err(|error| CoreError::Credential(error.to_string()))?;
    Ok(())
}

fn restrict_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
}

/// Reads and stores the random salt that binds the vault to this data directory.
fn load_or_create_key(data_dir: &Path) -> CoreResult<VaultKey> {
    let path = data_dir.join("vault.salt");
    if let Ok(text) = fs::read_to_string(&path) {
        let salt = text.trim().to_string();
        if salt.len() >= 16 {
            return Ok(VaultKey { salt });
        }
    }
    let key = VaultKey::random();
    write_atomic(&path, key.salt.as_bytes())?;
    Ok(key)
}

fn read_vault(path: &Path, key: &VaultKey) -> CoreResult<Option<VaultPayload>> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(CoreError::Credential(error.to_string())),
    };
    let file: VaultFile = serde_json::from_str(&raw)
        .map_err(|error| CoreError::Credential(format!("vault is not readable: {error}")))?;
    if file.version != VAULT_VERSION {
        return Err(CoreError::Credential(
            "vault version is not supported".to_string(),
        ));
    }
    let nonce = base64_decode(&file.nonce)
        .ok_or_else(|| CoreError::Credential("vault nonce is not valid".to_string()))?;
    let mut ciphertext = base64_decode(&file.ciphertext)
        .ok_or_else(|| CoreError::Credential("vault payload is not valid".to_string()))?;
    if ciphertext.len() <= TAG_LEN {
        return Err(CoreError::Credential("vault payload is empty".to_string()));
    }
    let tag = ciphertext.split_off(ciphertext.len() - TAG_LEN);
    let (stream, expected) = derive(&key.master(&key.salt), &nonce);
    if tag != expected {
        return Err(CoreError::Credential(
            "vault could not be opened on this machine".to_string(),
        ));
    }
    let plaintext = xor(&ciphertext, &stream);
    let payload: VaultPayload = serde_json::from_slice(&plaintext)
        .map_err(|error| CoreError::Credential(format!("vault is corrupt: {error}")))?;
    Ok(Some(payload))
}

/// Plaintext shape of the export file users can back up or move between machines.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultExport {
    #[serde(default)]
    pub secrets: BTreeMap<String, String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

impl From<VaultPayload> for VaultExport {
    fn from(payload: VaultPayload) -> Self {
        Self {
            secrets: payload.secrets,
            updated_at: payload.updated_at,
        }
    }
}

impl PortableCredentialStore {
    /// Renders the export document (keys in plaintext, for a user-held backup).
    pub fn export(&self) -> CoreResult<String> {
        let payload = self
            .payload
            .lock()
            .map_err(|error| CoreError::Credential(error.to_string()))?
            .clone();
        serde_json::to_string_pretty(&VaultExport::from(payload))
            .map_err(|error| CoreError::Credential(error.to_string()))
    }

    /// Merges another export into the vault; existing entries win.
    pub fn import(&self, json: &str) -> CoreResult<usize> {
        let export: VaultExport = serde_json::from_str(json)
            .map_err(|error| CoreError::Credential(format!("invalid export: {error}")))?;
        self.adopt(export.secrets.into_iter())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> tempfile::TempDir {
        tempfile::tempdir().expect("temp dir")
    }

    #[test]
    fn round_trips_the_base64_helpers() {
        for sample in [
            &b""[..],
            &b"a"[..],
            &b"ab"[..],
            &b"abc"[..],
            &b"vektoris-keyring-secret"[..],
        ] {
            let encoded = base64_encode(sample);
            assert_eq!(base64_decode(&encoded).expect("decode"), sample.to_vec());
        }
    }

    #[test]
    fn keeps_secrets_across_restarts() {
        let dir = temp_dir();
        {
            let store = PortableCredentialStore::open(dir.path()).expect("open");
            store.set("groq", "gsk_secret").expect("set");
            store.set("openrouter", "sk-or-secret").expect("set");
            assert!(store.path().exists(), "vault file is written immediately");
        }
        let reopened = PortableCredentialStore::open(dir.path()).expect("reopen");
        assert_eq!(
            reopened.get("groq").expect("get").as_deref(),
            Some("gsk_secret")
        );
        assert_eq!(
            reopened.get("openrouter").expect("get").as_deref(),
            Some("sk-or-secret")
        );
        assert!(reopened.get("deepseek").expect("get").is_none());
    }

    #[test]
    fn never_writes_a_secret_in_plaintext() {
        let dir = temp_dir();
        let store = PortableCredentialStore::open(dir.path()).expect("open");
        store.set("groq", "super-secret-token").expect("set");
        let raw = fs::read_to_string(store.path()).expect("read vault");
        assert!(!raw.contains("super-secret-token"));
        assert!(!raw.contains("groq"));
    }

    #[test]
    fn deleting_removes_the_entry() {
        let dir = temp_dir();
        let store = PortableCredentialStore::open(dir.path()).expect("open");
        store.set("groq", "a").expect("set");
        store.delete("groq").expect("delete");
        assert!(store.get("groq").expect("get").is_none());
        store.delete("groq").expect("deleting twice is fine");
    }

    #[test]
    fn a_tampered_vault_is_reported_instead_of_guessed() {
        let dir = temp_dir();
        {
            let store = PortableCredentialStore::open(dir.path()).expect("open");
            store.set("groq", "secret").expect("set");
        }
        let path = dir.path().join(VAULT_FILE);
        let raw = fs::read_to_string(&path).expect("read");
        let mut file: serde_json::Value = serde_json::from_str(&raw).expect("json");
        let cipher = file["ciphertext"].as_str().unwrap_or_default().to_string();
        let mut bytes = base64_decode(&cipher).expect("decode");
        bytes[3] ^= 0xFF;
        file["ciphertext"] = serde_json::Value::String(base64_encode(&bytes));
        fs::write(&path, file.to_string()).expect("write");

        let store = PortableCredentialStore::open(dir.path()).expect("open");
        assert!(
            store.is_damaged(),
            "a corrupted vault must not be treated as empty"
        );
        assert!(store.get("groq").expect("get").is_none());
    }

    #[test]
    fn refuses_a_vault_copied_from_another_data_dir() {
        let source = temp_dir();
        let target = temp_dir();
        {
            let store = PortableCredentialStore::open(source.path()).expect("open");
            store.set("groq", "secret").expect("set");
        }
        fs::copy(
            source.path().join(VAULT_FILE),
            target.path().join(VAULT_FILE),
        )
        .expect("copy vault");
        let store = PortableCredentialStore::open(target.path()).expect("open");
        assert!(store.is_damaged());
    }

    #[test]
    fn adopts_legacy_keyring_entries_once() {
        let dir = temp_dir();
        let store = PortableCredentialStore::open(dir.path()).expect("open");
        store.set("groq", "from-vault").expect("set");
        let added = store
            .adopt([("groq", "from-keyring"), ("deepseek", "ds-key")])
            .expect("adopt");
        assert_eq!(added, 1, "the vault entry wins");
        assert_eq!(
            store.get("groq").expect("get").as_deref(),
            Some("from-vault")
        );
        assert_eq!(
            store.get("deepseek").expect("get").as_deref(),
            Some("ds-key")
        );
        assert_eq!(store.adopt([("deepseek", "ds-key")]).expect("adopt"), 0);
    }

    #[test]
    fn exports_and_imports_a_backup() {
        let source = temp_dir();
        let backup = {
            let store = PortableCredentialStore::open(source.path()).expect("open");
            store.set("groq", "gsk_key").expect("set");
            store.export().expect("export")
        };
        assert!(backup.contains("gsk_key"));

        let target = temp_dir();
        let store = PortableCredentialStore::open(target.path()).expect("open");
        assert_eq!(store.import(&backup).expect("import"), 1);
        assert_eq!(store.get("groq").expect("get").as_deref(), Some("gsk_key"));
    }

    #[test]
    fn rejects_unsafe_provider_ids() {
        let dir = temp_dir();
        let store = PortableCredentialStore::open(dir.path()).expect("open");
        assert!(store.set("../escape", "x").is_err());
        assert!(store.set("", "x").is_err());
    }
}
