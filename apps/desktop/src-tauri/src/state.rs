use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, Arc, Mutex, PoisonError};

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vektoris_core::chain::ChainConfig;
use vektoris_core::cli::PtyControl;
use vektoris_core::credentials::{CredentialStatus, CredentialStore, ResilientCredentialStore};
use vektoris_core::patch::{PatchRecord, PatchStore};
use vektoris_core::session::{ProviderHealthRecord, SessionStore, SessionSummary};
use vektoris_core::worktree::{capture_diff, discover_repo, ShadowWorktree};

use crate::bridge::BridgeHub;
use crate::providers::catalog;

pub const EVENT_TIMELINE: &str = "vektoris://timeline";
pub const EVENT_PATCHES: &str = "vektoris://patches";
pub const EVENT_STATUS: &str = "vektoris://status";
pub const EVENT_AGENT_OUTPUT: &str = "vektoris://agent-output";
pub const EVENT_PROCESS_EXIT: &str = "vektoris://process-exit";
pub const EVENT_TOAST: &str = "vektoris://toast";
pub const EVENT_CLI_HANDOFF: &str = "vektoris://cli-handoff";
pub const EVENT_USAGE: &str = "vektoris://usage";
/// Emitted when a phone switched the open project; the window re-reads everything.
pub const EVENT_PROJECT_CHANGED: &str = "vektoris://project-changed";

/// Preferences that only affect the LAN companion, kept out of the provider
/// catalog so they survive a reset of the model chain.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BridgeSettings {
    /// The phone may open any folder, not only the recent projects. Off by
    /// default: with it on, whoever holds the session token can point the agent
    /// at any directory on this machine.
    pub allow_any_project: bool,
}

impl Default for BridgeSettings {
    fn default() -> Self {
        Self {
            allow_any_project: false,
        }
    }
}

/// Preferences of the app itself, stored next to the data so they outlive a
/// release: what the agent may learn on its own and who signs a commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppPreferences {
    /// Read the user's constraints at the end of a session and append them to
    /// `.vektoris/memory.md`, so "don't touch X" survives the next chat.
    pub learn_preferences: bool,
    /// Credit the model that produced the patches as a co-author of the commit.
    pub commit_co_authors: bool,
    /// The agent works without asking: file edits, shell commands and sites run
    /// on their own. On by default, because a CLI nobody can answer would stop
    /// at the first permission request. Off, every request lands on the window
    /// and on the paired phone, and the agent waits for a yes.
    pub allow_all_permissions: bool,
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            learn_preferences: true,
            commit_co_authors: true,
            allow_all_permissions: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntry {
    pub id: String,
    pub task_id: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
}

impl TimelineEntry {
    pub fn new(task_id: &str, entry_type: &str, message: impl Into<String>) -> Self {
        Self {
            id: format!("timeline_{}", Uuid::new_v4()),
            task_id: task_id.to_string(),
            entry_type: entry_type.to_string(),
            message: message.into(),
            provider_id: None,
            created_at: now(),
            metadata: None,
        }
    }

    pub fn with_provider(mut self, provider_id: impl Into<String>) -> Self {
        self.provider_id = Some(provider_id.into());
        self
    }

    pub fn with_metadata(mut self, metadata: serde_json::Value) -> Self {
        self.metadata = Some(metadata);
        self
    }

