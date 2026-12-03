use std::fs;
use std::path::{Path, PathBuf};

use crate::error::CoreResult;
use crate::worktree::{git, git_ok, ShadowWorktree};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DemoWorkspace {
    pub root: PathBuf,
    pub shadow_path: PathBuf,
    pub diff: String,
}

/// Builds a real git repository (not a mock) and a real shadow worktree that
/// contains four staged changes. The main workspace stays untouched until the
/// user approves a patch.
pub fn create_demo_workspace(data_dir: &Path) -> CoreResult<DemoWorkspace> {
    let root = data_dir.join("demo-workspace");
    fs::create_dir_all(&root)?;

    if !root.join(".git").exists() {
        git_ok(&root, &["init"])?;
        git_ok(&root, &["checkout", "-b", "main"])?;
        git_ok(&root, &["config", "user.name", "Vektoris Demo"])?;
        git_ok(&root, &["config", "user.email", "demo@vektoris.local"])?;
        write_base_files(&root)?;
        git_ok(&root, &["add", "."])?;
        git_ok(&root, &["commit", "-m", "Initial demo workspace"])?;
    } else {
        let _ = git(&root, &["reset", "--hard", "HEAD"]);
        let _ = git(&root, &["clean", "-fd"]);
        write_base_files(&root)?;
        let _ = git(&root, &["add", "."]);
        let _ = git(&root, &["commit", "-m", "Reset demo workspace"]);
    }

    let shadow_path = data_dir.join("worktrees").join("demo-shadow");
    if shadow_path.exists() {
        let _ = git(
            &root,
            &[
                "worktree",
                "remove",
                "--force",
                shadow_path.to_string_lossy().as_ref(),
            ],
        );
        let _ = fs::remove_dir_all(&shadow_path);
    }
    let _ = git(&root, &["worktree", "prune"]);

    let shadow = ShadowWorktree::create(&root, &shadow_path, None)?;
    write_changed_files(&shadow.path)?;
    let diff = shadow.capture_diff()?;

    Ok(DemoWorkspace {
        root,
        shadow_path,
        diff,
    })
}

fn write_base_files(root: &Path) -> CoreResult<()> {
    write_file(root, "src/auth/session.ts", SESSION_BASE)?;
    write_file(root, "src/lib/retry.ts", RETRY_BASE)?;
    write_file(root, "src/components/DiffView.tsx", DIFF_VIEW_BASE)?;
    write_file(root, "tests/auth/session.test.ts", TEST_BASE)?;
    write_file(
        root,
        "package.json",
        "{\n  \"name\": \"demo-auth-app\",\n  \"private\": true,\n  \"type\": \"module\"\n}\n",
    )?;
    Ok(())
}

fn write_changed_files(root: &Path) -> CoreResult<()> {
    write_file(root, "src/auth/session.ts", SESSION_CHANGED)?;
    write_file(root, "src/lib/retry.ts", RETRY_CHANGED)?;
    write_file(root, "src/components/DiffView.tsx", DIFF_VIEW_CHANGED)?;
    write_file(root, "tests/auth/session.test.ts", TEST_CHANGED)?;
    Ok(())
}

fn write_file(root: &Path, relative: &str, content: &str) -> CoreResult<()> {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content)?;
    Ok(())
}

const SESSION_BASE: &str = r#"import { fetchSession } from './client';
import type { Session } from './types';

export async function refreshSession(
  sessionId: string,
): Promise<Session> {
  return await fetchSession(sessionId);
}
"#;

const SESSION_CHANGED: &str = r#"import { fetchSession } from './client';
import type { Session } from './types';
import { isTransient, withRetry } from '../lib/retry';

export async function refreshSession(
  sessionId: string,
): Promise<Session> {
  return withRetry(() => fetchSession(sessionId), {
    attempts: 3,
    backoffMs: 250,
    shouldRetry: isTransient,
  });
}
"#;

const RETRY_BASE: &str = r#"export type RetryOptions = {
  attempts: number;
};

export function withRetry<T>(fn: () => Promise<T>, _options: RetryOptions): Promise<T> {
  return fn();
}

export function isTransient(status: number) {
  return status >= 500;
}
"#;

