use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

pub static PROVIDERS_JSON: &str = include_str!("../resources/providers.json");

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCatalog {
    pub default_chain: Vec<String>,
    pub free_cloud_ids: Vec<String>,
    pub providers: Vec<serde_json::Value>,
}

static CATALOG: OnceLock<ProviderCatalog> = OnceLock::new();

pub fn catalog() -> &'static ProviderCatalog {
    CATALOG.get_or_init(|| {
        serde_json::from_str(PROVIDERS_JSON).expect("resources/providers.json must be valid JSON")
    })
}

pub fn provider_exists(provider_id: &str) -> bool {
    catalog()
        .providers
        .iter()
        .any(|provider| provider["id"].as_str() == Some(provider_id))
}

pub fn provider_display_name(provider_id: &str) -> String {
    catalog()
        .providers
        .iter()
        .find(|provider| provider["id"].as_str() == Some(provider_id))
        .and_then(|provider| provider["displayName"].as_str())
        .unwrap_or(provider_id)
        .to_string()
}

pub fn provider_is_cli(provider_id: &str) -> bool {
    catalog().providers.iter().any(|provider| {
        provider["id"].as_str() == Some(provider_id)
            && provider["transport"].as_str() == Some("cli")
    })
}

#[allow(dead_code)] // Used by the provider catalog tests and kept for future callers.
pub fn provider_requires_api_key(provider_id: &str) -> bool {
    catalog()
        .providers
        .iter()
        .find(|provider| provider["id"].as_str() == Some(provider_id))
        .map(|provider| provider["requiresApiKey"].as_bool().unwrap_or(false))
        .unwrap_or(false)
}

pub fn provider_ids_requiring_api_key() -> Vec<String> {
    catalog()
        .providers
        .iter()
        .filter(|provider| provider["requiresApiKey"].as_bool().unwrap_or(false))
        .filter_map(|provider| provider["id"].as_str().map(ToOwned::to_owned))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_contains_the_thirteen_free_cloud_presets() {
        assert_eq!(catalog().free_cloud_ids.len(), 13);
        // FreeAI and DeepAI joined the free cloud presets and the shipped chain.
        assert_eq!(catalog().default_chain.len(), 15);
        assert!(provider_exists("freeai"));
        assert!(provider_exists("deepai"));
        assert!(provider_exists("openrouter"));
        assert!(provider_requires_api_key("groq"));
        assert!(!provider_requires_api_key("ollama"));
    }
}