    #[allow(dead_code)]
    pub fn at(mut self, timestamp: chrono::DateTime<Utc>) -> Self {
        self.created_at = timestamp.to_rfc3339_opts(SecondsFormat::Millis, true);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub id: String,
    pub goal: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub context_used: u64,
    pub context_limit: u64,
    pub started_at: String,
}

impl TaskView {
    pub fn idle() -> Self {
        Self {
            id: "0000".to_string(),
            goal: "Aguardando uma tarefa".to_string(),
            status: "idle".to_string(),
            provider_id: None,
            provider_name: None,
            model: None,
            context_used: 0,
            context_limit: 128_000,
            started_at: now(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceView {
    pub name: String,
    pub root: String,
    pub branch: String,
    pub git_status: String,
    pub worktree_path: String,
    pub task: TaskView,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub app_version: String,
    pub session_id: String,
    pub workspace: WorkspaceView,
    pub providers: Vec<serde_json::Value>,
    pub default_chain: Vec<String>,
    pub free_cloud_ids: Vec<String>,
    pub chain: ChainConfig,
    pub credentials: Vec<CredentialStatus>,
    pub patches: Vec<PatchRecord>,
    pub timeline: Vec<TimelineEntry>,
    pub recent_workspaces: Vec<String>,
    pub sessions: Vec<SessionSummary>,
    pub provider_health: Vec<ProviderHealthRecord>,
    pub cli_connections: Vec<vektoris_core::CliConnection>,
    pub usage: Vec<vektoris_core::ProviderUsage>,
    /// Where the encrypted vault and its plaintext backup live.
    pub vault_path: String,
    pub credentials_backup_path: String,
}

#[derive(Debug, Clone)]
pub struct WorkspaceState {
    pub name: String,
    pub root: PathBuf,
    pub branch: String,
    pub git_status: String,
    pub shadow: Option<ShadowWorktree>,
    pub task: TaskView,
}

impl WorkspaceState {
    fn empty() -> Self {
        Self {
            name: "No workspace".to_string(),
            root: PathBuf::new(),
            branch: "—".to_string(),
            git_status: String::new(),
            shadow: None,
            task: TaskView::idle(),
        }
    }

    pub fn view(&self) -> WorkspaceView {
        WorkspaceView {
            name: self.name.clone(),
            root: self.root.to_string_lossy().to_string(),
            branch: self.branch.clone(),
            git_status: self.git_status.clone(),
            worktree_path: self
                .shadow
                .as_ref()
                .map(|shadow| shadow.path.to_string_lossy().to_string())
                .unwrap_or_default(),
            task: self.task.clone(),
        }
    }
}

pub struct Inner {
    pub data_dir: PathBuf,
    pub workspace: Mutex<WorkspaceState>,
    pub chain: Mutex<ChainConfig>,
    pub patches: Mutex<PatchStore>,
    pub credentials: Arc<dyn CredentialStore>,
    /// Secrets saved by older builds (OS keyring, or session memory on headless
    /// machines). Read once during startup to feed the portable vault.
    pub legacy_credentials: Arc<dyn CredentialStore>,
    /// The same vault behind its concrete type, for export/import and adoption.
    pub vault: Arc<vektoris_core::portable::PortableCredentialStore>,
    pub processes: Mutex<HashMap<String, PtyControl>>,
    pub cloud_requests: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub cli_runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub freeai_flows: Mutex<HashMap<String, crate::freeai::FreeAiPendingFlow>>,
    pub timeline: Mutex<Vec<TimelineEntry>>,
    pub recent_workspaces: Mutex<Vec<String>>,
    pub bridge_settings: Mutex<BridgeSettings>,
    pub preferences: Mutex<AppPreferences>,
    pub custom_providers: Mutex<Vec<serde_json::Value>>,
    pub sessions: SessionStore,
    pub session_id: String,
    pub bridge: Arc<BridgeHub>,
    /// Last successful quota probe per provider, so the drawer renders instantly.
    pub usage_snapshot: Mutex<Vec<vektoris_core::ProviderUsage>>,
    /// Debounces quota probes triggered by focus changes in the UI.
    pub usage_last_refresh: Mutex<Option<std::time::Instant>>,
}

#[derive(Clone)]
pub struct AppState {
    pub inner: Arc<Inner>,
}

impl AppState {
    pub fn new() -> Self {
        let data_dir = dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("vektoris");
        let _ = fs::create_dir_all(&data_dir);

        let sessions = SessionStore::open(data_dir.join("vektoris.db"))
            .or_else(|_| SessionStore::open_in_memory())
            .expect("session store must open");

        // The portable vault keeps every saved key across reinstalls and package
        // format changes; the OS keyring is only read once to adopt older secrets.
        let mut credentials_warning: Option<String> = None;
        let vault = match vektoris_core::portable::PortableCredentialStore::open(&data_dir) {
            Ok(store) => {
                if store.is_damaged() {
                    credentials_warning = Some("credentials.vault could not be opened on this machine; saved keys were ignored".to_string());
                }
                store
            }
            Err(error) => {
                credentials_warning = Some(format!("credentials.vault is unavailable: {error}"));
                vektoris_core::portable::PortableCredentialStore::open(
                    &std::env::temp_dir().join("vektoris-fallback"),
                )
                .expect("fallback vault")
            }
        };

        let vault = Arc::new(vault);
        let inner = Inner {
            chain: Mutex::new(load_chain(&data_dir)),
            workspace: Mutex::new(WorkspaceState::empty()),
            patches: Mutex::new(PatchStore::new()),
            credentials: vault.clone(),
            legacy_credentials: Arc::new(ResilientCredentialStore::new()),
            vault,
            processes: Mutex::new(HashMap::new()),
            cloud_requests: Mutex::new(HashMap::new()),
            cli_runs: Mutex::new(HashMap::new()),
            freeai_flows: Mutex::new(HashMap::new()),
            timeline: Mutex::new(Vec::new()),
            recent_workspaces: Mutex::new(load_recent_workspaces(&data_dir)),
            bridge_settings: Mutex::new(load_bridge_settings(&data_dir)),
            preferences: Mutex::new(load_preferences(&data_dir)),
            custom_providers: Mutex::new(load_custom_providers(&data_dir)),
            sessions,
            session_id: format!("session-{}", &Uuid::new_v4().to_string()[..8]),
            data_dir,
            bridge: Arc::new(BridgeHub::new()),
            usage_snapshot: Mutex::new(Vec::new()),
            usage_last_refresh: Mutex::new(None),
        };

        let state = Self {
            inner: Arc::new(inner),
        };
        if let Some(warning) = credentials_warning {
            if let Ok(mut timeline) = state.lock_timeline() {
                timeline.push(TimelineEntry::new("credentials", "warning", warning));
            }
        }
        state.adopt_legacy_credentials();
        if let Ok(cwd) = std::env::current_dir() {
            if cwd.is_dir() && cwd.join(".git").exists() {
                let _ = state.open_workspace(&cwd.to_string_lossy());
            }
        }
        state
    }

    pub fn open_workspace(&self, path: &str) -> Result<BootstrapPayload, String> {
        let root = PathBuf::from(path);
        if !root.is_dir() {
            return Err(format!(
                "workspace folder does not exist: {}",
                root.display()
            ));
        }
        let repo = discover_repo(&root).ok();
        let name = repo
            .as_ref()
            .map(|info| &info.root)
            .unwrap_or(&root)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("workspace")
            .to_string();
        let shadow_path = self
            .inner
            .data_dir
            .join("worktrees")
            .join(format!("{name}-shadow"));

        if let Ok(mut workspace) = self.lock_workspace() {
            if let Some(shadow) = workspace.shadow.take() {
                let _ = shadow.remove();
            }
        }
        if shadow_path.exists() {
            let _ = fs::remove_dir_all(&shadow_path);
        }
        let shadow = repo
            .as_ref()
            .map(|info| ShadowWorktree::create(&info.root, &shadow_path, None))
            .transpose()
            .map_err(|error| error.to_string())?;

        {
            let mut patches = self.lock_patches()?;
            *patches = PatchStore::new();
        }

        let mut workspace = self.lock_workspace()?;
        workspace.name = name;
        workspace.root = repo.as_ref().map(|info| info.root.clone()).unwrap_or(root);
        workspace.branch = repo
            .as_ref()
            .map(|info| info.branch.clone())
            .unwrap_or_else(|| "NO GIT".to_string());
        workspace.git_status = repo
            .as_ref()
            .map(|info| info.status.clone())
            .unwrap_or_default();
        workspace.shadow = shadow;
        workspace.task = TaskView::idle();
        drop(workspace);

        let mut recent = self
            .inner
            .recent_workspaces
            .lock()
            .map_err(|error| error.to_string())?;
        let recent_key = path.to_string();
        recent.retain(|item| item != &recent_key);
        recent.insert(0, recent_key);
        recent.truncate(10);
        let recent_path = self.inner.data_dir.join("recent-workspaces.json");
        let recent_json =
            serde_json::to_string_pretty(&*recent).map_err(|error| error.to_string())?;
        fs::write(recent_path, format!("{recent_json}\n")).map_err(|error| error.to_string())?;
        drop(recent);

        let mut timeline = self.lock_timeline()?;
        timeline.clear();
        timeline.push(TimelineEntry::new("0000", "status", "Workspace aberto"));
        drop(timeline);

        self.bootstrap()
    }

    /// Reopens the project that was open when the app last closed.
    ///
    /// `context.md` and `memory.md` live inside the project, so an app that
    /// starts on an empty workspace looks like it forgot everything the user
    /// configured. A project that no longer exists falls through to the empty
    /// workspace instead of blocking startup.
    pub fn restore_last_workspace(&self) -> Result<BootstrapPayload, String> {
        let already_open = self
            .lock_workspace()
            .map(|workspace| !workspace.root.as_os_str().is_empty())
            .unwrap_or(false);
        if !already_open {
            let last = self
                .inner
                .recent_workspaces
                .lock()
                .ok()
                .and_then(|recent| pick_existing(&recent));
            if let Some(path) = last {
                if let Ok(payload) = self.open_workspace(&path) {
                    return Ok(payload);
                }
            }
        }
        self.bootstrap()
    }

    pub fn bootstrap(&self) -> Result<BootstrapPayload, String> {
        let workspace = self.lock_workspace()?.view();
        let chain = self.lock_chain()?.clone();
        let patches = self.lock_patches()?.list().to_vec();
        let timeline = self.lock_timeline()?.clone();
        let recent_workspaces = self
            .inner
            .recent_workspaces
            .lock()
            .map_err(|error| error.to_string())?
            .clone();
        let workspace_root = workspace.root.clone();
        let sessions = if workspace_root.is_empty() {
            self.inner.sessions.list_sessions(None)
        } else {
            self.inner.sessions.list_sessions(Some(&workspace_root))
        }
        .map_err(|error| error.to_string())?;
        let provider_health = self
            .inner
            .sessions
            .list_provider_health()
            .map_err(|error| error.to_string())?;
        let providers = self.providers();
        let default_chain = catalog().default_chain.clone();
        let free_cloud_ids = catalog().free_cloud_ids.clone();
        let credential_ids = providers
            .iter()
            .filter(|provider| provider["requiresApiKey"].as_bool().unwrap_or(false))
            .filter_map(|provider| provider["id"].as_str().map(ToOwned::to_owned))
            .collect::<Vec<_>>();
        let credentials = self
            .inner
            .credentials
            .status(&credential_ids)
            .unwrap_or_default();
        let cli_ids = vektoris_core::CLI_PROVIDER_IDS
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>();
        let cli_connections = vektoris_core::inspect_cli_connections(&cli_ids);
        let usage = self
            .inner
            .usage_snapshot
            .lock()
            .map(|usage| usage.clone())
            .unwrap_or_default();

        Ok(BootstrapPayload {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            session_id: self.inner.session_id.clone(),
            workspace,
            providers,
            default_chain,
            free_cloud_ids,
            chain,
            credentials,
            patches,
            timeline,
            recent_workspaces,
            sessions,
            provider_health,
            cli_connections,
            usage,
            vault_path: self.inner.vault.path().display().to_string(),
            credentials_backup_path: self
                .inner
                .data_dir
                .join("backup")
                .join(vektoris_core::portable::VAULT_EXPORT_FILE)
                .display()
                .to_string(),
        })
    }

    pub fn lock_workspace(&self) -> Result<std::sync::MutexGuard<'_, WorkspaceState>, String> {
        self.inner
            .workspace
            .lock()
            .map_err(|error: PoisonError<_>| error.to_string())
    }

    pub fn lock_chain(&self) -> Result<std::sync::MutexGuard<'_, ChainConfig>, String> {
        self.inner
            .chain
            .lock()
            .map_err(|error: PoisonError<_>| error.to_string())
    }

    pub fn lock_patches(&self) -> Result<std::sync::MutexGuard<'_, PatchStore>, String> {
        self.inner
            .patches
            .lock()
            .map_err(|error: PoisonError<_>| error.to_string())
    }

    pub fn lock_timeline(&self) -> Result<std::sync::MutexGuard<'_, Vec<TimelineEntry>>, String> {
        self.inner
            .timeline
            .lock()
            .map_err(|error: PoisonError<_>| error.to_string())
    }

