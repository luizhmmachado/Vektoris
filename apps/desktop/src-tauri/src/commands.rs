use std::fs;
use std::path::{Path, PathBuf};
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
use vektoris_core::chain::ChainConfig;
use vektoris_core::cli::{login_spec, run_pty, run_spec, workspace_access_dirs, PtyControl};
use vektoris_core::credentials::CredentialStatus;
use vektoris_core::patch::{ApplyOutcome, HunkDecision, PatchRecord, PatchStatus};
use vektoris_core::worktree::ShadowWorktree;

use crate::bridge::pairing_qr_base64;
use crate::providers::{
    provider_display_name, provider_exists, provider_ids_requiring_api_key, provider_is_cli,
};
use crate::state::{
    now, AppState, BootstrapPayload, TimelineEntry, EVENT_AGENT_OUTPUT, EVENT_CLI_HANDOFF,
    EVENT_PATCHES, EVENT_PROCESS_EXIT, EVENT_STATUS, EVENT_TIMELINE, EVENT_TOAST,
};

fn emit_process_exit(app: &AppHandle, process_id: &str, exit_code: i32) {
    let _ = app.emit(
        EVENT_PROCESS_EXIT,
        serde_json::json!({ "processId": process_id, "exitCode": exit_code }),
    );
}

fn emit_agent_output(app: &AppHandle, process_id: &str, chunk: &[u8]) {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let _ = app.emit(
        EVENT_AGENT_OUTPUT,
        serde_json::json!({
            "processId": process_id,
            "stream": "stdout",
            "text": String::from_utf8_lossy(chunk),
            "data": STANDARD.encode(chunk),
        }),
    );
}

fn parse_hunk_decision(value: &str) -> Result<HunkDecision, String> {
    match value {
        "approved" | "approve" => Ok(HunkDecision::Approved),
        "denied" | "deny" => Ok(HunkDecision::Denied),
        "pending" | "reset" => Ok(HunkDecision::Pending),
        other => Err(format!("invalid hunk decision: {other}")),
    }
}

fn parse_patch_status(value: &str) -> Result<PatchStatus, String> {
    match value {
        "approved" | "approve" => Ok(PatchStatus::Approved),
        "denied" | "deny" => Ok(PatchStatus::Denied),
        "pending" | "reset" => Ok(PatchStatus::Pending),
        other => Err(format!("invalid patch status: {other}")),
    }
}

pub(crate) fn emit_patches(app: &AppHandle, state: &AppState) {
    if let Ok(patches) = state.lock_patches() {
        let _ = app.emit(
            EVENT_PATCHES,
            serde_json::json!({ "patches": patches.list() }),
        );
    }
    crate::bridge::publish_state(&state.inner.bridge, state);
}

/// Sends the full patch to the companion app so an open diff refreshes its hunk
/// decisions, then refreshes the summary lists on both clients.
fn publish_patch_record(app: &AppHandle, state: &AppState, patch: &PatchRecord) {
    state.inner.bridge.publish(serde_json::json!({
        "type": "patch_updated",
        "patch": patch,
    }));
    emit_patches(app, state);
}

/// A review decision is made by either the desktop window or the companion app, but it
/// must always reach both. Every entry point funnels through here so the window event,
/// the bridge broadcast and the timeline stay in sync no matter where the tap happened.
pub(crate) fn publish_patch_decision(
    app: &AppHandle,
    state: &AppState,
    status: PatchStatus,
    patch: &PatchRecord,
) {
    let task_id = state
        .lock_workspace()
        .map(|workspace| workspace.task.id.clone())
        .unwrap_or_else(|_| "0000".to_string());
    push_timeline(
        state,
        TimelineEntry::new(
            &task_id,
            "patch",
            match status {
                PatchStatus::Approved => format!("Approved {}", patch.file_path),
                PatchStatus::Denied => format!("Denied {}", patch.file_path),
                PatchStatus::Pending => format!("Reset review for {}", patch.file_path),
            },
        )
        .with_provider(
            patch
                .provider_id
                .clone()
                .unwrap_or_else(|| "local".to_string()),
        ),
    );
    // Send the full record first so the companion app can refresh the open diff,
    // then the summary list for clients that only track the review queue.
    publish_patch_record(app, state, patch);
}

fn emit_timeline(app: &AppHandle, entry: &TimelineEntry) {
    let _ = app.emit(EVENT_TIMELINE, entry);
}

pub(crate) fn emit_status(app: &AppHandle, state: &AppState) {
    if let Ok(workspace) = state.lock_workspace() {
        let _ = app.emit(EVENT_STATUS, workspace.task.clone());
    }
}

/// Rebuilds the CLI shadow worktree from the real workspace once every pending
/// patch has been resolved. Without this, the next agent run would diff against
/// the old baseline and propose the already-applied changes again.
fn sync_shadow_baseline(state: &AppState) {
    let files = match state.lock_patches() {
        Ok(patches) => patches
            .list()
            .iter()
            .filter(|patch| patch.applied_at.is_some())
            .map(|patch| patch.file_path.clone())
            .collect::<Vec<_>>(),
        Err(_) => return,
    };
    if files.is_empty() {
        return;
    }
    if let Err(error) = state.sync_shadow_after_apply(&files) {
        let task_id = state
            .lock_workspace()
            .map(|workspace| workspace.task.id.clone())
            .unwrap_or_else(|_| "0000".to_string());
        push_timeline(
            state,
            TimelineEntry::new(
                &task_id,
                "status",
                format!("Shadow baseline not synced: {error}"),
            ),
        );
    }
}

fn push_timeline(state: &AppState, entry: TimelineEntry) {
    if let Ok(mut timeline) = state.lock_timeline() {
        timeline.push(entry);
    }
    if let Ok(timeline) = state.lock_timeline() {
        if let Some(entry) = timeline.last() {
            state.inner.bridge.publish(serde_json::json!({
                "type": "timeline_append",
                "entry": entry,
            }));
        }
    }
}

