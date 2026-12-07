//! Remaining quota for the providers that expose it publicly.
//!
//! Only providers with a usable quota endpoint are probed: everything else
//! reports `None` and the Credentials tab simply shows no meter.
//! Probes run off the UI thread through an async command; the webview never
//! sees the tokens.

use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsageWindow {
    pub label: String,
    pub used_percent: f64,
    pub remaining_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_in_seconds: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsage {
    pub provider_id: String,
    pub account: String,
    pub plan: String,
    pub remaining_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_at: Option<String>,
    pub windows: Vec<ProviderUsageWindow>,
    pub fetched_at: String,
}

pub const USAGE_TIMEOUT: Duration = Duration::from_secs(20);

fn remaining_percent(used: f64, limit: f64) -> f64 {
    if limit <= 0.0 {
        return 100.0;
    }
    (100.0 - (used / limit) * 100.0).clamp(0.0, 100.0)
}

fn round_percent(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn number(value: &serde_json::Value, key: &str) -> Option<f64> {
    match value.get(key) {
        Some(serde_json::Value::Number(number)) => number.as_f64(),
        // Balance endpoints answer with decimal strings ("3.50").
        Some(serde_json::Value::String(text)) => text.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn text(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|item| item.as_str())
        .map(|item| item.to_string())
}
/// Codex (ChatGPT plan) reports its window usage on the same host it talks to.
pub fn parse_codex_usage(body: &serde_json::Value, fetched_at: &str) -> Option<ProviderUsage> {
    let limit = body.get("rate_limit")?;
    let mut windows = Vec::new();
    for (key, fallback) in [("primary_window", "Sessão"), ("secondary_window", "Semana")] {
        let Some(window) = limit.get(key).filter(|item| !item.is_null()) else {
            continue;
        };
        let Some(used) = number(window, "used_percent") else {
            continue;
        };
        let resets_in_seconds =
            number(window, "reset_after_seconds").map(|value| value.max(0.0) as u64);
        let label = match number(window, "limit_window_seconds") {
            Some(seconds) if seconds > 0.0 => window_label(seconds as u64),
            _ => fallback.to_string(),
        };
        windows.push(ProviderUsageWindow {
            label,
            used_percent: round_percent(used.clamp(0.0, 100.0)),
            remaining_percent: round_percent(100.0 - used.clamp(0.0, 100.0)),
            resets_in_seconds,
        });
    }
    if windows.is_empty() {
        return None;
    }
    let remaining_percent = windows
        .iter()
        .map(|window| window.remaining_percent)
        .fold(100.0_f64, f64::min);
    Some(ProviderUsage {
        provider_id: "codex-cli".to_string(),
        account: text(body, "email").unwrap_or_else(|| "ChatGPT".to_string()),
        plan: text(body, "plan_type").unwrap_or_else(|| "free".to_string()),
        remaining_percent,
        reset_at: windows
            .first()
            .and_then(|window| window.resets_in_seconds)
            .map(iso_after_seconds),
        windows,
        fetched_at: fetched_at.to_string(),
    })
}

fn window_label(seconds: u64) -> String {
    const HOUR: u64 = 3_600;
    const DAY: u64 = 86_400;
    if seconds < 2 * DAY {
        format!("Janela de {}h", (seconds / HOUR).max(1))
    } else {
        let days = seconds / DAY;
        match days {
            0..=1 => "Janela de 24h".to_string(),
            7 => "Semanal".to_string(),
            28..=31 => "Mensal".to_string(),
            _ => format!("Janela de {days}d"),
        }
    }
}

fn iso_after_seconds(seconds: u64) -> String {
    let moment = std::time::SystemTime::now() + Duration::from_secs(seconds);
    chrono::DateTime::<chrono::Utc>::from(moment).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// GitHub Copilot keeps only `percent_remaining` in its internal payload.
pub fn parse_copilot_usage(body: &serde_json::Value, fetched_at: &str) -> Option<ProviderUsage> {
    let quotas = body
        .get("quota_snapshots")
        .and_then(|value| value.as_object());
    let mut windows = Vec::new();
    if let Some(quotas) = quotas {
        for (key, label) in [
            ("premium_interactions", "Premium requests"),
            ("chat", "Chat"),
            ("completions", "Completions"),
        ] {
            let Some(quota) = quotas.get(key).filter(|item| !item.is_null()) else {
                continue;
            };
            if number(quota, "percent_remaining").is_none() {
                continue;
            }
            let unlimited = quota
                .get("unlimited")
                .and_then(|item| item.as_bool())
                .unwrap_or(false);
            let remaining = if unlimited {
                100.0
            } else {
                number(quota, "percent_remaining").unwrap_or(0.0)
            };
            let remaining = remaining.clamp(0.0, 100.0);
            // Derive the used share so float noise never shows as 7.300000000000001.
            let used_percent = ((100.0 - remaining) * 1_000.0).round() / 1_000.0;
            windows.push(ProviderUsageWindow {
                label: label.to_string(),
                used_percent,
                remaining_percent: remaining,
                resets_in_seconds: None,
            });
        }
    }
    let remaining_percent = windows
        .iter()
        .map(|window| window.remaining_percent)
        .fold(100.0_f64, f64::min);
    Some(ProviderUsage {
        provider_id: "codex-cli".to_string(),
        account: text(body, "login")
            .or_else(|| text(body, "access_type_sku"))
            .unwrap_or_else(|| "GitHub Copilot".to_string()),
        plan: text(body, "copilot_plan").unwrap_or_else(|| "business".to_string()),
        remaining_percent,
        reset_at: text(body, "quota_reset_date_utc").or_else(|| text(body, "quota_reset_date")),
        windows,
        fetched_at: fetched_at.to_string(),
    })
}

fn single_window(label: &str, remaining_percent: f64) -> Vec<ProviderUsageWindow> {
    vec![ProviderUsageWindow {
        label: label.to_string(),
        used_percent: round_percent(100.0 - remaining_percent),
        remaining_percent: round_percent(remaining_percent),
        resets_in_seconds: None,
    }]
}

/// OpenRouter `GET /api/v1/key`: the key limit, if the key has one.
pub fn parse_openrouter_usage(body: &serde_json::Value, fetched_at: &str) -> Option<ProviderUsage> {
    let data = body.get("data").unwrap_or(body);
    let limit = number(data, "limit");
    let remaining = number(data, "limit_remaining");
    let usage = number(data, "usage");
    let (label, remaining_percent) = match (limit, remaining) {
        (Some(limit), Some(remaining)) if limit > 0.0 => (
            "Limite da chave".to_string(),
            remaining_percent(limit - remaining, limit),
        ),
        _ => {
            let spent = usage.unwrap_or_default();
            let total = spent + remaining.unwrap_or_default();
            (
                format!("Saldo {:.2} créditos", remaining.unwrap_or_default()),
                remaining_percent(spent, total),
            )
        }
    };
    Some(ProviderUsage {
        provider_id: "openrouter".to_string(),
        account: text(data, "label").unwrap_or_else(|| "OpenRouter".to_string()),
        plan: if limit.is_some() {
            "limit".to_string()
        } else {
            "credits".to_string()
        },
        remaining_percent: round_percent(remaining_percent),
        reset_at: None,
        windows: single_window(&label, remaining_percent),
        fetched_at: fetched_at.to_string(),
    })
}

/// OpenRouter `/api/v1/credits` fallback: total_credits - total_usage.
pub fn parse_openrouter_credits(
    body: &serde_json::Value,
    fetched_at: &str,
) -> Option<ProviderUsage> {
    let data = body.get("data").unwrap_or(body);
    let total = number(data, "total_credits")?;
    let usage = number(data, "total_usage")?;
    let remaining = remaining_percent(usage, total);
    Some(ProviderUsage {
        provider_id: "openrouter".to_string(),
        account: "OpenRouter".to_string(),
        plan: "credits".to_string(),
        remaining_percent: round_percent(remaining),
        reset_at: None,
        windows: single_window("Crédito restante", remaining),
        fetched_at: fetched_at.to_string(),
    })
}
/// DeepSeek `GET /user/balance`: a balance, not a percentage.
pub fn parse_deepseek_usage(body: &serde_json::Value, fetched_at: &str) -> Option<ProviderUsage> {
    let balances = body
        .get("balance_infos")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    if balances.is_empty() {
        return None;
    }
    let available = body
        .get("is_available")
        .and_then(|value| value.as_bool())
        .unwrap_or(true);
    let total = balances
        .iter()
        .filter_map(|balance| number(balance, "total_balance"))
        .sum::<f64>();
    let remaining = if available && total > 0.0 { 100.0 } else { 0.0 };
    Some(ProviderUsage {
        provider_id: "deepseek".to_string(),
        account: "DeepSeek".to_string(),
        plan: format!("Saldo {total:.2}"),
        remaining_percent: remaining,
        reset_at: None,
        windows: single_window(&format!("Saldo {total:.2}"), remaining),
        fetched_at: fetched_at.to_string(),
    })
}

/// How a provider quota can be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageKind {
    /// The CLI stores an OAuth token we can reuse against the quota API.
    Codex,
    /// OpenCode stores a GitHub token for its Copilot integration.
    Copilot,
    /// A plain API key sent as a bearer token.
    Bearer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageEndpoint {
    pub provider_id: String,
    pub url: String,
    pub kind: UsageKind,
    /// Extra headers required by the endpoint (version pins, beta flags).
    pub headers: Vec<(String, String)>,
}

fn gh_api_version() -> String {
    "2025-05-01".to_string()
}

/// Endpoints that can be probed for a given provider.
pub fn usage_endpoints(provider_id: &str, codex_base: &str) -> Vec<UsageEndpoint> {
    let base = codex_base.trim().trim_end_matches('/');
    let codex_url = match (codex_base.trim().is_empty(), base.is_empty()) {
        (true, _) => "https://chatgpt.com/backend-api/wham/usage".to_string(),
        (false, _) => format!("{base}/backend-api/wham/usage"),
    };
    match provider_id {
        "codex-cli" => vec![UsageEndpoint {
            provider_id: "codex-cli".to_string(),
            url: codex_url,
            kind: UsageKind::Codex,
            headers: Vec::new(),
        }],
        // The Copilot CLI shares the seat used by the GitHub Copilot editor/API route,
        // so the same quota endpoint answers for both ids.
        "github-copilot" | "copilot-cli" => vec![UsageEndpoint {
            provider_id: provider_id.to_string(),
            url: "https://api.github.com/copilot_internal/user".to_string(),
            kind: UsageKind::Copilot,
            headers: vec![
                ("Accept".to_string(), "application/json".to_string()),
                ("X-GitHub-Api-Version".to_string(), gh_api_version()),
                ("User-Agent".to_string(), "Vektoris".to_string()),
            ],
        }],
        "openrouter" => vec![UsageEndpoint {
            provider_id: "openrouter".to_string(),
            url: "https://openrouter.ai/api/v1/key".to_string(),
            kind: UsageKind::Bearer,
            headers: Vec::new(),
        }],
        "deepseek" => vec![UsageEndpoint {
            provider_id: "deepseek".to_string(),
            url: "https://api.deepseek.com/user/balance".to_string(),
            kind: UsageKind::Bearer,
            headers: Vec::new(),
        }],
        _ => Vec::new(),
    }
}

async fn get_json(
    url: &str,
    token: &str,
    headers: &[(String, String)],
) -> Option<serde_json::Value> {
    let client = reqwest::Client::builder()
        .timeout(USAGE_TIMEOUT)
        .user_agent("Vektoris")
        .build()
        .ok()?;
    let mut request = client.get(url).bearer_auth(token);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<serde_json::Value>().await.ok()
}

fn now_stamp() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Probes one endpoint and parses its payload.
pub async fn fetch_usage(endpoint: &UsageEndpoint, token: &str) -> Option<ProviderUsage> {
    if token.trim().is_empty() {
        return None;
    }
    let fetched_at = now_stamp();
    let body = get_json(&endpoint.url, token, &endpoint.headers).await;
    let body = match body {
        Some(body) => body,
        None => {
            // OpenRouter moved the credit summary; try the legacy route once.
            if endpoint.url.ends_with("/api/v1/key") {
                let fallback = "https://openrouter.ai/api/v1/credits";
                return match get_json(fallback, token, &endpoint.headers).await {
                    Some(body) => parse_openrouter_credits(&body, &fetched_at),
                    None => None,
                };
            }
            return None;
        }
    };
    match endpoint.kind {
        UsageKind::Codex => parse_codex_usage(&body, &fetched_at),
        UsageKind::Copilot => parse_copilot_usage(&body, &fetched_at),
        UsageKind::Bearer => match endpoint.provider_id.as_str() {
            "openrouter" => parse_openrouter_usage(&body, &fetched_at),
            "deepseek" => parse_deepseek_usage(&body, &fetched_at),
            _ => None,
        },
    }
}

/// Where the token for a provider comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageToken {
    Found(String),
    /// Nothing to authenticate with; the provider is simply skipped.
    Missing,
    /// The provider never exposes a quota endpoint.
    Unsupported,
}

fn read_json(path: &std::path::Path) -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Resolves the OAuth token stored by the CLIs for the providers we can probe.
pub fn cli_usage_token(provider_id: &str) -> UsageToken {
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(std::path::PathBuf::from));
    match provider_id {
        "codex-cli" => {
            let Some(home) = home else {
                return UsageToken::Missing;
            };
            let dir = std::env::var_os("CODEX_HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| home.join(".codex"));
            let Some(auth) = read_json(&dir.join("auth.json")) else {
                return UsageToken::Missing;
            };
            if let Some(key) = auth.get("OPENAI_API_KEY").and_then(|value| value.as_str()) {
                if !key.is_empty() {
                    return UsageToken::Found(key.to_string());
                }
            }
            match auth
                .get("tokens")
                .and_then(|tokens| tokens.get("access_token"))
                .and_then(|value| value.as_str())
            {
                Some(token) if !token.is_empty() => UsageToken::Found(token.to_string()),
                _ => UsageToken::Missing,
            }
        }
        "github-copilot" => {
            // OpenCode keeps the GitHub OAuth token in its credential store.
            let Some(home) = home else {
                return UsageToken::Missing;
            };
            let data = std::env::var_os("XDG_DATA_HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| home.join(".local").join("share"));
            let database = data.join("opencode").join("opencode.db");
            match credential_from_sqlite(&database, "github-copilot") {
                Some(token) => UsageToken::Found(token),
                None => UsageToken::Missing,
            }
        }
        "copilot-cli" => {
            // The CLI keeps its OAuth token in the OS keyring. A fine-grained token with the
            // "Copilot Requests" permission is the automatic source we can read.
            ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]
                .iter()
                .find_map(|key| std::env::var(key).ok())
                .filter(|token| !token.trim().is_empty())
                .map(UsageToken::Found)
                .unwrap_or(UsageToken::Missing)
        }
        "openrouter" | "deepseek" => UsageToken::Missing,
        _ => UsageToken::Unsupported,
    }
}

/// Reads the `access` field of an OpenCode credential without leaving a lock.
pub fn credential_from_sqlite(path: &std::path::Path, integration: &str) -> Option<String> {
    if !path.exists() {
        return None;
    }
    let connection = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let mut statement = connection
        .prepare("select value from credential where integration_id = ?1 and active = 1")
        .ok()?;
    let values = statement
        .query_map([integration], |row| row.get::<_, String>(0))
        .ok()?;
    for value in values.flatten() {
        let parsed: serde_json::Value = serde_json::from_str(&value).ok().unwrap_or_default();
        if let Some(token) = parsed.get("access").and_then(|item| item.as_str()) {
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
        if !value.trim().is_empty() && !value.trim_start().starts_with('{') {
            return Some(value.trim().to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_the_codex_usage_window() {
        let body = json!({
            "email": "dev@example.com",
            "plan_type": "free",
            "rate_limit": {
                "primary_window": {
                    "used_percent": 94,
                    "limit_window_seconds": 2_592_000,
                    "reset_after_seconds": 2_269_514
                },
                "secondary_window": null
            }
        });
        let usage = parse_codex_usage(&body, "2026-12-07T12:00:00Z").expect("codex usage");
        assert_eq!(usage.provider_id, "codex-cli");
        assert_eq!(usage.account, "dev@example.com");
        assert_eq!(usage.plan, "free");
        assert_eq!(usage.remaining_percent, 6.0);
        assert_eq!(usage.windows.len(), 1);
        assert_eq!(usage.windows[0].label, "Mensal");
        assert_eq!(usage.windows[0].resets_in_seconds, Some(2_269_514));
    }

    #[test]
    fn parses_the_copilot_snapshot() {
        let body = json!({
            "login": "octocat",
            "copilot_plan": "business",
            "quota_snapshots": {
                "chat": { "percent_remaining": 100.0, "unlimited": true },
                "premium_interactions": { "percent_remaining": 92.7, "unlimited": false }
            }
        });
        let usage = parse_copilot_usage(&body, "2026-12-07T12:00:00Z").expect("copilot");
        assert_eq!(usage.account, "octocat");
        assert_eq!(usage.remaining_percent, 92.7);
        assert_eq!(usage.windows.len(), 2);
        // Premium requests are listed first; the unlimited chat window stays full.
        assert_eq!(usage.windows[0].label, "Premium requests");
        assert_eq!(usage.windows[0].used_percent, 7.3);
        assert_eq!(usage.windows[1].remaining_percent, 100.0);
    }

    #[test]
    fn parses_openrouter_limits_and_credits() {
        let key = json!({ "data": { "label": "main", "usage": 2.0, "limit": 10.0, "limit_remaining": 8.0 } });
        let usage = parse_openrouter_usage(&key, "now").expect("key");
        assert_eq!(usage.remaining_percent, 80.0);
        assert_eq!(usage.plan, "limit");

        let credits = json!({ "data": { "total_credits": 10.0, "total_usage": 2.5 } });
        let usage = parse_openrouter_credits(&credits, "now").expect("credits");
        assert_eq!(usage.remaining_percent, 75.0);
    }

    #[test]
    fn parses_the_deepseek_balance() {
        let body = json!({
            "is_available": true,
            "balance_infos": [{ "currency": "USD", "total_balance": "3.50" }]
        });
        let usage = parse_deepseek_usage(&body, "now").expect("deepseek");
        assert_eq!(usage.plan, "Saldo 3.50");
        assert_eq!(usage.remaining_percent, 100.0);

        let empty = json!({ "is_available": false, "balance_infos": [{ "total_balance": "0" }] });
        assert_eq!(
            parse_deepseek_usage(&empty, "now").map(|usage| usage.remaining_percent),
            Some(0.0)
        );
    }

    #[test]
    fn only_exposes_endpoints_for_supported_providers() {
        assert_eq!(usage_endpoints("codex-cli", "").len(), 1);
        assert_eq!(
            usage_endpoints("codex-cli", "https://eu.chatgpt.com/")[0].url,
            "https://eu.chatgpt.com/backend-api/wham/usage"
        );
        // The CLI shares the seat, so it reuses the same quota endpoint under its own id.
        let copilot = usage_endpoints("copilot-cli", "");
        assert_eq!(copilot.len(), 1);
        assert_eq!(copilot[0].provider_id, "copilot-cli");
        assert_eq!(
            copilot[0].url,
            "https://api.github.com/copilot_internal/user"
        );
        assert!(cli_backed_usage_providers()
            .iter()
            .any(|id| *id == "copilot-cli"));
        assert!(usage_endpoints("groq", "").is_empty());
        assert!(usage_endpoints("openrouter", "").len() == 1);
    }
}

/// Everything the shell needs to probe one provider.
#[derive(Debug, Clone, Default)]
pub struct UsageSession {
    /// Token stored by the CLI for this provider, when the CLI owns one.
    pub cli_token: Option<String>,
    /// Token saved in the OS keyring by the Credentials tab.
    pub keyring_token: Option<String>,
    /// `chatgpt_base_url` configured for Codex (empty means the default host).
    pub codex_base_url: String,
}

impl UsageSession {
    /// Probes every endpoint known for `provider_id`.
    pub async fn probe(&self, provider_id: &str) -> Option<ProviderUsage> {
        let endpoints = usage_endpoints(provider_id, &self.codex_base_url);
        if endpoints.is_empty() {
            return None;
        }
        let token = self
            .cli_token
            .as_deref()
            .or(self.keyring_token.as_deref())
            .unwrap_or_default();
        for endpoint in endpoints {
            if let Some(usage) = fetch_usage(&endpoint, token).await {
                return Some(usage);
            }
        }
        None
    }

    /// Discovers the CLI token for a provider on disk.
    pub fn with_cli_token(mut self, provider_id: &str) -> Self {
        if let UsageToken::Found(token) = cli_usage_token(provider_id) {
            self.cli_token = Some(token);
        }
        self
    }
}

/// Providers whose quota can be read from files this process can access.
pub fn cli_backed_usage_providers() -> &'static [&'static str] {
    &["codex-cli", "copilot-cli", "github-copilot"]
}

/// Best-effort Codex base URL from `~/.codex/config.toml`.
pub fn codex_base_url() -> String {
    let Some(home) = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(std::path::PathBuf::from))
    else {
        return String::new();
    };
    let dir = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let raw = std::fs::read_to_string(dir.join("config.toml")).unwrap_or_default();
    raw.lines()
        .find_map(|line| {
            let line = line.trim();
            if !line.starts_with("chatgpt_base_url") {
                return None;
            }
            let (_, value) = line.split_once('=')?;
            Some(
                value
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .to_string(),
            )
        })
        .unwrap_or_default()
}
