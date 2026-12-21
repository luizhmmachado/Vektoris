//! Running commands on the user's computer, only when the user agrees.
//!
//! The phone is the trust anchor: `open_project` already lets a paired
//! companion switch the project, so it also answers a request. Nothing here is
//! a shell: every tool maps to one binary with fixed arguments, and what the AI
//! sends never becomes part of a command line.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::bridge::BridgeHub;
use crate::state::{AppState, EVENT_TOAST};

/// How long a command may run before Vektoris stops waiting for it.
const TIMEOUT: Duration = Duration::from_secs(120);
/// A command answers a question, so only its tail is worth keeping.
const MAX_OUTPUT: usize = 12_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCommand {
    pub id: String,
    pub tool: String,
    /// What the user reads before agreeing, quoted command included.
    pub description: String,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub session_id: Option<String>,
    pub requested_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutcome {
    pub tool: String,
    /// False when the user refused: the AI then has to work without it.
    pub approved: bool,
    pub exit_code: Option<i32>,
    pub output: String,
}

/// A tool the AI may ask for.
#[derive(Clone, Copy)]
pub struct ToolSpec {
    pub id: &'static str,
    pub description: &'static str,
}

pub const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        id: "run_command",
        description: "um comando da lista fechada (git status, testes, typecheck), só com a autorização do usuário",
    },
    ToolSpec {
        id: "git_status",
        description: "git status --short --branch no projeto aberto",
    },
    ToolSpec {
        id: "git_diff",
        description: "git diff --stat no projeto aberto",
    },
    ToolSpec {
        id: "git_log",
        description: "os últimos 10 commits do projeto aberto",
    },
    ToolSpec {
        id: "pnpm_test",
        description: "pnpm test no projeto aberto",
    },
    ToolSpec {
        id: "pnpm_script",
        description: "um script do package.json (pnpm run <script>) no projeto aberto",
    },
    ToolSpec {
        id: "tsc_check",
        description: "npx tsc --noEmit no projeto aberto",
    },
    ToolSpec {
        id: "cargo_test",
        description: "cargo test no projeto aberto",
    },
];

pub fn spec(tool: &str) -> Option<ToolSpec> {
    TOOLS.iter().find(|entry| entry.id == tool).copied()
}

/// A request from a CLI agent that wants to use one of its own tools. It is
/// not in `TOOLS`: that list is what Vektoris may run by itself, with a fixed
/// command line, while here the agent already knows what it wants to do.
pub const AGENT_PERMISSION: &str = "agent_permission";
pub const AGENT_PERMISSION_DESCRIPTION: &str = "o agente pediu para usar esta ferramenta";

/// Only `pnpm run` takes a value, and only a script name: it is passed as an
/// argument (never through a shell) and anything option-like is refused.
fn is_script_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.starts_with('-')
        && value.chars().all(|letter| {
            letter.is_ascii_alphanumeric() || matches!(letter, ':' | '-' | '_' | '.' | '/')
        })
}

fn program_for(tool: &str, argument: Option<&str>) -> Option<(String, Vec<String>, String)> {
    let argument = argument.map(str::trim).filter(|value| !value.is_empty());
    Some(match (tool, argument) {
        ("git_status", _) => (
            "git".into(),
            vec!["status".into(), "--short".into(), "--branch".into()],
            "git status --short --branch".into(),
        ),
        ("git_diff", _) => (
            "git".into(),
            vec!["diff".into(), "--stat".into()],
            "git diff --stat".into(),
        ),
        ("git_log", _) => (
            "git".into(),
            vec!["log".into(), "--oneline".into(), "-10".into()],
            "git log --oneline -10".into(),
        ),
        ("pnpm_test", _) => ("pnpm".into(), vec!["test".into()], "pnpm test".into()),
        ("pnpm_script", Some(script)) if is_script_name(script) => (
            "pnpm".into(),
            vec!["run".into(), script.to_string()],
            format!("pnpm run {script}"),
        ),
        ("tsc_check", _) => (
            "npx".into(),
            vec!["tsc".into(), "--noEmit".into()],
            "npx tsc --noEmit".into(),
        ),
        ("cargo_test", _) => ("cargo".into(), vec!["test".into()], "cargo test".into()),
        _ => return None,
    })
}

