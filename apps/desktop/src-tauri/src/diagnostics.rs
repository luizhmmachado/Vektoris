//! One report the user can copy when something is broken: version, keys, bridge
//! and network. Every line is a check a person can act on, never a stack trace.

use std::net::TcpStream;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use vektoris_core::inspect_cli_connections;

use crate::bridge::BridgeHub;
use crate::cloud::KEY_SENTINEL;
use crate::providers::provider_ids_requiring_api_key;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticCheck {
    /// Stable id so the UI can group and translate the line.
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

fn check(id: &str, label: &str, status: &str, detail: impl Into<String>) -> DiagnosticCheck {
    DiagnosticCheck {
        id: id.to_string(),
        label: label.to_string(),
        status: status.to_string(),
        detail: detail.into(),
    }
}

/// Asks a public endpoint for the smallest possible answer, proving DNS, TCP,
/// TLS and a proxy all work. `HEAD` keeps the cost of the check near zero.
async fn network_check() -> DiagnosticCheck {
    let started = Instant::now();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build();
    let client = match client {
        Ok(client) => client,
        Err(error) => return check("network", "Rede", "fail", error.to_string()),
    };
    let url = "https://api.openai.com/v1/models";
    match client.head(url).send().await {
        Ok(response) => {
            let elapsed = started.elapsed().as_millis();
            // Any HTTP answer proves the machine reached the internet.
            let status = response.status().as_u16();
            check(
                "network",
                "Rede",
                "ok",
                format!("resposta HTTP {status} em {elapsed} ms"),
            )
        }
        Err(error) => check("network", "Rede", "fail", format!("sem resposta: {error}")),
    }
}

fn credential_check(state: &AppState) -> DiagnosticCheck {
    // Every provider that needs a key is listed as stored or not; the secret
    // itself is never echoed into the report.
    let configured: Vec<String> = provider_ids_requiring_api_key()
        .into_iter()
        .filter(|provider_id| {
            state
                .inner
                .credentials
                .get(provider_id)
                .ok()
                .flatten()
                .is_some_and(|value| !value.is_empty() && value != KEY_SENTINEL)
        })
        .collect();
    if configured.is_empty() {
        return check(
            "keys",
            "Chaves de API",
            "warn",
            "nenhuma chave salva: abra Gerenciar IAs e cole a chave de um provedor",
        );
    }
    check(
        "keys",
        "Chaves de API",
        "ok",
        format!("{} com chave: {}", configured.len(), configured.join(", ")),
    )
}

fn cli_check() -> DiagnosticCheck {
    let ids: Vec<String> = vektoris_core::CLI_PROVIDER_IDS
        .iter()
        .map(|id| id.to_string())
        .collect();
    let connections = inspect_cli_connections(&ids);
    let logged_in: Vec<&str> = connections
        .iter()
        .filter(|connection| connection.connected)
        .map(|connection| connection.provider_id.as_str())
        .collect();
    if logged_in.is_empty() {
        return check(
            "cli",
            "IAs de terminal",
            "info",
            "nenhuma CLI logada: opcional, só se você usa Claude Code, Codex ou Copilot",
        );
    }
    check(
        "cli",
        "IAs de terminal",
        "ok",
        format!("logadas: {}", logged_in.join(", ")),
    )
}

fn bridge_check(hub: &BridgeHub) -> DiagnosticCheck {
    match hub.pairing() {
        Some(pairing) => {
            let port = pairing.payload.port;
            let reachable = TcpStream::connect_timeout(
                &format!("127.0.0.1:{port}")
                    .parse()
                    .unwrap_or_else(|_| "127.0.0.1:47921".parse().expect("static address")),
                Duration::from_millis(400),
            )
            .is_ok();
            let clients = hub
                .connected_clients
                .load(std::sync::atomic::Ordering::Relaxed);
            check(
                "bridge",
                "Conexão com o celular",
                if reachable { "ok" } else { "warn" },
                format!("porta {port}, {clients} aparelho(s) conectado(s)"),
            )
        }
        None => check(
            "bridge",
            "Conexão com o celular",
            "warn",
            "a ponte ainda não foi iniciada: abra o QR code uma vez",
        ),
    }
}

/// Everything support needs, in the order a person checks it.
#[tauri::command(rename_all = "camelCase")]
pub async fn run_diagnostics(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<DiagnosticCheck>, String> {
    let hub = app.state::<BridgeHub>();
    let mut checks = vec![];
    checks.push(check(
        "version",
        "Versão",
        "info",
        format!("Vektoris {}", app.package_info().version),
    ));
    let workspace = state
        .lock_workspace()
        .map(|workspace| workspace.root.clone())
        .ok();
    checks.push(check(
        "workspace",
        "Projeto",
        if workspace.is_some() { "ok" } else { "warn" },
        workspace
            .map(|root| root.display().to_string())
            .unwrap_or_else(|| "nenhum projeto aberto".to_string()),
    ));
    checks.push(credential_check(&state));
    checks.push(cli_check());
    checks.push(bridge_check(&hub));
    checks.push(network_check().await);
    Ok(checks)
}

/// Plain text so the user can paste it into a message without extra work.
#[allow(dead_code)]
pub fn render_report(checks: &[DiagnosticCheck]) -> String {
    let mut lines = vec!["Relatório do Vektoris".to_string()];
    for entry in checks {
        lines.push(format!(
            "[{}] {}: {}",
            entry.status, entry.label, entry.detail
        ));
    }
    lines.join("\n")
}
