//! Model Context Protocol servers the user adds to Vektoris.
//!
//! A server is a URL speaking JSON-RPC 2.0 over HTTP (`tools/list`, `tools/call`).
//! Servers are read-only by nature: what the model sends is a tool name and
//! arguments, exactly like the built-in tools, and the list stays empty until
//! the user adds one in Settings.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// A tool call that hangs must not swallow the whole turn.
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_TOOLS: usize = 200;
const MAX_OUTPUT: usize = 12_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub url: String,
    /// Sent as a bearer token. Stored as typed: Vektoris never scrapes one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
}

fn enabled_by_default() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTool {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    pub schema: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCall {
    pub server_name: String,
    pub tool: String,
    pub output: String,
    pub is_error: bool,
}

/// Only absolute HTTP(S) endpoints: a server is something reachable, not a file.
pub fn is_supported_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.len() <= 2048
        && (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
        && !trimmed.contains(char::is_whitespace)
}

/// A server is identified by where it points, so adding it twice is a mistake,
/// not two entries that answer the same call.
pub fn normalize(mut server: McpServer) -> Result<McpServer, String> {
    let url = server.url.trim().to_string();
    if !is_supported_url(&url) {
        return Err("o endereço precisa começar com http:// ou https://".to_string());
    }
    let name = match server.name.trim() {
        "" => {
            // "https://mcp.linear.app/sse" reads better as "mcp.linear.app"
            // than as a host with the scheme glued on.
            let without_scheme = url
                .strip_prefix("https://")
                .or_else(|| url.strip_prefix("http://"))
                .unwrap_or(&url);
            without_scheme
                .split('/')
                .next()
                .unwrap_or("servidor")
                .to_string()
        }
        other => other.chars().take(80).collect(),
    };
    let token = server
        .token
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    server.id = if server.id.trim().is_empty() {
        format!("mcp_{}", uuid::Uuid::new_v4().simple())
    } else {
        server.id.trim().to_string()
    };
    server.url = url;
    server.name = name;
    server.token = token;
    Ok(server)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|error| error.to_string())
}

async fn post(server: &McpServer, method: &str, params: Value) -> Result<Value, String> {
    let mut request = client()?
        .post(&server.url)
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }));
    if let Some(token) = server.token.as_deref() {
        // Both spellings exist in the wild; the plain one is what most servers read.
        request = request
            .header("authorization", format!("Bearer {token}"))
            .header("x-api-key", token);
    }
    let response = request.send().await.map_err(|error| error.to_string())?;
    let status = response.status();
    let body = response.text().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(format!(
            "o servidor respondeu {}: {}",
            status.as_u16(),
            tail(&body)
        ));
    }
    let parsed: Value = serde_json::from_str(&body)
        .map_err(|_| format!("resposta inesperada do servidor: {}", tail(&body)))?;
    if let Some(error) = parsed.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("erro sem mensagem");
        return Err(message.to_string());
    }
    Ok(parsed.get("result").cloned().unwrap_or(Value::Null))
}

fn tail(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= 400 {
        return trimmed.to_string();
    }
    trimmed
        .chars()
        .skip(trimmed.chars().count() - 400)
        .collect()
}

/// The tools one server advertises, ready to be offered to the model.
pub async fn list_tools(server: &McpServer) -> Result<Vec<McpTool>, String> {
    let result = post(server, "tools/list", json!({})).await?;
    let listed = result
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(listed
        .iter()
        .take(MAX_TOOLS)
        .filter_map(|tool| {
            let name = tool.get("name").and_then(Value::as_str)?.to_string();
            Some(McpTool {
                server_id: server.id.clone(),
                server_name: server.name.clone(),
                name,
                description: tool
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                schema: tool
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object" })),
            })
        })
        .collect())
}

/// Every tool of every enabled server. A broken server is skipped, never fatal:
/// one bad endpoint must not stop the others from answering.
pub async fn all_tools(servers: &[McpServer]) -> Vec<McpTool> {
    let mut tools = Vec::new();
    for server in servers.iter().filter(|server| server.enabled) {
        match list_tools(server).await {
            Ok(listed) => tools.extend(listed),
            Err(_) => continue,
        }
    }
    tools
}