/// The command line quoted back to the user, so nothing runs unseen.
pub fn command_line(tool: &str, argument: Option<&str>) -> Option<String> {
    program_for(tool, argument).map(|(_, _, line)| line)
}

pub fn request(
    hub: &BridgeHub,
    tool: &str,
    argument: Option<String>,
    provider_id: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
) -> Result<PendingCommand, String> {
    // The agent brings its own request: there is no command line to check,
    // because what it will run is the tool it describes.
    let description = if tool == AGENT_PERMISSION {
        let argument = argument
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let argument = argument.ok_or_else(|| format!("argumento inválido para {tool}"))?;
        format!("{}\n({argument})", AGENT_PERMISSION_DESCRIPTION)
    } else {
        let line = match program_for(tool, argument.as_deref()) {
            Some((_, _, line)) => line,
            None if spec(tool).is_some() => return Err(format!("argumento inválido para {tool}")),
            None => return Err(format!("ferramenta desconhecida: {tool}")),
        };
        match spec(tool) {
            Some(spec) => format!("{}\n({line})", spec.description),
            None => line,
        }
    };
    let pending = PendingCommand {
        id: format!("cmd_{}", uuid::Uuid::new_v4()),
        tool: tool.to_string(),
        description,
        provider_id,
        model,
        session_id,
        requested_at: chrono::Utc::now().to_rfc3339(),
    };
    hub.commands
        .lock()
        .unwrap()
        .insert(pending.id.clone(), pending.clone());
    // Announced the moment it exists: a phone that is already connected shows
    // the card without waiting for the next poll.
    hub.publish(json!({ "type": "command_requested", "request": pending }));
    Ok(pending)
}

/// The phone's answer. Returns false when the id was already answered, expired
/// or never existed, so a replayed message cannot decide anything twice.
pub fn answer(hub: &BridgeHub, id: &str, approved: bool) -> bool {
    let Some(pending) = hub.commands.lock().unwrap().remove(id) else {
        return false;
    };
    if let Ok(mut answers) = hub.command_answers.lock() {
        answers.insert(pending.id.clone(), approved);
    }
    hub.publish(json!({
        "type": "command_resolved",
        "id": pending.id,
        "approved": approved,
    }));
    hub.publish(pending_event(hub));
    true
}

pub fn pending_event(hub: &BridgeHub) -> Value {
    let pending = hub.commands.lock().unwrap();
    json!({
        "type": "pending_commands",
        "commands": pending.values().collect::<Vec<_>>(),
    })
}

/// Waits for the answer with a deadline: the bridge asks the phone, and the
/// window asks the person typing, so this never returns while the user reads.
pub async fn wait_for_answer(hub: &BridgeHub, id: &str) -> Option<bool> {
    let started = Instant::now();
    while started.elapsed() < TIMEOUT {
        if let Ok(mut answers) = hub.command_answers.lock() {
            if let Some(answer) = answers.remove(id) {
                return Some(answer);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    hub.commands.lock().unwrap().remove(id);
    None
}

fn tail(output: &str) -> String {
    if output.chars().count() <= MAX_OUTPUT {
        return output.to_string();
    }
    // Test output says what failed at the end, so the tail is what matters.
    output
        .chars()
        .skip(output.chars().count() - MAX_OUTPUT)
        .collect()
}

/// Runs one accepted command in the open project with a timeout, capturing
/// output. A failing exit code is reported, not raised: "the tests failed" is
/// exactly what the AI asked to know.
pub fn run(tool: &str, argument: Option<&str>, root: &std::path::Path) -> CommandOutcome {
    let Some((program, arguments, _)) = program_for(tool, argument) else {
        return CommandOutcome {
            tool: tool.to_string(),
            approved: false,
            exit_code: None,
            output: "pedido inválido".to_string(),
        };
    };
    let spawned = Command::new(&program)
        .args(&arguments)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            return CommandOutcome {
                tool: tool.to_string(),
                approved: true,
                exit_code: None,
                output: format!("não foi possível executar {program}: {error}"),
            };
        }
    };
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut output = String::new();
                if let Some(mut stdout) = child.stdout.take() {
                    let _ = stdout.read_to_string(&mut output);
                }
                if let Some(mut stderr) = child.stderr.take() {
                    let mut errors = String::new();
                    let _ = stderr.read_to_string(&mut errors);
                    if !errors.trim().is_empty() {
                        output.push_str("\n--- stderr ---\n");
                        output.push_str(&errors);
                    }
                }
                return CommandOutcome {
                    tool: tool.to_string(),
                    approved: true,
                    exit_code: status.code(),
                    output: tail(output.trim()),
                };
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(150));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return CommandOutcome {
                    tool: tool.to_string(),
                    approved: true,
                    exit_code: None,
                    output: format!("passou de {} s e foi interrompido", TIMEOUT.as_secs()),
                };
            }
            Err(error) => {
                return CommandOutcome {
                    tool: tool.to_string(),
                    approved: true,
                    exit_code: None,
                    output: error.to_string(),
                };
            }
        }
    }
}