// Both commands below touch the disk and spawn git: they are async so Tauri runs them
// off the main thread. As sync commands they froze the whole window (no repaint, no
// input) for as long as the inspection took.
#[tauri::command]
pub async fn bootstrap(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let state = state.inner().clone();
    // The project that was open comes back with it: its context and memory
    // files are the settings the user expects to find where they left them.
    tauri::async_runtime::spawn_blocking(move || state.restore_last_workspace())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn open_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<BootstrapPayload, String> {
    let state = state.inner().clone();
    let opened = state.clone();
    let payload = tauri::async_runtime::spawn_blocking(move || opened.open_workspace(&path))
        .await
        .map_err(|error| error.to_string())??;
    emit_patches(&app, &state);
    emit_status(&app, &state);
    let _ = app.emit(
        EVENT_TOAST,
        serde_json::json!({
            "kind": "success",
            "message": format!("Workspace aberto: {}", payload.workspace.name)
        }),
    );
    Ok(payload)
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_patches(state: State<'_, AppState>) -> Result<Vec<PatchRecord>, String> {
    Ok(state.lock_patches()?.list().to_vec())
}

#[tauri::command(rename_all = "camelCase")]
pub fn decide_hunk(
    app: AppHandle,
    state: State<'_, AppState>,
    patch_id: String,
    hunk_id: String,
    decision: String,
) -> Result<PatchRecord, String> {
    let decision = parse_hunk_decision(&decision)?;
    let patch = {
        let mut patches = state.lock_patches()?;
        patches
            .decide_hunk(&patch_id, &hunk_id, decision)
            .map_err(|error| error.to_string())?
            .clone()
    };
    publish_patch_record(&app, &state, &patch);
    Ok(patch)
}

#[tauri::command(rename_all = "camelCase")]
pub fn decide_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    patch_id: String,
    decision: String,
    reason: Option<String>,
) -> Result<PatchRecord, String> {
    let status = parse_patch_status(&decision)?;
    let patch = {
        let mut patches = state.lock_patches()?;
        patches
            .decide_patch(&patch_id, status, reason.as_deref())
            .map_err(|error| error.to_string())?
            .clone()
    };

    publish_patch_decision(&app, &state, status, &patch);
    Ok(patch)
}

/// Takes back a patch the user already applied, restoring the file it wrote.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitCoAuthor {
    pub name: String,
    pub email: String,
}

#[tauri::command(rename_all = "camelCase")]
pub fn undo_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    patch_id: String,
) -> Result<ApplyOutcome, String> {
    let root = state.lock_workspace()?.root.clone();
    let outcome = {
        let mut patches = state.lock_patches()?;
        patches
            .undo_patch(&patch_id, &root)
            .map_err(|error| error.to_string())?
    };

    let task_id = state.lock_workspace()?.task.id.clone();
    push_timeline(
        &state,
        TimelineEntry::new(
            &task_id,
            "patch",
            format!("Undid the change on {}", outcome.file_path),
        )
        .with_metadata(serde_json::json!({ "patchId": outcome.patch_id })),
    );
    if let Some(patch) = state.lock_patches()?.get(&patch_id).cloned() {
        publish_patch_record(&app, &state, &patch);
    }
    emit_status(&app, &state);
    Ok(outcome)
}

/// Commits the files of the reviewed diff, optionally on a new branch.
#[tauri::command(rename_all = "camelCase")]
pub fn commit_changes(
    app: AppHandle,
    state: State<'_, AppState>,
    subject: String,
    body: Option<String>,
    files: Vec<String>,
    co_authors: Vec<CommitCoAuthor>,
    new_branch: Option<String>,
    push: bool,
) -> Result<vektoris_core::CommitOutcome, String> {
    if state.task_running() {
        return Err("A IA ainda está trabalhando neste projeto. Espere a execução terminar antes de commitar."
            .to_string());
    }
    let root = state.lock_workspace()?.root.clone();
    if root.as_os_str().is_empty() {
        return Err("Abra um projeto antes de commitar.".to_string());
    }
    let preferences = state.preferences();
    let co_authors = if preferences.commit_co_authors {
        co_authors
            .iter()
            .map(|author| vektoris_core::CoAuthor::new(&author.name, &author.email))
            .collect()
    } else {
        Vec::new()
    };
    let request = vektoris_core::CommitRequest {
        subject,
        body,
        files,
        co_authors,
        branch: new_branch,
        push,
    };
    let outcome = vektoris_core::commit(&root, &request).map_err(|error| error.to_string())?;

    let task_id = state.lock_workspace()?.task.id.clone();
    push_timeline(
        &state,
        TimelineEntry::new(
            &task_id,
            "commit",
            format!(
                "Committed {} file(s) as {}{}",
                outcome.files.len(),
                outcome.commit,
                if outcome.pushed { " and pushed" } else { "" }
            ),
        )
        .with_metadata(serde_json::json!({
            "commit": outcome.commit.clone(),
            "branch": outcome.branch.clone(),
            "files": outcome.files.clone()
        })),
    );
    // The branch or the working tree may have changed under the window; the
    // frontend re-reads the bootstrap when it hears about it.
    if let Ok(next) = state.open_workspace(&root.to_string_lossy()) {
        emit_status(&app, &state);
        let _ = app.emit("vektoris://bootstrap-updated", &next);
    }
    Ok(outcome)
}

#[tauri::command(rename_all = "camelCase")]
pub fn apply_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    patch_id: String,
) -> Result<ApplyOutcome, String> {
    let root = state.lock_workspace()?.root.clone();
    let outcome = {
        let mut patches = state.lock_patches()?;
        patches
            .apply_patch(&patch_id, &root)
            .map_err(|error| error.to_string())?
    };

    let task_id = state.lock_workspace()?.task.id.clone();
    push_timeline(
        &state,
        TimelineEntry::new(
            &task_id,
            "patch",
            format!(
                "Approved & wrote {} ({} hunks)",
                outcome.file_path, outcome.applied_hunks
            ),
        )
        .with_metadata(serde_json::json!({
            "patchId": outcome.patch_id,
            "bytesWritten": outcome.bytes_written
        })),
    );

    let remaining = state
        .lock_patches()?
        .list()
        .iter()
        .filter(|patch| patch.status == PatchStatus::Pending && patch.applied_at.is_none())
        .count();
    {
        let mut workspace = state.lock_workspace()?;
        workspace.task.status = if remaining == 0 {
            "completed".to_string()
        } else {
            "waiting_for_permission".to_string()
        };
    }
    // Every applied file must reach the shadow baseline right away. Waiting for the
    // last patch left the baseline behind, so the next CLI run diffed against a file
    // that predates the applied change and staged a duplicate patch for it.
    sync_shadow_baseline(&state);

    emit_patches(&app, &state);
    emit_status(&app, &state);
    if let Ok(timeline) = state.lock_timeline() {
        if let Some(entry) = timeline.last() {
            emit_timeline(&app, entry);
        }
    }
    Ok(outcome)
}