    pub fn save_chain(&self, chain: &ChainConfig) -> Result<(), String> {
        chain.validate().map_err(|error| error.to_string())?;
        let path = self.inner.data_dir.join("chain.json");
        let encoded = serde_json::to_string_pretty(chain).map_err(|error| error.to_string())?;
        fs::write(path, format!("{encoded}\n")).map_err(|error| error.to_string())
    }

    pub fn providers(&self) -> Vec<serde_json::Value> {
        let mut providers = catalog().providers.clone();
        if let Ok(custom) = self.inner.custom_providers.lock() {
            providers.extend(custom.clone());
        }
        providers
    }

    pub fn persist_custom_providers(&self) -> Result<(), String> {
        let providers = self
            .inner
            .custom_providers
            .lock()
            .map_err(|error| error.to_string())?;
        let encoded =
            serde_json::to_string_pretty(&*providers).map_err(|error| error.to_string())?;
        fs::write(
            self.inner.data_dir.join("custom-providers.json"),
            format!("{encoded}\n"),
        )
        .map_err(|error| error.to_string())
    }

    pub fn default_model_for(&self, provider_id: &str) -> Option<String> {
        catalog()
            .providers
            .iter()
            .find(|provider| provider["id"].as_str() == Some(provider_id))
            .and_then(|provider| provider["defaultModel"].as_str())
            .map(ToOwned::to_owned)
    }