/// Shows one request on the window and on every paired phone. Both surfaces
/// are told at once: the phone approves with a button, the window with its
/// next prompt, and whoever answers first decides.
pub fn announce(app: &AppHandle, hub: &BridgeHub, pending: &PendingCommand) {
    hub.publish(pending_event(hub));
    let _ = app.emit(
        EVENT_TOAST,
        json!({
            "kind": "info",
            "message": format!("A IA pediu permissão para rodar: {}", pending.description),
        }),
    );
    let _ = app.emit(
        "vektoris://command-request",
        json!({ "id": pending.id, "description": pending.description, "tool": pending.tool }),
    );
}

/// A request the window and the phone both answer, waited on with a deadline.
/// `None` means nobody answered in time, which is a refusal.
pub async fn ask(
    app: &AppHandle,
    hub: &BridgeHub,
    tool: &str,
    argument: Option<String>,
    provider_id: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
) -> Option<bool> {
    let pending = match request(hub, tool, argument, provider_id, model, session_id) {
        Ok(pending) => pending,
        Err(error) => {
            let _ = app.emit(EVENT_TOAST, json!({ "kind": "warning", "message": error }));
            return Some(false);
        }
    };
    announce(app, hub, &pending);
    let answer = wait_for_answer(hub, &pending.id).await;
    hub.publish(pending_event(hub));
    answer
}

fn run_approved(
    app: &AppHandle,
    state: &AppState,
    tool: &str,
    argument: Option<&str>,
    description: &str,
) -> CommandOutcome {
    let root = state
        .lock_workspace()
        .map(|workspace| workspace.root.clone())
        .unwrap_or_default();
    if root.as_os_str().is_empty() {
        return CommandOutcome {
            tool: tool.to_string(),
            approved: true,
            exit_code: None,
            output: "nenhum projeto está aberto".to_string(),
        };
    }
    let _ = app.emit(
        EVENT_TOAST,
        json!({
            "kind": "info",
            "message": format!("Rodando: {description}"),
        }),
    );
    let outcome = run(tool, argument, &root);
    state.inner.bridge.publish(json!({
        "type": "command_finished",
        "tool": outcome.tool,
        "exitCode": outcome.exit_code,
    }));
    outcome
}

/// One request, end to end: tell both surfaces, wait for the answer, run it.
/// With `allowAllPermissions` on, the request is approved without waiting.
pub async fn execute(
    app: &AppHandle,
    state: &AppState,
    tool: String,
    argument: Option<String>,
    provider_id: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
) -> Result<CommandOutcome, String> {
    if state.preferences().allow_all_permissions {
        let description = match spec(&tool) {
            Some(spec) => match command_line(&tool, argument.as_deref()) {
                Some(line) => format!("{}\n({line})", spec.description),
                None => {
                    return Ok(CommandOutcome {
                        tool,
                        approved: false,
                        exit_code: None,
                        output: "pedido inválido".to_string(),
                    })
                }
            },
            None => {
                return Ok(CommandOutcome {
                    tool,
                    approved: false,
                    exit_code: None,
                    output: "pedido inválido".to_string(),
                })
            }
        };
        return Ok(run_approved(
            app,
            state,
            &tool,
            argument.as_deref(),
            &description,
        ));
    }
    let hub = &state.inner.bridge;
    let pending = request(hub, &tool, argument.clone(), provider_id, model, session_id)?;
    announce(app, hub, &pending);
    let answer = wait_for_answer(hub, &pending.id).await;
    hub.publish(pending_event(hub));
    match answer {
        None => Ok(CommandOutcome {
            tool: pending.tool,
            approved: false,
            exit_code: None,
            output: "ninguém autorizou a tempo, então o comando não rodou".to_string(),
        }),
        Some(false) => Ok(CommandOutcome {
            tool: pending.tool,
            approved: false,
            exit_code: None,
            output: "o usuário não autorizou o comando".to_string(),
        }),
        Some(true) => Ok(run_approved(
            app,
            state,
            &pending.tool,
            argument.as_deref(),
            &pending.description,
        )),
    }
}

