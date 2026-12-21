//! Chat/session commands and the non-interactive CLI agent runner.
//!
//! Cloud HTTP requests are proxied through `cloud.rs` so credentials stay in
//! the keyring, while CLI agents are executed here in Rust inside the shadow
//! worktree. Both feed the same persisted conversation.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

use tauri::{AppHandle, Emitter, State};
use vektoris_core::cli::{run_process_with_cancel, CliSpec};

use crate::acp::run_session as run_acp_session;
use vektoris_core::session::{
    AttemptInput, AttemptRecord, NewSessionMessage, ProviderHealthRecord, SessionDetail,
    SessionMessage, SessionSummary,
};

use crate::providers::{provider_exists, provider_is_cli};
use crate::state::{AppState, TimelineEntry};

pub const EVENT_CHAT: &str = "vektoris://chat";
pub const EVENT_CHAT_SESSIONS: &str = "vektoris://chat-sessions";
/// Asks the window to show a conversation created or selected on the phone.
pub const EVENT_CHAT_OPEN: &str = "vektoris://chat-open";

pub(crate) fn emit_sessions(app: &AppHandle, state: &AppState) {
    let root = state
        .lock_workspace()
        .map(|workspace| workspace.root.to_string_lossy().to_string())
        .unwrap_or_default();
    if let Ok(sessions) = state.sessions().list_sessions(Some(&root)) {
        let _ = app.emit(
            EVENT_CHAT_SESSIONS,
            serde_json::json!({ "sessions": sessions }),
        );
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_chat_sessions(
    state: State<'_, AppState>,
    workspace_root: Option<String>,
) -> Result<Vec<SessionSummary>, String> {
    state
        .sessions()
        .list_sessions(workspace_root.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn create_chat_session(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_root: String,
    title: Option<String>,
) -> Result<SessionDetail, String> {
    let detail = state
        .sessions()
        .create_session(&workspace_root, title.as_deref())
        .map_err(|error| error.to_string())?;
    emit_sessions(&app, &state);
    Ok(detail)
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_chat_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SessionDetail, String> {
    state
        .sessions()
        .get_session(&session_id)
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn rename_chat_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    title: String,
) -> Result<(), String> {
    state
        .sessions()
        .rename_session(&session_id, &title)
        .map_err(|error| error.to_string())?;
    emit_sessions(&app, &state);
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn delete_chat_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state
        .sessions()
        .delete_session(&session_id)
        .map_err(|error| error.to_string())?;
    emit_sessions(&app, &state);
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn append_chat_message(
    app: AppHandle,
    state: State<'_, AppState>,
    input: NewSessionMessage,
) -> Result<SessionMessage, String> {
    let message = state
        .sessions()
        .append_message(input)
        .map_err(|error| error.to_string())?;
    if let Ok(value) = serde_json::to_value(&message) {
        let _ = app.emit(EVENT_CHAT, value.clone());
        state.inner.bridge.publish(serde_json::json!({
            "type": "chat_message",
            "sessionId": message.session_id,
            "message": value,
        }));
    }
    Ok(message)
}

#[tauri::command(rename_all = "camelCase")]
pub fn set_chat_session_provider(
    state: State<'_, AppState>,
    session_id: String,
    provider_id: Option<String>,
    model: Option<String>,
) -> Result<(), String> {
    state
        .sessions()
        .set_session_provider(&session_id, provider_id.as_deref(), model.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn set_active_chat(
    state: State<'_, AppState>,
    session_id: String,
    goal: String,
    provider_id: Option<String>,
    model: Option<String>,
) -> Result<(), String> {
    state.set_active_session(&session_id, &goal, provider_id.as_deref(), model.as_deref())
}

#[tauri::command(rename_all = "camelCase")]
pub fn clear_active_chat(state: State<'_, AppState>) -> Result<(), String> {
    state.set_task_status("idle")
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_attempt(
    state: State<'_, AppState>,
    input: AttemptInput,
) -> Result<AttemptRecord, String> {
    state
        .sessions()
        .record_attempt(input)
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_attempts(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<Vec<AttemptRecord>, String> {
    state
        .sessions()
        .list_attempts(session_id.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_provider_health(
    state: State<'_, AppState>,
) -> Result<Vec<ProviderHealthRecord>, String> {
    state
        .sessions()
        .list_provider_health()
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_provider_health(
    state: State<'_, AppState>,
    records: Vec<ProviderHealthRecord>,
) -> Result<(), String> {
    for record in records {
        state
            .sessions()
            .save_provider_health(record)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Runs one non-interactive CLI agent inside the shadow worktree. The TS
/// adapter builds the exact args (including the context prompt), while this
/// command owns the binary, the sandbox directory and patch staging.
#[tauri::command(rename_all = "camelCase")]
pub async fn run_cli_agent(
    app: AppHandle,
    state: State<'_, AppState>,
    provider_id: String,
    args: Vec<String>,
    run_id: String,
    usage_file: Option<bool>,
) -> Result<serde_json::Value, String> {
    if !provider_exists(&provider_id) || !provider_is_cli(&provider_id) {
        return Err(format!("provider is not a CLI agent: {provider_id}"));
    }
    if args.len() > 64 {
        return Err("too many CLI arguments".to_string());
    }
    if run_id.trim().is_empty() || run_id.len() > 128 {
        return Err("CLI run identifier is invalid".to_string());
    }
    let (shadow_path, workspace_root) = {
        let workspace = state.lock_workspace()?;
        let shadow = workspace
            .shadow
            .as_ref()
            .map(|shadow| shadow.path.clone())
            .ok_or_else(|| "no shadow worktree is attached".to_string())?;
        (shadow, workspace.root.clone())
    };
    let command = match provider_id.as_str() {
        "opencode-cli" => {
            std::env::var("VEKTORIS_OPENCODE_BIN").unwrap_or_else(|_| "opencode".into())
        }
        "codex-cli" => std::env::var("VEKTORIS_CODEX_BIN").unwrap_or_else(|_| "codex".into()),
        "copilot-cli" => std::env::var("VEKTORIS_COPILOT_BIN").unwrap_or_else(|_| "copilot".into()),
        _ => return Err(format!("provider is not a CLI agent: {provider_id}")),
    };
    // Copilot keeps exact counters out of the transcript, so the run writes them into
    // a file this side owns; the front end only receives the parsed numbers. ACP
    // refuses to run next to that flag and answers with the counters instead, and the
    // session writes those into the same file: one reader serves both modes.
    let allow_all_permissions = state.preferences().allow_all_permissions;
    let talks_to_us =
        !allow_all_permissions && vektoris_core::cli::asks_before_acting(&provider_id);
    let counters_path = (usage_file.unwrap_or(false) && provider_id == "copilot-cli")
        .then(vektoris_core::cli::copilot_usage_path);
    let flag_path = counters_path.clone().filter(|_| !talks_to_us);
    let usage_sink = counters_path.clone().filter(|_| talks_to_us);
    let mut spec = CliSpec::new(provider_id.clone(), command);
    let prompt = if talks_to_us {
        let (acp_args, prompt) = vektoris_core::cli::acp_run_args(&provider_id, &args)
            .map_err(|error| error.to_string())?;
        for arg in acp_args {
            spec = spec.arg(arg);
        }
        prompt
    } else {
        for arg in args {
            spec = spec.arg(arg);
        }
        match spec.args.last() {
            Some(prompt) => prompt.clone(),
            None => return Err("the CLI run carries no prompt".to_string()),
        }
    };
    if let Some(path) = flag_path.as_ref() {
        spec = spec
            .arg("--usage-output-file")
            .arg(path.to_string_lossy().to_string());
    }
    spec = spec
        .cwd(shadow_path.clone())
        .access_dirs(vektoris_core::cli::workspace_access_dirs(
            &workspace_root,
            &shadow_path,
        ));

    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut runs = state
            .inner
            .cli_runs
            .lock()
            .map_err(|_| "CLI run registry is unavailable".to_string())?;
        if runs.contains_key(&run_id) {
            return Err("duplicate CLI run identifier".to_string());
        }
        runs.insert(run_id.clone(), cancelled.clone());
    }

    let provider = provider_id.clone();
    let run_cancelled = cancelled.clone();
    // Without the blanket approval the agent asks before using a tool, and the
    // question lands here: the window and the phone answer it, one request at a time.
    let approval = crate::consent::approval(&app, &state, &provider);
    // Both channels read the prompt from the arguments: `-p` takes it as a value,
    // ACP sends it as the first message of the session.
    let joined = tauri::async_runtime::spawn_blocking(move || {
        if talks_to_us {
            run_acp_session(&spec, &prompt, approval, run_cancelled, usage_sink)
        } else {
            run_process_with_cancel(&spec, |_line, _kind| {}, run_cancelled)
        }
    })
    .await;
    if let Ok(mut runs) = state.inner.cli_runs.lock() {
        runs.remove(&run_id);
    }
    let result = joined
        .map_err(|error| format!("CLI worker failed: {error}"))?
        .map_err(|error| error.to_string())?;

    let mut staged_ids = Vec::new();
    if result.exit_code == 0 {
        if let Ok(diff) = state.capture_shadow_diff() {
            if !diff.trim().is_empty() {
                let task_id = state.lock_workspace()?.task.id.clone();
                let model = state
                    .lock_chain()?
                    .get(&provider)
                    .and_then(|entry| entry.model.clone())
                    .unwrap_or_else(|| "cli".to_string());
                let ids = {
                    let mut patches = state.lock_patches()?;
                    patches
                        .stage_unified_diff(&diff, &model, Some(&provider), Some(&task_id))
                        .map_err(|error| error.to_string())?
                };
                staged_ids = ids;
                if let Ok(patches) = state.lock_patches() {
                    let _ = app.emit(
                        crate::state::EVENT_PATCHES,
                        serde_json::json!({ "patches": patches.list() }),
                    );
                }
                crate::bridge::publish_state(&state.inner.bridge, &state);
                if let Ok(mut timeline) = state.lock_timeline() {
                    timeline.push(TimelineEntry::new(
                        &task_id,
                        "patch",
                        format!("{provider} staged {} patch(es)", staged_ids.len()),
                    ));
                }
            }
        }
    }

    let usage = counters_path.as_ref().and_then(|path| {
        let contents = std::fs::read_to_string(path).ok();
        let _ = std::fs::remove_file(path);
        contents.and_then(|text| vektoris_core::cli::parse_copilot_usage(&text))
    });

    Ok(serde_json::json!({
        "providerId": provider,
        "exitCode": result.exit_code,
        "stdout": result.stdout,
        "stderr": result.stderr,
        "stagedPatchIds": staged_ids,
        "usage": usage,
    }))
}

#[tauri::command(rename_all = "camelCase")]
pub fn cancel_cli_agent(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    if run_id.is_empty() || run_id.len() > 128 {
        return Err("CLI run identifier is invalid".to_string());
    }
    let runs = state
        .inner
        .cli_runs
        .lock()
        .map_err(|_| "CLI run registry is unavailable".to_string())?;
    if let Some(flag) = runs.get(&run_id) {
        flag.store(true, Ordering::SeqCst);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command(rename_all = "camelCase")]
pub fn reset_shadow_worktree(state: State<'_, AppState>) -> Result<(), String> {
    state.reset_shadow()
}
