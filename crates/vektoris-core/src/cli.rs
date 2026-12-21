use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_millis(1_500);
const MAX_SHELL_PATH_LENGTH: usize = 8_192;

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
    /**
     * Directories outside the workspace the agent may still read: a workspace
     * that is only a meta-repository keeps its projects beside it, and the
     * agent needs the real $HOME to see them.
     */
    pub access_dirs: Vec<PathBuf>,
    pub env: Vec<(String, String)>,
}

impl CliSpec {
    pub fn new(provider_id: impl Into<String>, command: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            command: command.into(),
            args: Vec::new(),
            cwd: None,
            access_dirs: Vec::new(),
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

    pub fn access_dirs(mut self, dirs: impl IntoIterator<Item = PathBuf>) -> Self {
        self.access_dirs = dirs.into_iter().collect();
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

fn is_bare_command(command: &str) -> bool {
    !command.is_empty()
        && !Path::new(command).is_absolute()
        && !command.contains(std::path::MAIN_SEPARATOR)
        && !command.contains('/')
        && !command.contains('\\')
}

fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    home
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    match std::fs::metadata(path) {
        Ok(metadata) => metadata.is_file() && metadata.permissions().mode() & 0o111 != 0,
        Err(_) => false,
    }
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

#[cfg(windows)]
fn executable_names(command: &str) -> Vec<String> {
    if Path::new(command).extension().is_some() {
        return vec![command.to_string()];
    }
    let extensions = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    let mut names = vec![command.to_string()];
    names.extend(
        extensions
            .split(';')
            .filter(|extension| !extension.is_empty())
            .map(|extension| format!("{command}{}", extension.to_ascii_lowercase())),
    );
    names
}

#[cfg(not(windows))]
fn executable_names(command: &str) -> Vec<String> {
    vec![command.to_string()]
}

fn node_version_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let nvm_root = home.join(".nvm/versions/node");
    let fnm_root = home.join(".local/share/fnm/node-versions");
    let mut versions = Vec::new();
    for root in [nvm_root, fnm_root] {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let bin = if path.starts_with(home.join(".nvm")) {
                path.join("bin")
            } else {
                path.join("installation/bin")
            };
            versions.push((entry.file_name().to_string_lossy().into_owned(), bin));
        }
    }
    versions.sort_by(|left, right| right.0.cmp(&left.0));
    versions.into_iter().map(|(_, bin)| bin).collect()
}

/// Install locations that user-level tooling writes to but that a desktop
/// session launcher usually leaves out of `PATH`.
fn well_known_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home_dir() {
        #[cfg(windows)]
        {
            if let Some(app_data) = std::env::var_os("APPDATA") {
                dirs.push(PathBuf::from(app_data).join("npm"));
            }
            if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
                dirs.push(PathBuf::from(&local_app_data).join("pnpm"));
                dirs.push(PathBuf::from(&local_app_data).join("bun/bin"));
            }
            dirs.push(home.join(".bun/bin"));
            dirs.push(home.join(".cargo/bin"));
        }
        #[cfg(not(windows))]
        {
            dirs.push(home.join(".opencode/bin"));
            dirs.push(home.join(".local/bin"));
            dirs.push(home.join(".bun/bin"));
            dirs.push(home.join(".cargo/bin"));
            dirs.push(home.join(".volta/bin"));
            dirs.push(home.join(".npm-global/bin"));
            dirs.push(home.join(".local/share/pnpm"));
            dirs.push(home.join("Library/pnpm"));
            dirs.extend(node_version_bin_dirs(&home));
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/sbin"));
    }
    #[cfg(unix)]
    {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/local/sbin"));
        dirs.push(PathBuf::from("/snap/bin"));
    }
    dirs
}

fn sanitize_shell_path(raw: &str) -> Option<OsString> {
    let line = raw.lines().map(str::trim).rfind(|line| !line.is_empty())?;
    if line.len() > MAX_SHELL_PATH_LENGTH {
        return None;
    }
    let dirs: Vec<&str> = line
        .split(':')
        .filter(|entry| {
            entry.starts_with('/') && std::fs::metadata(entry).is_ok_and(|meta| meta.is_dir())
        })
        .collect();
    if dirs.is_empty() {
        return None;
    }
    Some(OsString::from(dirs.join(":")))
}