#[tauri::command(rename_all = "camelCase")]
pub fn apply_all(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<ApplyOutcome>, String> {
    let root = state.lock_workspace()?.root.clone();
    let outcomes = {
        let mut patches = state.lock_patches()?;
        patches
            .apply_all_approved(&root)
            .map_err(|error| error.to_string())?
    };
    let remaining = state
        .lock_patches()?
        .list()
        .iter()
        .filter(|patch| patch.status == PatchStatus::Pending && patch.applied_at.is_none())
        .count();
    {
        let mut workspace = state.lock_workspace()?;
        workspace.task.status = if remaining == 0 {
            "completed".to_string()
        } else {
            "waiting_for_permission".to_string()
        };
    }
    sync_shadow_baseline(&state);
    emit_patches(&app, &state);
    emit_status(&app, &state);
    Ok(outcomes)
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_chain(state: State<'_, AppState>, chain: ChainConfig) -> Result<ChainConfig, String> {
    state.save_chain(&chain)?;
    *state.lock_chain()? = chain.clone();
    Ok(chain)
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_chain(state: State<'_, AppState>) -> Result<ChainConfig, String> {
    Ok(state.lock_chain()?.clone())
}

#[tauri::command(rename_all = "camelCase")]
pub fn credential_status(state: State<'_, AppState>) -> Result<Vec<CredentialStatus>, String> {
    state
        .inner
        .credentials
        .status(&provider_ids_requiring_api_key())
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_credential(
    state: State<'_, AppState>,
    provider_id: String,
    secret: String,
) -> Result<Vec<CredentialStatus>, String> {
    if !provider_exists(&provider_id) {
        return Err(format!("unknown provider: {provider_id}"));
    }
    if secret.trim().is_empty() {
        return Err("the credential must not be empty".to_string());
    }
    if secret.len() > 8192 {
        return Err("the credential is too long".to_string());
    }
    state
        .inner
        .credentials
        .set(&provider_id, secret.trim())
        .map_err(|error| error.to_string())?;
    credential_status(state)
}

#[tauri::command(rename_all = "camelCase")]
pub fn delete_credential(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<Vec<CredentialStatus>, String> {
    state
        .inner
        .credentials
        .delete(&provider_id)
        .map_err(|error| error.to_string())?;
    credential_status(state)
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_custom_provider(
    state: State<'_, AppState>,
    id: Option<String>,
    display_name: String,
    provider_type: String,
    base_url: String,
    model_id: String,
) -> Result<BootstrapPayload, String> {
    let display_name = display_name.trim();
    let base_url = base_url.trim();
    let model_id = model_id.trim();
    if display_name.is_empty() || base_url.is_empty() || model_id.is_empty() {
        return Err("display name, base URL and model ID are required".to_string());
    }
    if !matches!(
        provider_type.as_str(),
        "openai-compatible" | "anthropic" | "ollama"
    ) {
        return Err("unsupported custom provider type".to_string());
    }
    let id = id
        .filter(|value| value.starts_with("custom-"))
        .unwrap_or_else(|| format!("custom-{}", Uuid::new_v4().simple()));
    let provider = serde_json::json!({
        "id": id,
        "displayName": display_name,
        "kind": "custom",
        "tier": 3,
        "transport": "openai-compatible",
        "customType": provider_type,
        "baseUrl": base_url,
        "defaultModel": model_id,
        "envVars": [],
        "requiresApiKey": true,
        "capabilities": { "streaming": true, "tools": true, "structuredOutputs": true, "jsonMode": true },
        "freeTier": { "available": false, "notes": "User-configured provider", "requiresCard": false },
        "docsUrl": ""
    });
    let mut custom = state
        .inner
        .custom_providers
        .lock()
        .map_err(|error| error.to_string())?;
    if let Some(existing) = custom
        .iter_mut()
        .find(|existing| existing["id"].as_str() == Some(&id))
    {
        *existing = provider;
    } else {
        custom.push(provider);
    }
    drop(custom);
    state.persist_custom_providers()?;
    let mut chain = state.lock_chain()?.clone();
    chain
        .entries
        .push(vektoris_core::chain::ChainEntry::new(id));
    state.save_chain(&chain)?;
    *state.lock_chain()? = chain;
    state.bootstrap()
}

#[tauri::command(rename_all = "camelCase")]
pub fn delete_custom_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<BootstrapPayload, String> {
    if !provider_id.starts_with("custom-") {
        return Err("only custom providers can be deleted".to_string());
    }
    state
        .inner
        .custom_providers
        .lock()
        .map_err(|error| error.to_string())?
        .retain(|provider| provider["id"].as_str() != Some(&provider_id));
    state
        .inner
        .credentials
        .delete(&provider_id)
        .map_err(|error| error.to_string())?;
    state.persist_custom_providers()?;
    let mut chain = state.lock_chain()?.clone();
    chain
        .entries
        .retain(|entry| entry.provider_id != provider_id);
    if chain.entries.is_empty() {
        chain = ChainConfig::default_chain();
    }
    state.save_chain(&chain)?;
    *state.lock_chain()? = chain;
    state.bootstrap()
}

fn workspace_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let root = state.lock_workspace()?.root.clone();
    if root.as_os_str().is_empty() {
        return Err("open a workspace before using workspace tools".to_string());
    }
    Ok(root)
}

fn safe_workspace_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let candidate = root.join(relative);
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("cannot resolve workspace: {error}"))?;
    let canonical_candidate = candidate
        .canonicalize()
        .map_err(|error| format!("cannot resolve workspace file: {error}"))?;
    if !canonical_candidate.starts_with(&canonical_root) {
        return Err("workspace tool path escapes the selected workspace".to_string());
    }
    Ok(canonical_candidate)
}

fn collect_workspace_files(
    root: &Path,
    current: &Path,
    files: &mut Vec<String>,
) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_dir()
            && matches!(
                name.as_str(),
                ".git" | "node_modules" | "target" | ".turbo" | "dist" | "build" | ".gradle"
            )
        {
            continue;
        }
        if path.is_dir() {
            collect_workspace_files(root, &path, files)?;
        } else if path.is_file() {
            if let Ok(relative) = path.strip_prefix(root) {
                files.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn list_workspace_files(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let root = workspace_root(&state)?;
    let mut files = Vec::new();
    collect_workspace_files(&root, &root, &mut files)?;
    files.sort();
    Ok(files)
}

#[tauri::command(rename_all = "camelCase")]
pub fn read_workspace_file(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let root = workspace_root(&state)?;
    let file = safe_workspace_path(&root, &path)?;
    fs::read_to_string(file).map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn stage_unified_diff(
    app: AppHandle,
    state: State<'_, AppState>,
    diff: String,
    provider_id: String,
    model: String,
    task_id: String,
) -> Result<Vec<PatchRecord>, String> {
    if diff.trim().is_empty() {
        return Err("the proposed diff is empty".to_string());
    }
    let patches = {
        let mut store = state.lock_patches()?;
        let ids = store
            .stage_unified_diff(&diff, &model, Some(&provider_id), Some(&task_id))
            .map_err(|error| error.to_string())?;
        store
            .list()
            .iter()
            .filter(|patch| ids.contains(&patch.id))
            .cloned()
            .collect::<Vec<_>>()
    };
    emit_patches(&app, &state);
    Ok(patches)
}

#[tauri::command(rename_all = "camelCase")]
pub fn record_timeline(
    app: AppHandle,
    state: State<'_, AppState>,
    entry_type: String,
    message: String,
    provider_id: Option<String>,
    metadata: Option<serde_json::Value>,
) -> Result<TimelineEntry, String> {
    let task_id = state.lock_workspace()?.task.id.clone();
    let mut entry = TimelineEntry::new(&task_id, &entry_type, message);
    if let Some(provider_id) = provider_id {
        entry = entry.with_provider(provider_id);
    }
    if let Some(metadata) = metadata {
        entry = entry.with_metadata(metadata);
    }
    push_timeline(&state, entry.clone());
    emit_timeline(&app, &entry);
    state.inner.bridge.publish(serde_json::json!({
        "type": "timeline_append",
        "entry": entry,
    }));
    Ok(entry)
}

#[tauri::command(rename_all = "camelCase")]
pub fn run_cli_task(
    app: AppHandle,
    state: State<'_, AppState>,
    provider_id: String,
    prompt: String,
) -> Result<String, String> {
    if prompt.trim().is_empty() {
        return Err("the prompt must not be empty".to_string());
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

    if let Ok(shadow) = ShadowWorktree::attach(&workspace_root, &shadow_path) {
        let _ = shadow.reset();
    }

    let model = state
        .lock_chain()?
        .get(&provider_id)
        .and_then(|entry| entry.model.clone())
        .or_else(|| state.default_model_for(&provider_id));
    let access_dirs = workspace_access_dirs(&workspace_root, &shadow_path);
    let spec = run_spec(
        &provider_id,
        prompt.trim(),
        model.as_deref(),
        Some(shadow_path.clone()),
    )
    .map_err(|error| error.to_string())?
    .access_dirs(access_dirs.clone());
    let fallback_cli = {
        let chain = state.lock_chain()?;
        let start = chain
            .ids()
            .iter()
            .position(|id| id == &provider_id)
            .unwrap_or(0);
        chain
            .entries
            .iter()
            .skip(start + 1)
            .filter(|entry| entry.enabled && provider_is_cli(&entry.provider_id))
            .map(|entry| {
                let model = entry
                    .model
                    .clone()
                    .or_else(|| state.default_model_for(&entry.provider_id));
                (entry.provider_id.clone(), model)
            })
            .collect::<Vec<_>>()
    };

    let process_id = format!("process_{}", Uuid::new_v4());
    let control = PtyControl::default();
    state
        .inner
        .processes
        .lock()
        .map_err(|error| error.to_string())?
        .insert(process_id.clone(), control.clone());

    let task_id = state.lock_workspace()?.task.id.clone();
    {
        let mut workspace = state.lock_workspace()?;
        workspace.task.status = "running".to_string();
        workspace.task.provider_id = Some(provider_id.clone());
        workspace.task.provider_name = Some(provider_display_name(&provider_id));
        workspace.task.model = model.clone();
        workspace.task.started_at = now();
    }
    push_timeline(
        &state,
        TimelineEntry::new(
            &task_id,
            "status",
            format!("{} started", provider_display_name(&provider_id)),
        )
        .with_provider(provider_id.clone()),
    );
    emit_status(&app, &state);

    let app_handle = app.clone();
    let inner = state.inner.clone();
    let provider_for_thread = provider_id.clone();
    let process_for_thread = process_id.clone();
    let task_for_thread = task_id.clone();
    let shadow_for_thread = shadow_path.clone();
    let model_for_thread = model.clone();
    let prompt_for_thread = prompt.trim().to_string();

    thread::spawn(move || {
        let mut active_provider = provider_for_thread.clone();
        let mut active_model = model_for_thread.clone();
        let mut active_spec = spec;
        let access_dirs_for_thread = access_dirs.clone();
        let mut fallback_index = 0usize;
        let output = loop {
            let output = run_pty(&active_spec, Some(control.clone()), |chunk, _| {
                emit_agent_output(&app_handle, &process_for_thread, chunk);
            });
            let retryable = match &output {
                Ok(result) => cli_should_handoff(&format!("{}\n{}", result.stdout, result.stderr)),
                Err(error) => cli_should_handoff(&error.to_string()),
            };
            if !retryable || fallback_index >= fallback_cli.len() {
                break output;
            }
            let (next_provider, next_model) = fallback_cli[fallback_index].clone();
            fallback_index += 1;
            let snapshot = serde_json::json!({
                "version": 1,
                "goal": &prompt_for_thread,
                "lastProviderId": &active_provider,
                "nextProviderId": &next_provider,
                "reason": "cli quota/rate-limit/auth-cap",
                "repository": shadow_for_thread.to_string_lossy(),
                "stagedDiff": vektoris_core::worktree::capture_diff(&shadow_for_thread).unwrap_or_default(),
                "stagedPatches": inner.patches.lock().map(|patches| patches.list().to_vec()).unwrap_or_default(),
            });
            let handoff = TimelineEntry::new(
                &task_for_thread,
                "handoff",
                format!(
                    "Context handoff {} → {} (CLI quota/rate limit)",
                    active_provider, next_provider
                ),
            )
            .with_provider(next_provider.clone())
            .with_metadata(snapshot);
            if let Ok(mut timeline) = inner.timeline.lock() {
                timeline.push(handoff.clone());
            }
            let _ = app_handle.emit(EVENT_TIMELINE, handoff.clone());
            inner
                .bridge
                .publish(serde_json::json!({ "type": "timeline_append", "entry": handoff }));
            active_provider = next_provider;
            active_model = next_model;
            match run_spec(
                &active_provider,
                &prompt_for_thread,
                active_model.as_deref(),
                Some(shadow_for_thread.clone()),
            ) {
                Ok(next_spec) => {
                    active_spec = next_spec.access_dirs(access_dirs_for_thread.clone())
                }
                Err(error) => break Err(error),
            }
            if let Ok(mut workspace) = inner.workspace.lock() {
                workspace.task.provider_id = Some(active_provider.clone());
                workspace.task.provider_name = Some(provider_display_name(&active_provider));
                workspace.task.model = active_model.clone();
            }
        };
        let provider_for_thread = active_provider;
        let model_for_thread = active_model;

        if let Ok(mut processes) = inner.processes.lock() {
            processes.remove(&process_for_thread);
        }
        let exit_code = match &output {
            Ok(result) => result.exit_code,
            Err(_) => -1,
        };
        emit_process_exit(&app_handle, &process_for_thread, exit_code);

        match output {
            Ok(result) if result.exit_code == 0 => {
                let diff = vektoris_core::worktree::capture_diff(&shadow_for_thread);
                let mut staged = 0usize;
                if let Ok(diff) = diff {
                    if !diff.trim().is_empty() {
                        if let Ok(mut patches) = inner.patches.lock() {
                            if let Ok(ids) = patches.stage_unified_diff(
                                &diff,
                                model_for_thread.as_deref().unwrap_or("CLI agent"),
                                Some(&provider_for_thread),
                                Some(&task_for_thread),
                            ) {
                                staged = ids.len();
                            }
                        }
                    }
                }

                if let Ok(mut workspace) = inner.workspace.lock() {
                    workspace.task.status = if staged > 0 {
                        "waiting_for_permission".to_string()
                    } else {
                        "completed".to_string()
                    };
                }

                let entry = if staged > 0 {
                    TimelineEntry::new(
                        &task_for_thread,
                        "patch",
                        format!("{staged} mutations staged", staged = staged),
                    )
                    .with_provider(provider_for_thread.clone())
                } else {
                    TimelineEntry::new(
                        &task_for_thread,
                        "status",
                        "CLI agent finished without file mutations",
                    )
                    .with_provider(provider_for_thread.clone())
                };
                if let Ok(mut timeline) = inner.timeline.lock() {
                    timeline.push(entry.clone());
                }
                let _ = app_handle.emit(EVENT_TIMELINE, entry);
                if let Ok(patches) = inner.patches.lock() {
                    let _ = app_handle.emit(
                        EVENT_PATCHES,
                        serde_json::json!({ "patches": patches.list() }),
                    );
                }
                if let Ok(workspace) = inner.workspace.lock() {
                    let _ = app_handle.emit(EVENT_STATUS, workspace.task.clone());
                }
            }
            Ok(result) => {
                let handed_off =
                    cli_should_handoff(&format!("{}\n{}", result.stdout, result.stderr));
                if handed_off {
                    emit_cli_handoff(
                        &app_handle,
                        &inner,
                        &task_for_thread,
                        &prompt_for_thread,
                        &provider_for_thread,
                        &shadow_for_thread,
                    );
                }
                if let Ok(mut workspace) = inner.workspace.lock() {
                    workspace.task.status = if handed_off {
                        "running".to_string()
                    } else {
                        "failed".to_string()
                    };
                }
                let entry = TimelineEntry::new(
                    &task_for_thread,
                    "error",
                    format!(
                        "CLI agent exited with code {}: {}",
                        result.exit_code,
                        result.stderr.trim()
                    ),
                )
                .with_provider(provider_for_thread.clone());
                if let Ok(mut timeline) = inner.timeline.lock() {
                    timeline.push(entry.clone());
                }
                let _ = app_handle.emit(EVENT_TIMELINE, entry);
                if let Ok(workspace) = inner.workspace.lock() {
                    let _ = app_handle.emit(EVENT_STATUS, workspace.task.clone());
                }
            }
            Err(error) => {
                if let Ok(mut workspace) = inner.workspace.lock() {
                    workspace.task.status = "failed".to_string();
                }
                let entry = TimelineEntry::new(
                    &task_for_thread,
                    "error",
                    format!("CLI agent failed: {error}"),
                );
                if let Ok(mut timeline) = inner.timeline.lock() {
                    timeline.push(entry.clone());
                }
                let _ = app_handle.emit(EVENT_TIMELINE, entry);
                if let Ok(workspace) = inner.workspace.lock() {
                    let _ = app_handle.emit(EVENT_STATUS, workspace.task.clone());
                }
            }
        }
    });

    Ok(process_id)
}

fn cli_should_handoff(text: &str) -> bool {
    let value = text.to_ascii_lowercase();
    [
        "rate limit",
        "quota exceeded",
        "usage limit",
        "429",
        "too many requests",
        "not logged in",
        "usage cap",
    ]
    .iter()
    .any(|pattern| value.contains(pattern))
}

fn emit_cli_handoff(
    app: &AppHandle,
    inner: &std::sync::Arc<crate::state::Inner>,
    task_id: &str,
    prompt: &str,
    provider_id: &str,
    shadow: &Path,
) {
    let snapshot = serde_json::json!({
        "version": 1,
        "taskId": task_id,
        "goal": prompt,
        "lastProviderId": provider_id,
        "reason": "cli quota/rate-limit/auth-cap",
        "repository": shadow.to_string_lossy(),
        "stagedDiff": vektoris_core::worktree::capture_diff(shadow).unwrap_or_default(),
        "stagedPatches": inner.patches.lock().map(|patches| patches.list().to_vec()).unwrap_or_default(),
    });
    let entry = TimelineEntry::new(
        task_id,
        "handoff",
        format!("Context handoff {provider_id} → next configured provider (CLI usage limit)"),
    )
    .with_provider(provider_id.to_string())
    .with_metadata(snapshot.clone());
    if let Ok(mut timeline) = inner.timeline.lock() {
        timeline.push(entry.clone());
    }
    let _ = app.emit(EVENT_TIMELINE, entry.clone());
    inner
        .bridge
        .publish(serde_json::json!({ "type": "timeline_append", "entry": entry }));
    let _ = app.emit(
        EVENT_CLI_HANDOFF,
        serde_json::json!({ "prompt": prompt, "providerId": provider_id, "snapshot": snapshot }),
    );
}

#[tauri::command(rename_all = "camelCase")]
pub fn start_auth_flow(
    app: AppHandle,
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<String, String> {
    let spec = login_spec(&provider_id).map_err(|error| error.to_string())?;
    let process_id = format!("auth_{}", Uuid::new_v4());
    let control = PtyControl::default();
    state
        .inner
        .processes
        .lock()
        .map_err(|error| error.to_string())?
        .insert(process_id.clone(), control.clone());

    let app_handle = app.clone();
    let inner = state.inner.clone();
    let process_for_thread = process_id.clone();
    let provider_for_thread = provider_id.clone();
    let task_id = state.lock_workspace()?.task.id.clone();

    push_timeline(
        &state,
        TimelineEntry::new(
            &task_id,
            "status",
            format!(
                "OAuth flow started for {}",
                provider_display_name(&provider_id)
            ),
        )
        .with_provider(provider_id.clone()),
    );

    thread::spawn(move || {
        let result = run_pty(&spec, Some(control), |chunk, _| {
            emit_agent_output(&app_handle, &process_for_thread, chunk);
        });
        if let Ok(mut processes) = inner.processes.lock() {
            processes.remove(&process_for_thread);
        }
        // The login just rewrote the stored credentials, so any cached answer is stale.
        vektoris_core::invalidate_cli_connection(&provider_for_thread);
        let exit_code = match &result {
            Ok(output) => output.exit_code,
            Err(_) => -1,
        };
        emit_process_exit(&app_handle, &process_for_thread, exit_code);
        let entry = match result {
            Ok(output) if output.exit_code == 0 => TimelineEntry::new(
                &task_id,
                "status",
                format!(
                    "{} authenticated",
                    provider_display_name(&provider_for_thread)
                ),
            ),
            Ok(output) => TimelineEntry::new(
                &task_id,
                "error",
                format!(
                    "{} login exited with code {}",
                    provider_display_name(&provider_for_thread),
                    output.exit_code
                ),
            ),
            Err(error) => TimelineEntry::new(
                &task_id,
                "error",
                format!(
                    "{} login failed: {error}",
                    provider_display_name(&provider_for_thread)
                ),
            ),
        };
        if let Ok(mut timeline) = inner.timeline.lock() {
            timeline.push(entry.clone());
        }
        let _ = app_handle.emit(EVENT_TIMELINE, entry);
    });

    Ok(process_id)
}

#[tauri::command(rename_all = "camelCase")]
pub fn send_process_input(
    state: State<'_, AppState>,
    process_id: String,
    data: String,
) -> Result<(), String> {
    let control = state
        .inner
        .processes
        .lock()
        .map_err(|error| error.to_string())?
        .get(&process_id)
        .cloned()
        .ok_or_else(|| "process is not running".to_string())?;
    control.write(&data).map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn resize_process(
    state: State<'_, AppState>,
    process_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let control = state
        .inner
        .processes
        .lock()
        .map_err(|error| error.to_string())?
        .get(&process_id)
        .cloned()
        .ok_or_else(|| "process is not running".to_string())?;
    control
        .resize(cols, rows)
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn cancel_process(
    app: AppHandle,
    state: State<'_, AppState>,
    process_id: String,
) -> Result<(), String> {
    let control = state
        .inner
        .processes
        .lock()
        .map_err(|error| error.to_string())?
        .get(&process_id)
        .cloned();
    if let Some(control) = control {
        control.kill();
    }
    let _ = app.emit(
        EVENT_TOAST,
        serde_json::json!({ "kind": "info", "message": "Process stopped" }),
    );
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn bridge_status(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let pairing = state
        .inner
        .bridge
        .pairing()
        .map(|value| serde_json::to_value(value).map_err(|error| error.to_string()))
        .transpose()?;
    Ok(serde_json::json!({
        "running": pairing.is_some(),
        "connectedClients": state.inner.bridge.connected_clients.load(std::sync::atomic::Ordering::Relaxed),
        "pairing": pairing,
        "qrDataUrl": pairing_qr_base64(&state.inner.bridge),
    }))
}

/// Issues a new pairing code. Every paired phone drops until it scans again.
#[tauri::command(rename_all = "camelCase")]
pub fn rotate_bridge_token(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    state
        .inner
        .bridge
        .rotate_token(&state.inner.data_dir)
        .ok_or_else(|| "the bridge is not running yet".to_string())?;
    bridge_status(state)
}

#[tauri::command(rename_all = "camelCase")]
pub fn app_preferences(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    serde_json::to_value(state.preferences()).map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_app_preferences(
    state: State<'_, AppState>,
    learn_preferences: bool,
    commit_co_authors: bool,
    allow_all_permissions: bool,
) -> Result<serde_json::Value, String> {
    let next = crate::state::AppPreferences {
        learn_preferences,
        commit_co_authors,
        allow_all_permissions,
    };
    let saved = state.save_preferences(next)?;
    serde_json::to_value(saved).map_err(|error| error.to_string())
}

/// Requests still waiting for an answer, so a reloaded window shows them too.
#[tauri::command(rename_all = "camelCase")]
pub fn pending_commands(state: State<'_, AppState>) -> Vec<crate::consent::PendingCommand> {
    crate::consent::pending(&state.inner.bridge)
}

/// The tools the AI may ask to run on this machine, and what each one executes.
#[tauri::command(rename_all = "camelCase")]
pub fn command_tools() -> Vec<serde_json::Value> {
    crate::consent::TOOLS
        .iter()
        .map(|tool| {
            serde_json::json!({
                "id": tool.id,
                "description": tool.description,
                "commandLine": crate::consent::command_line(tool.id, None),
            })
        })
        .collect()
}

/// Runs one tool in the open project, and only after the user agrees: the
/// prompt is already waiting in the window and on every paired phone, so this
/// call answers itself once the user says yes.
#[tauri::command(rename_all = "camelCase")]
pub async fn execute_command(
    app: AppHandle,
    state: State<'_, AppState>,
    tool: String,
    argument: Option<String>,
    provider_id: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
) -> Result<crate::consent::CommandOutcome, String> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(crate::consent::execute(
            &app,
            &shared,
            tool,
            argument,
            provider_id,
            model,
            session_id,
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// What the user typed in the window while a command was waiting. `None` when
/// nothing was pending, so the text is then just the next prompt.
#[tauri::command(rename_all = "camelCase")]
pub fn resolve_pending_command(
    state: State<'_, AppState>,
    approve: bool,
) -> Result<Option<String>, String> {
    let hub = &state.inner.bridge;
    // Oldest first: requests are answered in the order they were made.
    let mut pending = crate::consent::pending(hub);
    pending.sort_by(|left, right| left.requested_at.cmp(&right.requested_at));
    let Some(oldest) = pending.first() else {
        return Ok(None);
    };
    if !crate::consent::answer(hub, &oldest.id, approve) {
        return Ok(None);
    }
    Ok(Some(oldest.description.clone()))
}

/// The MCP servers this project and this machine have, plus their tools.
#[tauri::command(rename_all = "camelCase")]
pub async fn mcp_servers(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    let data_dir = state.inner.data_dir.clone();
    let stored = crate::mcp::load(&crate::context::context_dir(&root), &data_dir);
    let tools = crate::mcp::all_tools(&stored).await;
    Ok(serde_json::json!({
        "servers": stored,
        "tools": tools,
        "projectFile": crate::mcp::project_path(&crate::context::context_dir(&root)).to_string_lossy(),
    }))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn add_mcp_server(
    state: State<'_, AppState>,
    url: String,
    name: Option<String>,
    token: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    let data_dir = state.inner.data_dir.clone();
    let entry = crate::mcp::normalize(crate::mcp::McpServer {
        id: String::new(),
        name: name.unwrap_or_default(),
        url,
        token,
        enabled: true,
    })?;
    let known = crate::mcp::load(&crate::context::context_dir(&root), &data_dir);
    if known.iter().any(|server| server.url == entry.url) {
        return Err("esse servidor MCP já foi adicionado".to_string());
    }
    // Reaches the server once before saving it, so a typo fails here and not
    // in the middle of a conversation.
    if let Err(error) = crate::mcp::list_tools(&entry).await {
        return Err(format!("não foi possível falar com o servidor: {error}"));
    }
    crate::mcp::save(&crate::context::context_dir(&root), &data_dir, &entry)?;
    mcp_servers(state).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn set_mcp_server(
    state: State<'_, AppState>,
    url: String,
    enabled: Option<bool>,
    token: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    let data_dir = state.inner.data_dir.clone();
    let mut stored = crate::mcp::load(&crate::context::context_dir(&root), &data_dir);
    let Some(entry) = stored.iter_mut().find(|server| server.url == url) else {
        return Err("servidor MCP não encontrado".to_string());
    };
    if let Some(enabled) = enabled {
        entry.enabled = enabled;
    }
    if token.is_some() {
        entry.token = token.filter(|value| !value.trim().is_empty());
    }
    let updated = entry.clone();
    crate::mcp::save(&crate::context::context_dir(&root), &data_dir, &updated)?;
    mcp_servers(state).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn remove_mcp_server(
    state: State<'_, AppState>,
    url: String,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    let data_dir = state.inner.data_dir.clone();
    crate::mcp::remove(&crate::context::context_dir(&root), &data_dir, &url)?;
    mcp_servers(state).await
}

/// One call, from whoever asks: the window (the AI's tool loop) or a phone.
#[tauri::command(rename_all = "camelCase")]
pub async fn call_mcp_tool(
    state: State<'_, AppState>,
    server: String,
    tool: String,
    arguments: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    let data_dir = state.inner.data_dir.clone();
    let stored = crate::mcp::load(&crate::context::context_dir(&root), &data_dir);
    // `server` accepts the id or the name, because both are what a user sees.
    let Some(entry) = stored
        .iter()
        .find(|item| item.id == server || item.name == server)
    else {
        return Err(format!("servidor MCP desconhecido: {server}"));
    };
    if !entry.enabled {
        return Err(format!("o servidor MCP {} está desligado", entry.name));
    }
    let call = crate::mcp::call_tool(
        entry,
        &tool,
        arguments.unwrap_or_else(|| serde_json::json!({})),
    )
    .await;
    serde_json::to_value(call).map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn read_project_context(
    state: State<'_, AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let root = state.lock_workspace()?.root.clone();
    if root.as_os_str().is_empty() {
        return Ok(None);
    }
    let context = crate::context::load(&root);
    serde_json::to_value(context)
        .map(Some)
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_project_context(
    state: State<'_, AppState>,
    kind: String,
    content: String,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    if root.as_os_str().is_empty() {
        return Err("Abra um projeto antes de editar o contexto.".to_string());
    }
    let saved = crate::context::save(&root, &kind, &content)?;
    serde_json::to_value(saved).map_err(|error| error.to_string())
}

/// Lessons extracted at the end of a session, appended to `memory.md`.
#[tauri::command(rename_all = "camelCase")]
pub fn remember_preferences(
    state: State<'_, AppState>,
    entries: Vec<String>,
) -> Result<serde_json::Value, String> {
    let root = state.lock_workspace()?.root.clone();
    if root.as_os_str().is_empty() {
        return Ok(serde_json::json!({ "added": 0 }));
    }
    let (context, added) = crate::context::remember(&root, &entries)?;
    let mut value = serde_json::to_value(context).map_err(|error| error.to_string())?;
    if let Some(object) = value.as_object_mut() {
        object.insert("added".to_string(), serde_json::json!(added));
    }
    Ok(value)
}

/// Companion preferences the phone has to obey; read by the Runtime tab so the
/// toggle reflects what is saved, not what the window remembers.
#[tauri::command(rename_all = "camelCase")]
pub fn bridge_preferences(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let settings = state.bridge_settings();
    Ok(serde_json::json!({
        "allowAnyProject": settings.allow_any_project,
        "recentProjects": state
            .recent_projects()
            .into_iter()
            .map(|(name, path)| serde_json::json!({ "name": name, "path": path }))
            .collect::<Vec<_>>(),
    }))
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_bridge_preferences(
    app: AppHandle,
    state: State<'_, AppState>,
    allow_any_project: bool,
) -> Result<serde_json::Value, String> {
    let settings = state.set_allow_any_project(allow_any_project)?;
    // Phones already connected must see the new rule without re-pairing.
    let _ = app.emit(
        crate::state::EVENT_TOAST,
        serde_json::json!({
            "kind": if settings.allow_any_project { "warning" } else { "info" },
            "message": if settings.allow_any_project {
                "O celular pode abrir qualquer pasta deste computador"
            } else {
                "O celular só pode abrir os projetos recentes"
            },
        }),
    );
    Ok(serde_json::json!({ "allowAnyProject": settings.allow_any_project }))
}

#[tauri::command(rename_all = "camelCase")]
pub fn bridge_pairing(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    state
        .inner
        .bridge
        .pairing()
        .map(|value| serde_json::to_value(value).map_err(|error| error.to_string()))
        .transpose()?
        .ok_or_else(|| "LAN bridge is not ready".to_string())
}

fn is_http_url(value: &str) -> bool {
    let trimmed = value.trim();
    (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        && trimmed.len() <= 2048
        && !trimmed.chars().any(char::is_control)
}

/// Opens a documentation or API-key page in the user's default browser.
/// Only plain http(s) links are accepted; the URL is passed as an argument,
/// never through a shell, so it cannot become a command injection.
#[tauri::command(rename_all = "camelCase")]
pub fn open_external(url: String) -> Result<(), String> {
    let url = url.trim().to_string();
    if !is_http_url(&url) {
        return Err("only http(s) links can be opened".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        use std::process::Command;
        if Command::new("xdg-open").arg(&url).spawn().is_ok() {
            return Ok(());
        }
        Command::new("gio")
            .args(["open", &url])
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("cannot open link: {error}"))
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("cannot open link: {error}"))
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("cannot open link: {error}"))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Err("opening links is not supported on this platform".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::is_http_url;

    #[test]
    fn accepts_only_plain_http_links() {
        assert!(is_http_url("https://console.anthropic.com/settings/keys"));
        assert!(is_http_url("http://localhost:11434"));
        assert!(!is_http_url("file:///etc/passwd"));
        assert!(!is_http_url("javascript:alert(1)"));
        assert!(!is_http_url("https://example.com/\nrm -rf"));
    }
}

/// Where the plaintext backup lives, so users can copy it before uninstalling.
#[tauri::command(rename_all = "camelCase")]
pub fn credentials_backup_path(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.inner.data_dir.join("backup");
    Ok(dir
        .join(vektoris_core::portable::VAULT_EXPORT_FILE)
        .display()
        .to_string())
}

/// Reveals the vault and the app data folder so a backup is one click away.
#[tauri::command(rename_all = "camelCase")]
pub fn open_data_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.inner.data_dir.clone();
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    let opener = "explorer";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let opener = "xdg-open";
    std::process::Command::new(opener)
        .arg(&dir)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(dir.display().to_string())
}

/// Writes the plaintext backup and returns its path.
#[tauri::command(rename_all = "camelCase")]
pub fn export_credentials(state: State<'_, AppState>) -> Result<String, String> {
    let backup = state.inner.data_dir.join("backup");
    let store = state.inner.vault.clone();
    let secrets = store.snapshot();
    if secrets.is_empty() {
        return Err("no saved key to export".to_string());
    }
    std::fs::create_dir_all(&backup).map_err(|error| error.to_string())?;
    let path = backup.join(vektoris_core::portable::VAULT_EXPORT_FILE);
    let document = store.export().map_err(|error| error.to_string())?;
    std::fs::write(&path, format!("{document}\n")).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path.display().to_string())
}

/// Writes a usage report built by the UI and returns its path. No secret ever
/// reaches this file: the body is what the drawer already shows.
#[tauri::command(rename_all = "camelCase")]
pub fn export_usage_report(
    state: State<'_, AppState>,
    body: String,
    format: String,
) -> Result<String, String> {
    if body.len() > 1_000_000 {
        return Err("the report is too large".to_string());
    }
    let extension = match format.as_str() {
        "csv" => "csv",
        "md" => "md",
        other => return Err(format!("unsupported export format: {other}")),
    };
    let dir = state.inner.data_dir.join("exports");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let stamp = now().replace([':', '.'], "-");
    let path = dir.join(format!("vektoris-uso-{stamp}.{extension}"));
    std::fs::write(&path, format!("{body}\n")).map_err(|error| error.to_string())?;
    Ok(path.display().to_string())
}

/// Merges a backup file back into the vault (existing keys win).
#[tauri::command(rename_all = "camelCase")]
pub fn import_credentials(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<CredentialImportOutcome, String> {
    let source = match path {
        Some(path) if !path.trim().is_empty() => std::path::PathBuf::from(path),
        _ => state
            .inner
            .data_dir
            .join("backup")
            .join(vektoris_core::portable::VAULT_EXPORT_FILE),
    };
    let document = std::fs::read_to_string(&source)
        .map_err(|error| format!("could not read {}: {error}", source.display()))?;
    let added = state
        .inner
        .vault
        .import(&document)
        .map_err(|error| error.to_string())?;
    Ok(CredentialImportOutcome {
        added,
        source: source.display().to_string(),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialImportOutcome {
    pub added: usize,
    pub source: String,
}
