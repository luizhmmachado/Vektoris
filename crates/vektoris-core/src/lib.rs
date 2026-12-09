//! Phase 2 core primitives shared by the Tauri shell and its tests.
//!
//! The crate is deliberately UI-free: it can be exercised with `cargo test -p
//! vektoris-core` on a headless machine.

pub mod chain;
pub mod cli;
pub mod cli_status;
pub mod commit;
pub mod credentials;
pub mod demo;
pub mod diff;
pub mod error;
pub mod patch;
pub mod portable;
pub mod session;
pub mod usage;
pub mod worktree;

pub use chain::{ChainConfig, ChainEntry};
pub use commit::{branch_slug, commit, current_branch, valid_branch, CoAuthor, CommitOutcome, CommitRequest};
pub use cli_status::{
    cli_status_spec, inspect_cli_connection, inspect_cli_connections, invalidate_cli_connection,
    invalidate_cli_connections, parse_status_output, probe_cli_connection, CliConnection,
    CliConnectionSource, CLI_PROVIDER_IDS,
};
pub use credentials::{
    CredentialStatus, CredentialStore, KeyringCredentialStore, MemoryCredentialStore,
    ResilientCredentialStore,
};
pub use demo::{create_demo_workspace, DemoWorkspace};
pub use diff::{
    apply_hunks, apply_hunks_selected, parse_unified_diff, ChangeType, DiffLine, DiffLineKind,
    FileDiff, Hunk,
};
pub use error::{CoreError, CoreResult};
pub use patch::{HunkDecision, PatchRecord, PatchStatus, PatchStore};
pub use session::{
    AttemptInput, AttemptRecord, NewSessionMessage, ProviderHealthRecord, SessionDetail,
    SessionMessage, SessionStore, SessionSummary,
};
pub use usage::{
    cli_backed_usage_providers, cli_usage_token, codex_base_url, fetch_usage, usage_endpoints,
    ProviderUsage, ProviderUsageWindow, UsageEndpoint, UsageKind, UsageSession, UsageToken,
};
pub use worktree::{capture_diff, discover_repo, RepoInfo, ShadowWorktree};
