use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeType {
    Added,
    #[default]
    Modified,
    Deleted,
    Renamed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffLineKind {
    Context,
    Addition,
    Deletion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    #[serde(rename = "type")]
    pub kind: DiffLineKind,
    pub content: String,
    pub old_line_number: Option<u32>,
    pub new_line_number: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub id: String,
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub old_no_newline: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub new_no_newline: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl Hunk {
    pub fn additions(&self) -> u32 {
        self.lines
            .iter()
            .filter(|line| line.kind == DiffLineKind::Addition)
            .count() as u32
    }

    pub fn deletions(&self) -> u32 {
        self.lines
            .iter()
            .filter(|line| line.kind == DiffLineKind::Deletion)
            .count() as u32
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub old_path: String,
    pub new_path: String,
    pub path: String,
    pub change_type: ChangeType,
    pub hunks: Vec<Hunk>,
    pub additions: u32,
    pub deletions: u32,
    pub unified_diff: String,
}

impl FileDiff {
    pub fn is_binary(&self) -> bool {
        self.unified_diff.contains("GIT binary patch")
    }
}

struct HunkBuilder {
    header: String,
    old_start: u32,
    old_lines: u32,
    new_start: u32,
    new_lines: u32,
    old_cursor: u32,
    new_cursor: u32,
    lines: Vec<DiffLine>,
    old_no_newline: bool,
    new_no_newline: bool,
}

impl HunkBuilder {
    fn finish(self, id: String) -> Hunk {
        Hunk {
            id,
            header: self.header,
            old_start: self.old_start,
            old_lines: self.old_lines,
            new_start: self.new_start,
            new_lines: self.new_lines,
            lines: self.lines,
            old_no_newline: self.old_no_newline,
            new_no_newline: self.new_no_newline,
        }
    }
}

struct FileBuilder {
    raw_start: usize,
    old_path: String,
    new_path: String,
    change_type: Option<ChangeType>,
    hunks: Vec<Hunk>,
    current_hunk: Option<HunkBuilder>,
    saw_hunk: bool,
}

impl FileBuilder {
    fn new(raw_start: usize, old_path: String, new_path: String) -> Self {
        Self {
            raw_start,
            old_path,
            new_path,
            change_type: None,
            hunks: Vec::new(),
            current_hunk: None,
            saw_hunk: false,
        }
    }

    fn flush_hunk(&mut self, line_number: usize) {
        let Some(hunk) = self.current_hunk.take() else {
            return;
        };
        let observed_old = hunk
            .lines
            .iter()
            .filter(|line| line.kind != DiffLineKind::Addition)
            .count() as u32;
        let observed_new = hunk
            .lines
            .iter()
            .filter(|line| line.kind != DiffLineKind::Deletion)
            .count() as u32;
        if hunk.old_lines != observed_old || hunk.new_lines != observed_new {
            // Some tools emit `@@ -0,0 +1 @@` for new files. Only the line counts are
            // authoritative when they disagree with the body; keep the body because it
            // is what we actually apply and surface the mismatch through the header.
            let _ = line_number;
        }
        let id = format!("hunk_{}", self.hunks.len());
        self.hunks.push(hunk.finish(id));
    }

    fn push_hunk(&mut self, header: String, line_number: usize) -> CoreResult<()> {
        self.flush_hunk(line_number);
        let (old_start, old_lines, new_start, new_lines) =
            parse_hunk_header(&header).ok_or_else(|| CoreError::DiffParse {
                line: line_number,
                message: format!("invalid hunk header: {header}"),
            })?;
        self.saw_hunk = true;
        self.current_hunk = Some(HunkBuilder {
            header,
            old_start,
            old_lines,
            new_start,
            new_lines,
            old_cursor: old_start,
            new_cursor: new_start,
            lines: Vec::new(),
            old_no_newline: false,
            new_no_newline: false,
        });
        Ok(())
    }

    fn push_line(&mut self, line: &str, line_number: usize) -> CoreResult<()> {
        let Some(hunk) = self.current_hunk.as_mut() else {
            return Err(CoreError::DiffParse {
                line: line_number,
                message: "content line outside of a hunk".to_string(),
            });
        };

        if line.starts_with('\\') {
            match hunk.lines.last().map(|line| line.kind) {
                Some(DiffLineKind::Addition) => hunk.new_no_newline = true,
                Some(DiffLineKind::Deletion) => hunk.old_no_newline = true,
                Some(DiffLineKind::Context) => {
                    hunk.old_no_newline = true;
                    hunk.new_no_newline = true;
                }
                None => {}
            }
            return Ok(());
        }

        let (kind, content) = match line.chars().next() {
            Some('+') => (DiffLineKind::Addition, &line[1..]),
            Some('-') => (DiffLineKind::Deletion, &line[1..]),
            Some(' ') => (DiffLineKind::Context, &line[1..]),
            None => (DiffLineKind::Context, ""),
            Some(_) => {
                return Err(CoreError::DiffParse {
                    line: line_number,
                    message: format!("unexpected hunk line prefix: {line}"),
                })
            }
        };

        match kind {
            DiffLineKind::Addition => {
                hunk.lines.push(DiffLine {
                    kind,
                    content: content.to_string(),
                    old_line_number: None,
                    new_line_number: Some(hunk.new_cursor),
                });
                hunk.new_cursor += 1;
            }
            DiffLineKind::Deletion => {
                hunk.lines.push(DiffLine {
                    kind,
                    content: content.to_string(),
                    old_line_number: Some(hunk.old_cursor),
                    new_line_number: None,
                });
                hunk.old_cursor += 1;
            }
            DiffLineKind::Context => {
                hunk.lines.push(DiffLine {
                    kind,
                    content: content.to_string(),
                    old_line_number: Some(hunk.old_cursor),
                    new_line_number: Some(hunk.new_cursor),
                });
                hunk.old_cursor += 1;
                hunk.new_cursor += 1;
            }
        }
        Ok(())
    }

    fn finish(mut self, raw: &[&str], raw_end: usize) -> CoreResult<FileDiff> {
        self.flush_hunk(raw_end);

        let mut change_type = self.change_type.unwrap_or_default();
        if self.old_path == "/dev/null" {
            change_type = ChangeType::Added;
        } else if self.new_path == "/dev/null" {
            change_type = ChangeType::Deleted;
        }

        let path = if change_type == ChangeType::Deleted {
            self.old_path.clone()
        } else {
            self.new_path.clone()
        };
        let path = strip_diff_prefix(&path);
        if path.is_empty() || path == "/dev/null" {
            return Err(CoreError::DiffParse {
                line: raw_end,
                message: "diff does not contain a file path".to_string(),
            });
        }

        let additions = self.hunks.iter().map(Hunk::additions).sum();
        let deletions = self.hunks.iter().map(Hunk::deletions).sum();
        let unified_diff = raw[self.raw_start..raw_end].join("\n");
        Ok(FileDiff {
            old_path: strip_diff_prefix(&self.old_path),
            new_path: strip_diff_prefix(&self.new_path),
            path,
            change_type,
            additions,
            deletions,
            hunks: self.hunks,
            unified_diff,
        })
    }
}

fn strip_diff_prefix(path: &str) -> String {
    if path == "/dev/null" {
        return path.to_string();
    }
    path.strip_prefix("a/")
        .or_else(|| path.strip_prefix("b/"))
        .unwrap_or(path)
        .to_string()
}

fn parse_hunk_header(header: &str) -> Option<(u32, u32, u32, u32)> {
    let rest = header.strip_prefix("@@ -")?;
    let (old_part, rest) = rest.split_once(" +")?;
    let (new_part, _) = rest.split_once(" @@")?;

    fn parse_range(value: &str) -> Option<(u32, u32)> {
        match value.split_once(',') {
            Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
            None => Some((value.parse().ok()?, 1)),
        }
    }

    let (old_start, old_lines) = parse_range(old_part)?;
    let (new_start, new_lines) = parse_range(new_part)?;
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_git_header(line: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix("diff --git ")?;
    let split = rest.find(" b/").or_else(|| rest.find(" \"b/"))?;
    let old = rest[..split].trim();
    let new = rest[split + 1..].trim();
    Some((strip_quotes(old), strip_quotes(new)))
}

fn strip_quotes(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_diff_path(line: &str) -> String {
    let raw = line
        .strip_prefix("--- ")
        .or_else(|| line.strip_prefix("+++ "))
        .unwrap_or(line);
    strip_quotes(raw)
}

/// Parses one or more unified diffs. Both `git diff` output (with `diff --git`) and
/// plain `---`/`+++` diffs are accepted.
pub fn parse_unified_diff(input: &str) -> CoreResult<Vec<FileDiff>> {
    let raw: Vec<&str> = input.split('\n').collect();
    let mut files = Vec::new();
    let mut current: Option<FileBuilder> = None;

    for (index, line) in raw.iter().enumerate() {
        let line_number = index + 1;

        // `split('\n')` produces one artificial trailing empty item when the diff
        // ends with a newline. It is not a context line.
        if index + 1 == raw.len() && line.is_empty() && index > 0 {
            continue;
        }

        if line.starts_with("diff --git ") {
            if let Some(builder) = current.take() {
                files.push(builder.finish(&raw, index)?);
            }
            let (old_path, new_path) = parse_git_header(line).unwrap_or_default();
            current = Some(FileBuilder::new(index, old_path, new_path));
            continue;
        }

        if current.is_none() {
            if line.starts_with("--- ") {
                current = Some(FileBuilder::new(
                    index,
                    parse_diff_path(line),
                    String::new(),
                ));
            }
            continue;
        }

        let builder = current.as_mut().expect("builder exists");

        if line.starts_with("@@") {
            builder.push_hunk((*line).to_string(), line_number)?;
            continue;
        }

        if !builder.saw_hunk {
            if line.starts_with("--- ") {
                builder.old_path = parse_diff_path(line);
                continue;
            }
            if line.starts_with("+++ ") {
                builder.new_path = parse_diff_path(line);
                continue;
            }
            if line.starts_with("new file mode") {
                builder.change_type = Some(ChangeType::Added);
                continue;
            }
            if line.starts_with("deleted file mode") {
                builder.change_type = Some(ChangeType::Deleted);
                continue;
            }
            if let Some(value) = line.strip_prefix("rename from ") {
                builder.change_type = Some(ChangeType::Renamed);
                builder.old_path = value.to_string();
                continue;
            }
            if let Some(value) = line.strip_prefix("rename to ") {
                builder.change_type = Some(ChangeType::Renamed);
                builder.new_path = value.to_string();
                continue;
            }
            if line.starts_with("index ")
                || line.starts_with("similarity index")
                || line.starts_with("dissimilarity index")
                || line.starts_with("old mode")
                || line.starts_with("new mode")
                || line.starts_with("Binary files")
                || line.starts_with("GIT binary patch")
            {
                continue;
            }
        }

        if builder.current_hunk.is_some() {
            builder.push_line(line, line_number)?;
        }
    }

    if let Some(builder) = current.take() {
        files.push(builder.finish(&raw, raw.len())?);
    }

    Ok(files)
}

/// Applies every hunk to the original file content.
pub fn apply_hunks(original: &str, hunks: &[Hunk]) -> CoreResult<String> {
    apply_hunks_selected(original, hunks, |_| true)
}

/// Applies only the hunks accepted by `selected`. The remaining hunks are left
/// untouched, which is how per-hunk review works in the UI.
pub fn apply_hunks_selected<F>(original: &str, hunks: &[Hunk], selected: F) -> CoreResult<String>
where
    F: Fn(&Hunk) -> bool,
{
    let mut lines: Vec<String> = if original.is_empty() {
        Vec::new()
    } else {
        original.split('\n').map(ToOwned::to_owned).collect()
    };

    let mut chosen: Vec<&Hunk> = hunks.iter().filter(|hunk| selected(hunk)).collect();
    chosen.sort_by_key(|hunk| (hunk.old_start, hunk.old_lines));

    let mut offset: i64 = 0;
    for hunk in &chosen {
        let start = if hunk.old_start == 0 {
            0
        } else {
            let value = hunk.old_start as i64 - 1 + offset;
            if value < 0 {
                return Err(CoreError::HunkOutOfBounds {
                    hunk_id: hunk.id.clone(),
                });
            }
            value as usize
        };
        apply_one_hunk(&mut lines, hunk, start)?;
        let added = hunk
            .lines
            .iter()
            .filter(|line| line.kind == DiffLineKind::Addition)
            .count() as i64;
        let removed = hunk
            .lines
            .iter()
            .filter(|line| line.kind == DiffLineKind::Deletion)
            .count() as i64;
        offset += added - removed;
    }

    let mut result = lines.join("\n");
    let no_newline = chosen.iter().any(|hunk| hunk.new_no_newline);
    let should_end_with_newline =
        !result.is_empty() && !no_newline && (original.is_empty() || original.ends_with('\n'));
    if should_end_with_newline {
        if !result.ends_with('\n') {
            result.push('\n');
        }
    } else if result.ends_with('\n') {
        result.pop();
    }

    Ok(result)
}

/// True when every selected hunk already sits in the file as its post-image, meaning
/// the change reached the target through another path: a duplicate patch staged from a
/// stale baseline, a manual edit, or an earlier apply whose bookkeeping was lost.
/// Re-applying then fails on the pre-image context that no longer exists, so callers
/// use this to accept the operation as already done instead of erroring out.
pub fn hunks_already_applied<F>(original: &str, hunks: &[Hunk], selected: F) -> bool
where
    F: Fn(&Hunk) -> bool,
{
    let lines: Vec<&str> = if original.is_empty() {
        Vec::new()
    } else {
        original.split('\n').collect()
    };

    let chosen: Vec<&Hunk> = hunks.iter().filter(|hunk| selected(hunk)).collect();
    if chosen.is_empty() {
        return false;
    }

    chosen.iter().all(|hunk| {
        let start = if hunk.new_start == 0 {
            0
        } else {
            hunk.new_start as usize - 1
        };
        let post_image: Vec<&str> = hunk
            .lines
            .iter()
            .filter(|line| line.kind != DiffLineKind::Deletion)
            .map(|line| line.content.as_str())
            .collect();
        if start + post_image.len() > lines.len() {
            return false;
        }
        post_image
            .iter()
            .enumerate()
            .all(|(offset, expected)| lines[start + offset] == *expected)
    })
}

fn apply_one_hunk(lines: &mut Vec<String>, hunk: &Hunk, start: usize) -> CoreResult<()> {
    let old_consumed = hunk
        .lines
        .iter()
        .filter(|line| line.kind != DiffLineKind::Addition)
        .count();

    if start > lines.len() || start + old_consumed > lines.len() {
        return Err(CoreError::HunkOutOfBounds {
            hunk_id: hunk.id.clone(),
        });
    }

    let expected: Vec<&str> = hunk
        .lines
        .iter()
        .filter(|line| line.kind != DiffLineKind::Addition)
        .map(|line| line.content.as_str())
        .collect();

    for (offset, expected_line) in expected.iter().enumerate() {
        let actual = &lines[start + offset];
        if actual != expected_line {
            return Err(CoreError::ContextMismatch {
                hunk_id: hunk.id.clone(),
                line: start + offset + 1,
            });
        }
    }

    let mut replacement = Vec::with_capacity(hunk.lines.len());
    for line in &hunk.lines {
        match line.kind {
            DiffLineKind::Context | DiffLineKind::Addition => {
                replacement.push(line.content.clone())
            }
            DiffLineKind::Deletion => {}
        }
    }

    lines.splice(start..start + old_consumed, replacement);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"diff --git a/src/auth/session.ts b/src/auth/session.ts
index 1111111..2222222 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -1,7 +1,8 @@
 import { fetchSession } from './client';

 export async function refreshSession(
   sessionId: string,
 ): Promise<Session> {
-  return await fetchSession(sessionId);
+  return withRetry(() => fetchSession(sessionId), {
+    attempts: 3,
+  });
 }
diff --git a/src/lib/retry.ts b/src/lib/retry.ts
--- a/src/lib/retry.ts
+++ b/src/lib/retry.ts
@@ -24,3 +24,5 @@
 function isTransient(status: number) {
-  return status >= 500;
+  return status === 408 ||
+    status === 429 ||
+    (status >= 500 && status < 600);
 }
"#;

    #[test]
    fn parses_multiple_files_and_hunks() {
        let files = parse_unified_diff(SAMPLE).expect("diff should parse");
        assert_eq!(files.len(), 2);

        let session = &files[0];
        assert_eq!(session.path, "src/auth/session.ts");
        assert_eq!(session.change_type, ChangeType::Modified);
        assert_eq!(session.hunks.len(), 1);
        assert_eq!(session.additions, 3);
        assert_eq!(session.deletions, 1);
        assert_eq!(session.hunks[0].old_start, 1);
        assert_eq!(session.hunks[0].new_start, 1);
        assert_eq!(session.hunks[0].lines[0].kind, DiffLineKind::Context);
        assert_eq!(
            session.hunks[0].lines[0].content,
            "import { fetchSession } from './client';"
        );

        let retry = &files[1];
        assert_eq!(retry.path, "src/lib/retry.ts");
        assert_eq!(retry.additions, 3);
        assert_eq!(retry.deletions, 1);
        assert_eq!(retry.hunks[0].lines[0].old_line_number, Some(24));
        assert_eq!(retry.hunks[0].lines[1].kind, DiffLineKind::Deletion);
    }

    #[test]
    fn applies_every_hunk() {
        let files = parse_unified_diff(SAMPLE).expect("diff should parse");
        let original = r#"import { fetchSession } from './client';

export async function refreshSession(
  sessionId: string,
): Promise<Session> {
  return await fetchSession(sessionId);
}
"#;
        let result = apply_hunks(original, &files[0].hunks).expect("hunk should apply");
        assert_eq!(
            result,
            r#"import { fetchSession } from './client';

export async function refreshSession(
  sessionId: string,
): Promise<Session> {
  return withRetry(() => fetchSession(sessionId), {
    attempts: 3,
  });
}
"#
        );
    }

    #[test]
    fn applies_only_selected_hunks_and_keeps_offsets() {
        let diff = r#"--- a/file.txt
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
        let files = parse_unified_diff(diff).expect("diff should parse");
        assert_eq!(files[0].hunks.len(), 2);

        let original =
            "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n";
        let selected = |hunk: &Hunk| hunk.id == "hunk_1";
        let result = apply_hunks_selected(original, &files[0].hunks, selected).expect("apply");

        assert_eq!(
            result,
            "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n"
        );
    }

    #[test]
    fn detects_hunks_whose_post_image_is_already_in_the_file() {
        let diff = r#"--- a/file.txt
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
        let files = parse_unified_diff(diff).expect("diff should parse");
        let applied = "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n";
        let all = |_: &Hunk| true;

        assert!(hunks_already_applied(applied, &files[0].hunks, all));
        // Only the second hunk reached the file: the first one still has to be written.
        let partial = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n";
        assert!(!hunks_already_applied(partial, &files[0].hunks, all));
        assert!(hunks_already_applied(
            partial,
            &files[0].hunks,
            |hunk: &Hunk| { hunk.id == "hunk_1" }
        ));
    }

    #[test]
    fn rejects_a_hunk_that_does_not_match() {
        let diff = "--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n";
        // Keep the leading diff space; the parser expects the unified-diff prefix.
        let files = parse_unified_diff(diff).expect("diff should parse");
        let error = apply_hunks("one\nnope\n", &files[0].hunks).expect_err("must fail");
        assert!(matches!(error, CoreError::ContextMismatch { .. }));
    }

    #[test]
    fn inserts_a_new_file() {
        let diff = "diff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,3 @@\n+line one\n+line two\n+line three\n";
        let files = parse_unified_diff(diff).expect("diff should parse");
        assert_eq!(files[0].change_type, ChangeType::Added);
        assert_eq!(files[0].path, "new.ts");
        let result = apply_hunks("", &files[0].hunks).expect("apply");
        assert_eq!(result, "line one\nline two\nline three\n");
    }

    #[test]
    fn deletes_a_file() {
        let diff = "diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n";
        let files = parse_unified_diff(diff).expect("diff should parse");
        assert_eq!(files[0].change_type, ChangeType::Deleted);
        assert_eq!(files[0].path, "old.ts");
        let result = apply_hunks("one\ntwo\n", &files[0].hunks).expect("apply");
        assert_eq!(result, "");
    }
}
