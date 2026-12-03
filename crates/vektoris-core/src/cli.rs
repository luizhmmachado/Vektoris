use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamKind {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSpec {
    pub provider_id: String,
    pub command: String,
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<PathBuf>,
    pub env: Vec<(String, String)>,
}

impl CliSpec {
    pub fn new(provider_id: impl Into<String>, command: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            command: command.into(),
            args: Vec::new(),
            cwd: None,
            env: Vec::new(),
        }
    }

    pub fn arg(mut self, value: impl Into<String>) -> Self {
        self.args.push(value.into());
        self
    }

    pub fn cwd(mut self, path: impl Into<PathBuf>) -> Self {
        self.cwd = Some(path.into());
        self
    }

    pub fn env(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub fn run_spec(
    provider_id: &str,
    prompt: &str,
    model: Option<&str>,
    cwd: Option<PathBuf>,
) -> CoreResult<CliSpec> {
    let mut spec = match provider_id {
        "opencode-cli" => {
            let command =
                std::env::var("VEKTORIS_OPENCODE_BIN").unwrap_or_else(|_| "opencode".into());
            let mut spec = CliSpec::new("opencode-cli", command)
                .arg("run")
                .arg("--format")
                .arg("json");
            if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
                spec = spec.arg("--model").arg(model);
            }
            spec.arg(prompt)
        }
        "codex-cli" => {
            let command = std::env::var("VEKTORIS_CODEX_BIN").unwrap_or_else(|_| "codex".into());
            let mut spec = CliSpec::new("codex-cli", command).arg("exec").arg("--json");
            if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
                spec = spec.arg("--model").arg(model);
            }
            spec.arg(prompt)
        }
        other => {
            return Err(CoreError::Cli(format!(
                "provider {other} is not a CLI agent"
            )))
        }
    };

    if let Some(cwd) = cwd {
        spec = spec.cwd(cwd);
    }
    Ok(spec)
}

pub fn login_spec(provider_id: &str) -> CoreResult<CliSpec> {
    match provider_id {
        "opencode-cli" => {
            let command =
                std::env::var("VEKTORIS_OPENCODE_BIN").unwrap_or_else(|_| "opencode".into());
            Ok(CliSpec::new("opencode-cli", command)
                .arg("auth")
                .arg("login"))
        }
        "codex-cli" => {
            let command = std::env::var("VEKTORIS_CODEX_BIN").unwrap_or_else(|_| "codex".into());
            Ok(CliSpec::new("codex-cli", command)
                .arg("login")
                .arg("--device-auth"))
        }
        other => Err(CoreError::Cli(format!(
            "provider {other} is not a CLI agent"
        ))),
    }
}

/// Runs a CLI with piped stdio. Output is streamed line by line.
pub fn run_process<F>(spec: &CliSpec, on_line: F) -> CoreResult<ProcessResult>
where
    F: Fn(&str, StreamKind) + Send + Sync + 'static,
{
    let mut command = Command::new(&spec.command);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
    }
    for (key, value) in &spec.env {
        command.env(key, value);
    }

    let mut child = command
        .spawn()
        .map_err(|error| CoreError::Cli(error.to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CoreError::Cli("stdout pipe was not created".to_string()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| CoreError::Cli("stderr pipe was not created".to_string()))?;

    let (tx, rx) = mpsc::channel::<(StreamKind, String)>();
    let on_line = Arc::new(on_line);
    let stdout_tx = tx.clone();
    let stdout_callback = Arc::clone(&on_line);
    let stdout_handle = thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            stdout_callback(&line, StreamKind::Stdout);
            let _ = stdout_tx.send((StreamKind::Stdout, line));
        }
    });
    let stderr_callback = Arc::clone(&on_line);
    let stderr_handle = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            stderr_callback(&line, StreamKind::Stderr);
            let _ = tx.send((StreamKind::Stderr, line));
        }
    });

    let status = child
        .wait()
        .map_err(|error| CoreError::Cli(error.to_string()))?;
    let _ = stdout_handle.join();
    let _ = stderr_handle.join();

    let mut stdout = String::new();
    let mut stderr = String::new();
    for (stream, line) in rx {
        match stream {
            StreamKind::Stdout => {
                stdout.push_str(&line);
                stdout.push('\n');
            }
            StreamKind::Stderr => {
                stderr.push_str(&line);
                stderr.push('\n');
            }
        }
    }

    Ok(ProcessResult {
        exit_code: status.code().unwrap_or(1),
        stdout,
        stderr,
    })
}

/// Shared control surface for a PTY process. The Tauri command stores this so the
/// UI can write to an interactive OAuth prompt or kill the process.
#[derive(Clone, Default)]
pub struct PtyControl {
    killer: Arc<Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>>,
    writer: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
}

