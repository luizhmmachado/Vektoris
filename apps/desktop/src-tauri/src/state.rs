use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use chrono::{Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vektoris_core::chain::ChainConfig;
use vektoris_core::cli::PtyControl;
use vektoris_core::credentials::{CredentialStatus, CredentialStore, ResilientCredentialStore};
use vektoris_core::demo::create_demo_workspace;
use vektoris_core::patch::{PatchRecord, PatchStore};
use vektoris_core::worktree::{capture_diff, discover_repo, ShadowWorktree};

use crate::bridge::BridgeHub;
use crate::providers::catalog;

pub const EVENT_TIMELINE: &str = "vektoris://timeline";
pub const EVENT_PATCHES: &str = "vektoris://patches";
pub const EVENT_STATUS: &str = "vektoris://status";
pub const EVENT_AGENT_OUTPUT: &str = "vektoris://agent-output";
pub const EVENT_TOAST: &str = "vektoris://toast";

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
            goal: "Awaiting a task".to_string(),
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
    pub worktree_path: String,
    pub is_demo: bool,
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
}

#[derive(Debug, Clone)]
pub struct WorkspaceState {
    pub name: String,
    pub root: PathBuf,
    pub branch: String,
    pub shadow: Option<ShadowWorktree>,
    pub is_demo: bool,
    pub task: TaskView,
}

impl WorkspaceState {
    fn empty(data_dir: &Path) -> Self {
        Self {
            name: "Review workspace".to_string(),
            root: data_dir.to_path_buf(),
            branch: "main".to_string(),
            shadow: None,
            is_demo: true,
            task: TaskView::idle(),
        }
    }

    pub fn view(&self) -> WorkspaceView {
        WorkspaceView {
            name: self.name.clone(),
            root: self.root.to_string_lossy().to_string(),
            branch: self.branch.clone(),
            worktree_path: self
                .shadow
                .as_ref()
                .map(|shadow| shadow.path.to_string_lossy().to_string())
                .unwrap_or_default(),
            is_demo: self.is_demo,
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
    pub processes: Mutex<HashMap<String, PtyControl>>,
    pub timeline: Mutex<Vec<TimelineEntry>>,
    pub session_id: String,
    pub bridge: Arc<BridgeHub>,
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

        let inner = Inner {
            chain: Mutex::new(load_chain(&data_dir)),
            workspace: Mutex::new(WorkspaceState::empty(&data_dir)),
            patches: Mutex::new(PatchStore::new()),
            credentials: Arc::new(ResilientCredentialStore::new()),
            processes: Mutex::new(HashMap::new()),
            timeline: Mutex::new(Vec::new()),
            session_id: format!("0042-{}", &Uuid::new_v4().to_string()[..8]),
            data_dir,
            bridge: Arc::new(BridgeHub::new()),
        };

        Self {
            inner: Arc::new(inner),
        }
    }

    pub fn ensure_demo(&self) -> Result<BootstrapPayload, String> {
        let demo =
            create_demo_workspace(&self.inner.data_dir).map_err(|error| error.to_string())?;
        let shadow = ShadowWorktree::attach(&demo.root, &demo.shadow_path).ok();
        let repo = discover_repo(&demo.root).map_err(|error| error.to_string())?;

        let mut patches = self.lock_patches()?;
        *patches = PatchStore::new();
        let ids = patches
            .stage_unified_diff(&demo.diff, "Qwen3 Coder", Some("openrouter"), Some("0042"))
            .map_err(|error| error.to_string())?;

        let mut workspace = self.lock_workspace()?;
        workspace.name = "at-mail".to_string();
        workspace.root = demo.root.clone();
        workspace.branch = repo.branch;
        workspace.shadow = shadow;
        workspace.is_demo = true;
        workspace.task = TaskView {
            id: "0042".to_string(),
            goal: "Refactoring auth retry logic...".to_string(),
            status: "waiting_for_permission".to_string(),
            provider_id: Some("openrouter".to_string()),
            provider_name: Some("OpenRouter".to_string()),
            model: Some("Qwen3 Coder".to_string()),
            context_used: 42_128,
            context_limit: 128_000,
            started_at: (Utc::now() - Duration::minutes(3))
                .to_rfc3339_opts(SecondsFormat::Millis, true),
        };
        drop(workspace);
        drop(patches);

        let mut timeline = self.lock_timeline()?;
        timeline.clear();
        let base = Utc::now() - Duration::minutes(4);
        timeline.push(
            TimelineEntry::new("0042", "status", "Auth retry refactor queued")
                .with_provider("openrouter")
                .at(base),
        );
        timeline.push(
            TimelineEntry::new("0042", "handoff", "Gemini 2.5 Flash quota reached")
                .with_provider("google-ai-studio")
                .with_metadata(serde_json::json!({
                    "fromProviderId": "google-ai-studio",
                    "toProviderId": "openrouter",
                    "reason": "quota_exhausted"
                }))
                .at(base + Duration::seconds(72)),
        );
        timeline.push(
            TimelineEntry::new(
                "0042",
                "system",
                "Resumed on OpenRouter — 100% context retained",
            )
            .with_provider("openrouter")
            .at(base + Duration::seconds(75)),
        );
        timeline.push(
            TimelineEntry::new(
                "0042",
                "patch",
                format!("{ids_len} mutations staged", ids_len = ids.len()),
            )
            .with_metadata(serde_json::json!({ "patchCount": ids.len() }))
            .at(base + Duration::seconds(78)),
        );
        drop(timeline);

        self.bootstrap()
    }

    pub fn open_workspace(&self, path: &str) -> Result<BootstrapPayload, String> {
        let root = PathBuf::from(path);
        let repo = discover_repo(&root).map_err(|error| error.to_string())?;
        let name = repo
            .root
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
        let shadow = ShadowWorktree::create(&repo.root, &shadow_path, None)
            .map_err(|error| error.to_string())?;

        {
            let mut patches = self.lock_patches()?;
            *patches = PatchStore::new();
        }

        let mut workspace = self.lock_workspace()?;
        workspace.name = name;
        workspace.root = repo.root;
        workspace.branch = repo.branch;
        workspace.shadow = Some(shadow);
        workspace.is_demo = false;
        workspace.task = TaskView::idle();
        drop(workspace);

        let mut timeline = self.lock_timeline()?;
        timeline.clear();
        timeline.push(TimelineEntry::new("0000", "status", "Workspace opened"));
        drop(timeline);

        self.bootstrap()
    }

    pub fn bootstrap(&self) -> Result<BootstrapPayload, String> {
        let workspace = self.lock_workspace()?.view();
        let chain = self.lock_chain()?.clone();
        let patches = self.lock_patches()?.list().to_vec();
        let timeline = self.lock_timeline()?.clone();
        let providers = catalog().providers.clone();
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

    pub fn default_model_for(&self, provider_id: &str) -> Option<String> {
        catalog()
            .providers
            .iter()
            .find(|provider| provider["id"].as_str() == Some(provider_id))
            .and_then(|provider| provider["defaultModel"].as_str())
            .map(ToOwned::to_owned)
    }

    pub fn capture_shadow_diff(&self) -> Result<String, String> {
        let workspace = self.lock_workspace()?;
        let shadow = workspace
            .shadow
            .as_ref()
            .ok_or_else(|| "no shadow worktree is attached".to_string())?;
        capture_diff(&shadow.path).map_err(|error| error.to_string())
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
