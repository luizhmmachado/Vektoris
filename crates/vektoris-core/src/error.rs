use thiserror::Error;

pub type CoreResult<T> = Result<T, CoreError>;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("diff parse error on line {line}: {message}")]
    DiffParse { line: usize, message: String },

    #[error("hunk {hunk_id} does not match the target file (expected context at line {line})")]
    ContextMismatch { hunk_id: String, line: usize },

    #[error("hunk {hunk_id} is outside the bounds of the target file")]
    HunkOutOfBounds { hunk_id: String },

    #[error("patch {patch_id} is not approved")]
    PatchNotApproved { patch_id: String },

    #[error("patch {patch_id} has no approved hunks")]
    NoApprovedHunks { patch_id: String },

    #[error("patch {patch_id} cannot be undone: {reason}")]
    PatchNotUndoable { patch_id: String, reason: String },

    #[error("unknown patch {patch_id}")]
    UnknownPatch { patch_id: String },

    #[error("unknown hunk {hunk_id} in patch {patch_id}")]
    UnknownHunk { patch_id: String, hunk_id: String },

    #[error("git command failed: {command}: {stderr}")]
    Git { command: String, stderr: String },

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("invalid provider chain: {0}")]
    InvalidChain(String),

    #[error("credential store error: {0}")]
    Credential(String),

    #[error("cli error: {0}")]
    Cli(String),

    #[error("storage error: {0}")]
    Storage(String),

    #[error("unknown chat session {0}")]
    UnknownSession(String),
}