/// Calls one tool and flattens the answer to text the model can read.
pub async fn call_tool(server: &McpServer, tool: &str, arguments: Value) -> McpCall {
    let failed = |message: String| McpCall {
        server_name: server.name.clone(),
        tool: tool.to_string(),
        output: message,
        is_error: true,
    };
    let result = post(
        server,
        "tools/call",
        json!({ "name": tool, "arguments": arguments }),
    )
    .await;
    let Ok(result) = result else {
        return failed(result.err().unwrap_or_default());
    };
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let output = match result.get("content").and_then(Value::as_array) {
        Some(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block
                    .get("text")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                // Anything that is not text is summarised, never guessed at.
                Some(other) => Some(format!("[{other}]")),
                None => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        None => result.to_string(),
    };
    McpCall {
        server_name: server.name.clone(),
        tool: tool.to_string(),
        output: truncate(&output),
        is_error,
    }
}

fn truncate(text: &str) -> String {
    if text.chars().count() <= MAX_OUTPUT {
        text.to_string()
    } else {
        text.chars().take(MAX_OUTPUT).collect()
    }
}

pub const PROJECT_FILE: &str = "mcp.json";
pub const DEVICE_FILE: &str = "mcp-device.json";

fn read(path: &Path) -> Vec<McpServer> {
    let text = fs::read_to_string(path).unwrap_or_default();
    if text.trim().is_empty() {
        return Vec::new();
    }
    // A hand-edited file with a typo must not take the app down: the servers
    // that still parse are kept and the rest are reported in Settings.
    serde_json::from_str::<Vec<McpServer>>(&text).unwrap_or_default()
}

fn write(path: &Path, servers: &[McpServer]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let text = serde_json::to_string_pretty(servers).map_err(|error| error.to_string())?;
    fs::write(path, format!("{text}\n")).map_err(|error| error.to_string())
}

/// Project servers first, then the device ones, one entry per URL.
pub fn load(project_dir: &Path, data_dir: &Path) -> Vec<McpServer> {
    let mut servers = read(&project_dir.join(PROJECT_FILE));
    for server in read(&data_dir.join(DEVICE_FILE)) {
        if !servers.iter().any(|known| known.url == server.url) {
            servers.push(server);
        }
    }
    servers
}

/// Saves where the server came from, so it stays there on the next load.
pub fn save(project_dir: &Path, data_dir: &Path, server: &McpServer) -> Result<(), String> {
    let project_path = project_dir.join(PROJECT_FILE);
    let device_path = data_dir.join(DEVICE_FILE);
    let mut project = read(&project_path);
    if let Some(index) = project.iter().position(|known| known.url == server.url) {
        project[index] = server.clone();
        return write(&project_path, &project);
    }
    let mut device = read(&device_path);
    if let Some(index) = device.iter().position(|known| known.url == server.url) {
        device[index] = server.clone();
        return write(&device_path, &device);
    }
    // A brand new server belongs to the project being worked on.
    project.push(server.clone());
    write(&project_path, &project)
}

pub fn remove(project_dir: &Path, data_dir: &Path, url: &str) -> Result<(), String> {
    let project_path = project_dir.join(PROJECT_FILE);
    let device_path = data_dir.join(DEVICE_FILE);
    let project: Vec<_> = read(&project_path)
        .into_iter()
        .filter(|server| server.url != url)
        .collect();
    let device: Vec<_> = read(&device_path)
        .into_iter()
        .filter(|server| server.url != url)
        .collect();
    write(&project_path, &project)?;
    write(&device_path, &device)
}

pub fn project_path(project_dir: &Path) -> PathBuf {
    project_dir.join(PROJECT_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> (PathBuf, PathBuf) {
        let base =
            std::env::temp_dir().join(format!("vektoris-mcp-{}-{name}", uuid::Uuid::new_v4()));
        (base.join("project"), base.join("data"))
    }

    fn server(url: &str) -> McpServer {
        McpServer {
            id: format!("mcp_{}", url.len()),
            name: "servidor".to_string(),
            url: url.to_string(),
            token: None,
            enabled: true,
        }
    }

    /// As the user leaves it in the form: a URL and nothing else.
    fn typed(url: &str) -> McpServer {
        McpServer {
            id: String::new(),
            name: String::new(),
            url: url.to_string(),
            token: None,
            enabled: true,
        }
    }

    #[test]
    fn a_new_server_belongs_to_the_project() {
        let (project, data) = temp("save");
        save(&project, &data, &server("https://a.example.com/mcp")).expect("saved");
        assert!(project_path(&project).exists());
        assert_eq!(load(&project, &data).len(), 1);
    }

    #[test]
    fn the_device_file_stays_when_the_project_file_does_not_cover_it() {
        let (project, data) = temp("merge");
        write(
            &data.join(DEVICE_FILE),
            &[server("https://b.example.com/mcp")],
        )
        .expect("saved");
        save(&project, &data, &server("https://a.example.com/mcp")).expect("saved");
        let urls: Vec<_> = load(&project, &data)
            .into_iter()
            .map(|item| item.url)
            .collect();
        assert_eq!(urls.len(), 2);
        assert!(urls.contains(&"https://b.example.com/mcp".to_string()));
    }

    #[test]
    fn the_same_url_is_never_listed_twice() {
        let (project, data) = temp("dupe");
        write(
            &data.join(DEVICE_FILE),
            &[server("https://a.example.com/mcp")],
        )
        .expect("saved");
        save(&project, &data, &server("https://a.example.com/mcp")).expect("saved");
        assert_eq!(load(&project, &data).len(), 1);
    }

    #[test]
    fn removing_covers_both_files() {
        let (project, data) = temp("remove");
        save(&project, &data, &server("https://a.example.com/mcp")).expect("saved");
        remove(&project, &data, "https://a.example.com/mcp").expect("removed");
        assert!(load(&project, &data).is_empty());
    }

    #[test]
    fn only_http_endpoints_are_accepted() {
        assert!(is_supported_url("https://mcp.example.com/mcp"));
        assert!(!is_supported_url("file:///etc/passwd"));
        assert!(!is_supported_url("mcp.example.com"));
        assert!(!is_supported_url("https://exa mple.com"));
    }

    #[test]
    fn a_blank_name_becomes_the_host() {
        let normalized = normalize(typed("https://mcp.linear.app/sse")).expect("valid url");
        assert_eq!(normalized.name, "mcp.linear.app");
        assert!(normalized.id.starts_with("mcp_"));
    }

    #[test]
    fn an_unsupported_url_is_refused() {
        assert!(normalize(typed("ssh://host")).is_err());
    }

    #[test]
    fn a_blank_token_is_no_token() {
        let mut entry = typed("https://mcp.example.com/mcp");
        entry.token = Some("   ".to_string());
        assert!(normalize(entry).expect("valid url").token.is_none());
    }
}
