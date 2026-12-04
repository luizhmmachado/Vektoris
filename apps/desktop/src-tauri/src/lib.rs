mod bridge;
mod commands;
mod providers;
mod state;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = AppState::new();
    let bridge = state.inner.bridge.clone();
    let bridge_state = state.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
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
            commands::get_credential,
            commands::save_custom_provider,
            commands::delete_custom_provider,
            commands::list_workspace_files,
            commands::read_workspace_file,
            commands::stage_unified_diff,
            commands::record_timeline,
            commands::run_cli_task,
            commands::start_auth_flow,
            commands::send_process_input,
            commands::resize_process,
            commands::cancel_process,
            commands::bridge_status,
            commands::bridge_pairing,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run the Vektoris desktop shell");
}