    pub fn sessions(&self) -> &SessionStore {
        &self.inner.sessions
    }

    /// Mirrors the active conversation into the workspace task view so the
    /// status bar, inspector and LAN bridge all describe the same turn.
    pub fn set_active_session(
        &self,
        session_id: &str,
        goal: &str,
        provider_id: Option<&str>,
        model: Option<&str>,
    ) -> Result<(), String> {
        let provider_name = provider_id.and_then(|id| {
            self.providers()
                .iter()
                .find(|provider| provider["id"].as_str() == Some(id))
                .and_then(|provider| provider["displayName"].as_str())
                .map(ToOwned::to_owned)
        });
        let goal = goal.lines().next().unwrap_or(goal).trim();
        let goal: String = goal.chars().take(160).collect();
        let mut workspace = self.lock_workspace()?;
        workspace.task = TaskView {
            id: session_id.to_string(),
            goal: if goal.is_empty() {
                "Aguardando uma tarefa".to_string()
            } else {
                goal
            },
            status: "running".to_string(),
            provider_id: provider_id.map(ToOwned::to_owned),
            provider_name,
            model: model.map(ToOwned::to_owned),
            context_used: 0,
            context_limit: 128_000,
            started_at: now(),
        };
        Ok(())
    }

    pub fn set_task_status(&self, status: &str) -> Result<(), String> {
        self.lock_workspace()?.task.status = status.to_string();
        Ok(())
    }

