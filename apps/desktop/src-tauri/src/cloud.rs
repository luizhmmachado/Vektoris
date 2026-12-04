//! Native HTTP transport for cloud providers.
//!
//! The webview never receives API keys. It sends sentinel placeholders in the
//! headers/URL and this module substitutes them from the OS keyring while the
//! request runs in Rust, which also removes browser CORS restrictions.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, State};

use crate::state::AppState;

pub const KEY_SENTINEL: &str = "__vektoris_keyring__";
pub const ACCOUNT_SENTINEL: &str = "__vektoris_account__";
const MAX_URL_LEN: usize = 8_192;
const MAX_BODY_LEN: usize = 8 * 1024 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_HEADER_LEN: usize = 16_384;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRequest {
    pub request_id: String,
    pub provider_id: String,
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CloudEvent {
    Headers {
        status: u16,
        headers: HashMap<String, String>,
    },
    Chunk {
        data: String,
    },
    End,
    Error {
        message: String,
    },
}

fn validate_url(url: &str) -> Result<(), String> {
    if url.is_empty() || url.len() > MAX_URL_LEN {
        return Err("cloud request URL has an invalid length".to_string());
    }
    if url
        .chars()
        .any(|character| character.is_control() || character.is_whitespace())
    {
        return Err("cloud request URL contains whitespace or control characters".to_string());
    }
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("cloud request URL must use http or https".to_string());
    }
    Ok(())
}

fn split_credential(secret: &str) -> (String, String) {
    match secret.split_once(':') {
        Some((account, token)) if !account.trim().is_empty() && !token.is_empty() => {
            (account.trim().to_string(), token.to_string())
        }
        _ => (String::new(), secret.to_string()),
    }
}

fn expand_values(
    url: &str,
    headers: &HashMap<String, String>,
    secret: Option<&str>,
) -> Result<(String, HashMap<String, String>), String> {
    let needs_account = url.contains(ACCOUNT_SENTINEL)
        || headers
            .values()
            .any(|value| value.contains(ACCOUNT_SENTINEL));
    let needs_key =
        url.contains(KEY_SENTINEL) || headers.values().any(|value| value.contains(KEY_SENTINEL));
    let (account, token) = match secret {
        Some(value) if needs_account => split_credential(value),
        Some(value) => (String::new(), value.to_string()),
        None => (String::new(), String::new()),
    };
    if needs_key && token.is_empty() {
        return Err("provider credential is missing from the keyring".to_string());
    }
    if needs_account && account.is_empty() {
        return Err("provider account identifier is missing from the keyring".to_string());
    }
    let replace = |value: &str| {
        value
            .replace(ACCOUNT_SENTINEL, &account)
            .replace(KEY_SENTINEL, &token)
    };
    let mut expanded = HashMap::with_capacity(headers.len());
    for (name, value) in headers {
        expanded.insert(replace(name), replace(value));
    }
    Ok((replace(url), expanded))
}

fn register_request(state: &AppState, request_id: &str) -> Result<Arc<AtomicBool>, String> {
    let flag = Arc::new(AtomicBool::new(false));
    let mut requests = state
        .inner
        .cloud_requests
        .lock()
        .map_err(|_| "cloud request registry is unavailable".to_string())?;
    if requests.contains_key(request_id) {
        return Err("duplicate cloud request identifier".to_string());
    }
    requests.insert(request_id.to_string(), flag.clone());
    Ok(flag)
}

fn unregister_request(state: &AppState, request_id: &str) {
    if let Ok(mut requests) = state.inner.cloud_requests.lock() {
        requests.remove(request_id);
    }
}

fn emit_error(on_event: &Channel<CloudEvent>, message: String) -> Result<(), String> {
    let _ = on_event.send(CloudEvent::Error { message });
    Ok(())
}