#[cfg(unix)]
fn probe_login_shell_path() -> Option<OsString> {
    if std::env::var_os("VEKTORIS_DISABLE_SHELL_PATH").is_some() {
        return None;
    }
    let shell = std::env::var_os("SHELL")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| OsString::from("/bin/sh"));
    let is_fish = Path::new(&shell)
        .file_name()
        .is_some_and(|name| name == "fish");
    let script = if is_fish {
        "string join : $PATH"
    } else {
        "printf %s \"$PATH\""
    };
    let (sender, receiver) = mpsc::channel::<Option<String>>();
    thread::spawn(move || {
        let output = Command::new(&shell)
            .arg("-l")
            .arg("-c")
            .arg(script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output();
        let value = output
            .ok()
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
        let _ = sender.send(value);
    });
    let raw = receiver.recv_timeout(LOGIN_SHELL_TIMEOUT).ok().flatten()?;
    sanitize_shell_path(&raw)
}

#[cfg(not(unix))]
fn probe_login_shell_path() -> Option<OsString> {
    None
}

fn login_shell_path() -> Option<OsString> {
    static CACHE: OnceLock<Option<OsString>> = OnceLock::new();
    CACHE.get_or_init(probe_login_shell_path).clone()
}

fn dedupe_existing_dirs(dirs: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut result = Vec::new();
    for dir in dirs {
        if dir.as_os_str().is_empty() || !dir.is_dir() {
            continue;
        }
        if seen.contains(&dir) {
            continue;
        }
        seen.push(dir.clone());
        result.push(dir);
    }
    result
}

/// Directories used to locate CLI binaries and forwarded to child processes.
///
/// The desktop session `PATH` comes from the launcher and is often much
/// shorter than the one a login shell builds, so the login shell `PATH` and
/// the usual user-level install directories are appended.
pub fn cli_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Some(path) = login_shell_path() {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.extend(well_known_bin_dirs());
    dedupe_existing_dirs(dirs)
}

/// `PATH` value that includes the CLI install directories.
pub fn cli_path_env() -> Option<OsString> {
    std::env::join_paths(cli_search_dirs()).ok()
}