    /// Resets the shadow worktree before a turn that may run a CLI agent in it.
    pub fn reset_shadow(&self) -> Result<(), String> {
        let (root, shadow_path) = {
            let workspace = self.lock_workspace()?;
            let shadow = workspace
                .shadow
                .as_ref()
                .ok_or_else(|| "no shadow worktree is attached".to_string())?;
            (workspace.root.clone(), shadow.path.clone())
        };
        ShadowWorktree::attach(&root, &shadow_path)
            .map_err(|error| error.to_string())?
            .reset()
            .map_err(|error| error.to_string())
    }

    /// Rewrites the shadow worktree from the real workspace after approved
    /// patches were applied, so the next CLI run diffs against what the user
    /// already accepted.
    pub fn sync_shadow_after_apply(&self, files: &[String]) -> Result<(), String> {
        if files.is_empty() {
            return Ok(());
        }
        let (root, shadow_path) = {
            let workspace = self.lock_workspace()?;
            let shadow = workspace
                .shadow
                .as_ref()
                .ok_or_else(|| "no shadow worktree is attached".to_string())?;
            (workspace.root.clone(), shadow.path.clone())
        };
        let shadow =
            ShadowWorktree::attach(&root, &shadow_path).map_err(|error| error.to_string())?;
        let base_ref = shadow
            .sync_applied_files(files)
            .map_err(|error| error.to_string())?;
        if let Ok(mut workspace) = self.lock_workspace() {
            if let Some(current) = workspace.shadow.as_mut() {
                if !base_ref.is_empty() {
                    current.base_ref = base_ref;
                }
            }
        }
        Ok(())
    }

