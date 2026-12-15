//! One GitHub Copilot run, followed over ACP.
//!
//! `copilot -p` cannot ask anyone anything: a tool request it may not approve
//! ends as a denial. ACP (Agent Client Protocol, JSON-RPC over stdio) keeps the
//! conversation open instead, so a `session/request_permission` becomes a card
//! on the window and on the paired phone, and the answer goes back to the agent.
//! What the agent writes is handed on in the format `-p --output-format json`
//! uses, so nothing downstream knows which channel a run took.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use vektoris_core::cli::{grant_dirs, resolve_cli_command, CliSpec, ProcessResult};
use vektoris_core::error::{CoreError, CoreResult};

/// A run nobody holds a conversation with for this long is over.
const IDLE_LIMIT: Duration = Duration::from_secs(30 * 60);
/// Exit code for a run Vektoris itself ended (cancelled or the link broke).
const ENDED_BY_VEKTORIS: i32 = -1;
/// How long a silent agent is waited on before the stop request is looked at.
const POLL: Duration = Duration::from_millis(200);

/// Asked before the agent uses a tool. True lets it through.
pub type Approval = Arc<dyn Fn(&str) -> bool + Send + Sync>;

fn send(stdin: &mut ChildStdin, message: &Value) -> std::io::Result<()> {
    stdin.write_all(message.to_string().as_bytes())?;
    stdin.write_all(b"\n")?;
    stdin.flush()
}

/// What the permission card shows: the command itself, when there is one.
fn request_title(tool_call: &Value) -> String {
    let field = |key: &str| {
        tool_call
            .get("rawInput")
            .and_then(|input| input.get(key))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    let title = tool_call
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty());
    match (field("command").or_else(|| field("path")), title) {
        (Some(command), Some(title)) if command != title => format!("{title}\n({command})"),
        (Some(command), _) => command.to_string(),
        (None, Some(title)) => title.to_string(),
        (None, None) => "uma ferramenta do agente".to_string(),
    }
}

/// The option the agent offers for `allow`, or its opposite for `reject`.
fn option_starting_with<'a>(options: &'a Value, prefix: &str) -> Option<&'a str> {
    options
        .as_array()
        .into_iter()
        .flatten()
        .find(|option| {
            option
                .get("kind")
                .and_then(Value::as_str)
                .is_some_and(|kind| kind.starts_with(prefix))
        })
        .and_then(|option| option.get("optionId"))
        .and_then(Value::as_str)
}