fn resolve_in_dirs(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let names = executable_names(command);
    for dir in dirs {
        for name in &names {
            let candidate = dir.join(name);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// Resolves a bare command name to an absolute path using `cli_search_dirs`.
///
/// Commands that already carry a path (absolute or relative) are returned
/// untouched; when nothing is found the original command is preserved so the
/// spawn error still mentions it.
pub fn resolve_cli_command(command: &str) -> PathBuf {
    if !is_bare_command(command) {
        return PathBuf::from(command);
    }
    resolve_in_dirs(command, &cli_search_dirs()).unwrap_or_else(|| PathBuf::from(command))
}

fn missing_command_error(spec: &CliSpec) -> CoreError {
    let env_hint = match spec.provider_id.as_str() {
        "opencode-cli" => " or set VEKTORIS_OPENCODE_BIN",
        "codex-cli" => " or set VEKTORIS_CODEX_BIN",
        "copilot-cli" => " or set VEKTORIS_COPILOT_BIN",
        _ => "",
    };
    CoreError::Cli(format!(
        "`{}` was not found in PATH nor in the usual install locations. Install the CLI{env_hint}.",
        spec.command
    ))
}

fn apply_path_env(command: &mut Command, spec: &CliSpec) {
    let sets_path = spec
        .env
        .iter()
        .any(|(key, _)| key.eq_ignore_ascii_case("PATH"));
    if sets_path {
        return;
    }
    if let Some(path) = cli_path_env() {
        command.env("PATH", path);
    }
}

fn apply_pty_path_env(command: &mut CommandBuilder, spec: &CliSpec) {
    let sets_path = spec
        .env
        .iter()
        .any(|(key, _)| key.eq_ignore_ascii_case("PATH"));
    if sets_path {
        return;
    }
    if let Some(path) = cli_path_env() {
        command.env("PATH", path);
    }
}

pub fn run_spec(
    provider_id: &str,
    prompt: &str,
    model: Option<&str>,
    cwd: Option<PathBuf>,
) -> CoreResult<CliSpec> {
    run_spec_with_permissions(provider_id, prompt, model, cwd, true)
}

/// Whether the CLI may act on its own. `false` keeps every permission request
/// in front of the user instead of pre-approving it.
pub fn run_spec_with_permissions(
    provider_id: &str,
    prompt: &str,
    model: Option<&str>,
    cwd: Option<PathBuf>,
    allow_all_permissions: bool,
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
        "copilot-cli" => {
            // `-p` runs one prompt non-interactively; JSONL keeps stdout parseable and
            // `--silent` drops the progress banner. In this mode nobody can approve a
            // request, so the shadow worktree runs pre-authorized unless the user turned
            // the blanket approval off — then the run goes through ACP, where Vektoris
            // answers each request in their place.
            let command =
                std::env::var("VEKTORIS_COPILOT_BIN").unwrap_or_else(|_| "copilot".into());
            let mut spec = CliSpec::new("copilot-cli", command)
                .arg("--output-format")
                .arg("json");
            if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
                spec = spec.arg("--model").arg(model);
            }
            spec = spec.arg("--silent");
            if allow_all_permissions {
                spec = spec
                    .arg("--allow-all")
                    .arg("--no-ask-user")
                    .arg("-p")
                    .arg(prompt);
            } else {
                spec = spec.arg("--acp");
            }
            spec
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
        "copilot-cli" => {
            let command =
                std::env::var("VEKTORIS_COPILOT_BIN").unwrap_or_else(|_| "copilot".into());
            // Device code also works over SSH and in headless terminals.
            Ok(CliSpec::new("copilot-cli", command)
                .arg("login")
                .arg("--device-code"))
        }
        other => Err(CoreError::Cli(format!(
            "provider {other} is not a CLI agent"
        ))),
    }
}

/// Token counters as the front end expects them (`TokenUsage` in shared-protocol).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

/// Copilot keeps exact counters out of the transcript and writes them to the file
/// named by `--usage-output-file`. The path lives in a per-process directory so a
/// crashed run cannot be read as another run's counters.
pub fn copilot_usage_path() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vektoris-copilot-{}", std::process::id()));
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    dir.join(format!("usage-{stamp}.json"))
}

/// Reads the counters Copilot wrote. `input + cache_read + cache_write` is the
/// prompt the model actually saw, which is what the other providers report.
pub fn parse_copilot_usage(contents: &str) -> Option<TokenUsage> {
    let value: serde_json::Value = serde_json::from_str(contents).ok()?;
    let count = |path: &[&str]| -> u64 {
        let mut cursor = &value;
        for key in path {
            match cursor.get(*key) {
                Some(next) => cursor = next,
                None => return 0,
            }
        }
        cursor.as_u64().unwrap_or_default()
    };
    let prompt = count(&["tokenDetails", "input", "tokenCount"])
        + count(&["tokenDetails", "cache_read", "tokenCount"])
        + count(&["tokenDetails", "cache_write", "tokenCount"]);
    let completion = count(&["tokenDetails", "output", "tokenCount"]);
    if prompt == 0 && completion == 0 {
        return None;
    }
    Some(TokenUsage {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
    })
}

/// Runs a CLI with piped stdio. Output is streamed line by line.
pub fn run_process<F>(spec: &CliSpec, on_line: F) -> CoreResult<ProcessResult>
where
    F: Fn(&str, StreamKind) + Send + Sync + 'static,
{
    run_process_inner(spec, on_line, None)
}

/// Same as [`run_process`], but watches `cancelled` and kills the child process
/// when the user stops the agent from the UI.
pub fn run_process_with_cancel<F>(
    spec: &CliSpec,
    on_line: F,
    cancelled: Arc<AtomicBool>,
) -> CoreResult<ProcessResult>
where
    F: Fn(&str, StreamKind) + Send + Sync + 'static,
{
    run_process_inner(spec, on_line, Some(cancelled))
}

#[cfg(unix)]
fn kill_process_tree(child: &mut std::process::Child) {
    // The child was spawned in its own process group, so the negative PID
    // reaches helper processes started by the CLI (for example sh -c ...).
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
}

#[cfg(not(unix))]
fn kill_process_tree(child: &mut std::process::Child) {
    let pid = child.id().to_string();
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

/// The folders an agent working in `worktree` also needs to read. A workspace
/// that is only a meta-repository keeps its projects in subfolders (or beside
/// it), so the workspace root, its first-level folders and $HOME are granted
/// as well; a plain workspace grants just its worktree, which is what the CLI
/// already allows by default.
pub fn workspace_access_dirs(workspace_root: &Path, worktree: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut add = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && dir.is_dir() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    };
    add(worktree.to_path_buf());
    add(workspace_root.to_path_buf());
    if let Ok(entries) = std::fs::read_dir(workspace_root) {
        let mut children: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.is_dir() && !path.ends_with(".git"))
            .collect();
        children.sort();
        for child in children {
            add(child);
        }
    }
    add(home_dir().unwrap_or_default());
    dirs
}