    pub fn capture_shadow_diff(&self) -> Result<String, String> {
        let workspace = self.lock_workspace()?;
        let shadow = workspace
            .shadow
            .as_ref()
            .ok_or_else(|| "no shadow worktree is attached".to_string())?;
        capture_diff(&shadow.path).map_err(|error| error.to_string())
    }

    pub fn preferences(&self) -> AppPreferences {
        self.inner
            .preferences
            .lock()
            .map(|value| value.clone())
            .unwrap_or_default()
    }

    pub fn save_preferences(&self, next: AppPreferences) -> Result<AppPreferences, String> {
        let path = self.inner.data_dir.join(PREFERENCES_FILE);
        let json = serde_json::to_string_pretty(&next).map_err(|error| error.to_string())?;
        fs::write(&path, format!("{json}\n")).map_err(|error| error.to_string())?;
        let mut stored = self
            .inner
            .preferences
            .lock()
            .map_err(|error| error.to_string())?;
        *stored = next.clone();
        Ok(next)
    }

    pub fn bridge_settings(&self) -> BridgeSettings {
        self.inner
            .bridge_settings
            .lock()
            .map(|settings| settings.clone())
            .unwrap_or_default()
    }

    /// Persists the companion preferences before they take effect, so a crash
    /// never leaves the machine more open than the setting says.
    pub fn set_allow_any_project(&self, allow: bool) -> Result<BridgeSettings, String> {
        let next = BridgeSettings {
            allow_any_project: allow,
        };
        let path = self.inner.data_dir.join(BRIDGE_SETTINGS_FILE);
        let json = serde_json::to_string_pretty(&next).map_err(|error| error.to_string())?;
        fs::write(&path, format!("{json}\n")).map_err(|error| error.to_string())?;
        let mut settings = self
            .inner
            .bridge_settings
            .lock()
            .map_err(|error| error.to_string())?;
        *settings = next.clone();
        Ok(next)
    }

    /// The project the window has open, as the phone sees it.
    pub fn current_project(&self) -> Option<(String, String)> {
        let workspace = self.lock_workspace().ok()?;
        if workspace.root.as_os_str().is_empty() {
            return None;
        }
        Some((
            workspace.name.clone(),
            workspace.root.to_string_lossy().to_string(),
        ))
    }