async fn run_request(
    state: AppState,
    request: CloudRequest,
    cancelled: Arc<AtomicBool>,
    on_event: Channel<CloudEvent>,
) -> Result<(), String> {
    validate_url(&request.url)?;
    if request.request_id.trim().is_empty() || request.request_id.len() > 128 {
        return Err("cloud request identifier is invalid".to_string());
    }
    if request.provider_id.trim().is_empty() || request.provider_id.len() > 128 {
        return Err("cloud provider identifier is invalid".to_string());
    }
    if request.headers.len() > MAX_HEADERS {
        return Err("too many cloud request headers".to_string());
    }
    if request
        .body
        .as_ref()
        .is_some_and(|body| body.len() > MAX_BODY_LEN)
    {
        return Err("cloud request body is too large".to_string());
    }
    let secret = state
        .inner
        .credentials
        .get(&request.provider_id)
        .map_err(|error| error.to_string())?;
    let (url, headers) = expand_values(&request.url, &request.headers, secret.as_deref())?;
    if headers.iter().any(|(name, value)| {
        name.is_empty()
            || value.len() > MAX_HEADER_LEN
            || value.chars().any(|c| c == '\r' || c == '\n')
    }) {
        return Err("cloud request contains an invalid header".to_string());
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| format!("unsupported HTTP method: {}", request.method))?;
    let timeout =
        Duration::from_millis(request.timeout_ms.unwrap_or(120_000).clamp(5_000, 300_000));
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("could not start the HTTP client: {error}"))?;
    let mut builder = client.request(method, &url).timeout(timeout);
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("host") || name.eq_ignore_ascii_case("content-length") {
            continue;
        }
        builder = builder.header(name, value);
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }
    if cancelled.load(Ordering::Relaxed) {
        return emit_error(&on_event, "request cancelled".to_string());
    }
    let send = builder.send();
    tokio::pin!(send);
    let response = loop {
        tokio::select! {
            result = &mut send => break result,
            _ = tokio::time::sleep(Duration::from_millis(100)) => {
                if cancelled.load(Ordering::Relaxed) {
                    return emit_error(&on_event, "request cancelled".to_string());
                }
            }
        }
    };
    let response = match response {
        Ok(response) => response,
        Err(_error) if cancelled.load(Ordering::Relaxed) => {
            return emit_error(&on_event, "request cancelled".to_string());
        }
        Err(error) => return emit_error(&on_event, format!("cloud request failed: {error}")),
    };
    let status = response.status().as_u16();
    let mut response_headers = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(value) = value.to_str() {
            response_headers.insert(name.as_str().to_lowercase(), value.to_string());
        }
    }
    on_event
        .send(CloudEvent::Headers {
            status,
            headers: response_headers,
        })
        .map_err(|error| format!("could not forward response headers: {error}"))?;
    let mut stream = response.bytes_stream();
    loop {
        let next = tokio::select! {
            next = stream.next() => next,
            _ = tokio::time::sleep(Duration::from_millis(100)) => {
                if cancelled.load(Ordering::Relaxed) {
                    return emit_error(&on_event, "request cancelled".to_string());
                }
                continue;
            }
        };
        let Some(chunk) = next else { break };
        match chunk {
            Ok(bytes) => {
                if on_event
                    .send(CloudEvent::Chunk {
                        data: BASE64.encode(bytes),
                    })
                    .is_err()
                {
                    return Ok(());
                }
            }
            Err(_error) if cancelled.load(Ordering::Relaxed) => {
                return emit_error(&on_event, "request cancelled".to_string());
            }
            Err(error) => {
                return emit_error(&on_event, format!("cloud response stream failed: {error}"));
            }
        }
    }
    let _ = on_event.send(CloudEvent::End);
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_fetch(
    state: State<'_, AppState>,
    request: CloudRequest,
    on_event: Channel<CloudEvent>,
) -> Result<(), String> {
    let state = state.inner().clone();
    let request_id = request.request_id.clone();
    let cancelled = register_request(&state, &request_id)?;
    let result = run_request(state.clone(), request, cancelled, on_event).await;
    unregister_request(&state, &request_id);
    result
}

#[tauri::command(rename_all = "camelCase")]
pub fn cancel_cloud_request(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<bool, String> {
    if request_id.is_empty() || request_id.len() > 128 {
        return Err("cloud request identifier is invalid".to_string());
    }
    let requests = state
        .inner
        .cloud_requests
        .lock()
        .map_err(|_| "cloud request registry is unavailable".to_string())?;
    if let Some(flag) = requests.get(&request_id) {
        flag.store(true, Ordering::SeqCst);
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_http_urls() {
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("https://api.openai.com/v1").is_ok());
        assert!(validate_url("https://example.com/a b").is_err());
    }

    #[test]
    fn expands_key_and_account_sentinels() {
        let mut headers = HashMap::new();
        headers.insert(
            "authorization".to_string(),
            format!("Bearer {KEY_SENTINEL}"),
        );
        let (url, expanded) = expand_values(
            &format!("https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_SENTINEL}/ai/v1/chat/completions"),
            &headers,
            Some("acct_123:cf-token"),
        )
        .expect("expanded");
        assert_eq!(
            url,
            "https://api.cloudflare.com/client/v4/accounts/acct_123/ai/v1/chat/completions"
        );
        assert_eq!(expanded["authorization"], "Bearer cf-token");
    }

    #[test]
    fn reports_missing_credentials() {
        let mut headers = HashMap::new();
        headers.insert(
            "authorization".to_string(),
            format!("Bearer {KEY_SENTINEL}"),
        );
        assert!(expand_values("https://example.com", &headers, None).is_err());
    }
}
