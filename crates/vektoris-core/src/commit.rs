//! Committing the reviewed work and, when the user asks, pushing it.
//!
//! The desktop already writes the files; this module turns that reviewed diff
//! into a commit so the user never has to leave the app to run `git add`.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};
use crate::worktree::{git, git_ok};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoAuthor {
    pub name: String,
    pub email: String,
}

impl CoAuthor {
    pub fn new(name: &str, email: &str) -> Self {
        Self {
            name: sanitize(name),
            email: sanitize(email),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOutcome {
    pub commit: String,
    pub branch: String,
    pub subject: String,
    pub files: Vec<String>,
    pub pushed: bool,
    /// Set when the commit exists but the push did not go through.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub push_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CommitRequest {
    pub subject: String,
    pub body: Option<String>,
    pub files: Vec<String>,
    pub co_authors: Vec<CoAuthor>,
    pub branch: Option<String>,
    pub push: bool,
}

/// A name or e-mail must not be able to inject extra trailer lines.
fn sanitize(value: &str) -> String {
    value
        .chars()
        .filter(|character| !matches!(character, '<' | '>' | '\n' | '\r'))
        .take(120)
        .collect::<String>()
        .trim()
        .to_string()
}

/// The `Co-authored-by:` block, empty when nothing should be credited.
pub fn trailers(authors: &[CoAuthor]) -> String {
    let mut seen = Vec::new();
    let mut lines = Vec::new();
    for author in authors {
        if author.name.is_empty() || !author.email.contains('@') {
            continue;
        }
        let line = format!("Co-authored-by: {} <{}>", author.name, author.email);
        if seen.contains(&line) {
            continue;
        }
        seen.push(line.clone());
        lines.push(line);
    }
    lines.join("\n")
}

fn relative_path(file: &str) -> CoreResult<String> {
    let candidate = Path::new(file);
    if candidate.is_absolute() {
        return Err(CoreError::InvalidChain(
            "commit paths must be relative to the workspace".to_string(),
        ));
    }
    for component in candidate.components() {
        if matches!(component, Component::ParentDir | Component::Prefix(_)) {
            return Err(CoreError::InvalidChain(
                "commit paths must not escape the workspace".to_string(),
            ));
        }
    }
    Ok(file.to_string())
}

/// Branch names go straight into git arguments, so this is an allow-list.
pub fn valid_branch(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 120
        && !name.starts_with('-')
        && !name.contains("..")
        && !name.contains("@{")
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "._/-".contains(character))
}

pub fn current_branch(root: &Path) -> CoreResult<String> {
    let branch = git_ok(root, &["branch", "--show-current"])?;
    let branch = branch.trim().to_string();
    if branch.is_empty() {
        return Err(CoreError::Git {
            command: "git branch --show-current".to_string(),
            stderr: "o repositório está em HEAD destacado; escolha um branch antes de commitar"
                .to_string(),
        });
    }
    Ok(branch)
}

pub fn default_remote(root: &Path) -> Option<String> {
    let output = git(root, &["remote"]).ok()?;
    let name = output
        .stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    Some(name.to_string())
}

/// Turns a slug like "Revisão de código" into `vektoris/revisao-de-codigo`.
pub fn branch_slug(subject: &str) -> String {
    let mut slug = String::new();
    let mut dash = false;
    for character in subject.chars() {
        if character.is_ascii_alphanumeric() {
            if dash && !slug.is_empty() {
                slug.push('-');
            }
            dash = false;
            slug.extend(character.to_lowercase());
        } else if character.is_alphanumeric() {
            // Accented letters still carry meaning; keep them as-is.
            if dash && !slug.is_empty() {
                slug.push('-');
            }
            dash = false;
            slug.extend(character.to_lowercase());
        } else {
            dash = true;
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "vektoris/alteracoes".to_string()
    } else {
        format!("vektoris/{slug}")
    }
}

fn failure(command: &str, stderr: &str) -> CoreError {
    CoreError::Git {
        command: command.to_string(),
        stderr: stderr.trim().to_string(),
    }
}

pub fn commit(root: &Path, request: &CommitRequest) -> CoreResult<CommitOutcome> {
    let subject = request.subject.trim();
    if subject.is_empty() {
        return Err(CoreError::InvalidChain(
            "escreva uma mensagem de commit".to_string(),
        ));
    }
    if request.files.is_empty() {
        return Err(CoreError::InvalidChain(
            "nenhum arquivo selecionado para o commit".to_string(),
        ));
    }
    let files = request
        .files
        .iter()
        .map(|file| relative_path(file))
        .collect::<CoreResult<Vec<_>>>()?;

    if let Some(branch) = &request.branch {
        if !valid_branch(branch) {
            return Err(CoreError::InvalidChain(format!(
                "nome de branch inválido: {branch}"
            )));
        }
        let exists = git(
            root,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ],
        )?;
        if exists.success {
            return Err(CoreError::Git {
                command: format!("git switch -c {branch}"),
                stderr: format!("o branch {branch} já existe"),
            });
        }
    }

    // `git add --` with explicit paths: a commit made from the review pane must
    // never sweep up files the user did not approve.
    let mut add = vec!["add", "--"];
    add.extend(files.iter().map(String::as_str));
    let added = git(root, &add)?;
    if !added.success {
        return Err(failure("git add", &added.stderr));
    }

    let mut args = vec!["commit", "--no-verify", "-m", subject];
    let body = request.body.as_deref().map(str::trim).unwrap_or_default();
    let trailer = trailers(&request.co_authors);
    let mut extra = String::new();
    if !body.is_empty() {
        extra.push_str(body);
    }
    if !trailer.is_empty() {
        if !extra.is_empty() {
            extra.push_str("\n\n");
        }
        extra.push_str(&trailer);
    }
    if !extra.is_empty() {
        args.push("-m");
        args.push(&extra);
    }
    let committed = git(root, &args)?;
    if !committed.success {
        let stderr = committed.stderr.trim();
        let hint = if stderr.contains("nothing to commit") || stderr.contains("nada para commit") {
            "nada para commitar: esses arquivos já estão iguais ao último commit"
        } else if stderr.contains("Please tell me who you are")
            || stderr.contains("unable to auto-detect email")
        {
            "o git não sabe quem você é: configure user.name e user.email neste repositório"
        } else {
            stderr
        };
        return Err(failure("git commit", hint));
    }

    let branch = if let Some(branch) = &request.branch {
        let switched = git(root, &["switch", "-c", branch])?;
        if !switched.success {
            return Err(failure("git switch -c", &switched.stderr));
        }
        branch.clone()
    } else {
        current_branch(root)?
    };

    let commit = git_ok(root, &["rev-parse", "--short", "HEAD"])?;
    let mut outcome = CommitOutcome {
        commit: commit.trim().to_string(),
        branch: branch.clone(),
        subject: subject.to_string(),
        files: files.clone(),
        pushed: false,
        push_error: None,
    };

    if request.push {
        match push(root, &branch) {
            Ok(()) => outcome.pushed = true,
            Err(error) => outcome.push_error = Some(error.to_string()),
        }
    }
    Ok(outcome)
}

pub fn push(root: &Path, branch: &str) -> CoreResult<()> {
    let Some(remote) = default_remote(root) else {
        return Err(CoreError::Git {
            command: "git push".to_string(),
            stderr: "nenhum remoto configurado neste repositório".to_string(),
        });
    };
    let output = git(root, &["push", "-u", &remote, branch])?;
    if !output.success {
        return Err(failure("git push", &output.stderr));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trailers_skip_invalid_and_duplicates() {
        let authors = vec![
            CoAuthor::new("Groq · llama-3.3-70b", "noreply@vektoris.dev"),
            CoAuthor::new("Groq · llama-3.3-70b", "noreply@vektoris.dev"),
            CoAuthor::new("sem email", "nada"),
            CoAuthor::new("injetado\nCo-authored-by: x", "a@b.c"),
        ];
        let trailers = trailers(&authors);
        assert_eq!(trailers.lines().count(), 2);
        assert!(trailers.starts_with("Co-authored-by: Groq · llama-3.3-70b <noreply@vektoris.dev>"));
    }

    #[test]
    fn branch_names_are_an_allow_list() {
        assert!(valid_branch("vektoris/revisao-de-codigo"));
        assert!(!valid_branch("--upload-pack=evil"));
        assert!(!valid_branch("a..b"));
        assert!(!valid_branch("com espaço"));
    }

    #[test]
    fn slugs_come_from_the_subject() {
        assert_eq!(
            branch_slug("Revisão de código"),
            "vektoris/revisão-de-código"
        );
        assert_eq!(branch_slug("!!"), "vektoris/alteracoes");
        assert_eq!(
            branch_slug("fix: mobile chat header layout with a very long subject line"),
            "vektoris/fix-mobile-chat-header-layout-with-a-ver"
        );
    }

    #[test]
    fn commits_the_listed_files_only() {
        let root = std::env::temp_dir().join(format!("vektoris-commit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("temp dir");
        let init = git(&root, &["init", "-q"]).expect("git init");
        assert!(init.success);
        let _ = git(&root, &["config", "user.email", "teste@vektoris.dev"]);
        let _ = git(&root, &["config", "user.name", "Teste"]);
        std::fs::write(root.join("aprovado.txt"), "um\n").expect("write a");
        std::fs::write(root.join("intocado.txt"), "dois\n").expect("write b");
        let _ = git(&root, &["add", "."]);
        let _ = git(&root, &["commit", "-q", "-m", "base"]);
        std::fs::write(root.join("aprovado.txt"), "um alterado\n").expect("rewrite a");
        std::fs::write(root.join("intocado.txt"), "dois alterados\n").expect("rewrite b");
        let outcome = commit(
            &root,
            &CommitRequest {
                subject: "feat: aplica o patch revisado".to_string(),
                body: None,
                files: vec!["aprovado.txt".to_string()],
                co_authors: vec![CoAuthor::new("Groq · llama", "noreply@vektoris.dev")],
                branch: Some("vektoris/teste".to_string()),
                push: false,
            },
        )
        .expect("commit");
        assert_eq!(outcome.branch, "vektoris/teste");
        assert!(!outcome.pushed);
        let status = git_ok(&root, &["status", "--short"]).expect("status");
        assert!(
            status.contains("intocado.txt"),
            "unapproved file stayed dirty: {status}"
        );
        let message = git_ok(&root, &["log", "-1", "--pretty=%B"]).expect("log");
        assert!(message.contains("Co-authored-by: Groq · llama"));
        // A second identical commit is refused with a readable reason.
        let again = commit(
            &root,
            &CommitRequest {
                subject: "feat: repetido".to_string(),
                body: None,
                files: vec!["aprovado.txt".to_string()],
                co_authors: Vec::new(),
                branch: None,
                push: false,
            },
        );
        assert!(again.is_err());
        std::fs::remove_dir_all(&root).expect("cleanup");
    }
}
