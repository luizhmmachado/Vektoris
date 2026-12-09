use std::fs;
use std::path::{Component, Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::diff::{
    apply_hunks_selected, hunks_already_applied, parse_unified_diff, ChangeType, FileDiff, Hunk,
};
use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PatchStatus {
    Pending,
    Approved,
    Denied,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HunkDecision {
    Pending,
    Approved,
    Denied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HunkDecisionEntry {
    pub hunk_id: String,
    pub decision: HunkDecision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchRecord {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub file_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub change_type: ChangeType,
    pub status: PatchStatus,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<Hunk>,
    pub unified_diff: String,
    pub generated_by_model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    pub timestamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejection_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_at: Option<String>,
    pub hunk_decisions: Vec<HunkDecisionEntry>,
}

impl PatchRecord {
    pub fn decision_for(&self, hunk_id: &str) -> Option<HunkDecision> {
        self.hunk_decisions
            .iter()
            .find(|entry| entry.hunk_id == hunk_id)
            .map(|entry| entry.decision)
    }

    pub fn approved_hunks(&self) -> Vec<&Hunk> {
        self.hunks
            .iter()
            .filter(|hunk| self.decision_for(&hunk.id) == Some(HunkDecision::Approved))
            .collect()
    }

    pub fn selected_hunks(&self) -> Vec<&Hunk> {
        let approved = self.approved_hunks();
        if !approved.is_empty() {
            return approved;
        }
        if self.status == PatchStatus::Approved {
            return self.hunks.iter().collect();
        }
        Vec::new()
    }

    pub fn is_applied(&self) -> bool {
        self.applied_at.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub patch_id: String,
    pub file_path: String,
    pub applied_hunks: usize,
    pub bytes_written: usize,
    pub applied_at: String,
}

/// What the workspace looked like before a patch was written, so the user can
/// take a change back without opening a terminal.
#[derive(Debug, Clone)]
struct UndoRecord {
    patch_id: String,
    file_path: String,
    /// `None` when the patch created the file.
    before: Option<String>,
    /// What the patch wrote; an undo refuses to clobber a later edit.
    after: Option<String>,
}

#[derive(Debug, Default)]
pub struct PatchStore {
    patches: Vec<PatchRecord>,
    /// Deliberately not serialized: a snapshot is only useful while the store
    /// that produced it is alive, which is exactly one app session.
    undo: Vec<UndoRecord>,
    next_id: u64,
}

impl PatchStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn list(&self) -> &[PatchRecord] {
        &self.patches
    }

    pub fn pending(&self) -> Vec<&PatchRecord> {
        self.patches
            .iter()
            .filter(|patch| patch.status == PatchStatus::Pending && patch.applied_at.is_none())
            .collect()
    }

    pub fn get(&self, patch_id: &str) -> Option<&PatchRecord> {
        self.patches.iter().find(|patch| patch.id == patch_id)
    }

    pub fn get_mut(&mut self, patch_id: &str) -> Option<&mut PatchRecord> {
        self.patches.iter_mut().find(|patch| patch.id == patch_id)
    }

    pub fn require(&self, patch_id: &str) -> CoreResult<&PatchRecord> {
        self.get(patch_id).ok_or_else(|| CoreError::UnknownPatch {
            patch_id: patch_id.to_string(),
        })
    }

    pub fn stage_unified_diff(
        &mut self,
        unified_diff: &str,
        generated_by_model: &str,
        provider_id: Option<&str>,
        task_id: Option<&str>,
    ) -> CoreResult<Vec<String>> {
        let files = parse_unified_diff(unified_diff)?;
        let mut ids = Vec::with_capacity(files.len());
        for file in files {
            if file.is_binary() {
                continue;
            }
            let id = self.stage_file(file, generated_by_model, provider_id, task_id)?;
            ids.push(id);
        }
        Ok(ids)
    }

    pub fn stage_file(
        &mut self,
        mut file: FileDiff,
        generated_by_model: &str,
        provider_id: Option<&str>,
        task_id: Option<&str>,
    ) -> CoreResult<String> {
        self.next_id += 1;
        let id = format!("patch_{}", self.next_id);
        for (index, hunk) in file.hunks.iter_mut().enumerate() {
            hunk.id = format!("{id}_hunk_{index}");
        }

        let hunk_decisions = file
            .hunks
            .iter()
            .map(|hunk| HunkDecisionEntry {
                hunk_id: hunk.id.clone(),
                decision: HunkDecision::Pending,
            })
            .collect();

        let record = PatchRecord {
            id: id.clone(),
            task_id: task_id.map(ToOwned::to_owned),
            file_path: file.path,
            old_path: (file.old_path != file.new_path && !file.old_path.is_empty())
                .then_some(file.old_path),
            change_type: file.change_type,
            status: PatchStatus::Pending,
            additions: file.additions,
            deletions: file.deletions,
            hunks: file.hunks,
            unified_diff: file.unified_diff,
            generated_by_model: generated_by_model.to_string(),
            provider_id: provider_id.map(ToOwned::to_owned),
            timestamp: now_rfc3339(),
            rejection_reason: None,
            applied_at: None,
            hunk_decisions,
        };
        self.patches.push(record);
        Ok(id)
    }

    pub fn decide_hunk(
        &mut self,
        patch_id: &str,
        hunk_id: &str,
        decision: HunkDecision,
    ) -> CoreResult<&PatchRecord> {
        let patch = self
            .patches
            .iter_mut()
            .find(|patch| patch.id == patch_id)
            .ok_or_else(|| CoreError::UnknownPatch {
                patch_id: patch_id.to_string(),
            })?;

        if !patch.hunks.iter().any(|hunk| hunk.id == hunk_id) {
            return Err(CoreError::UnknownHunk {
                patch_id: patch_id.to_string(),
                hunk_id: hunk_id.to_string(),
            });
        }

        if let Some(entry) = patch
            .hunk_decisions
            .iter_mut()
            .find(|entry| entry.hunk_id == hunk_id)
        {
            entry.decision = decision;
        }

        let approved = patch
            .hunk_decisions
            .iter()
            .filter(|entry| entry.decision == HunkDecision::Approved)
            .count();
        let denied = patch
            .hunk_decisions
            .iter()
            .filter(|entry| entry.decision == HunkDecision::Denied)
            .count();

        patch.status = if approved == patch.hunk_decisions.len() {
            PatchStatus::Approved
        } else if denied == patch.hunk_decisions.len() {
            PatchStatus::Denied
        } else {
            PatchStatus::Pending
        };

        Ok(patch)
    }

    pub fn decide_patch(
        &mut self,
        patch_id: &str,
        status: PatchStatus,
        reason: Option<&str>,
    ) -> CoreResult<&PatchRecord> {
        let decision = match status {
            PatchStatus::Approved => HunkDecision::Approved,
            PatchStatus::Denied => HunkDecision::Denied,
            PatchStatus::Pending => HunkDecision::Pending,
        };

        let patch = self
            .patches
            .iter_mut()
            .find(|patch| patch.id == patch_id)
            .ok_or_else(|| CoreError::UnknownPatch {
                patch_id: patch_id.to_string(),
            })?;

        patch.status = status;
        patch.rejection_reason = match status {
            PatchStatus::Denied => reason.map(ToOwned::to_owned),
            _ => None,
        };
        for entry in &mut patch.hunk_decisions {
            entry.decision = decision;
        }

        Ok(patch)
    }

    pub fn approve_all(&mut self) -> usize {
        let mut count = 0;
        for patch in &mut self.patches {
            if patch.applied_at.is_some() || patch.status == PatchStatus::Denied {
                continue;
            }
            patch.status = PatchStatus::Approved;
            for entry in &mut patch.hunk_decisions {
                entry.decision = HunkDecision::Approved;
            }
            count += 1;
        }
        count
    }

    pub fn apply_patch(
        &mut self,
        patch_id: &str,
        workspace_root: &Path,
    ) -> CoreResult<ApplyOutcome> {
        let patch = self.require(patch_id)?.clone();

        if patch.status == PatchStatus::Denied {
            return Err(CoreError::PatchNotApproved {
                patch_id: patch_id.to_string(),
            });
        }

        // Re-applying an accepted patch must never touch the file again: the change is
        // already there, so the hunks can no longer match their pre-image context.
        if let Some(applied_at) = patch.applied_at.clone() {
            return Ok(ApplyOutcome {
                patch_id: patch_id.to_string(),
                file_path: patch.file_path,
                applied_hunks: 0,
                bytes_written: 0,
                applied_at,
            });
        }

        let selected_ids: Vec<String> = patch
            .selected_hunks()
            .into_iter()
            .map(|hunk| hunk.id.clone())
            .collect();
        if selected_ids.is_empty() {
            return Err(CoreError::NoApprovedHunks {
                patch_id: patch_id.to_string(),
            });
        }

        let target = safe_join(workspace_root, &patch.file_path)?;
        let existed_before = target.exists();
        let existing = if existed_before {
            fs::read_to_string(&target)?
        } else {
            String::new()
        };
        let already_applied = |hunk: &Hunk| selected_ids.contains(&hunk.id);
        let mark_applied = |store: &mut PatchStore, hunks: usize| -> CoreResult<ApplyOutcome> {
            let applied_at = now_rfc3339();
            let patch_mut = store.get_mut(patch_id).expect("patch exists");
            patch_mut.applied_at = Some(applied_at.clone());
            Ok(ApplyOutcome {
                patch_id: patch_id.to_string(),
                file_path: patch.file_path.clone(),
                applied_hunks: hunks,
                bytes_written: 0,
                applied_at,
            })
        };

        if patch.change_type == ChangeType::Deleted {
            if existed_before {
                apply_hunks_selected(&existing, &patch.hunks, already_applied)?;
                fs::remove_file(&target)?;
                self.remember_undo(patch_id, &patch.file_path, Some(existing), None);
                return mark_applied(self, selected_ids.len());
            }
            // The file is gone already: the deletion this patch asks for happened.
            return mark_applied(self, 0);
        }

        let updated = match apply_hunks_selected(&existing, &patch.hunks, already_applied) {
            Ok(updated) => updated,
            Err(_) if hunks_already_applied(&existing, &patch.hunks, already_applied) => {
                // A duplicate/stale patch for a change the workspace already has: accept
                // it instead of failing on the vanished pre-image context.
                return mark_applied(self, 0);
            }
            Err(error) => return Err(error),
        };

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        atomic_write(&target, updated.as_bytes())?;
        self.remember_undo(
            patch_id,
            &patch.file_path,
            existed_before.then(|| existing.clone()),
            Some(updated.clone()),
        );

        let applied_at = now_rfc3339();
        let patch_mut = self.get_mut(patch_id).expect("patch exists");
        patch_mut.applied_at = Some(applied_at.clone());

        Ok(ApplyOutcome {
            patch_id: patch_id.to_string(),
            file_path: patch.file_path,
            applied_hunks: selected_ids.len(),
            bytes_written: updated.len(),
            applied_at,
        })
    }

    /// Keeps the pre-image of the file a patch is about to overwrite.
    fn remember_undo(
        &mut self,
        patch_id: &str,
        file_path: &str,
        before: Option<String>,
        after: Option<String>,
    ) {
        self.undo.retain(|record| record.patch_id != patch_id);
        self.undo.push(UndoRecord {
            patch_id: patch_id.to_string(),
            file_path: file_path.to_string(),
            before,
            after,
        });
    }

    /// Restores the file the way it was before this patch, and only when the
    /// file still holds exactly what the patch wrote.
    pub fn undo_patch(
        &mut self,
        patch_id: &str,
        workspace_root: &Path,
    ) -> CoreResult<ApplyOutcome> {
        let patch = self.require(patch_id)?.clone();
        if patch.applied_at.is_none() {
            return Err(CoreError::PatchNotUndoable {
                patch_id: patch_id.to_string(),
                reason: "esse patch nunca foi aplicado".to_string(),
            });
        }
        let record = self
            .undo
            .iter()
            .find(|record| record.patch_id == patch_id)
            .cloned()
            .ok_or_else(|| CoreError::PatchNotUndoable {
                patch_id: patch_id.to_string(),
                reason: "o snapshot desta alteração não está mais disponível; reinicie o app"
                    .to_string(),
            })?;

        let target = safe_join(workspace_root, &record.file_path)?;
        let current = if target.exists() {
            Some(fs::read_to_string(&target)?)
        } else {
            None
        };
        if current != record.after {
            return Err(CoreError::PatchNotUndoable {
                patch_id: patch_id.to_string(),
                reason: format!(
                    "{} mudou depois do patch; revise o diff antes de desfazer",
                    record.file_path
                ),
            });
        }

        let restored_len = record.before.as_ref().map(String::len).unwrap_or(0);
        match record.before.as_ref() {
            Some(before) => {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                atomic_write(&target, before.as_bytes())?;
            }
            None => {
                if target.exists() {
                    fs::remove_file(&target)?;
                }
            }
        }

        self.undo.retain(|record| record.patch_id != patch_id);
        let patch_mut = self.get_mut(patch_id).expect("patch exists");
        patch_mut.applied_at = None;
        let hunks = patch_mut.hunk_decisions.len();
        Ok(ApplyOutcome {
            patch_id: patch_id.to_string(),
            file_path: patch.file_path,
            applied_hunks: hunks,
            bytes_written: restored_len,
            applied_at: now_rfc3339(),
        })
    }

    pub fn apply_all_approved(&mut self, workspace_root: &Path) -> CoreResult<Vec<ApplyOutcome>> {
        let ids: Vec<String> = self
            .patches
            .iter()
            .filter(|patch| {
                patch.applied_at.is_none()
                    && patch.status != PatchStatus::Denied
                    && !patch.selected_hunks().is_empty()
            })
            .map(|patch| patch.id.clone())
            .collect();

        let mut outcomes = Vec::with_capacity(ids.len());
        for id in ids {
            outcomes.push(self.apply_patch(&id, workspace_root)?);
        }
        Ok(outcomes)
    }
}

fn safe_join(root: &Path, relative: &str) -> CoreResult<PathBuf> {
    let candidate = Path::new(relative);
    if candidate.is_absolute() {
        return Err(CoreError::InvalidChain(
            "absolute patch paths are not allowed".to_string(),
        ));
    }
    for component in candidate.components() {
        if matches!(component, Component::ParentDir | Component::Prefix(_)) {
            return Err(CoreError::InvalidChain(
                "patch paths must not escape the workspace".to_string(),
            ));
        }
    }
    Ok(root.join(candidate))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    let parent = path.parent().ok_or_else(|| {
        CoreError::InvalidChain("target file has no parent directory".to_string())
    })?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| CoreError::InvalidChain("target file has no name".to_string()))?;
    let temp = parent.join(format!(".{file_name}.vektoris.tmp"));
    fs::write(&temp, bytes)?;
    fs::rename(&temp, path)?;
    Ok(())
}

pub fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = r#"--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,3 @@
 one
-two
+TWO
 three
@@ -10,3 +10,3 @@
 ten
-eleven
+ELEVEN
 twelve
"#;

    fn original() -> &'static str {
        "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n"
    }

    #[test]
    fn stages_and_applies_only_approved_hunks() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "qwen3-coder:free", Some("openrouter"), Some("task_1"))
            .expect("stage");
        assert_eq!(ids.len(), 1);
        let patch_id = &ids[0];

        let patch = store.get(patch_id).expect("patch");
        assert_eq!(patch.hunks.len(), 2);
        assert_eq!(patch.status, PatchStatus::Pending);

        let second_hunk = patch.hunks[1].id.clone();
        store
            .decide_hunk(patch_id, &second_hunk, HunkDecision::Approved)
            .expect("approve hunk");

        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("file.txt"), original()).expect("write");
        let outcome = store.apply_patch(patch_id, dir.path()).expect("apply");
        assert_eq!(outcome.applied_hunks, 1);
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).expect("read"),
            "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n"
        );
    }

    #[test]
    fn approving_the_patch_applies_every_hunk() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        let patch_id = &ids[0];
        store
            .decide_patch(patch_id, PatchStatus::Approved, None)
            .expect("approve");

        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("file.txt"), original()).expect("write");
        store.apply_patch(patch_id, dir.path()).expect("apply");
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).expect("read"),
            "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n"
        );
    }

    #[test]
    fn undo_restores_the_previous_content() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        let patch_id = ids[0].clone();
        store
            .decide_patch(&patch_id, PatchStatus::Approved, None)
            .expect("approve");

        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("file.txt");
        fs::write(&file, original()).expect("write");
        store.apply_patch(&patch_id, dir.path()).expect("apply");
        assert_ne!(fs::read_to_string(&file).expect("read"), original());

        store.undo_patch(&patch_id, dir.path()).expect("undo");
        assert_eq!(fs::read_to_string(&file).expect("read"), original());
        assert!(store.get(&patch_id).expect("patch").applied_at.is_none());

        // With the pre-image back, the same patch applies again.
        store.apply_patch(&patch_id, dir.path()).expect("reapply");
        assert!(store.get(&patch_id).expect("patch").applied_at.is_some());
    }

    #[test]
    fn undo_removes_a_created_file_and_refuses_to_clobber_later_edits() {
        let mut store = PatchStore::new();
        let diff = "--- /dev/null\n+++ b/novo.txt\n@@ -0,0 +1,2 @@\n+um\n+dois\n";
        let ids = store
            .stage_unified_diff(diff, "m", None, None)
            .expect("stage");
        let patch_id = ids[0].clone();
        store
            .decide_patch(&patch_id, PatchStatus::Approved, None)
            .expect("approve");

        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("novo.txt");
        store.apply_patch(&patch_id, dir.path()).expect("apply");
        assert!(file.exists());

        // Someone edited the file after the patch: the undo has to stop.
        fs::write(&file, "um\nmeu ajuste depois\n").expect("edit");
        let refused = store.undo_patch(&patch_id, dir.path()).expect_err("refuse");
        assert!(refused.to_string().contains("mudou depois do patch"));

        fs::write(&file, "um\ndois\n").expect("restore");
        store.undo_patch(&patch_id, dir.path()).expect("undo");
        assert!(!file.exists());
    }

    #[test]
    fn applying_the_same_patch_twice_is_idempotent() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        let patch_id = &ids[0];
        store
            .decide_patch(patch_id, PatchStatus::Approved, None)
            .expect("approve");

        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("file.txt"), original()).expect("write");
        let first = store
            .apply_patch(patch_id, dir.path())
            .expect("first apply");
        assert_eq!(first.applied_hunks, 2);

        let second = store
            .apply_patch(patch_id, dir.path())
            .expect("second apply");
        assert_eq!(second.applied_hunks, 0);
        assert_eq!(second.bytes_written, 0);
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).expect("read"),
            "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n"
        );
    }

    #[test]
    fn accepts_a_stale_duplicate_when_the_change_is_already_in_the_file() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        let patch_id = &ids[0];
        store
            .decide_patch(patch_id, PatchStatus::Approved, None)
            .expect("approve");

        // The same change reached the file through another patch, so the pre-image
        // context is gone and re-applying used to fail with ContextMismatch.
        let applied = "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n";
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("file.txt"), applied).expect("write");

        let outcome = store.apply_patch(patch_id, dir.path()).expect("apply");
        assert_eq!(outcome.applied_hunks, 0);
        assert_eq!(outcome.bytes_written, 0);
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).expect("read"),
            applied
        );
        assert!(store.require(patch_id).expect("patch").is_applied());
    }

    #[test]
    fn accepts_a_deletion_whose_file_is_already_gone() {
        let mut store = PatchStore::new();
        let diff = "diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-bye\n";
        let ids = store
            .stage_unified_diff(diff, "m", None, None)
            .expect("stage");
        store
            .decide_patch(&ids[0], PatchStatus::Approved, None)
            .expect("approve");

        let dir = tempfile::tempdir().expect("tempdir");
        let outcome = store.apply_patch(&ids[0], dir.path()).expect("apply");
        assert_eq!(outcome.applied_hunks, 0);
        assert!(!dir.path().join("old.ts").exists());
    }

    #[test]
    fn denied_patches_cannot_be_written() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        let patch_id = &ids[0];
        store
            .decide_patch(patch_id, PatchStatus::Denied, Some("not safe"))
            .expect("deny");
        let dir = tempfile::tempdir().expect("tempdir");
        let error = store
            .apply_patch(patch_id, dir.path())
            .expect_err("must fail");
        assert!(matches!(error, CoreError::PatchNotApproved { .. }));
    }

    #[test]
    fn applies_new_and_deleted_files() {
        let mut store = PatchStore::new();
        let diff = "diff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+hello\n+world\n";
        let ids = store
            .stage_unified_diff(diff, "m", None, None)
            .expect("stage");
        let dir = tempfile::tempdir().expect("tempdir");
        store
            .decide_patch(&ids[0], PatchStatus::Approved, None)
            .expect("approve");
        store.apply_patch(&ids[0], dir.path()).expect("apply");
        assert_eq!(
            fs::read_to_string(dir.path().join("new.ts")).expect("read"),
            "hello\nworld\n"
        );

        let mut store = PatchStore::new();
        let diff = "diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-bye\n";
        let ids = store
            .stage_unified_diff(diff, "m", None, None)
            .expect("stage");
        fs::write(dir.path().join("old.ts"), "bye\n").expect("write");
        store
            .decide_patch(&ids[0], PatchStatus::Approved, None)
            .expect("approve");
        store.apply_patch(&ids[0], dir.path()).expect("apply");
        assert!(!dir.path().join("old.ts").exists());
    }

    #[test]
    fn rejects_paths_that_escape_the_workspace() {
        let mut store = PatchStore::new();
        let diff = "--- a/../evil.ts\n+++ b/../evil.ts\n@@ -1 +1 @@\n-a\n+b\n";
        let ids = store
            .stage_unified_diff(diff, "m", None, None)
            .expect("stage");
        store
            .decide_patch(&ids[0], PatchStatus::Approved, None)
            .expect("approve");
        let dir = tempfile::tempdir().expect("tempdir");
        let error = store
            .apply_patch(&ids[0], dir.path())
            .expect_err("must fail");
        assert!(matches!(error, CoreError::InvalidChain(_)));
    }

    #[test]
    fn context_mismatch_leaves_the_file_untouched() {
        let mut store = PatchStore::new();
        let ids = store
            .stage_unified_diff(DIFF, "m", None, None)
            .expect("stage");
        store
            .decide_patch(&ids[0], PatchStatus::Approved, None)
            .expect("approve");
        let dir = tempfile::tempdir().expect("tempdir");
        let wrong = "one\nNOPE\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n";
        fs::write(dir.path().join("file.txt"), wrong).expect("write");
        let error = store
            .apply_patch(&ids[0], dir.path())
            .expect_err("must fail");
        assert!(matches!(error, CoreError::ContextMismatch { .. }));
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).expect("read"),
            wrong
        );
    }
}