/// Whether this CLI run talks to Vektoris instead of running on its own: the
/// spec then holds the arguments of a conversation, not of one prompt.
pub fn asks_before_acting(provider_id: &str) -> bool {
    provider_id == "copilot-cli"
}

/// Rewrites the non-interactive `-p` arguments as ACP arguments for the runs
/// placed under manual permissions: the prompt goes over the session instead
/// of the command line, and pre-approval flags are dropped so the agent asks.
pub fn acp_run_args(provider_id: &str, args: &[String]) -> CoreResult<(Vec<String>, String)> {
    if !asks_before_acting(provider_id) {
        return Err(CoreError::Cli(format!(
            "provider {provider_id} does not talk over ACP"
        )));
    }
    let mut prompt = None;
    let mut converted = Vec::with_capacity(args.len());
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "-p" => {
                prompt = args.get(index + 1).cloned();
                index += 2;
            }
            "--acp" | "--no-ask-user" | "--allow-all" | "--allow-all-tools"
            | "--allow-all-paths" | "--allow-all-urls" => {
                index += 1;
            }
            _ => {
                converted.push(args[index].clone());
                index += 1;
            }
        }
    }
    let prompt =
        prompt.ok_or_else(|| CoreError::Cli("the CLI run carries no prompt".to_string()))?;
    converted.push("--acp".to_string());
    Ok((converted, prompt))
}

/// Whether the CLI treats `--add-dir` as an allowlist, in which case the
/// session directory has to be granted too: the worktree lives elsewhere.
pub fn grants_dirs_via_flag(provider_id: &str) -> bool {
    provider_id == "copilot-cli"
}

/// The agent may read the project it works on and the folders it lives in.
/// A directory that does not exist would only make the CLI complain.
pub fn grant_dirs(spec: &CliSpec) -> Vec<PathBuf> {
    if !grants_dirs_via_flag(&spec.provider_id) {
        return Vec::new();
    }
    let mut granted: Vec<PathBuf> = Vec::new();
    let candidates = spec.cwd.iter().chain(spec.access_dirs.iter()).cloned();
    for dir in candidates {
        if dir.is_dir() && !granted.contains(&dir) {
            granted.push(dir);
        }
    }
    granted
}

fn grant_dir_flags(command: &mut Command, spec: &CliSpec) {
    for dir in grant_dirs(spec) {
        command.arg("--add-dir").arg(dir);
    }
}

fn run_process_inner<F>(
    spec: &CliSpec,
    on_line: F,
    cancelled: Option<Arc<AtomicBool>>,
) -> CoreResult<ProcessResult>
where
    F: Fn(&str, StreamKind) + Send + Sync + 'static,
{
    let executable = resolve_cli_command(&spec.command);
    if is_bare_command(&spec.command) && executable == Path::new(&spec.command) {
        return Err(missing_command_error(spec));
    }
    let mut command = Command::new(executable);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Own process group so cancelling the shell also stops its children.
        command.process_group(0);
    }
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
    }
    grant_dir_flags(&mut command, spec);
    for (key, value) in &spec.env {
        command.env(key, value);
    }
    apply_path_env(&mut command, spec);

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

    let status = loop {
        if cancelled
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
        {
            kill_process_tree(&mut child);
            let _ = child.wait();
            let _ = stdout_handle.join();
            let _ = stderr_handle.join();
            return Err(CoreError::Cli("process cancelled".to_string()));
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(error) => return Err(CoreError::Cli(error.to_string())),
        }
    };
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
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    pending_size: Arc<Mutex<Option<(u16, u16)>>>,
}

impl PtyControl {
    pub fn kill(&self) {
        if let Ok(mut killer) = self.killer.lock() {
            if let Some(killer) = killer.as_mut() {
                let _ = killer.kill();
            }
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) -> CoreResult<()> {
        let cols = cols.max(1);
        let rows = rows.max(1);
        if let Ok(mut pending) = self.pending_size.lock() {
            *pending = Some((cols, rows));
        }
        let master = self
            .master
            .lock()
            .map_err(|_| CoreError::Cli("pty master poisoned".to_string()))?;
        let Some(master) = master.as_ref() else {
            return Ok(());
        };
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| CoreError::Cli(error.to_string()))
    }