/// The agent's permission requests become Vektoris requests, so a CLI that
/// would otherwise stop at its first tool call keeps working with the user's
/// answers. The ask happens on the async runtime: the agent side waits in a
/// worker thread, and a blocking wait there would starve the answer.
pub fn approval(app: &AppHandle, state: &AppState, provider_id: &str) -> crate::acp::Approval {
    let app = app.clone();
    let state = state.clone();
    let hub = state.inner.bridge.clone();
    let provider = provider_id.to_string();
    Arc::new(move |description: &str| {
        if state.preferences().allow_all_permissions {
            return true;
        }
        let (app, hub, provider) = (app.clone(), hub.clone(), provider.clone());
        let description = description.to_string();
        tauri::async_runtime::block_on(ask(
            &app,
            &hub,
            AGENT_PERMISSION,
            Some(description),
            Some(provider),
            None,
            None,
        ))
        .unwrap_or(false)
    })
}

/// Requests waiting for an answer, for `hello_event` and the window menu.
pub fn pending(hub: &BridgeHub) -> Vec<PendingCommand> {
    let pending = hub.commands.lock().unwrap();
    pending.values().cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_script_names_are_accepted() {
        assert!(is_script_name("build"));
        assert!(is_script_name("lint:fix"));
        // Option-like values would make pnpm read them as its own flags.
        assert!(!is_script_name("--help"));
        assert!(!is_script_name(""));
        assert!(!is_script_name("build && rm -rf /"));
        assert!(!is_script_name("$(id)"));
    }

    #[test]
    fn every_tool_maps_to_one_fixed_command_line() {
        assert_eq!(
            command_line("git_status", None),
            Some("git status --short --branch".into())
        );
        assert_eq!(
            command_line("pnpm_script", Some("build")),
            Some("pnpm run build".into())
        );
        assert_eq!(command_line("pnpm_script", Some("-x")), None);
        // Unknown tools never fall back to something runnable.
        assert_eq!(command_line("rm_rf", None), None);
    }

    #[test]
    fn refuses_a_request_without_a_fixed_command() {
        let hub = BridgeHub::new();
        assert!(request(&hub, "shell", None, None, None, None).is_err());
        assert!(request(&hub, "pnpm_script", Some("a; b".into()), None, None, None).is_err());
        let asked = request(&hub, "git_log", None, None, None, None).expect("git log exists");
        assert!(asked.description.contains("git log --oneline -10"));
        assert_eq!(pending(&hub).len(), 1);
    }

    #[test]
    fn one_request_is_answered_once() {
        let hub = BridgeHub::new();
        let asked = request(&hub, "cargo_test", None, None, None, None).expect("cargo test exists");
        assert!(answer(&hub, &asked.id, true));
        // A replayed answer must not decide anything twice.
        assert!(!answer(&hub, &asked.id, true));
        assert!(pending(&hub).is_empty());
        let recorded = hub.command_answers.lock().unwrap().remove(&asked.id);
        assert_eq!(recorded, Some(true));
    }

    #[tokio::test]
    async fn an_answer_from_the_other_side_wakes_the_waiter() {
        let hub = BridgeHub::new();
        let asked = request(&hub, "git_log", None, None, None, None).expect("git log exists");
        // The waiting side and the answering side run at the same time: the
        // phone may answer before the desktop even starts to wait.
        assert!(answer(&hub, &asked.id, true));
        assert_eq!(wait_for_answer(&hub, &asked.id).await, Some(true));
    }

    #[test]
    fn missing_program_is_reported_not_panicking() {
        let outcome = run("git_status", None, &std::env::temp_dir());
        // Either git ran elsewhere or it is absent: both are answers, not crashes.
        assert!(outcome.approved);
        assert!(!outcome.output.is_empty());
    }
}
