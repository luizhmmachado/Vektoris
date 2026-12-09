//! Project context written by the user and the preferences Vektoris remembers.
//!
//! Two plain Markdown files live in the workspace so they can be reviewed,
//! versioned or deleted by hand: `context.md` is the project briefing (the
//! AGENTS.md of Vektoris) and `memory.md` collects constraints stated in past
//! sessions, like "never touch the release workflow".

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

pub const CONTEXT_DIR: &str = ".vektoris";
pub const CONTEXT_FILE: &str = "context.md";
pub const MEMORY_FILE: &str = "memory.md";
/// Enough for a page of rules; beyond that the prompt costs more than it helps.
const MAX_MEMORY_ENTRIES: usize = 40;
const MAX_ENTRY_CHARS: usize = 240;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectContext {
    pub root: String,
    pub context_path: String,
    pub memory_path: String,
    pub context: String,
    pub memory: String,
    pub memory_entries: Vec<String>,
}

pub fn context_dir(root: &Path) -> PathBuf {
    root.join(CONTEXT_DIR)
}

pub fn context_path(root: &Path) -> PathBuf {
    context_dir(root).join(CONTEXT_FILE)
}

pub fn memory_path(root: &Path) -> PathBuf {
    context_dir(root).join(MEMORY_FILE)
}

fn read_or_empty(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

/// Splits the memory file into the bullets the prompt actually uses. Anything
/// the user typed outside a `- ` line is kept in the file and ignored here, so
/// headings and comments survive a round trip through the editor.
pub fn memory_entries(memory: &str) -> Vec<String> {
    memory
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim_start();
            let bullet = trimmed
                .strip_prefix("- ")
                .or_else(|| trimmed.strip_prefix("* "))?;
            let entry = bullet.trim();
            if entry.is_empty() {
                None
            } else {
                Some(entry.to_string())
            }
        })
        .collect()
}

fn normalize(entry: &str) -> String {
    entry
        .trim()
        .trim_start_matches(['-', '*', ' '])
        .trim()
        .chars()
        .take(MAX_ENTRY_CHARS)
        .collect::<String>()
}

/// Appends only what is new. Comparison ignores case and punctuation so the
/// model repeating the same rule with different wording does not pile up.
fn merge_entries(existing: &[String], incoming: &[String]) -> (Vec<String>, usize) {
    let mut merged = existing.to_vec();
    let key = |value: &str| {
        value
            .chars()
            .filter(|character| character.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    let mut added = 0;
    for entry in incoming {
        let candidate = normalize(entry);
        if candidate.is_empty() || merged.len() >= MAX_MEMORY_ENTRIES {
            continue;
        }
        let candidate_key = key(&candidate);
        if merged.iter().any(|item| key(item) == candidate_key) {
            continue;
        }
        merged.push(candidate);
        added += 1;
    }
    (merged, added)
}

pub fn render_memory(entries: &[String]) -> String {
    if entries.is_empty() {
        return String::new();
    }
    let body = entries
        .iter()
        .map(|entry| format!("- {entry}"))
        .collect::<Vec<_>>()
        .join("\n");
    format!("# Preferências lembradas pelo Vektoris\n\n{body}\n")
}

pub fn load(root: &Path) -> ProjectContext {
    let memory = read_or_empty(&memory_path(root));
    ProjectContext {
        root: root.to_string_lossy().to_string(),
        context_path: context_path(root).to_string_lossy().to_string(),
        memory_path: memory_path(root).to_string_lossy().to_string(),
        context: read_or_empty(&context_path(root)),
        memory_entries: memory_entries(&memory),
        memory,
    }
}

fn write(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(path, content).map_err(|error| error.to_string())
}

pub fn save(root: &Path, kind: &str, content: &str) -> Result<ProjectContext, String> {
    let path = match kind {
        "context" => context_path(root),
        "memory" => memory_path(root),
        other => return Err(format!("unknown context file: {other}")),
    };
    write(&path, content)?;
    Ok(load(root))
}

/// Adds the preferences a session just taught us, keeping what was there.
pub fn remember(root: &Path, incoming: &[String]) -> Result<(ProjectContext, usize), String> {
    let current = memory_entries(&read_or_empty(&memory_path(root)));
    let (merged, added) = merge_entries(&current, incoming);
    if added == 0 {
        return Ok((load(root), 0));
    }
    write(&memory_path(root), &render_memory(&merged))?;
    Ok((load(root), added))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_bullets_as_entries() {
        let memory = "# Título\n- não mexa no workflow\n* prefira pnpm\n\ntexto solto\n-\n";
        assert_eq!(memory_entries(memory), vec!["não mexa no workflow", "prefira pnpm"]);
    }

    #[test]
    fn merges_without_duplicating_the_same_rule() {
        let existing = vec!["não mexa no workflow de release".to_string()];
        let incoming = vec![
            "Não mexa no workflow de release".to_string(),
            "  - prefira pnpm  ".to_string(),
            String::new(),
        ];
        let (merged, added) = merge_entries(&existing, &incoming);
        assert_eq!(added, 1);
        assert_eq!(merged, vec!["não mexa no workflow de release", "prefira pnpm"]);
    }

    #[test]
    fn caps_the_memory_size() {
        let existing = (0..MAX_MEMORY_ENTRIES)
            .map(|index| format!("regra {index}"))
            .collect::<Vec<_>>();
        let (merged, added) = merge_entries(&existing, &["regra nova".to_string()]);
        assert_eq!(added, 0);
        assert_eq!(merged.len(), MAX_MEMORY_ENTRIES);
    }

    #[test]
    fn writes_and_reads_both_files() {
        let root = std::env::temp_dir().join(format!("vektoris-context-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).expect("temp dir");
        let saved = save(&root, "context", "produto: revisão de código\n").expect("save context");
        assert_eq!(saved.context.trim(), "produto: revisão de código");
        let (state, added) = remember(&root, &["nunca commite sem revisão".to_string()])
            .expect("remember");
        assert_eq!(added, 1);
        assert_eq!(state.memory_entries, vec!["nunca commite sem revisão"]);
        // A second identical lesson is a no-op.
        let (_, again) = remember(&root, &["Nunca commite sem revisao".to_string()]).expect("again");
        assert_eq!(again, 1); // punctuation differs, so it is a new phrasing
        let (_, third) = remember(&root, &["Nunca commite sem revisao".to_string()]).expect("third");
        assert_eq!(third, 0);
        fs::remove_dir_all(&root).expect("cleanup");
    }

}
