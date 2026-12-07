//! Connection state for the CLI agents (Codex, OpenCode).
//!
//! The Runtime tab needs to know whether a device login really finished, so the
//! same OAuth flow button is not offered again right after a successful login.
//! Detection uses two complementary sources: the CLI status command (authoritative,
//! returns "Not logged in" when the token was revoked) and the credential files
//! the CLIs write (works even when the binary is not on the current PATH).

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::cli::{login_spec, run_pty, CliSpec, PtyControl};

/// Status commands are cheap but must never hang the drawer.
const STATUS_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CliConnectionSource {
    /// The CLI itself reported a logged in account.
    Cli,
    /// Only the credential files written by a previous login were found.
    Credentials,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliConnection {
    pub provider_id: String,
    pub connected: bool,
    /// The CLI binary answered a cheap probe (`--version`); without it a stored login
    /// cannot be used, so the drawer offers the install step instead of the OAuth one.
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<CliConnectionSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl CliConnection {
    fn disconnected(provider_id: &str, detail: Option<String>) -> Self {
        Self {
            provider_id: provider_id.to_string(),
            connected: false,
            installed: false,
            account: None,
            source: None,
            detail,
        }
    }

    fn connected(provider_id: &str, account: String, source: CliConnectionSource) -> Self {
        Self {
            provider_id: provider_id.to_string(),
            connected: true,
            installed: true,
            account: Some(account),
            source: Some(source),
            detail: None,
        }
    }
}

/// Providers whose login can be checked from this process.
pub const CLI_PROVIDER_IDS: [&str; 3] = ["opencode-cli", "codex-cli", "copilot-cli"];

pub fn cli_status_spec(provider_id: &str) -> Option<CliSpec> {
    let login = login_spec(provider_id).ok()?;
    let mut args = login.args;
    match provider_id {
        // `codex login status` prints "Logged in using <account>" or "Not logged in".
        "codex-cli" => args.push("status".to_string()),
        // Copilot has no status command; `version` proves the binary runs. The login
        // itself is checked separately (see inspect_copilot_connection).
        "copilot-cli" => args.push("version".to_string()),
        // OpenCode lists stored credentials; `--format json` keeps it parseable.
        "opencode-cli" => {
            args.extend([
                "list".to_string(),
                "--format".to_string(),
                "json".to_string(),
            ]);
        }
        _ => return None,
    }
    Some(CliSpec {
        provider_id: login.provider_id,
        command: login.command,
        args,
        cwd: login.cwd,
        env: login.env,
    })
}

/// Reads the account name out of the status output, ignoring ANSI escapes.
pub fn parse_status_output(provider_id: &str, output: &str) -> Option<String> {
    let plain = strip_ansi(output);
    match provider_id {
        "copilot-cli" => plain
            .lines()
            .find_map(|line| {
                line.trim()
                    .strip_prefix("GitHub Copilot CLI ")
                    .map(|version| version.trim_end_matches('.').trim().to_string())
            })
            .filter(|version| !version.is_empty()),
        "codex-cli" => plain
            .lines()
            .find_map(|line| line.trim().strip_prefix("Logged in using "))
            .map(|account| account.trim().to_string()),
        "opencode-cli" => {
            let start = plain.find('[').or_else(|| plain.find('{'))?;
            let parsed: serde_json::Value = serde_json::from_str(plain[start..].trim()).ok()?;
            let providers = match parsed {
                serde_json::Value::Array(items) => items,
                other => vec![other],
            };
            for provider in providers {
                let id = provider.get("id").and_then(|value| value.as_str());
                let connections = provider
                    .get("connections")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                if connections.is_empty() {
                    continue;
                }
                let name = provider
                    .get("name")
                    .and_then(|value| value.as_str())
                    .unwrap_or("OpenCode");
                let label = connections
                    .first()
                    .and_then(|connection| connection.get("label"))
                    .and_then(|value| value.as_str());
                let label = label.filter(|value| !value.trim().is_empty());
                let label = if id == Some("opencode") {
                    "OpenCode"
                } else {
                    label.unwrap_or(name)
                };
                return Some(label.to_string());
            }
            None
        }
        _ => None,
    }
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(character) = chars.next() {
        if character == '\u{1b}' {
            if chars.next() == Some('[') {
                for next in chars.by_ref() {
                    if next.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(character);
    }
    out
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
}

/// Looks for the credential files a finished login leaves behind.
fn credential_hint(provider_id: &str) -> Option<String> {
    let home = home_dir()?;
    match provider_id {
        "codex-cli" => {
            let dir = std::env::var_os("CODEX_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".codex"));
            let raw = std::fs::read_to_string(dir.join("auth.json")).ok()?;
            let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
            let mode = value
                .get("auth_mode")
                .and_then(|mode| mode.as_str())
                .unwrap_or_default();
            let token = value.get("OPENAI_API_KEY").and_then(|key| key.as_str());
            if mode == "apikey" {
                return token
                    .filter(|token| !token.is_empty())
                    .map(|_| "Chave da OpenAI".into());
            }
            let access = value
                .get("tokens")
                .and_then(|tokens| tokens.get("access_token"))
                .and_then(|token| token.as_str());
            access
                .filter(|token| !token.is_empty())
                .map(|_| "ChatGPT".to_string())
        }
        "opencode-cli" => {
            let data = std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".local").join("share"));
            let database = data.join("opencode").join("opencode.db");
            // Presence only: the file is a WAL-mode SQLite database owned by the CLI.
            std::fs::metadata(&database)
                .map(|meta| meta.len() > 0)
                .unwrap_or(false)
                .then(|| "Sessão local".to_string())
        }
        _ => None,
    }
}

/// Runs one cheap status command with a hard timeout, returning the captured output.
fn capture_status(spec: &CliSpec) -> Result<String, String> {
    let control = PtyControl::default();
    let timeout = control.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STATUS_TIMEOUT);
        timeout.kill();
    });
    let mut captured = String::new();
    match run_pty(spec, Some(control), |chunk, _| {
        captured.push_str(&String::from_utf8_lossy(chunk));
    }) {
        Ok(output) if output.exit_code == 0 => Ok(captured),
        Ok(_) => Err("the CLI exited with an error".to_string()),
        Err(error) => Err(error.to_string()),
    }
}

/// GitHub Copilot has no status command, so the login is learnt by asking the CLI
/// itself: a one line prompt only succeeds when a Copilot seat is attached to the
/// token the CLI stored. The account name is not printed by that run, so the label
/// names what actually answered.
fn inspect_copilot(provider_id: &str) -> CliConnection {
    let Some(probe) = copilot_probe_spec(provider_id) else {
        return CliConnection::disconnected(provider_id, None);
    };
    match capture_status(&probe) {
        Ok(_) => CliConnection::connected(
            provider_id,
            "GitHub Copilot".to_string(),
            CliConnectionSource::Cli,
        ),
        Err(error) => CliConnection::disconnected(provider_id, Some(error)),
    }
}

/// One tiny non-interactive run used only to prove the seat answers.
pub fn copilot_probe_spec(provider_id: &str) -> Option<CliSpec> {
    let login = login_spec(provider_id).ok()?;
    Some(CliSpec {
        provider_id: login.provider_id,
        command: login.command,
        args: vec![
            "-p".to_string(),
            "Reply with the single word OK.".to_string(),
            "--silent".to_string(),
            "--output-format".to_string(),
            "json".to_string(),
            "--allow-all-tools".to_string(),
            "--no-ask-user".to_string(),
        ],
        cwd: login.cwd,
        env: login.env,
    })
}

/// Inspects one CLI provider. Never fails: a broken binary is reported as detached.
pub fn inspect_cli_connection(provider_id: &str) -> CliConnection {
    if provider_id == "copilot-cli" {
        return inspect_copilot(provider_id);
    }
    let mut detail: Option<String> = None;
    if let Some(spec) = cli_status_spec(provider_id) {
        match capture_status(&spec) {
            Ok(captured) => {
                if let Some(account) = parse_status_output(provider_id, &captured) {
                    return CliConnection::connected(
                        provider_id,
                        account,
                        CliConnectionSource::Cli,
                    );
                }
            }
            Err(error) => detail = Some(error),
        }
    }
    match credential_hint(provider_id) {
        Some(account) => {
            CliConnection::connected(provider_id, account, CliConnectionSource::Credentials)
        }
        None => CliConnection::disconnected(provider_id, detail),
    }
}

pub fn inspect_cli_connections(provider_ids: &[String]) -> Vec<CliConnection> {
    provider_ids
        .iter()
        .filter(|id| CLI_PROVIDER_IDS.contains(&id.as_str()))
        .map(|id| inspect_cli_connection(id))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_status_specs_from_the_login_spec() {
        let codex = cli_status_spec("codex-cli").expect("codex status spec");
        assert_eq!(codex.args, vec!["login", "--device-auth", "status"]);
        let opencode = cli_status_spec("opencode-cli").expect("opencode status spec");
        assert_eq!(
            opencode.args,
            vec!["auth", "login", "list", "--format", "json"]
        );
        let copilot = cli_status_spec("copilot-cli").expect("copilot status spec");
        assert_eq!(copilot.args, vec!["login", "--device-code", "version"]);
        assert!(cli_status_spec("groq").is_none());
    }

    #[test]
    fn parses_the_copilot_version_banner() {
        let banner = "\u{1b}[1mGitHub Copilot CLI 1.0.122.\u{1b}[0m\nRun 'copilot update' to check for updates.\n";
        assert_eq!(
            parse_status_output("copilot-cli", banner),
            Some("1.0.122".to_string())
        );
        assert_eq!(parse_status_output("copilot-cli", "error: not found"), None);
    }

    #[test]
    fn builds_the_copilot_seat_probe() {
        let probe = copilot_probe_spec("copilot-cli").expect("copilot probe");
        assert_eq!(probe.command, "copilot");
        assert!(probe.args.contains(&"-p".to_string()));
        assert!(probe.args.contains(&"--silent".to_string()));
        assert!(probe.args.contains(&"--no-ask-user".to_string()));
        assert!(copilot_probe_spec("groq").is_none());
    }

    #[test]
    fn parses_the_codex_status_output() {
        assert_eq!(
            parse_status_output("codex-cli", "Logged in using ChatGPT\n"),
            Some("ChatGPT".to_string())
        );
        let escaped = format!("{}[32mLogged in using{}[0m ChatGPT\r\n", '\u{1b}', '\u{1b}');
        assert_eq!(
            parse_status_output("codex-cli", &escaped),
            Some("ChatGPT".to_string())
        );
        assert_eq!(parse_status_output("codex-cli", "Not logged in\n"), None);
    }

    #[test]
    fn parses_the_opencode_credential_list() {
        let stored = concat!(
            "noise before\n",
            "[\n",
            "  {\"id\":\"gitlab\",\"name\":\"GitLab Duo\",\"connections\":[]},\n",
            "  {\"id\":\"opencode\",\"name\":\"OpenCode\",\"connections\":[\n",
            "    {\"type\":\"credential\",\"label\":\"Personal\",\"method\":\"oauth\"}]}\n",
            "]"
        );
        assert_eq!(
            parse_status_output("opencode-cli", stored),
            Some("OpenCode".to_string())
        );

        let empty = "[{\"id\":\"gitlab\",\"name\":\"GitLab Duo\",\"connections\":[]}]";
        assert_eq!(parse_status_output("opencode-cli", empty), None);
        assert_eq!(parse_status_output("opencode-cli", "not json"), None);
    }

    #[test]
    fn strips_ansi_escape_sequences() {
        let escaped = format!("{}[1mok{}[0m", '\u{1b}', '\u{1b}');
        assert_eq!(strip_ansi(&escaped), "ok");
        assert_eq!(strip_ansi("plain"), "plain");
    }
}
