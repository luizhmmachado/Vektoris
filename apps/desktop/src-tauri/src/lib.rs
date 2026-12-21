mod acp;
mod bridge;
mod chat;
mod cloud;
mod commands;
mod consent;
mod context;
mod diagnostics;
mod freeai;
mod mcp;
mod providers;
mod runtime_status;
mod state;
mod updater;

use state::AppState;

/// A panic on the main thread takes the window down with it, and the release build has
/// no console attached. Keeping a small file makes the next crash explainable.
fn install_crash_log() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(data_dir) = dirs::data_dir() {
            let dir = data_dir.join("vektoris");
            if std::fs::create_dir_all(&dir).is_ok() {
                if let Ok(mut file) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(dir.join("crash.log"))
                {
                    use std::io::Write as _;
                    let at = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|elapsed| elapsed.as_secs())
                        .unwrap_or_default();
                    let _ = writeln!(file, "[{at}] {info}");
                }
            }
        }
        previous(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_crash_log();
    let state = AppState::new();
    let bridge = state.inner.bridge.clone();
    let bridge_state = state.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // The public key of the release key, so this file does not have to hold
        // it: a build that is given one can verify updates, and a build without
        // it simply never accepts one.
        .plugin({
            let builder = tauri_plugin_updater::Builder::new();
            match updater::public_key() {
                Some(key) => builder.pubkey(key).build(),
                None => builder.build(),
            }
        })
        .manage(state)
        .setup(move |app| {
            let bridge = bridge.clone();
            let bridge_state = bridge_state.clone();
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = bridge.start(app, bridge_state).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::open_workspace,
            commands::list_patches,
            commands::decide_hunk,
            commands::decide_patch,
            commands::apply_patch,
            commands::apply_all,
            commands::save_chain,
            commands::get_chain,
            commands::credential_status,
            commands::save_credential,
            commands::delete_credential,
            commands::credentials_backup_path,
            commands::export_credentials,
            commands::export_usage_report,
            commands::rotate_bridge_token,
            commands::import_credentials,
            commands::open_data_dir,
            diagnostics::run_diagnostics,
            diagnostics::last_diagnostics,
            updater::check_for_update,
            runtime_status::cli_connections,
            runtime_status::provider_usage,
            cloud::cloud_fetch,
            cloud::cancel_cloud_request,
            freeai::start_freeai_device_flow,
            freeai::poll_freeai_device_flow,
            freeai::cancel_freeai_device_flow,
            commands::save_custom_provider,
            commands::delete_custom_provider,
            commands::list_workspace_files,
            commands::read_workspace_file,
            commands::stage_unified_diff,
            commands::record_timeline,
            commands::run_cli_task,
            chat::list_chat_sessions,
            chat::create_chat_session,
            chat::get_chat_session,
            chat::rename_chat_session,
            chat::delete_chat_session,
            chat::append_chat_message,
            chat::set_chat_session_provider,
            chat::set_active_chat,
            chat::clear_active_chat,
            chat::record_attempt,
            chat::list_attempts,
            chat::list_provider_health,
            chat::save_provider_health,
            chat::run_cli_agent,
            chat::cancel_cli_agent,
            chat::reset_shadow_worktree,
            commands::start_auth_flow,
            commands::send_process_input,
            commands::resize_process,
            commands::cancel_process,
            commands::bridge_status,
            commands::bridge_pairing,
            commands::bridge_preferences,
            commands::app_preferences,
            commands::undo_patch,
            commands::commit_changes,
            commands::save_app_preferences,
            commands::read_project_context,
            commands::command_tools,
            commands::pending_commands,
            commands::execute_command,
            commands::resolve_pending_command,
            commands::mcp_servers,
            commands::add_mcp_server,
            commands::set_mcp_server,
            commands::remove_mcp_server,
            commands::call_mcp_tool,
            commands::save_project_context,
            commands::remember_preferences,
            commands::save_bridge_preferences,
            commands::open_external,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run the Vektoris desktop shell");
}
