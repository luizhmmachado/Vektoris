//! One report the user can copy when something is broken: version, keys, bridge
//! and network. Every line is a check a person can act on, never a stack trace.

use std::net::TcpStream;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use vektoris_core::inspect_cli_connections;

use crate::bridge::BridgeHub;
use crate::cloud::KEY_SENTINEL;
use crate::providers::provider_ids_requiring_api_key;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticCheck {
    /// Stable id so the UI can group and translate the line.
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

/// The last report, kept next to the app data so closing the drawer or the
/// app does not throw away what the user just asked for.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticReport {
    pub checked_at: String,
    pub checks: Vec<DiagnosticCheck>,
}

const LAST_REPORT_FILE: &str = "diagnostics-last.json";

fn report_path(state: &AppState) -> std::path::PathBuf {
    state.inner.data_dir.join(LAST_REPORT_FILE)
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
    let report = DiagnosticReport {
        checked_at: chrono::Utc::now().to_rfc3339(),
        checks: checks.clone(),
    };
    // A report that cannot be saved is still a valid answer on screen: the
    // user asked for the checks, not for the bookmark.
    if let Ok(json) = serde_json::to_string_pretty(&report) {
        let _ = std::fs::write(report_path(&state), format!("{json}\n"));
    }
    Ok(checks)
}

/// What the last run found, so the tab opens with the answer it had before.
#[tauri::command(rename_all = "camelCase")]
pub fn last_diagnostics(state: State<'_, AppState>) -> Option<DiagnosticReport> {
    std::fs::read_to_string(report_path(&state))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_report_reads_back_as_the_same_checks() {
        let report = DiagnosticReport {
            checked_at: "2026-12-10T14:00:00Z".to_string(),
            checks: vec![check("version", "Versão", "info", "Vektoris 1.3.0")],
        };
        let text = serde_json::to_string(&report).expect("serializes");
        let read: DiagnosticReport = serde_json::from_str(&text).expect("parses");
        assert_eq!(read.checked_at, report.checked_at);
        assert_eq!(read.checks[0].id, "version");
        assert_eq!(read.checks[0].detail, "Vektoris 1.3.0");
    }
}
