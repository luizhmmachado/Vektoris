//! Phase 2 core primitives shared by the Tauri shell and its tests.
//!
//! The crate is deliberately UI-free: it can be exercised with `cargo test -p
//! vektoris-core` on a headless machine.

pub mod chain;
pub mod cli;
pub mod credentials;
pub mod demo;
pub mod diff;
pub mod error;
pub mod patch;
pub mod session;
pub mod worktree;

pub use chain::{ChainConfig, ChainEntry};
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
pub use worktree::{capture_diff, discover_repo, RepoInfo, ShadowWorktree};
