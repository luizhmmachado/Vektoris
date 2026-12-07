use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

pub const KEYRING_SERVICE: &str = "dev.vektoris.desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStorage {
    Keyring,
    Memory,
    Hybrid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub provider_id: String,
    pub configured: bool,
    pub storage: CredentialStorage,
}

pub trait CredentialStore: Send + Sync {
    fn set(&self, provider_id: &str, secret: &str) -> CoreResult<()>;
    fn get(&self, provider_id: &str) -> CoreResult<Option<String>>;
    fn delete(&self, provider_id: &str) -> CoreResult<()>;
    fn storage(&self) -> CredentialStorage;

    fn status(&self, provider_ids: &[String]) -> CoreResult<Vec<CredentialStatus>> {
        let storage = self.storage();
        let mut result = Vec::with_capacity(provider_ids.len());
        for provider_id in provider_ids {
            result.push(CredentialStatus {
                provider_id: provider_id.clone(),
                configured: self.get(provider_id)?.is_some(),
                storage,
            });
        }
        Ok(result)
    }
}

#[derive(Debug, Default)]
pub struct MemoryCredentialStore {
    secrets: Mutex<HashMap<String, String>>,
}

impl MemoryCredentialStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CredentialStore for MemoryCredentialStore {
    fn set(&self, provider_id: &str, secret: &str) -> CoreResult<()> {
        validate_provider_id(provider_id)?;
        let mut secrets = self
            .secrets
            .lock()
            .map_err(|_| CoreError::Credential("memory store poisoned".to_string()))?;
        secrets.insert(provider_id.to_string(), secret.to_string());
        Ok(())
    }

    fn get(&self, provider_id: &str) -> CoreResult<Option<String>> {
        let secrets = self
            .secrets
            .lock()
            .map_err(|_| CoreError::Credential("memory store poisoned".to_string()))?;
        Ok(secrets.get(provider_id).cloned())
    }

    fn delete(&self, provider_id: &str) -> CoreResult<()> {
        let mut secrets = self
            .secrets
            .lock()
            .map_err(|_| CoreError::Credential("memory store poisoned".to_string()))?;
        secrets.remove(provider_id);
        Ok(())
    }

    fn storage(&self) -> CredentialStorage {
        CredentialStorage::Memory
    }
}

/// OS-backed credential store. Secrets never cross the Tauri command boundary in
/// the read direction: the frontend only receives `CredentialStatus`.
#[derive(Debug, Default)]
pub struct KeyringCredentialStore;

impl KeyringCredentialStore {
    pub fn new() -> Self {
        Self
    }

    fn entry(provider_id: &str) -> CoreResult<keyring::Entry> {
        validate_provider_id(provider_id)?;
        keyring::Entry::new(KEYRING_SERVICE, provider_id)
            .map_err(|error| CoreError::Credential(error.to_string()))
    }
}

impl CredentialStore for KeyringCredentialStore {
    fn set(&self, provider_id: &str, secret: &str) -> CoreResult<()> {
        Self::entry(provider_id)?
            .set_password(secret)
            .map_err(|error| CoreError::Credential(error.to_string()))
    }

    fn get(&self, provider_id: &str) -> CoreResult<Option<String>> {
        match Self::entry(provider_id)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(CoreError::Credential(error.to_string())),
        }
    }

    fn delete(&self, provider_id: &str) -> CoreResult<()> {
        match Self::entry(provider_id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(CoreError::Credential(error.to_string())),
        }
    }

    fn storage(&self) -> CredentialStorage {
        CredentialStorage::Keyring
    }
}

/// Tries the OS keyring and falls back to an in-memory store when the platform has
/// no reachable secret service (common on headless Linux CI). The fallback is never
/// persisted and reports `hybrid` to the UI.
#[derive(Debug, Default)]
pub struct ResilientCredentialStore {
    keyring: KeyringCredentialStore,
    memory: MemoryCredentialStore,
}

impl ResilientCredentialStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CredentialStore for ResilientCredentialStore {
    fn set(&self, provider_id: &str, secret: &str) -> CoreResult<()> {
        match self.keyring.set(provider_id, secret) {
            Ok(()) => Ok(()),
            Err(_) => self.memory.set(provider_id, secret),
        }
    }

    fn get(&self, provider_id: &str) -> CoreResult<Option<String>> {
        match self.keyring.get(provider_id) {
            Ok(Some(secret)) => Ok(Some(secret)),
            Ok(None) | Err(_) => self.memory.get(provider_id),
        }
    }

    fn delete(&self, provider_id: &str) -> CoreResult<()> {
        let _ = self.keyring.delete(provider_id);
        self.memory.delete(provider_id)
    }

    fn storage(&self) -> CredentialStorage {
        CredentialStorage::Hybrid
    }
}

pub fn validate_provider_id(provider_id: &str) -> CoreResult<()> {
    if provider_id.trim().is_empty()
        || provider_id.contains('/')
        || provider_id.contains('\\')
        || provider_id.contains("..")
    {
        return Err(CoreError::Credential(format!(
            "invalid provider id: {provider_id}"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_round_trips_secrets() {
        let store = MemoryCredentialStore::new();
        assert_eq!(store.get("groq").expect("get"), None);
        store.set("groq", "gsk_test").expect("set");
        assert_eq!(
            store.get("groq").expect("get"),
            Some("gsk_test".to_string())
        );

        let status = store
            .status(&["groq".to_string(), "openrouter".to_string()])
            .expect("status");
        assert_eq!(status.len(), 2);
        assert!(status[0].configured);
        assert!(!status[1].configured);
        assert_eq!(status[0].storage, CredentialStorage::Memory);

        store.delete("groq").expect("delete");
        assert_eq!(store.get("groq").expect("get"), None);
    }

    #[test]
    fn rejects_unsafe_provider_ids() {
        let store = MemoryCredentialStore::new();
        assert!(store.set("../escape", "x").is_err());
        assert!(store.set("", "x").is_err());
        assert!(store.set("a/b", "x").is_err());
    }

    #[test]
    fn keyring_store_is_opt_in() {
        if std::env::var("VEKTORIS_KEYRING_TEST").ok().as_deref() != Some("1") {
            return;
        }
        let store = KeyringCredentialStore::new();
        store.set("test-provider", "secret").expect("set");
        assert_eq!(
            store.get("test-provider").expect("get"),
            Some("secret".to_string())
        );
        store.delete("test-provider").expect("delete");
    }
}
