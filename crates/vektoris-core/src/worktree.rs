use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub root: PathBuf,
    pub branch: String,
    pub head: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

pub(crate) fn git(cwd: &Path, args: &[&str]) -> CoreResult<GitOutput> {
    let output = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .map_err(|error| CoreError::Git {
            command: format!("git {}", args.join(" ")),
            stderr: error.to_string(),
        })?;

    Ok(GitOutput {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
    })
}

pub(crate) fn git_ok(cwd: &Path, args: &[&str]) -> CoreResult<String> {
    let output = git(cwd, args)?;
    if !output.success {
        return Err(CoreError::Git {
            command: format!("git {}", args.join(" ")),
            stderr: output.stderr.trim().to_string(),
        });
    }
    Ok(output.stdout)
}

/// Clears git's administration entry for a worktree path whose directory is
/// gone, so `worktree add` can reuse the same path.
fn clear_worktree_registration(repo_root: &Path, path: &Path) {
    let path_string = path.to_string_lossy().to_string();
    let _ = git(repo_root, &["worktree", "unlock", &path_string]);
    let _ = git(
        repo_root,
        &["worktree", "remove", "--force", "--force", &path_string],
    );
    let _ = git(repo_root, &["worktree", "prune"]);
}

pub fn discover_repo(path: &Path) -> CoreResult<RepoInfo> {
    let root = git_ok(path, &["rev-parse", "--show-toplevel"])?;
    let root = PathBuf::from(root.trim());
    let branch = git_ok(&root, &["branch", "--show-current"]).unwrap_or_default();
    let head = git_ok(&root, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();
    let status = git_ok(&root, &["status", "--short"]).unwrap_or_default();
    Ok(RepoInfo {
        root,
        branch: if branch.trim().is_empty() {
            "HEAD".to_string()
        } else {
            branch.trim().to_string()
        },
        head: head.trim().to_string(),
        status,
    })
}

#[derive(Debug, Clone)]
pub struct ShadowWorktree {
    pub repo_root: PathBuf,
    pub path: PathBuf,
    pub base_ref: String,
}

impl ShadowWorktree {
    pub fn create(repo_root: &Path, path: &Path, base_ref: Option<&str>) -> CoreResult<Self> {
        let repo = discover_repo(repo_root)?;
        if path.exists() {
            return Err(CoreError::Git {
                command: format!("git worktree add {}", path.display()),
                stderr: "worktree path already exists".to_string(),
            });
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }

        let base_ref = base_ref.unwrap_or("HEAD").to_string();
        let path_string = path.to_string_lossy().to_string();
        clear_worktree_registration(&repo.root, path);
        let mut added = git(
            &repo.root,
            &["worktree", "add", "--detach", &path_string, &base_ref],
        )?;
        if !added.success {
            clear_worktree_registration(&repo.root, path);
            added = git(
                &repo.root,
                &["worktree", "add", "--detach", &path_string, &base_ref],
            )?;
        }
        if !added.success {
            return Err(CoreError::Git {
                command: format!("git worktree add {}", path.display()),
                stderr: added.stderr.trim().to_string(),
            });
        }

        let _ = git(path, &["config", "user.name", "Vektoris"]);
        let _ = git(path, &["config", "user.email", "vektoris@localhost"]);

        Ok(Self {
            repo_root: repo.root,
            path: path.to_path_buf(),
            base_ref,
        })
    }

    /// Re-attaches to an existing worktree created by a previous app session.
    pub fn attach(repo_root: &Path, path: &Path) -> CoreResult<Self> {
        let repo = discover_repo(repo_root)?;
        if !path.exists() {
            return Err(CoreError::Git {
                command: format!("git worktree attach {}", path.display()),
                stderr: "worktree path does not exist".to_string(),
            });
        }
        let base_ref = git_ok(path, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();
        Ok(Self {
            repo_root: repo.root,
            path: path.to_path_buf(),
            base_ref: if base_ref.trim().is_empty() {
                "HEAD".to_string()
            } else {
                base_ref.trim().to_string()
            },
        })
    }

    pub fn reset(&self) -> CoreResult<()> {
        git_ok(&self.path, &["reset", "--hard", "HEAD"])?;
        git_ok(&self.path, &["clean", "-fd"])?;
        Ok(())
    }

    /// Captures all working-tree changes, including new untracked files, as a
    /// unified diff. Intent-to-add is cleared immediately so the worktree stays
    /// as the agent left it.
    pub fn capture_diff(&self) -> CoreResult<String> {
        let _ = git(&self.path, &["add", "-N", "--", "."]);
        let diff = git_ok(
            &self.path,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--unified=3",
                "--src-prefix=a/",
                "--dst-prefix=b/",
            ],
        )?;
        let _ = git(&self.path, &["reset"]);
        Ok(diff)
    }

    /// Rebuilds the shadow worktree from the real workspace after approved
    /// patches are written, then commits that state as the new diff baseline.
    /// This keeps review/apply semantics intact while preventing the next CLI
    /// run from re-proposing changes that were already accepted.
    pub fn sync_applied_files(&self, files: &[String]) -> CoreResult<String> {
        self.reset()?;
        for file in files {
            let relative = Path::new(file);
            if relative.is_absolute()
                || relative
                    .components()
                    .any(|component| matches!(component, std::path::Component::ParentDir))
            {
                return Err(CoreError::Git {
                    command: "sync shadow worktree".to_string(),
                    stderr: format!("refusing to copy an unsafe path: {file}"),
                });
            }
            let source = self.repo_root.join(relative);
            let target = self.path.join(relative);
            if source.is_file() {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::copy(&source, &target)?;
            } else if target.exists() {
                fs::remove_file(&target)?;
            }
        }
        git_ok(&self.path, &["add", "-A"])?;
        let staged = git(&self.path, &["diff", "--cached", "--quiet"])?;
        if !staged.success {
            git_ok(
                &self.path,
                &[
                    "-c",
                    "user.name=Vektoris",
                    "-c",
                    "user.email=vektoris@localhost",
                    "commit",
                    "--no-verify",
                    "-m",
                    "vektoris: sync applied patches",
                ],
            )?;
        }
        Ok(git_ok(&self.path, &["rev-parse", "--short", "HEAD"])
            .unwrap_or_default()
            .trim()
            .to_string())
    }

    pub fn changed_files(&self) -> CoreResult<Vec<String>> {
        let output = git_ok(&self.path, &["status", "--porcelain"])?;
        Ok(output
            .lines()
            .filter_map(|line| {
                let path = line.get(3..)?.trim();
                if path.is_empty() {
                    None
                } else {
                    Some(path.to_string())
                }
            })
            .collect())
    }

    pub fn remove(self) -> CoreResult<()> {
        let path_string = self.path.to_string_lossy().to_string();
        let result = git(
            &self.repo_root,
            &["worktree", "remove", "--force", "--force", &path_string],
        )?;
        if !result.success && self.path.exists() {
            fs::remove_dir_all(&self.path)?;
        }
        let _ = git(&self.repo_root, &["worktree", "prune"]);
        Ok(())
    }
}

/// Convenience wrapper used by the desktop shell after a CLI agent finishes.
pub fn capture_diff(worktree: &Path) -> CoreResult<String> {
    let repo = discover_repo(worktree)?;
    let shadow = ShadowWorktree {
        repo_root: repo.root,
        path: worktree.to_path_buf(),
        base_ref: "HEAD".to_string(),
    };
    shadow.capture_diff()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path();
        git_ok(path, &["init"]).expect("git init");
        git_ok(path, &["checkout", "-b", "main"]).expect("branch");
        git_ok(path, &["config", "user.name", "Test"]).expect("config name");
        git_ok(path, &["config", "user.email", "test@example.com"]).expect("config email");
        fs::write(path.join("README.md"), "hello\n").expect("write");
        git_ok(path, &["add", "."]).expect("add");
        git_ok(path, &["commit", "-m", "initial"]).expect("commit");
        dir
    }

    #[test]
    fn discovers_repository_metadata() {
        let repo = init_repo();
        let info = discover_repo(repo.path()).expect("discover");
        assert_eq!(info.branch, "main");
        assert!(!info.head.is_empty());
        assert!(info.status.is_empty());
        assert_eq!(info.root, repo.path().canonicalize().expect("canonical"));
    }

    #[test]
    fn creates_a_shadow_worktree_without_touching_the_main_tree() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("worktree parent");
        let shadow_path = parent.path().join("shadow");

        let shadow = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");
        fs::write(shadow.path.join("README.md"), "hello\nshadow\n").expect("write");
        fs::write(shadow.path.join("new-file.ts"), "export const x = 1;\n").expect("write new");

        let diff = shadow.capture_diff().expect("diff");
        assert!(diff.contains("diff --git a/README.md b/README.md"));
        assert!(diff.contains("+shadow"));
        assert!(diff.contains("new-file.ts"));

        assert_eq!(
            fs::read_to_string(repo.path().join("README.md")).expect("read main"),
            "hello\n"
        );
        assert!(!repo.path().join("new-file.ts").exists());

        shadow.remove().expect("remove");
        assert!(!shadow_path.exists());
    }

    #[test]
    fn reset_restores_the_shadow_tree() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("worktree parent");
        let shadow_path = parent.path().join("shadow");
        let shadow = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");

        fs::write(shadow.path.join("README.md"), "changed\n").expect("write");
        assert_eq!(shadow.changed_files().expect("status"), vec!["README.md"]);
        shadow.reset().expect("reset");
        assert_eq!(
            fs::read_to_string(shadow.path.join("README.md")).expect("read"),
            "hello\n"
        );
        shadow.remove().expect("remove");
    }

    #[test]
    fn syncs_applied_files_and_moves_the_diff_baseline() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("worktree parent");
        let shadow_path = parent.path().join("shadow");
        let shadow = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");

        fs::write(shadow.path.join("README.md"), "hello\nagent draft\n").expect("shadow write");
        assert!(!shadow.capture_diff().expect("draft diff").is_empty());

        fs::write(repo.path().join("README.md"), "hello\napproved\n").expect("apply");
        let base = shadow
            .sync_applied_files(&["README.md".to_string()])
            .expect("sync");
        assert!(!base.is_empty());
        assert_eq!(
            fs::read_to_string(shadow.path.join("README.md")).expect("shadow read"),
            "hello\napproved\n"
        );
        assert!(shadow.capture_diff().expect("clean diff").is_empty());
        assert_eq!(
            base,
            git_ok(&shadow.path, &["rev-parse", "--short", "HEAD"])
                .expect("head")
                .trim()
        );

        fs::write(shadow.path.join("README.md"), "hello\napproved\nnext\n").expect("next edit");
        let next = shadow.capture_diff().expect("next diff");
        assert!(next.contains("+next"));
        assert!(!next.contains("agent draft"));

        shadow.remove().expect("remove");
    }

    #[test]
    fn rejects_an_existing_worktree_path() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("parent");
        let shadow_path = parent.path().join("shadow");
        let shadow = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");
        let second = ShadowWorktree::create(repo.path(), &shadow_path, None);
        assert!(second.is_err());
        shadow.remove().expect("remove");
    }

    #[test]
    fn recreates_a_worktree_after_its_directory_is_deleted() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("parent");
        let shadow_path = parent.path().join("shadow");
        ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");
        fs::remove_dir_all(&shadow_path).expect("remove dir");

        let recreated = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("recreate");
        assert!(shadow_path.join(".git").exists());
        recreated.remove().expect("remove");
    }

    #[test]
    fn recreates_a_worktree_after_its_registration_is_locked() {
        let repo = init_repo();
        let parent = tempfile::tempdir().expect("parent");
        let shadow_path = parent.path().join("shadow");
        ShadowWorktree::create(repo.path(), &shadow_path, None).expect("create");
        git_ok(
            repo.path(),
            &["worktree", "lock", &shadow_path.to_string_lossy()],
        )
        .expect("lock");
        fs::remove_dir_all(&shadow_path).expect("remove dir");

        let recreated = ShadowWorktree::create(repo.path(), &shadow_path, None).expect("recreate");
        assert!(shadow_path.join(".git").exists());
        recreated.remove().expect("remove");
    }
}