const RETRY_CHANGED: &str = r#"export type RetryOptions = {
  attempts: number;
  backoffMs: number;
  shouldRetry: (status: number) => boolean;
};

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === options.attempts) break;
      await new Promise((resolve) => setTimeout(resolve, options.backoffMs * attempt));
    }
  }
  throw lastError;
}

export function isTransient(status: number) {
  return status === 408 ||
    status === 429 ||
    (status >= 500 && status < 600);
}
"#;

const DIFF_VIEW_BASE: &str = r#"import type { Hunk } from '../types';

export function DiffView({ hunks }: { hunks: Hunk[] }) {
  return (
    <div className="diff">
      {hunks.map((hunk) => (
        <pre key={hunk.id}>{hunk.header}</pre>
      ))}
    </div>
  );
}
"#;

const DIFF_VIEW_CHANGED: &str = r#"import type { Hunk } from '../types';

type DiffViewProperties = {
  hunks: Hunk[];
  onApprove: (hunkId: string) => void;
  onDeny: (hunkId: string) => void;
};

export function DiffView({ hunks, onApprove, onDeny }: DiffViewProperties) {
  return (
    <div className="diff">
      {hunks.map((hunk) => (
        <section key={hunk.id}>
          <header>
            <pre>{hunk.header}</pre>
            <button type="button" onClick={() => onDeny(hunk.id)}>Deny</button>
            <button type="button" onClick={() => onApprove(hunk.id)}>Approve</button>
          </header>
          <pre>{hunk.lines.map((line) => line.content).join('\n')}</pre>
        </section>
      ))}
    </div>
  );
}
"#;

const TEST_BASE: &str = r#"import { expect, test } from 'vitest';
import { refreshSession } from '../../src/auth/session';

test('refreshes a session', async () => {
  const session = await refreshSession('session-1');
  expect(session.id).toBe('session-1');
});
"#;

const TEST_CHANGED: &str = r#"import { expect, test } from 'vitest';
import { refreshSession } from '../../src/auth/session';

test('refreshes a session', async () => {
  const session = await refreshSession('session-1');
  expect(session.id).toBe('session-1');
});

test('retries transient failures', async () => {
  let attempts = 0;
  const fetchSession = async () => {
    attempts += 1;
    if (attempts < 3) throw new Error('transient');
    return { id: 'session-1' };
  };
  const session = await refreshSession('session-1', fetchSession);
  expect(attempts).toBe(3);
  expect(session.id).toBe('session-1');
});
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::parse_unified_diff;
    use crate::patch::{PatchStatus, PatchStore};

    #[test]
    fn creates_a_real_repository_with_four_reviewable_patches() {
        let dir = tempfile::tempdir().expect("tempdir");
        let demo = create_demo_workspace(dir.path()).expect("demo");

        assert!(demo.root.join(".git").exists());
        assert!(demo.shadow_path.exists());
        assert!(!demo.diff.is_empty());

        let files = parse_unified_diff(&demo.diff).expect("diff");
        assert_eq!(files.len(), 4);
        let paths: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
        assert!(paths.contains(&"src/auth/session.ts"));
        assert!(paths.contains(&"src/lib/retry.ts"));
        assert!(paths.contains(&"src/components/DiffView.tsx"));
        assert!(paths.contains(&"tests/auth/session.test.ts"));
    }

    #[test]
    fn main_workspace_is_untouched_until_a_patch_is_applied() {
        let dir = tempfile::tempdir().expect("tempdir");
        let demo = create_demo_workspace(dir.path()).expect("demo");

        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(
                &demo.diff,
                "Qwen3 Coder",
                Some("openrouter"),
                Some("task_1"),
            )
            .expect("stage");
        assert_eq!(ids.len(), 4);

        let session_path = demo.root.join("src/auth/session.ts");
        assert!(!fs::read_to_string(&session_path)
            .expect("read main")
            .contains("withRetry"));

        let session_patch = ids.iter().find(|id| {
            store
                .get(id)
                .map(|patch| patch.file_path == "src/auth/session.ts")
                .unwrap_or(false)
        });
        store
            .decide_patch(
                session_patch.expect("session patch"),
                PatchStatus::Approved,
                None,
            )
            .expect("approve");
        store
            .apply_patch(session_patch.expect("session patch"), &demo.root)
            .expect("apply");

        assert!(fs::read_to_string(&session_path)
            .expect("read main")
            .contains("withRetry"));
    }
}
