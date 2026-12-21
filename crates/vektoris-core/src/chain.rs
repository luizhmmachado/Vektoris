use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

/// Mirrors `DEFAULT_FALLBACK_CHAIN` in the TypeScript orchestrator so both layers
/// agree on provider priority out of the box.
pub const DEFAULT_PROVIDER_ORDER: &[&str] = &[
    "openrouter",
    "freeai",
    "deepai",
    "google-ai-studio",
    "cerebras",
    "groq",
    "github-models",
    "opencode-cli",
    "codex-cli",
    "copilot-cli",
    "nvidia-nim",
    "mistral",
    "cloudflare-workers-ai",
    "openai",
    "ollama",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainEntry {
    pub provider_id: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

fn default_enabled() -> bool {
    true
}

impl ChainEntry {
    pub fn new(provider_id: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            enabled: true,
            model: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainConfig {
    pub entries: Vec<ChainEntry>,
}

impl ChainConfig {
    pub fn default_chain() -> Self {
        Self {
            entries: DEFAULT_PROVIDER_ORDER
                .iter()
                .map(|id| ChainEntry::new(*id))
                .collect(),
        }
    }

    pub fn validate(&self) -> CoreResult<()> {
        if self.entries.is_empty() {
            return Err(CoreError::InvalidChain(
                "the chain must contain at least one provider".to_string(),
            ));
        }
        if self.entries.len() > 64 {
            return Err(CoreError::InvalidChain(
                "the chain cannot contain more than 64 providers".to_string(),
            ));
        }

        let mut seen = std::collections::HashSet::new();
        for entry in &self.entries {
            let id = entry.provider_id.trim();
            if id.is_empty() {
                return Err(CoreError::InvalidChain(
                    "provider ids must not be empty".to_string(),
                ));
            }
            if id.contains('/') || id.contains('\\') || id.contains("..") {
                return Err(CoreError::InvalidChain(format!(
                    "invalid provider id: {id}"
                )));
            }
            if !seen.insert(id.to_string()) {
                return Err(CoreError::InvalidChain(format!(
                    "duplicate provider id: {id}"
                )));
            }
        }

        if !self.entries.iter().any(|entry| entry.enabled) {
            return Err(CoreError::InvalidChain(
                "at least one provider must be enabled".to_string(),
            ));
        }

        Ok(())
    }

    pub fn ids(&self) -> Vec<String> {
        self.entries
            .iter()
            .map(|entry| entry.provider_id.clone())
            .collect()
    }

    pub fn enabled_ids(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|entry| entry.enabled)
            .map(|entry| entry.provider_id.clone())
            .collect()
    }

    pub fn get(&self, provider_id: &str) -> Option<&ChainEntry> {
        self.entries
            .iter()
            .find(|entry| entry.provider_id == provider_id)
    }

    pub fn get_mut(&mut self, provider_id: &str) -> Option<&mut ChainEntry> {
        self.entries
            .iter_mut()
            .find(|entry| entry.provider_id == provider_id)
    }

    pub fn move_to(&mut self, provider_id: &str, target_index: usize) -> CoreResult<()> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.provider_id == provider_id)
            .ok_or_else(|| CoreError::InvalidChain(format!("unknown provider: {provider_id}")))?;
        if target_index >= self.entries.len() {
            return Err(CoreError::InvalidChain(format!(
                "target index {target_index} is out of range"
            )));
        }
        let entry = self.entries.remove(index);
        self.entries.insert(target_index, entry);
        self.validate()
    }

    pub fn move_up(&mut self, provider_id: &str) -> CoreResult<()> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.provider_id == provider_id)
            .ok_or_else(|| CoreError::InvalidChain(format!("unknown provider: {provider_id}")))?;
        if index == 0 {
            return Ok(());
        }
        self.move_to(provider_id, index - 1)
    }

    pub fn move_down(&mut self, provider_id: &str) -> CoreResult<()> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.provider_id == provider_id)
            .ok_or_else(|| CoreError::InvalidChain(format!("unknown provider: {provider_id}")))?;
        if index + 1 >= self.entries.len() {
            return Ok(());
        }
        self.move_to(provider_id, index + 1)
    }

    pub fn toggle(&mut self, provider_id: &str) -> CoreResult<bool> {
        let entry = self
            .get_mut(provider_id)
            .ok_or_else(|| CoreError::InvalidChain(format!("unknown provider: {provider_id}")))?;
        entry.enabled = !entry.enabled;
        let enabled = entry.enabled;
        self.validate()?;
        Ok(enabled)
    }

    pub fn set_model(&mut self, provider_id: &str, model: Option<String>) -> CoreResult<()> {
        let entry = self
            .get_mut(provider_id)
            .ok_or_else(|| CoreError::InvalidChain(format!("unknown provider: {provider_id}")))?;
        entry.model = model.filter(|value| !value.trim().is_empty());
        Ok(())
    }

    pub fn add(&mut self, provider_id: &str) -> CoreResult<()> {
        if self.get(provider_id).is_some() {
            return Ok(());
        }
        self.entries.push(ChainEntry::new(provider_id));
        self.validate()
    }

    pub fn remove(&mut self, provider_id: &str) -> CoreResult<()> {
        self.entries
            .retain(|entry| entry.provider_id != provider_id);
        self.validate()
    }

    /// Replaces the order while requiring the exact same provider set.
    pub fn reorder(&mut self, provider_ids: &[String]) -> CoreResult<()> {
        if provider_ids.len() != self.entries.len() {
            return Err(CoreError::InvalidChain(
                "reordered chain must keep the same number of providers".to_string(),
            ));
        }
        let current: std::collections::HashSet<String> = self.ids().into_iter().collect();
        let next: std::collections::HashSet<String> = provider_ids.iter().cloned().collect();
        if current != next {
            return Err(CoreError::InvalidChain(
                "reordered chain must contain the same providers".to_string(),
            ));
        }

        let mut reordered = Vec::with_capacity(provider_ids.len());
        for provider_id in provider_ids {
            let entry = self
                .get(provider_id)
                .expect("provider validated above")
                .clone();
            reordered.push(entry);
        }
        self.entries = reordered;
        self.validate()
    }

    /// Adds providers that exist in `available` but are missing from the chain.
    /// Existing order and settings are preserved.
    pub fn merge_missing(&mut self, available: &[String]) {
        for provider_id in available {
            if self.get(provider_id).is_none() {
                self.entries.push(ChainEntry::new(provider_id.clone()));
            }
        }
    }
}

