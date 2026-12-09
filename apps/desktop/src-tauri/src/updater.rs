//! In-app update checks. The phone never installs anything: it only shows what
//! the desktop reports, so a stale companion app can point at this version.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// Public key used to verify a downloaded update, from `VEKTORIS_UPDATER_PUBKEY`
/// at build time (scripts/minisign.mjs --pubkey prints the right value).
/// Without it the updater keeps whatever `tauri.conf.json` holds, which for a
/// source build is no key at all: checks still work, installs never verify.
pub fn public_key() -> Option<String> {
    option_env!("VEKTORIS_UPDATER_PUBKEY")
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    /// Version of the running build, so the phone can compare it with its own.
    pub current_version: String,
    /// False when this build could not verify an update even if it found one:
    /// no endpoint, or no public key compiled in (development builds).
    pub configured: bool,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub published_at: Option<String>,
}

fn offline(current: String) -> UpdateCheck {
    UpdateCheck {
        current_version: current,
        configured: false,
        available: false,
        version: None,
        notes: None,
        published_at: None,
    }
}

/// Asks the update endpoint once. A failure is not an error for the user: no
/// endpoint, no network or a malformed manifest all mean "nothing to install".
#[tauri::command(rename_all = "camelCase")]
pub async fn check_for_update(app: AppHandle) -> Result<UpdateCheck, String> {
    let current = app.package_info().version.to_string();
    // Reporting an update this build cannot verify would only offer the user a
    // download that fails at the last step, so a keyless build says so instead.
    if public_key().is_none() {
        return Ok(offline(current));
    }
    let updater = match app.updater() {
        Ok(updater) => updater,
        // Only reachable when `plugins.updater` is missing from the config.
        Err(_) => return Ok(offline(current)),
    };
    let update = match updater.check().await {
        Ok(update) => update,
        Err(err) => {
            eprintln!("[updater] check failed: {err}");
            return Ok(UpdateCheck {
                current_version: current,
                configured: true,
                available: false,
                version: None,
                notes: None,
                published_at: None,
            });
        }
    };
    Ok(match update {
        Some(update) => UpdateCheck {
            current_version: current,
            configured: true,
            available: true,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            published_at: update.date.map(|date| date.to_string()),
        },
        None => UpdateCheck {
            current_version: current,
            configured: true,
            available: false,
            version: None,
            notes: None,
            published_at: None,
        },
    })
}