    /// Recent projects, newest first. This is the allowlist the phone picks from
    /// while free switching is off: every entry was chosen by someone at the
    /// desktop at least once.
    pub fn recent_projects(&self) -> Vec<(String, String)> {
        self.inner
            .recent_workspaces
            .lock()
            .map(|list| {
                list.iter()
                    .map(|path| (project_name(path), path.clone()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    }

    /// True while an agent run owns the timeline and the patch queue.
    pub fn task_running(&self) -> bool {
        self.lock_workspace()
            .map(|workspace| workspace.task.status == "running")
            .unwrap_or(false)
    }
}

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn load_chain(data_dir: &Path) -> ChainConfig {
    let path = data_dir.join("chain.json");
    if let Ok(text) = fs::read_to_string(path) {
        if let Ok(mut chain) = serde_json::from_str::<ChainConfig>(&text) {
            chain.merge_missing(&catalog().default_chain);
            if chain.validate().is_ok() {
                return chain;
            }
        }
    }
    let mut chain = ChainConfig::default_chain();
    chain.merge_missing(&catalog().default_chain);
    chain
}

/// The first recent project that still exists, most recent first. A folder
/// the user deleted or moved is skipped instead of aborting the restore.
fn pick_existing(recent: &[String]) -> Option<String> {
    recent.iter().find(|path| Path::new(path).is_dir()).cloned()
}

fn load_recent_workspaces(data_dir: &Path) -> Vec<String> {
    fs::read_to_string(data_dir.join("recent-workspaces.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

const BRIDGE_SETTINGS_FILE: &str = "bridge-settings.json";
const PREFERENCES_FILE: &str = "preferences.json";

fn load_preferences(data_dir: &Path) -> AppPreferences {
    fs::read_to_string(data_dir.join(PREFERENCES_FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn load_bridge_settings(data_dir: &Path) -> BridgeSettings {
    fs::read_to_string(data_dir.join(BRIDGE_SETTINGS_FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Folder name shown for a project path; the phone gets the same label the
/// window shows, never the full tree.
pub fn project_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or(path)
        .to_string()
}

fn load_custom_providers(data_dir: &Path) -> Vec<serde_json::Value> {
    fs::read_to_string(data_dir.join("custom-providers.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Providers a legacy keyring / memory install may still hold secrets for.
fn known_provider_ids(state: &AppState) -> Vec<String> {
    let providers = state.providers();
    providers
        .iter()
        .filter_map(|provider| provider["id"].as_str().map(ToOwned::to_owned))
        .collect()
}

impl AppState {
    /// Copies secrets saved by older builds (OS keyring / session memory) into the
    /// portable vault, so upgrading never asks for every key again.
    pub fn adopt_legacy_credentials(&self) {
        let mut pairs = Vec::new();
        for provider_id in known_provider_ids(self) {
            if let Ok(Some(secret)) = self.inner.legacy_credentials.get(&provider_id) {
                pairs.push((provider_id, secret));
            }
        }
        if pairs.is_empty() {
            return;
        }
        match self
            .inner
            .vault
            .adopt(pairs.iter().map(|(id, secret)| (id, secret)))
        {
            Ok(added) if added > 0 => {
                if let Ok(mut timeline) = self.lock_timeline() {
                    timeline.push(TimelineEntry::new(
                        "credentials",
                        "info",
                        format!("{added} saved key(s) migrated into credentials.vault"),
                    ));
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_most_recent_project_that_still_exists_is_the_one_restored() {
        let root = std::env::temp_dir().join(format!(
            "vektoris-restore-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let kept = root.join("kept");
        fs::create_dir_all(&kept).expect("temp dir");
        let recent = vec![
            root.join("apagado").to_string_lossy().to_string(),
            kept.to_string_lossy().to_string(),
        ];
        assert_eq!(
            pick_existing(&recent),
            Some(kept.to_string_lossy().to_string())
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// The Runtime tab writes through `set_allow_any_project`; a restart has
    /// to read that same file back, or the phone silently loses the setting.
    #[test]
    fn the_project_switch_setting_survives_a_restart() {
        let saved = BridgeSettings {
            allow_any_project: true,
        };
        let text = serde_json::to_string_pretty(&saved).expect("serializes");
        assert!(
            text.contains("allowAnyProject"),
            "camelCase on disk: {text}"
        );
        let read: BridgeSettings = serde_json::from_str(&text).expect("parses");
        assert!(read.allow_any_project);
        // A file from an older build without the field keeps the safe default.
        let fallback: BridgeSettings = serde_json::from_str("{}").expect("parses");
        assert!(!fallback.allow_any_project);
    }

    #[test]
    fn a_list_of_missing_projects_restores_nothing() {
        assert_eq!(
            pick_existing(&["/nao/existe/um".to_string(), "/nao/existe/dois".to_string()]),
            None
        );
        assert_eq!(pick_existing(&[]), None);
    }
}