impl Default for ChainConfig {
    fn default() -> Self {
        Self::default_chain()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_chain_matches_the_type_script_order() {
        let chain = ChainConfig::default_chain();
        assert_eq!(chain.entries.len(), 15);
        assert_eq!(chain.entries[0].provider_id, "openrouter");
        assert_eq!(chain.entries[14].provider_id, "ollama");
        assert!(chain.ids().contains(&"copilot-cli".to_string()));
        assert!(chain.entries.iter().all(|entry| entry.enabled));
        chain.validate().expect("valid");
    }

    #[test]
    fn reorders_and_toggles_entries() {
        let mut chain = ChainConfig::default_chain();
        chain.move_to("groq", 0).expect("move");
        assert_eq!(chain.entries[0].provider_id, "groq");
        chain.move_down("groq").expect("down");
        assert_eq!(chain.entries[1].provider_id, "groq");
        assert!(!chain.toggle("groq").expect("toggle"));
        assert!(!chain.enabled_ids().contains(&"groq".to_string()));
        assert!(chain.toggle("groq").expect("toggle"));
    }

    #[test]
    fn rejects_duplicates_empty_chains_and_all_disabled() {
        let mut chain = ChainConfig {
            entries: vec![ChainEntry::new("groq"), ChainEntry::new("groq")],
        };
        assert!(chain.validate().is_err());

        chain.entries = Vec::new();
        assert!(chain.validate().is_err());

        let mut disabled = ChainConfig::default_chain();
        for entry in &mut disabled.entries {
            entry.enabled = false;
        }
        assert!(disabled.validate().is_err());
    }

    #[test]
    fn reorder_requires_the_same_set() {
        let mut chain = ChainConfig::default_chain();
        let mut ids = chain.ids();
        ids.swap(0, 1);
        chain.reorder(&ids).expect("reorder");
        assert_eq!(chain.entries[0].provider_id, "freeai");

        ids.push("extra".to_string());
        assert!(chain.reorder(&ids).is_err());
    }

    #[test]
    fn merges_new_providers_without_losing_settings() {
        let mut chain = ChainConfig::default_chain();
        chain
            .set_model("groq", Some("llama-3.3-70b".to_string()))
            .expect("model");
        chain.merge_missing(&["huggingface".to_string(), "groq".to_string()]);
        assert_eq!(chain.entries.len(), 16);
        assert_eq!(
            chain.get("groq").expect("groq").model.as_deref(),
            Some("llama-3.3-70b")
        );
        assert!(chain.get("huggingface").is_some());
    }
}
