//! Runtime state for the drawer: which CLI agents are really logged in and how
//! much quota the providers expose.

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, State};
use vektoris_core::usage::{
    cli_backed_usage_providers, codex_base_url, ProviderUsage, UsageSession,
};
use vektoris_core::{inspect_cli_connections, CliConnection};

use crate::cloud::KEY_SENTINEL;
use crate::providers::provider_ids_requiring_api_key;
use crate::state::{AppState, EVENT_USAGE};

/// A refresh triggered from the UI never hits the endpoints twice in a row.
const MANUAL_REFRESH_COOLDOWN: Duration = Duration::from_secs(5);

/// Reports the CLI providers that hold a stored login right now.
///
/// `force` makes the check authoritative: the Copilot seat answer starts a full agent
/// turn (seconds of CPU, one premium request), so it only runs when the drawer asks
/// for it instead of on every bootstrap. Both paths run off the main thread.
#[tauri::command(rename_all = "camelCase")]
pub async fn cli_connections(force: Option<bool>) -> Result<Vec<CliConnection>, String> {
    let ids: Vec<String> = vektoris_core::CLI_PROVIDER_IDS
        .iter()
        .map(|id| id.to_string())
        .collect();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if force {
            ids.iter()
                .map(|id| vektoris_core::probe_cli_connection(id))
                .collect()
        } else {
            inspect_cli_connections(&ids)
        }
    })
    .await
    .map_err(|error| error.to_string())
}

/// Builds a session for one provider, borrowing the stored token when it has one.
fn usage_session(state: &AppState, provider_id: &str) -> UsageSession {
    let mut session = UsageSession::default().with_cli_token(provider_id);
    if session.cli_token.is_none() {
        session.keyring_token = match state.inner.credentials.get(provider_id) {
            Ok(token) => token.filter(|token| token != KEY_SENTINEL),
            Err(_) => None,
        };
    }
    if provider_id == "codex-cli" {
        session.codex_base_url = codex_base_url();
    }
    session
}

/// Providers worth probing right now: configured keys plus the CLI logins.
fn candidates(requested: Option<Vec<String>>) -> Vec<String> {
    let mut ids: Vec<String> = requested.unwrap_or_else(|| {
        let mut ids = provider_ids_requiring_api_key();
        for provider in cli_backed_usage_providers() {
            ids.push((*provider).to_string());
        }
        ids
    });
    ids.sort();
    ids.dedup();
    ids
}

async fn probe_all(state: &AppState, provider_ids: Vec<String>) -> Vec<ProviderUsage> {
    // Only providers that can answer are probed; the rest is filtered by the parser.
    let mut results = Vec::new();
    for provider_id in provider_ids {
        let session = usage_session(state, &provider_id);
        if let Some(usage) = session.probe(&provider_id).await {
            results.push(usage);
        }
    }
    results
}

/// Probes every provider that publishes a quota endpoint.
#[tauri::command(rename_all = "camelCase")]
pub async fn provider_usage(
    app: AppHandle,
    state: State<'_, AppState>,
    provider_ids: Option<Vec<String>>,
) -> Result<Vec<ProviderUsage>, String> {
    refresh_usage(&app, &state, provider_ids).await
}

/// Probes every provider that publishes a quota endpoint.
pub async fn refresh_usage(
    app: &AppHandle,
    state: &AppState,
    requested: Option<Vec<String>>,
) -> Result<Vec<ProviderUsage>, String> {
    {
        let mut last = state
            .inner
            .usage_last_refresh
            .lock()
            .map_err(|error| error.to_string())?;
        if let Some(previous) = *last {
            if previous.elapsed() < MANUAL_REFRESH_COOLDOWN {
                return Ok(state
                    .inner
                    .usage_snapshot
                    .lock()
                    .map_err(|error| error.to_string())?
                    .clone());
            }
        }
        *last = Some(Instant::now());
    }
    let usage = probe_all(state, candidates(requested)).await;
    *state
        .inner
        .usage_snapshot
        .lock()
        .map_err(|error| error.to_string())? = usage.clone();
    let _ = app.emit(EVENT_USAGE, usage.clone());
    Ok(usage)
}