/// The answer to one `session/request_permission`.
fn permission_answer(options: &Value, approved: bool) -> Value {
    let chosen = option_starting_with(options, if approved { "allow" } else { "reject" });
    match chosen {
        Some(option) => json!({ "outcome": { "outcome": "selected", "optionId": option } }),
        // The shape of the options changed: refuse instead of guessing.
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// One line, if any arrived within `wait`. A silent agent (a long command, a
/// thought without a word) still lets the loop notice a stop request.
fn read_line(reader: &mut BufReader<ChildStdout>, line: &mut String, wait: Duration) -> usize {
    let deadline = Instant::now() + wait;
    loop {
        match reader.read_line(line) {
            Ok(read) if read > 0 || Instant::now() >= deadline => return read,
            Err(_) => return 0,
            Ok(_) => thread::sleep(Duration::from_millis(20)),
        }
    }
}

fn spawn(spec: &CliSpec) -> CoreResult<Child> {
    let mut command = Command::new(resolve_cli_command(&spec.command));
    command
        .args(&spec.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // A terminal is optional here; the tool call already went through Vektoris.
        .env("GIT_PAGER", "cat");
    // The session directory and the folders the spec grants; `cwd` is granted
    // like any other folder, so a workspace living elsewhere is readable.
    let mut dirs = grant_dirs(spec);
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
        dirs.push(cwd.clone());
    }
    for dir in dirs {
        // A flag (120s) per call: the exec closes stdin, which would end the run.
        command.arg("--add-dir").arg(dir);
    }
    command
        .spawn()
        .map_err(|error| CoreError::Cli(error.to_string()))
}

/// The counters of the finished run, in the shape the usage file holds: the
/// same reader then serves both modes.
pub fn usage_file_body(usage: &Value) -> Option<String> {
    let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or_default();
    let prompt = count("inputTokens");
    let completion = count("outputTokens");
    if prompt == 0 && completion == 0 {
        return None;
    }
    Some(
        json!({
            "tokenDetails": {
                "input": { "tokenCount": prompt },
                "output": { "tokenCount": completion },
            }
        })
        .to_string(),
    )
}

/// One prompt, end to end, over ACP.
pub fn run_session(
    spec: &CliSpec,
    prompt: &str,
    approval: Approval,
    cancelled: Arc<AtomicBool>,
    usage_path: Option<PathBuf>,
) -> CoreResult<ProcessResult> {
    let mut child = spawn(spec)?;
    let Some(stdin) = child.stdin.take() else {
        let _ = child.kill();
        return Err(CoreError::Cli("the agent has no stdin".to_string()));
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Err(CoreError::Cli("the agent has no stdout".to_string()));
    };
    let stderr = child.stderr.take().map(|stderr| {
        thread::spawn(move || {
            BufReader::new(stderr)
                .lines()
                .map_while(Result::ok)
                .collect::<Vec<_>>()
                .join("\n")
        })
    });
    let writer = Arc::new(Mutex::new(stdin));
    let cwd = spec
        .cwd
        .as_ref()
        .map(|path| path.to_string_lossy().to_string())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|path| path.to_string_lossy().to_string())
        })
        .unwrap_or_default();

    // 1 starts the handshake, 2 asks for the session, 3 sends the prompt.
    let handshake = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            // Copilot only speaks when it may stream: a client without
            // terminal and file access would get nothing back.
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false,
            },
        },
    });
    let mut outbox = vec![handshake.clone()];
    let mut session: Option<String> = None;
    let mut prompted = false;
    let mut last_text = String::new();
    let mut exit_code = 0;
    let mut last_activity = Instant::now();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();

    loop {
        // Whatever is queued goes first: the former step may have been answered
        // by a notification from the agent.
        while let Some(message) = outbox.pop() {
            let mut stdin = writer
                .lock()
                .expect("the writer is never held across a call");
            if send(&mut stdin, &message).is_err() {
                exit_code = ENDED_BY_VEKTORIS;
                break;
            }
        }
        if exit_code != 0 {
            break;
        }
        if cancelled.load(Ordering::SeqCst) || last_activity.elapsed() > IDLE_LIMIT {
            exit_code = ENDED_BY_VEKTORIS;
            break;
        }
        line.clear();
        // A poll, not a wait: the agent says nothing while a tool of its own
        // runs, and a stop request must still be noticed then.
        if read_line(&mut reader, &mut line, POLL) == 0 {
            if cancelled.load(Ordering::SeqCst) || last_activity.elapsed() > IDLE_LIMIT {
                exit_code = ENDED_BY_VEKTORIS;
            }
            continue;
        }
        last_activity = Instant::now();
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let result = message.get("result").cloned().unwrap_or(Value::Null);
        // The agent notifies as often as it answers, and its notices carry ids
        // too: only a reply to a method we called moves the run forward.
        let reply = if message.get("method").is_some() {
            None
        } else {
            message.get("id").and_then(Value::as_i64)
        };
        match reply {
            Some(1) => {
                outbox.push(json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "session/new",
                    "params": {
                        "cwd": cwd,
                        "mcpServers": [],
                        // No prompt is coming on stdin: the run is one prompt.
                        "_meta": { "copilot": { "mode": "oneShot" } },
                    },
                }));
            }
            Some(2) => {
                session = result
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if session.is_none() {
                    exit_code = ENDED_BY_VEKTORIS;
                    break;
                }
            }
            Some(3) => {
                exit_code = if result.get("error").is_some() { 1 } else { 0 };
                // No `--usage-output-file` next to `--acp`: the counters arrive here.
                if let Some(body) = result.get("usage").and_then(usage_file_body) {
                    if let Some(path) = usage_path {
                        let _ = std::fs::write(path, body);
                    }
                }
                break;
            }
            // An answer the agent sent back on its own: nothing to decide.
            Some(_) => {}
            None => {
                let method = message
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let params = message.get("params").cloned().unwrap_or(Value::Null);
                if method == "session/request_permission" {
                    let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
                    let approved = approval(&request_title(&tool_call));
                    let options = params.get("options").cloned().unwrap_or(Value::Null);
                    // A reply, and answered at once: the agent reuses ids for its own
                    // notices, so a queued answer could shadow or be shadowed.
                    let answer = json!({
                        "jsonrpc": "2.0",
                        "id": message.get("id").cloned().unwrap_or_else(|| json!(0)),
                        "result": permission_answer(&options, approved),
                    });
                    let mut stdin = writer
                        .lock()
                        .expect("the writer is never held across a call");
                    if send(&mut stdin, &answer).is_err() {
                        exit_code = ENDED_BY_VEKTORIS;
                        break;
                    }
                } else if method == "session/update" {
                    let update = params.get("update").cloned().unwrap_or(Value::Null);
                    // Reasoning is not part of the answer; only what the agent says.
                    if update.get("sessionUpdate").and_then(Value::as_str)
                        == Some("agent_message_chunk")
                    {
                        let chunk = update
                            .get("content")
                            .and_then(|content| content.get("text"));
                        if let Some(chunk) = chunk.and_then(Value::as_str) {
                            last_text.push_str(chunk);
                        }
                    }
                }
            }
        }
        if let (Some(session), false) = (session.as_ref(), prompted) {
            prompted = true;
            outbox.push(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "session/prompt",
                "params": {
                    "sessionId": session,
                    "prompt": [{ "type": "text", "text": prompt }],
                },
            }));
        }
    }

    let _ = child.kill();
    let _ = child.wait();
    let stderr = stderr
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    Ok(ProcessResult {
        exit_code,
        stdout: last_text,
        stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_shows_the_command_the_agent_asked_to_run() {
        let tool_call = json!({
            "title": "echo hi > c.txt && cat c.txt",
            "kind": "execute",
            "rawInput": { "command": "echo hi > c.txt && cat c.txt", "description": "Write hi" },
        });
        assert_eq!(request_title(&tool_call), "echo hi > c.txt && cat c.txt");

        // An edit is described by the file it touches, not by a command line.
        let edit = json!({ "rawInput": { "path": "/tmp/a.txt" } });
        assert_eq!(request_title(&edit), "/tmp/a.txt");
        assert_eq!(request_title(&Value::Null), "uma ferramenta do agente");
    }

    #[test]
    fn the_answer_picks_the_option_the_agent_offered() {
        let options = json!([
            { "optionId": "allow_once", "kind": "allow_once", "name": "Allow once" },
            { "optionId": "reject_once", "kind": "reject_once", "name": "Deny" }
        ]);
        assert_eq!(
            permission_answer(&options, true)["outcome"]["optionId"],
            "allow_once"
        );
        assert_eq!(
            permission_answer(&options, false)["outcome"]["optionId"],
            "reject_once"
        );
        // A request without a rejection option is still refused, never guessed.
        let only_allow = json!([{ "optionId": "allow_once", "kind": "allow_once" }]);
        assert_eq!(
            permission_answer(&only_allow, false)["outcome"]["outcome"],
            "cancelled"
        );
    }

    #[test]
    fn the_counters_from_the_answer_read_back_as_the_usage_file() {
        let usage = json!({ "inputTokens": 120, "outputTokens": 30 });
        let body = usage_file_body(&usage).expect("a run that spent tokens is reported");
        let parsed = vektoris_core::cli::parse_copilot_usage(&body).expect("same reader");
        assert_eq!(parsed.prompt_tokens, 120);
        assert_eq!(parsed.completion_tokens, 30);
        assert_eq!(parsed.total_tokens, 150);
        assert_eq!(
            usage_file_body(&json!({ "inputTokens": 0, "outputTokens": 0 })),
            None
        );
    }
}
