use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, AUTHORIZATION, CONTENT_TYPE};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;
use vektoris_core::credentials::CredentialStatus;

use crate::providers::provider_ids_requiring_api_key;
use crate::state::AppState;

const DEVICE_URL: &str = "https://www.freeai.com/api/cli/device?client=agent";
const TOKEN_URL: &str = "https://www.freeai.com/api/cli/token";
const VERIFY_URL: &str = "https://www.freeai.com/api/v1/chat/completions";
const AUTHORIZE_PREFIX: &str = "https://www.freeai.com/cli/authorize?code=";
const PROVIDER_ID: &str = "freeai";
const DEVICE_TIMEOUT: Duration = Duration::from_secs(30);
const VERIFY_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_PENDING_FLOWS: usize = 8;
const MAX_INTERVAL_SECONDS: u64 = 60;

const EXPIRED_MESSAGE: &str =
    "O link da FreeAI expirou. Clique em Conectar FreeAI para gerar um novo.";
const CANCELLED_MESSAGE: &str = "A conexão com a FreeAI foi cancelada.";
const MISSING_FLOW_MESSAGE: &str =
    "A conexão com a FreeAI não está mais ativa. Clique em Conectar FreeAI para gerar um novo link.";

#[derive(Debug, Clone)]
pub struct FreeAiPendingFlow {
    pub device_code: String,
    pub interval_seconds: u64,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeAiDeviceStart {
    pub flow_id: String,
    pub user_code: String,
    pub verification_uri_complete: String,
    pub interval: u64,
    pub expires_in: u64,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FreeAiPollStatus {
    Pending,
    Connected,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeAiPollResult {
    pub status: FreeAiPollStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credentials: Option<Vec<CredentialStatus>>,
}

impl FreeAiPollResult {
    fn pending(interval_seconds: u64) -> Self {
        Self {
            status: FreeAiPollStatus::Pending,
            interval_seconds: Some(interval_seconds),
            credentials: None,
        }
    }

    fn connected(credentials: Vec<CredentialStatus>) -> Self {
        Self {
            status: FreeAiPollStatus::Connected,
            interval_seconds: None,
            credentials: Some(credentials),
        }
    }
}

struct DeviceGrant {
    device_code: String,
    user_code: String,
    verification_uri_complete: String,
    interval: u64,
    expires_in: u64,
}

fn valid_user_code(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 11
        && bytes[0] == b'A'
        && bytes[1] == b'-'
        && bytes[2..6].iter().all(u8::is_ascii_uppercase)
        && bytes[6] == b'-'
        && bytes[7..11].iter().all(u8::is_ascii_uppercase)
}

fn valid_token(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("fai_") else {
        return false;
    };
    rest.len() == 32
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn positive_seconds(value: Option<&Value>) -> Option<u64> {
    value.and_then(Value::as_u64).filter(|seconds| *seconds > 0)
}

fn parse_device_grant(data: &Value) -> Result<DeviceGrant, String> {
    let device_code = data
        .get("device_code")
        .and_then(Value::as_str)
        .filter(|code| {
            !code.is_empty()
                && code.len() <= 4096
                && !code.chars().any(|c| c.is_control() || c.is_whitespace())
        })
        .ok_or_else(|| "A FreeAI retornou um código de dispositivo inválido.".to_string())?
        .to_string();
    let user_code = data
        .get("user_code")
        .and_then(Value::as_str)
        .filter(|code| valid_user_code(code))
        .ok_or_else(|| "A FreeAI retornou um código de aprovação inválido.".to_string())?
        .to_string();
    let verification_uri_complete = data
        .get("verification_uri_complete")
        .and_then(Value::as_str)
        .filter(|uri| *uri == format!("{AUTHORIZE_PREFIX}{user_code}"))
        .ok_or_else(|| "A FreeAI retornou um link de aprovação inválido.".to_string())?
        .to_string();
    let interval = positive_seconds(data.get("interval"))
        .ok_or_else(|| "A FreeAI retornou um intervalo de consulta inválido.".to_string())?;
    let expires_in = positive_seconds(data.get("expires_in"))
        .ok_or_else(|| "A FreeAI retornou um prazo de expiração inválido.".to_string())?;
    Ok(DeviceGrant {
        device_code,
        user_code,
        verification_uri_complete,
        interval,
        expires_in,
    })
}

fn parse_token_error(data: Option<&Value>) -> Option<&str> {
    data.and_then(|value| value.get("error"))
        .and_then(Value::as_str)
}

fn parse_access_token(data: &Value) -> Result<String, String> {
    let token_type = data.get("token_type").and_then(Value::as_str);
    let access_token = data.get("access_token").and_then(Value::as_str);
    if token_type != Some("bearer") || !access_token.is_some_and(valid_token) {
        return Err("A FreeAI não emitiu uma credencial válida.".to_string());
    }
    Ok(access_token.unwrap_or_default().to_string())
}

fn retry_after_seconds(headers: &HeaderMap) -> Option<u64> {
    headers
        .get("retry-after")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|seconds| *seconds > 0)
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Não foi possível iniciar o cliente HTTP: {error}"))
}

fn remove_flow(state: &AppState, flow_id: &str) {
    if let Ok(mut flows) = state.inner.freeai_flows.lock() {
        flows.remove(flow_id);
    }
}

fn update_interval(
    state: &AppState,
    flow_id: &str,
    interval_seconds: u64,
) -> Result<FreeAiPollResult, String> {
    let next = interval_seconds.clamp(1, MAX_INTERVAL_SECONDS);
    if let Ok(mut flows) = state.inner.freeai_flows.lock() {
        let Some(flow) = flows.get_mut(flow_id) else {
            return Err(MISSING_FLOW_MESSAGE.to_string());
        };
        flow.interval_seconds = next;
    } else {
        return Err("O estado da conexão com a FreeAI está indisponível.".to_string());
    }
    Ok(FreeAiPollResult::pending(next))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn start_freeai_device_flow(
    state: State<'_, AppState>,
) -> Result<FreeAiDeviceStart, String> {
    let client = build_client()?;
    let response = client
        .post(DEVICE_URL)
        .header(CONTENT_TYPE, "application/json")
        .timeout(DEVICE_TIMEOUT)
        .send()
        .await
        .map_err(|_| {
            "Não foi possível falar com a FreeAI. Verifique a conexão e tente novamente."
                .to_string()
        })?;
    let status = response.status();
    let retry_after = retry_after_seconds(response.headers());
    let data = response.json::<Value>().await.ok();
    if !status.is_success() {
        let retry = retry_after
            .map(|seconds| format!(" Tente novamente em {seconds} segundos."))
            .unwrap_or_default();
        return Err(format!(
            "A FreeAI não gerou o link de conexão (HTTP {}).{retry}",
            status.as_u16()
        ));
    }
    let grant = parse_device_grant(
        data.as_ref()
            .ok_or_else(|| "A FreeAI retornou uma resposta inválida.".to_string())?,
    )?;
    let now = Instant::now();
    let expires_at = now
        .checked_add(Duration::from_secs(grant.expires_in))
        .ok_or_else(|| "A FreeAI retornou um prazo de expiração inválido.".to_string())?;
    let flow_id = Uuid::new_v4().to_string();
    {
        let mut flows = state
            .inner
            .freeai_flows
            .lock()
            .map_err(|_| "O estado da conexão com a FreeAI está indisponível.".to_string())?;
        flows.retain(|_, flow| flow.expires_at > now);
        if flows.len() >= MAX_PENDING_FLOWS {
            return Err(
                "Há muitas tentativas de conexão com a FreeAI abertas. Feche as outras e tente novamente."
                    .to_string(),
            );
        }
        flows.insert(
            flow_id.clone(),
            FreeAiPendingFlow {
                device_code: grant.device_code,
                interval_seconds: grant.interval,
                expires_at,
            },
        );
    }
    Ok(FreeAiDeviceStart {
        flow_id,
        user_code: grant.user_code,
        verification_uri_complete: grant.verification_uri_complete,
        interval: grant.interval,
        expires_in: grant.expires_in,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub async fn poll_freeai_device_flow(
    state: State<'_, AppState>,
    flow_id: String,
) -> Result<FreeAiPollResult, String> {
    let (device_code, interval_seconds) = {
        let mut flows = state
            .inner
            .freeai_flows
            .lock()
            .map_err(|_| "O estado da conexão com a FreeAI está indisponível.".to_string())?;
        let Some(flow) = flows.get(&flow_id).cloned() else {
            return Err(MISSING_FLOW_MESSAGE.to_string());
        };
        if Instant::now() >= flow.expires_at {
            flows.remove(&flow_id);
            return Err(EXPIRED_MESSAGE.to_string());
        }
        (flow.device_code, flow.interval_seconds)
    };
    let client = build_client()?;
    let response = client
        .post(TOKEN_URL)
        .header(CONTENT_TYPE, "application/json")
        .json(&json!({ "device_code": device_code }))
        .timeout(DEVICE_TIMEOUT)
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(_) => {
            return update_interval(&state, &flow_id, interval_seconds.saturating_mul(2));
        }
    };
    let status = response.status();
    let retry_after = retry_after_seconds(response.headers());
    let data = response.json::<Value>().await.ok();
    if status.as_u16() == 400 {
        match parse_token_error(data.as_ref()) {
            Some("authorization_pending") => {
                return Ok(FreeAiPollResult::pending(interval_seconds));
            }
            Some("slow_down") => {
                return update_interval(&state, &flow_id, interval_seconds.saturating_add(5));
            }
            Some("access_denied") => {
                remove_flow(&state, &flow_id);
                return Err(CANCELLED_MESSAGE.to_string());
            }
            Some("expired_token") => {
                remove_flow(&state, &flow_id);
                return Err(EXPIRED_MESSAGE.to_string());
            }
            _ => {
                remove_flow(&state, &flow_id);
                return Err(
                    "A FreeAI recusou a conexão. Clique em Conectar FreeAI para gerar um novo link."
                        .to_string(),
                );
            }
        }
    }
    if status.is_server_error() || status.as_u16() == 429 {
        let backoff = interval_seconds
            .saturating_mul(2)
            .max(retry_after.unwrap_or(0));
        return update_interval(&state, &flow_id, backoff);
    }
    if !status.is_success() {
        remove_flow(&state, &flow_id);
        return Err(format!(
            "A FreeAI não confirmou a conexão (HTTP {}).",
            status.as_u16()
        ));
    }
    let data = data
        .as_ref()
        .ok_or_else(|| "A FreeAI retornou uma resposta inválida.".to_string())?;
    let token = match parse_access_token(data) {
        Ok(token) => token,
        Err(error) => {
            remove_flow(&state, &flow_id);
            return Err(error);
        }
    };
    remove_flow(&state, &flow_id);
    verify_token(&client, &token).await?;
    state
        .inner
        .credentials
        .set(PROVIDER_ID, &token)
        .map_err(|_| {
            "Não foi possível salvar a credencial da FreeAI no cofre local.".to_string()
        })?;
    let credentials = state
        .inner
        .credentials
        .status(&provider_ids_requiring_api_key())
        .map_err(|error| error.to_string())?;
    Ok(FreeAiPollResult::connected(credentials))
}

#[tauri::command(rename_all = "camelCase")]
pub fn cancel_freeai_device_flow(
    state: State<'_, AppState>,
    flow_id: String,
) -> Result<bool, String> {
    let removed = state
        .inner
        .freeai_flows
        .lock()
        .map_err(|_| "O estado da conexão com a FreeAI está indisponível.".to_string())?
        .remove(&flow_id)
        .is_some();
    Ok(removed)
}

async fn verify_token(client: &reqwest::Client, token: &str) -> Result<(), String> {
    let response = client
        .post(VERIFY_URL)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .header(CONTENT_TYPE, "application/json")
        .json(&json!({
            "model": "auto/chat:free",
            "messages": [{ "role": "user", "content": "Reply with only OK." }],
            "max_tokens": 256,
            "stream": false
        }))
        .timeout(VERIFY_TIMEOUT)
        .send()
        .await
        .map_err(|_| {
            "Não foi possível confirmar a conexão com a FreeAI. Verifique a rede e tente novamente."
                .to_string()
        })?;
    let status = response.status();
    let data = response.json::<Value>().await.ok();
    if !status.is_success() {
        return Err(if status.as_u16() == 401 {
            "A FreeAI recusou o token gerado. Clique em Conectar FreeAI para tentar novamente."
                .to_string()
        } else {
            format!(
                "A FreeAI não confirmou o teste de conexão (HTTP {}).",
                status.as_u16()
            )
        });
    }
    let message = data
        .as_ref()
        .and_then(|value| value.get("choices"))
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .and_then(|choice| choice.get("message"));
    let role = message
        .and_then(|value| value.get("role"))
        .and_then(Value::as_str);
    let content = message
        .and_then(|value| value.get("content"))
        .and_then(Value::as_str);
    if role != Some("assistant") || !content.is_some_and(|text| !text.trim().is_empty()) {
        return Err(
            "A FreeAI não retornou uma resposta de teste válida. Tente conectar novamente."
                .to_string(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_grant() -> Value {
        json!({
            "device_code": "device-secret-code",
            "user_code": "A-ABCD-EFGH",
            "verification_uri": "https://www.freeai.com/cli/authorize",
            "verification_uri_complete": "https://www.freeai.com/cli/authorize?code=A-ABCD-EFGH",
            "interval": 5,
            "expires_in": 600
        })
    }

    #[test]
    fn validates_user_codes_and_tokens() {
        assert!(valid_user_code("A-ABCD-EFGH"));
        assert!(!valid_user_code("A-abcd-EFGH"));
        assert!(!valid_user_code("A-ABC-EFGH"));
        assert!(!valid_user_code("B-ABCD-EFGH"));
        assert!(valid_token("fai_0123456789abcdef0123456789abcdef"));
        assert!(valid_token("fai_ABCDEFGHIJKLMNOPQRSTUVWXYZ_-0123"));
        assert!(!valid_token("fai_short"));
        assert!(!valid_token("sk_0123456789abcdef0123456789abcdef"));
        assert!(!valid_token("fai_0123456789abcdef0123456789abcde!"));
    }

    #[test]
    fn accepts_a_well_formed_device_grant() {
        let grant = parse_device_grant(&valid_grant()).expect("valid grant");
        assert_eq!(grant.user_code, "A-ABCD-EFGH");
        assert_eq!(grant.interval, 5);
        assert_eq!(grant.expires_in, 600);
    }

    #[test]
    fn rejects_malformed_device_grants() {
        let mut mismatched = valid_grant();
        mismatched["verification_uri_complete"] =
            json!("https://evil.example/cli/authorize?code=A-ABCD-EFGH");
        assert!(parse_device_grant(&mismatched).is_err());

        let mut no_code = valid_grant();
        no_code["user_code"] = json!("A-1234-EFGH");
        assert!(parse_device_grant(&no_code).is_err());

        let mut zero_interval = valid_grant();
        zero_interval["interval"] = json!(0);
        assert!(parse_device_grant(&zero_interval).is_err());

        let mut float_expiry = valid_grant();
        float_expiry["expires_in"] = json!(1.5);
        assert!(parse_device_grant(&float_expiry).is_err());

        let mut missing_device = valid_grant();
        missing_device
            .as_object_mut()
            .unwrap()
            .remove("device_code");
        assert!(parse_device_grant(&missing_device).is_err());
    }

    #[test]
    fn parses_only_bearer_tokens_with_the_expected_shape() {
        let token = parse_access_token(&json!({
            "token_type": "bearer",
            "access_token": "fai_0123456789abcdef0123456789abcdef"
        }))
        .expect("token");
        assert_eq!(token, "fai_0123456789abcdef0123456789abcdef");
        assert!(parse_access_token(&json!({
            "token_type": "mac",
            "access_token": "fai_0123456789abcdef0123456789abcdef"
        }))
        .is_err());
        assert!(parse_access_token(&json!({
            "token_type": "bearer",
            "access_token": "not-a-token"
        }))
        .is_err());
    }

    #[test]
    fn ignores_non_positive_retry_after_headers() {
        let mut headers = HeaderMap::new();
        headers.insert("retry-after", "0".parse().unwrap());
        assert_eq!(retry_after_seconds(&headers), None);
        headers.insert("retry-after", "30".parse().unwrap());
        assert_eq!(retry_after_seconds(&headers), Some(30));
    }
}