impl PtyControl {
    pub fn kill(&self) {
        if let Ok(mut killer) = self.killer.lock() {
            if let Some(killer) = killer.as_mut() {
                let _ = killer.kill();
            }
        }
    }

    pub fn write(&self, data: &str) -> CoreResult<()> {
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| CoreError::Cli("pty writer poisoned".to_string()))?;
        let writer = writer
            .as_mut()
            .ok_or_else(|| CoreError::Cli("pty writer is not available".to_string()))?;
        writer
            .write_all(data.as_bytes())
            .map_err(|error| CoreError::Cli(error.to_string()))?;
        writer
            .flush()
            .map_err(|error| CoreError::Cli(error.to_string()))
    }
}

/// Runs a CLI inside a real PTY, which lets OAuth device flows and interactive
/// prompts behave exactly as they do in a terminal.
pub fn run_pty<F>(
    spec: &CliSpec,
    control: Option<PtyControl>,
    mut on_chunk: F,
) -> CoreResult<ProcessResult>
where
    F: FnMut(&[u8], StreamKind),
{
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize::default())
        .map_err(|error| CoreError::Cli(error.to_string()))?;

    let mut command = CommandBuilder::new(&spec.command);
    command.args(&spec.args);
    if let Some(cwd) = &spec.cwd {
        command.cwd(cwd);
    }
    for (key, value) in &spec.env {
        command.env(key, value);
    }
    command.env("TERM", "xterm-256color");

    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| CoreError::Cli(error.to_string()))?;
    drop(pair.slave);

    if let Some(control) = &control {
        if let Ok(mut killer) = control.killer.lock() {
            *killer = Some(child.clone_killer());
        }
        if let Ok(writer) = pair.master.take_writer() {
            if let Ok(mut slot) = control.writer.lock() {
                *slot = Some(writer);
            }
        }
    }

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| CoreError::Cli(error.to_string()))?;

    let mut buffer = [0u8; 4096];
    let mut output = Vec::new();
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) => {
                output.extend_from_slice(&buffer[..size]);
                on_chunk(&buffer[..size], StreamKind::Stdout);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(CoreError::Cli(error.to_string())),
        }
    }

    let status = child
        .wait()
        .map_err(|error| CoreError::Cli(error.to_string()))?;

    Ok(ProcessResult {
        exit_code: status.exit_code() as i32,
        stdout: String::from_utf8_lossy(&output).to_string(),
        stderr: String::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_cli_specs_for_both_agents() {
        let opencode =
            run_spec("opencode-cli", "fix it", Some("qwen3-coder:free"), None).expect("opencode");
        assert_eq!(opencode.command, "opencode");
        assert_eq!(
            opencode.args,
            vec![
                "run",
                "--format",
                "json",
                "--model",
                "qwen3-coder:free",
                "fix it"
            ]
        );

        let codex =
            run_spec("codex-cli", "fix it", None, Some(PathBuf::from("/tmp"))).expect("codex");
        assert_eq!(codex.command, "codex");
        assert_eq!(codex.args, vec!["exec", "--json", "fix it"]);
        assert_eq!(codex.cwd, Some(PathBuf::from("/tmp")));

        assert!(run_spec("groq", "x", None, None).is_err());
    }

    #[test]
    fn builds_login_specs() {
        assert_eq!(
            login_spec("opencode-cli").expect("opencode").args,
            vec!["auth", "login"]
        );
        assert_eq!(
            login_spec("codex-cli").expect("codex").args,
            vec!["login", "--device-auth"]
        );
    }

    #[test]
    fn streams_process_output_and_exit_code() {
        let spec = CliSpec::new("test", "sh")
            .arg("-c")
            .arg("printf 'hello\\n'; printf 'oops\\n' >&2; exit 3");
        let lines = Arc::new(Mutex::new(Vec::new()));
        let collected = Arc::clone(&lines);
        let result = run_process(&spec, move |line, stream| {
            collected
                .lock()
                .expect("lock")
                .push((stream, line.to_string()));
        })
        .expect("run");

        assert_eq!(result.exit_code, 3);
        assert_eq!(result.stdout, "hello\n");
        assert_eq!(result.stderr, "oops\n");
        let lines = lines.lock().expect("lock");
        assert!(lines.contains(&(StreamKind::Stdout, "hello".to_string())));
        assert!(lines.contains(&(StreamKind::Stderr, "oops".to_string())));
    }

    #[test]
    fn runs_interactive_commands_in_a_pty() {
        let spec = CliSpec::new("test", "sh").arg("-c").arg("printf 'pty-ok'");
        let mut output = Vec::new();
        let result = run_pty(&spec, None, |chunk, _| output.extend_from_slice(chunk)).expect("pty");
        assert_eq!(result.exit_code, 0);
        assert!(String::from_utf8_lossy(&output).contains("pty-ok"));
    }
}