    fn apply_pending_size(&self) {
        let pending = self.pending_size.lock().ok().and_then(|pending| *pending);
        if let Some((cols, rows)) = pending {
            let _ = self.resize(cols, rows);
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
    let executable = resolve_cli_command(&spec.command);
    if is_bare_command(&spec.command) && executable == Path::new(&spec.command) {
        return Err(missing_command_error(spec));
    }
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize::default())
        .map_err(|error| CoreError::Cli(error.to_string()))?;

    let mut command = CommandBuilder::new(executable);
    command.args(&spec.args);
    for dir in grant_dirs(spec) {
        command.arg("--add-dir");
        command.arg(dir);
    }
    if let Some(cwd) = &spec.cwd {
        command.cwd(cwd);
    }
    for (key, value) in &spec.env {
        command.env(key, value);
    }
    command.env("TERM", "xterm-256color");
    apply_pty_path_env(&mut command, spec);

    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| CoreError::Cli(error.to_string()))?;
    drop(pair.slave);

    let master = pair.master;
    let mut reader = master
        .try_clone_reader()
        .map_err(|error| CoreError::Cli(error.to_string()))?;

    if let Some(control) = &control {
        if let Ok(mut killer) = control.killer.lock() {
            *killer = Some(child.clone_killer());
        }
        if let Ok(writer) = master.take_writer() {
            if let Ok(mut slot) = control.writer.lock() {
                *slot = Some(writer);
            }
        }
        if let Ok(mut slot) = control.master.lock() {
            *slot = Some(master);
        }
        control.apply_pending_size();
    }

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

        let copilot =
            run_spec("copilot-cli", "fix it", Some("gpt-5.3-codex"), None).expect("copilot");
        assert_eq!(copilot.command, "copilot");
        assert_eq!(
            copilot.args,
            vec![
                "--output-format",
                "json",
                "--model",
                "gpt-5.3-codex",
                "--silent",
                "--allow-all",
                "--no-ask-user",
                "-p",
                "fix it"
            ]
        );

        assert!(run_spec("groq", "x", None, None).is_err());
    }

    #[test]
    fn keeps_every_permission_in_front_of_the_user_on_demand() {
        // With the blanket approval off, the run has to talk back: ACP is the
        // channel where a permission request can be answered.
        let manual = run_spec_with_permissions(
            "copilot-cli",
            "fix it",
            None,
            Some(PathBuf::from("/tmp")),
            false,
        )
        .expect("copilot");
        assert_eq!(
            manual.args,
            vec!["--output-format", "json", "--silent", "--acp"]
        );
        assert!(!manual.args.contains(&"--no-ask-user".to_string()));
        assert!(!manual.args.contains(&"--allow-all".to_string()));
        assert_eq!(manual.cwd, Some(PathBuf::from("/tmp")));

        // The other agents ignore the switch: they have no such conversation.
        let codex =
            run_spec_with_permissions("codex-cli", "fix it", None, None, false).expect("codex");
        assert_eq!(codex.args, vec!["exec", "--json", "fix it"]);
    }

    #[test]
    fn rewrites_the_prompt_run_as_an_acp_conversation() {
        let args = vec![
            "-p".to_string(),
            "fix it".to_string(),
            "--output-format".to_string(),
            "json".to_string(),
            "--silent".to_string(),
            "--allow-all".to_string(),
            "--no-ask-user".to_string(),
            "--model".to_string(),
            "gpt-5.3-codex".to_string(),
        ];
        let (converted, prompt) = acp_run_args("copilot-cli", &args).expect("copilot");
        assert_eq!(prompt, "fix it");
        assert_eq!(
            converted,
            vec![
                "--output-format",
                "json",
                "--silent",
                "--model",
                "gpt-5.3-codex",
                "--acp"
            ]
        );
        assert!(acp_run_args("codex-cli", &args).is_err());
    }

    #[test]
    fn grants_the_worktree_and_the_workspace_to_a_list_cli() {
        // A meta-repository keeps the project it works on in a subfolder.
        let temp = tempfile::TempDir::new().expect("temp");
        let workspace = temp.path().join("workspace");
        let project = workspace.join("caixa-core");
        let worktree = temp.path().join("worktrees").join("hotfix-shadow");
        for dir in [&workspace, &project, &worktree] {
            std::fs::create_dir_all(dir).expect("dirs");
        }

        let dirs = workspace_access_dirs(&workspace, &worktree);
        assert_eq!(dirs.first(), Some(&worktree));
        assert!(dirs.contains(&workspace));
        assert!(dirs.contains(&project));
        // Nothing is repeated, and a missing workspace does not sneak in.
        assert_eq!(
            dirs.len(),
            dirs.iter().collect::<std::collections::HashSet<_>>().len()
        );
        let ghost = workspace_access_dirs(&temp.path().join("ghost"), &worktree);
        assert!(!ghost.contains(&temp.path().join("ghost")));

        // Only the CLIs that take an allowlist receive the flag; the others
        // would refuse an argument they do not know.
        assert!(grants_dirs_via_flag("copilot-cli"));
        assert!(!grants_dirs_via_flag("codex-cli"));
        let spec = CliSpec::new("copilot-cli", "copilot")
            .cwd(&worktree)
            .access_dirs(vec![workspace.clone(), project.clone()]);
        assert_eq!(grant_dirs(&spec).len(), 3);
        let elsewhere = CliSpec::new("codex-cli", "codex")
            .cwd(&worktree)
            .access_dirs(vec![workspace.clone()]);
        assert!(grant_dirs(&elsewhere).is_empty());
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
        assert_eq!(
            login_spec("copilot-cli").expect("copilot").args,
            vec!["login", "--device-code"]
        );
    }

    #[test]
    fn parses_copilot_token_counters() {
        // Shape written by Copilot CLI 1.0.122.
        let usage = parse_copilot_usage(
            r#"{"totalPremiumRequestCost":1,"totalUserRequests":1,
               "tokenDetails":{"input":{"tokenCount":200},
                              "cache_read":{"tokenCount":50},
                              "cache_write":{"tokenCount":0},
                              "output":{"tokenCount":5}}}"#,
        )
        .expect("counters");
        assert_eq!(
            usage,
            TokenUsage {
                prompt_tokens: 250,
                completion_tokens: 5,
                total_tokens: 255,
            }
        );
        // A file without counters must not be reported as a zero-usage run.
        assert!(parse_copilot_usage(r#"{"tokenDetails":{}}"#).is_none());
        assert!(parse_copilot_usage("not json").is_none());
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

    #[cfg(unix)]
    #[test]
    fn cancels_a_running_process() {
        use std::time::Instant;

        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_flag = Arc::clone(&cancelled);
        let spec = CliSpec::new("test", "sh").arg("-c").arg("sleep 5");
        let started = Instant::now();
        let worker =
            thread::spawn(move || run_process_with_cancel(&spec, |_line, _kind| {}, worker_flag));
        thread::sleep(Duration::from_millis(100));
        cancelled.store(true, Ordering::SeqCst);
        let result = worker.join().expect("worker thread");
        assert!(result.is_err());
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn runs_interactive_commands_in_a_pty() {
        let spec = CliSpec::new("test", "sh").arg("-c").arg("printf 'pty-ok'");
        let mut output = Vec::new();
        let result = run_pty(&spec, None, |chunk, _| output.extend_from_slice(chunk)).expect("pty");
        assert_eq!(result.exit_code, 0);
        assert!(String::from_utf8_lossy(&output).contains("pty-ok"));
    }

    #[cfg(unix)]
    #[test]
    fn resolves_commands_from_extra_bin_dirs() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let binary = dir.path().join("fake-opencode");
        std::fs::write(&binary, "#!/bin/sh\n").expect("write");
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).expect("chmod");

        let dirs = vec![dir.path().to_path_buf()];
        assert_eq!(resolve_in_dirs("fake-opencode", &dirs), Some(binary));
        assert_eq!(resolve_in_dirs("missing-opencode", &dirs), None);
    }

    #[test]
    fn keeps_explicit_paths_untouched() {
        assert_eq!(
            resolve_cli_command("/opt/tools/opencode"),
            PathBuf::from("/opt/tools/opencode")
        );
        assert_eq!(
            resolve_cli_command("./bin/codex"),
            PathBuf::from("./bin/codex")
        );
    }

    #[test]
    fn reports_missing_cli_with_actionable_message() {
        let spec = CliSpec::new("codex-cli", "vektoris-cli-that-does-not-exist");
        let error = run_pty(&spec, None, |_, _| {}).expect_err("missing cli");
        let message = error.to_string();
        assert!(message.contains("was not found in PATH"));
        assert!(message.contains("VEKTORIS_CODEX_BIN"));
    }
}
