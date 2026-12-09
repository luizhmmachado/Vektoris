//! LAN companion bridge. The wire format intentionally mirrors
//! `packages/shared-protocol/src/bridge.ts` and stays JSON based so a future
//! cloud relay can reuse the same commands and events.

use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use chrono::{SecondsFormat, Utc};
use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::state::{now, AppState, TimelineEntry};
use tauri::{AppHandle, Emitter, Manager};
use vektoris_core::CoreError;

const DEFAULT_PORT: u16 = 47_921;
const PROTOCOL_VERSION: u8 = 1;
const BRIDGE_TOKEN_FILE: &str = "bridge-token";
/// Overrides where the exported companion site is read from.
const SITE_DIR_ENV: &str = "VEKTORIS_WEB_DIR";
const SITE_INDEX: &str = "index.html";

/// The browser build of the companion lives in `apps/mobile/dist-web`, is
/// copied into the bundle as `web/`, and is served from the bridge so an iPhone
/// pairs over the same LAN or tailnet address as the APK, without a public host.
fn site_dir(app: &AppHandle) -> Option<PathBuf> {
    let candidates = std::env::var(SITE_DIR_ENV)
        .ok()
        .map(PathBuf::from)
        .into_iter()
        .chain(app.path().resource_dir().ok().map(|dir| dir.join("web")))
        .chain([Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mobile/dist-web")]);
    candidates
        .into_iter()
        .find(|dir| dir.join(SITE_INDEX).is_file())
}

/// Rejects absolute paths and `..` so the static route cannot escape its folder.
fn site_relative(path: &str) -> Option<PathBuf> {
    let mut relative = PathBuf::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => continue,
            ".." => return None,
            value if value.contains('\\') || value.contains('\0') => return None,
            value => relative.push(value),
        }
    }
    if relative.as_os_str().is_empty() {
        relative.push(SITE_INDEX);
    }
    Some(relative)
}

fn site_content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|value| value.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("map") => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// The pairing token survives desktop restarts so a phone that was paired once
/// can reconnect without scanning a new QR code. The file is kept private to the
/// current user and the payload exposes a bounded expiry for the UI.
fn load_or_create_token(data_dir: &Path) -> String {
    let path = data_dir.join(BRIDGE_TOKEN_FILE);
    if let Ok(existing) = fs::read_to_string(&path) {
        let token = existing.trim().to_string();
        if token.len() >= 16
            && token.len() <= 128
            && token
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '-')
        {
            return token;
        }
    }
    persist_bridge_token(data_dir)
}

/// Issues a fresh pairing code. Called when the user suspects the old one
/// leaked; every phone has to scan the new QR code.
pub fn persist_bridge_token(data_dir: &Path) -> String {
    let path = data_dir.join(BRIDGE_TOKEN_FILE);
    let token = Uuid::new_v4().to_string();
    if let Err(error) = fs::write(&path, &token) {
        eprintln!("bridge: could not write {}: {error}", path.display());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    token
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingPayload {
    pub version: u8,
    pub ip: String,
    pub port: u16,
    pub session_token: String,
    pub workspace_name: String,
    pub expires_at: String,
    /// Omitted when absent: the QR code is JSON parsed by the phone, and a
    /// literal `null` used to make older clients reject the whole payload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    /// Always-reachable alternates (a Tailscale 100.x address or an explicit
    /// host set through `VEKTORIS_BRIDGE_HOSTS`). The phone tries them after
    /// the LAN address, which is what makes the companion work away from home.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hosts: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingResponse {
    #[serde(flatten)]
    pub payload: PairingPayload,
    pub websocket_url: String,
    pub qr_svg: String,
}

#[derive(Clone)]
pub struct BridgeHub {
    pub events: broadcast::Sender<Value>,
    pub session_token: Arc<RwLock<String>>,
    pub pairing: Arc<RwLock<Option<PairingResponse>>>,
    pub connected_clients: Arc<AtomicUsize>,
    pub server: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
    /// Commands the AI asked for and nobody has answered yet, by id.
    pub commands: Arc<Mutex<HashMap<String, crate::consent::PendingCommand>>>,
    /// Answers that arrived while the waiting side was not looking, by id.
    pub command_answers: Arc<Mutex<HashMap<String, bool>>>,
}

impl BridgeHub {
    pub fn new() -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            events,
            session_token: Arc::new(RwLock::new(String::new())),
            pairing: Arc::new(RwLock::new(None)),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            server: Arc::new(Mutex::new(None)),
            commands: Arc::new(Mutex::new(HashMap::new())),
            command_answers: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn publish(&self, event: Value) {
        let _ = self.events.send(event);
    }

    pub fn pairing(&self) -> Option<PairingResponse> {
        self.pairing.read().ok().and_then(|value| value.clone())
    }

    /// Replaces the pairing code in place: the port and the reachable hosts
    /// stay, but every phone needs a new QR code from now on.
    pub fn rotate_token(&self, data_dir: &Path) -> Option<PairingResponse> {
        let token = persist_bridge_token(data_dir);
        if let Ok(mut current) = self.session_token.write() {
            *current = token.clone();
        }
        let existing = self.pairing()?;
        let payload = PairingPayload {
            session_token: token.clone(),
            expires_at: (Utc::now() + chrono::Duration::days(30))
                .to_rfc3339_opts(SecondsFormat::Millis, true),
            ..existing.payload
        };
        let websocket_url = format!(
            "ws://{}:{}/ws?sessionToken={}",
            payload.ip, payload.port, token
        );
        let qr_value = serde_json::to_string(&payload).ok()?;
        let qr_svg = QrCode::new(qr_value.as_bytes())
            .ok()?
            .render::<svg::Color>()
            .min_dimensions(320, 320)
            .build();
        let response = PairingResponse {
            payload,
            websocket_url,
            qr_svg,
        };
        if let Ok(mut current) = self.pairing.write() {
            *current = Some(response.clone());
        }
        Some(response)
    }

    pub async fn start(&self, app: AppHandle, state: AppState) -> Result<PairingResponse, String> {
        if let Some(existing) = self.pairing() {
            return Ok(existing);
        }

        let configured_port = std::env::var("VEKTORIS_BRIDGE_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(DEFAULT_PORT);
        let listener = tokio::net::TcpListener::bind(("0.0.0.0", configured_port))
            .await
            .map_err(|error| format!("could not bind LAN bridge: {error}"))?;
        let address = listener
            .local_addr()
            .map_err(|error| format!("could not read bridge address: {error}"))?;
        let ip = local_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let token = load_or_create_token(&state.inner.data_dir);
        let workspace_name = state
            .lock_workspace()
            .map(|workspace| workspace.name.clone())
            .unwrap_or_else(|_| "Vektoris workspace".to_string());
        let expires_at =
            (Utc::now() + chrono::Duration::days(30)).to_rfc3339_opts(SecondsFormat::Millis, true);
        if let Ok(mut current) = self.session_token.write() {
            *current = token.clone();
        }

        let hosts = merge_hosts(
            &ip,
            configured_hosts().into_iter().chain(tailnet_addresses()),
        );
        let payload = PairingPayload {
            version: PROTOCOL_VERSION,
            ip: ip.clone(),
            port: address.port(),
            session_token: token.clone(),
            workspace_name: workspace_name.clone(),
            expires_at,
            fingerprint: None,
            hosts: hosts.clone(),
        };
        let websocket_url = format!("ws://{}:{}/ws?sessionToken={}", ip, address.port(), token);
        let qr_value = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
        let qr_svg = QrCode::new(qr_value.as_bytes())
            .map_err(|error| error.to_string())?
            .render::<svg::Color>()
            .min_dimensions(320, 320)
            .build();
        let response = PairingResponse {
            payload,
            websocket_url,
            qr_svg,
        };
        if let Ok(mut current) = self.pairing.write() {
            *current = Some(response.clone());
        }

        let context = ServerContext {
            hub: self.clone(),
            state,
            app: app.clone(),
            site: site_dir(&app),
            attempts: Arc::new(AttemptLimiter::default()),
        };
        let router = Router::new()
            .route("/api/pair", get(pairing_endpoint))
            .route("/ws", get(websocket_endpoint))
            .route("/", get(site_endpoint))
            .route("/{*path}", get(site_endpoint))
            .with_state(context);
        let hub = self.clone();
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
            hub.connected_clients.store(0, Ordering::Relaxed);
        });
        if let Ok(mut current) = self.server.lock() {
            *current = Some(task);
        }
        Ok(response)
    }
}

impl Default for BridgeHub {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone)]
struct ServerContext {
    hub: BridgeHub,
    state: AppState,
    app: AppHandle,
    site: Option<PathBuf>,
    attempts: Arc<AttemptLimiter>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_the_persisted_bridge_token() {
        let dir = std::env::temp_dir().join(format!("vektoris-bridge-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        let first = load_or_create_token(&dir);
        let second = load_or_create_token(&dir);
        assert_eq!(first, second);
        assert!(first.len() >= 16);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(BRIDGE_TOKEN_FILE))
                .expect("token metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn only_recent_projects_are_openable_until_free_choice_is_enabled() {
        let recents = vec![
            ("projeto-a".to_string(), "/work/projeto-a".to_string()),
            ("projeto-b".to_string(), "/work/projeto-b/".to_string()),
        ];
        assert!(project_allowed(false, &recents, "/work/projeto-a"));
        // A trailing slash or an unresolved path is the same project.
        assert!(project_allowed(false, &recents, "/work/projeto-b"));
        assert!(!project_allowed(false, &recents, "/home/user/.ssh"));
        assert!(!project_allowed(false, &[], "/work/projeto-a"));
        // Free choice is exactly what the owner enabled, nothing else.
        assert!(project_allowed(true, &recents, "/home/user/.ssh"));
        assert!(project_allowed(true, &[], "/"));
    }

    #[test]
    fn rotation_replaces_the_code_and_the_qr_payload() {
        let dir = std::env::temp_dir().join(format!("vektoris-rotate-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        let previous = load_or_create_token(&dir);
        let hub = BridgeHub::new();
        *hub.session_token.write().expect("token") = previous.clone();
        *hub.pairing.write().expect("pairing") = Some(PairingResponse {
            payload: PairingPayload {
                version: PROTOCOL_VERSION,
                ip: "192.168.0.5".to_string(),
                port: DEFAULT_PORT,
                session_token: previous.clone(),
                workspace_name: "workspace".to_string(),
                expires_at: "2026-01-15T10:00:00.000Z".to_string(),
                fingerprint: None,
                hosts: vec!["100.88.4.2".to_string()],
            },
            websocket_url: String::new(),
            qr_svg: String::new(),
        });

        let rotated = hub.rotate_token(&dir).expect("rotated pairing");
        let stored = load_or_create_token(&dir);
        assert_ne!(rotated.payload.session_token, previous);
        assert_eq!(rotated.payload.session_token, stored);
        assert_eq!(hub.session_token.read().expect("token").as_str(), stored);
        // The reachable host is kept so the new QR still works away from home.
        assert_eq!(rotated.payload.hosts, vec!["100.88.4.2".to_string()]);
        assert!(rotated.websocket_url.contains(&stored));
        assert!(hub
            .pairing()
            .is_some_and(|value| value.payload.session_token == stored));
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn rotates_the_code_even_when_the_bridge_never_started() {
        let dir = std::env::temp_dir().join(format!("vektoris-rotate-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        let hub = BridgeHub::new();
        assert!(hub.rotate_token(&dir).is_none());
        // A phone with the brand new code can still be accepted.
        let stored = load_or_create_token(&dir);
        assert_eq!(hub.session_token.read().expect("token").as_str(), stored);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn too_many_wrong_codes_lock_the_pairing_page_for_a_minute() {
        let limiter = AttemptLimiter::default();
        assert!(limiter.check().is_none());
        for _ in 0..MAX_FAILED_ATTEMPTS {
            assert!(limiter.check().is_none());
            limiter.record_failure();
        }
        assert!(limiter.check().is_some());
        // A phone that scans correctly clears the history.
        limiter.clear();
        assert!(limiter.check().is_none());
    }

    #[test]
    fn keeps_only_reachable_alternates() {
        let hosts = merge_hosts(
            "192.168.0.5",
            vec![
                "192.168.0.5".to_string(),
                "100.88.4.2".to_string(),
                " 100.88.4.2 ".to_string(),
                String::new(),
                "desktop.tailnet.ts.net".to_string(),
            ],
        );
        assert_eq!(hosts, vec!["100.88.4.2", "desktop.tailnet.ts.net"]);
    }

    #[test]
    fn pairing_payload_omits_empty_alternates_and_keeps_the_rest() {
        let payload = PairingPayload {
            version: PROTOCOL_VERSION,
            ip: "192.168.0.5".to_string(),
            port: DEFAULT_PORT,
            session_token: "token-token-token".to_string(),
            workspace_name: "workspace".to_string(),
            expires_at: "2026-01-15T10:00:00.000Z".to_string(),
            fingerprint: None,
            hosts: Vec::new(),
        };
        let value = serde_json::to_value(&payload).expect("serialize");
        assert!(value.get("hosts").is_none());
        assert_eq!(value["ip"], "192.168.0.5");

        let with_hosts = PairingPayload {
            hosts: vec!["100.88.4.2".to_string()],
            ..payload
        };
        let value = serde_json::to_value(&with_hosts).expect("serialize");
        assert_eq!(value["hosts"], json!(["100.88.4.2"]));
    }

    #[test]
    fn pairing_payload_skips_an_absent_fingerprint() {
        let payload = PairingPayload {
            version: PROTOCOL_VERSION,
            ip: "192.168.0.5".to_string(),
            port: DEFAULT_PORT,
            session_token: "token-token-token".to_string(),
            workspace_name: "workspace".to_string(),
            expires_at: "2026-01-15T10:00:00.000Z".to_string(),
            fingerprint: None,
            hosts: Vec::new(),
        };
        let value = serde_json::to_value(&payload).expect("serialize");
        assert!(value.get("fingerprint").is_none());
    }

    #[test]
    fn site_paths_stay_inside_the_export() {
        assert_eq!(site_relative("/"), Some(PathBuf::from("index.html")));
        assert_eq!(
            site_relative("/_expo/static/js/web/index.js"),
            Some(PathBuf::from("_expo/static/js/web/index.js"))
        );
        assert_eq!(site_relative("/../../etc/passwd"), None);
        assert_eq!(site_relative("/a/../../b"), None);
        assert_eq!(
            site_content_type(Path::new("index.html")),
            "text/html; charset=utf-8"
        );
        assert_eq!(
            site_content_type(Path::new("_expo/main.js")),
            "text/javascript; charset=utf-8"
        );
    }
}

/// Bursts of bad codes (a mistyped token, a scanner on the network) are cut
/// off by this many failures per window; a real phone never gets close.
const MAX_FAILED_ATTEMPTS: u32 = 10;
const FAILED_ATTEMPT_WINDOW: Duration = Duration::from_secs(60);

struct AttemptLimiter {
    failures: Mutex<(Instant, u32)>,
}

impl Default for AttemptLimiter {
    fn default() -> Self {
        Self {
            failures: Mutex::new((Instant::now(), 0)),
        }
    }
}

impl AttemptLimiter {
    /// `None` means the caller may try; `Some(wait)` means it must wait.
    fn check(&self) -> Option<u64> {
        let mut state = self.failures.lock().ok()?;
        if state.0.elapsed() > FAILED_ATTEMPT_WINDOW {
            *state = (Instant::now(), 0);
        }
        if state.1 >= MAX_FAILED_ATTEMPTS {
            let remaining = FAILED_ATTEMPT_WINDOW.saturating_sub(state.0.elapsed());
            return Some(remaining.as_secs().max(1));
        }
        None
    }

    fn record_failure(&self) {
        if let Ok(mut state) = self.failures.lock() {
            if state.0.elapsed() > FAILED_ATTEMPT_WINDOW {
                *state = (Instant::now(), 0);
            }
            state.1 += 1;
        }
    }

    fn clear(&self) {
        if let Ok(mut state) = self.failures.lock() {
            *state = (Instant::now(), 0);
        }
    }
}

#[derive(Debug, Deserialize)]
struct WsQuery {
    #[serde(rename = "sessionToken")]
    session_token: Option<String>,
}

async fn site_endpoint(State(context): State<ServerContext>, uri: Uri) -> Response {
    let Some(root) = context.site.as_deref() else {
        return (
            StatusCode::NOT_FOUND,
            "This build has no bundled companion site.\n",
        )
            .into_response();
    };
    let Some(relative) = site_relative(uri.path()) else {
        return (StatusCode::NOT_FOUND, "Not found\n").into_response();
    };
    // A single-page export keeps every route in one HTML file.
    let mut file = root.join(&relative);
    if !file.is_file() {
        file = root.join(SITE_INDEX);
    }
    match tokio::fs::read(&file).await {
        Ok(body) => {
            let content_type = site_content_type(&file);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, HeaderValue::from_static(content_type))],
                body,
            )
                .into_response()
        }
        Err(error) => {
            eprintln!("bridge: could not read {}: {error}", file.display());
            (StatusCode::NOT_FOUND, "Not found\n").into_response()
        }
    }
}

async fn pairing_endpoint(State(context): State<ServerContext>) -> impl IntoResponse {
    // Anyone on the network can read this page, so a burst of failed attempts
    // makes even the pairing payload wait before it is served.
    if let Some(wait) = context.attempts.check() {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, HeaderValue::from(wait))],
            "too many failed attempts",
        )
            .into_response();
    }
    match context.hub.pairing() {
        Some(pairing) => (StatusCode::OK, Json(pairing)).into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "code": "bridge_not_started",
                "message": "LAN bridge is not ready",
                "retryable": true
            })),
        )
            .into_response(),
    }
}

async fn websocket_endpoint(
    ws: WebSocketUpgrade,
    Query(query): Query<WsQuery>,
    State(context): State<ServerContext>,
) -> impl IntoResponse {
    let supplied = query.session_token.unwrap_or_default();
    let expected = context
        .hub
        .session_token
        .read()
        .ok()
        .map(|value| value.clone())
        .unwrap_or_default();
    if expected.is_empty() || supplied != expected {
        context.attempts.record_failure();
        return (StatusCode::UNAUTHORIZED, "invalid session token").into_response();
    }
    context.attempts.clear();
    // A paired companion takes over the questions still open: a request made
    // while no phone was around is not lost, it shows up on the one that joins.
    context
        .hub
        .publish(crate::consent::pending_event(&context.hub));
    ws.on_upgrade(move |socket| websocket_session(socket, context))
        .into_response()
}

async fn websocket_session(mut socket: WebSocket, context: ServerContext) {
    context
        .hub
        .connected_clients
        .fetch_add(1, Ordering::Relaxed);
    let _ = socket
        .send(Message::Text(
            hello_event(&context.state).to_string().into(),
        ))
        .await;
    let mut events = context.hub.events.subscribe();

    loop {
        tokio::select! {
            received = socket.recv() => {
                match received {
                    Some(Ok(Message::Text(text))) => handle_command(&context, &mut socket, &text).await,
                    Some(Ok(Message::Ping(payload))) => { let _ = socket.send(Message::Pong(payload)).await; }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            event = events.recv() => {
                if let Ok(event) = event {
                    if socket.send(Message::Text(event.to_string().into())).await.is_err() { break; }
                }
            }
        }
    }
    context
        .hub
        .connected_clients
        .fetch_sub(1, Ordering::Relaxed);
}

async fn handle_command(context: &ServerContext, socket: &mut WebSocket, raw: &str) {
    let command: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(error) => return send_error(socket, None, "invalid_json", &error.to_string()).await,
    };
    let command_type = command
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match command_type {
        "ping" => {
            let sent_at = command
                .get("sentAt")
                .and_then(Value::as_str)
                .unwrap_or_else(|| "");
            let event = json!({ "type": "pong", "sentAt": sent_at, "receivedAt": now() });
            let _ = socket.send(Message::Text(event.to_string().into())).await;
        }
        "request_state" => {
            let _ = socket
                .send(Message::Text(
                    hello_event(&context.state).to_string().into(),
                ))
                .await;
            publish_state(&context.hub, &context.state);
        }
        "request_patch" => {
            let Some(patch_id) = command.get("patchId").and_then(Value::as_str) else {
                return send_error(socket, None, "invalid_command", "patchId is required").await;
            };
            let result = context.state.lock_patches().and_then(|patches| {
                patches
                    .list()
                    .iter()
                    .find(|patch| patch.id == patch_id)
                    .cloned()
                    .ok_or_else(|| "patch not found".to_string())
            });
            match result {
                Ok(patch) => {
                    let _ = socket
                        .send(Message::Text(
                            json!({ "type": "patch_updated", "patch": patch })
                                .to_string()
                                .into(),
                        ))
                        .await;
                }
                Err(error) => send_error(socket, None, "patch_not_found", &error).await,
            }
        }
        "approve_patch" | "deny_patch" => {
            let Some(patch_id) = command.get("patchId").and_then(Value::as_str) else {
                return send_error(socket, None, "invalid_command", "patchId is required").await;
            };
            let decision = if command_type == "approve_patch" {
                vektoris_core::patch::PatchStatus::Approved
            } else {
                vektoris_core::patch::PatchStatus::Denied
            };
            let result = context.state.lock_patches().and_then(|mut patches| {
                patches
                    .decide_patch(
                        patch_id,
                        decision,
                        command.get("reason").and_then(Value::as_str),
                    )
                    .map(|patch| patch.clone())
                    .map_err(|error| error.to_string())
            });
            match result {
                Ok(patch) => {
                    crate::commands::publish_patch_decision(
                        &context.app,
                        &context.state,
                        decision,
                        &patch,
                    );
                }
                Err(error) => send_error(socket, None, "patch_update_failed", &error).await,
            }
        }
        "approve_all" => {
            let mut decided = Vec::new();
            if let Ok(mut patches) = context.state.lock_patches() {
                let ids: Vec<String> = patches
                    .list()
                    .iter()
                    .filter(|patch| patch.status == vektoris_core::patch::PatchStatus::Pending)
                    .map(|patch| patch.id.clone())
                    .collect();
                for id in ids {
                    if let Ok(patch) =
                        patches.decide_patch(&id, vektoris_core::patch::PatchStatus::Approved, None)
                    {
                        decided.push(patch.clone());
                    }
                }
            }
            for patch in &decided {
                context
                    .state
                    .inner
                    .bridge
                    .publish(json!({ "type": "patch_updated", "patch": patch }));
            }
            crate::commands::emit_patches(&context.app, &context.state);
        }
        "new_chat_session" => {
            let workspace_root = workspace_root(&context.state);
            let detail = match context
                .state
                .sessions()
                .create_session(&workspace_root, None)
            {
                Ok(detail) => detail,
                Err(error) => {
                    return send_error(socket, None, "chat_create_failed", &error.to_string()).await
                }
            };
            crate::chat::emit_sessions(&context.app, &context.state);
            // Every paired client follows the new conversation, including the
            // desktop window, which otherwise kept showing the old one.
            context
                .hub
                .publish(chat_history_event(&context.state, Some(&detail)));
            let _ = context.app.emit(
                crate::chat::EVENT_CHAT_OPEN,
                json!({ "sessionId": detail.summary.id }),
            );
        }
        "rename_chat_session" | "delete_chat_session" => {
            let Some(session_id) = command.get("sessionId").and_then(Value::as_str) else {
                return send_error(socket, None, "invalid_command", "sessionId is required").await;
            };
            let running = context
                .state
                .lock_workspace()
                .map(|workspace| {
                    workspace.task.id == session_id && workspace.task.status == "running"
                })
                .unwrap_or(false);
            if running {
                return send_error(
                    socket,
                    None,
                    "chat_busy",
                    "Essa conversa está em execução. Interrompa a IA antes de mexer nela.",
                )
                .await;
            }
            if command_type == "delete_chat_session" {
                match context.state.sessions().delete_session(session_id) {
                    Ok(()) => {}
                    // Two phones racing on the same row: the loser gets the
                    // outcome it wanted anyway, said in plain words.
                    Err(CoreError::UnknownSession(_)) => {
                        return send_error(
                            socket,
                            None,
                            "chat_missing",
                            "Essa conversa já não existe neste desktop.",
                        )
                        .await
                    }
                    Err(error) => {
                        return send_error(
                            socket,
                            None,
                            "chat_delete_failed",
                            &format!("Não foi possível excluir: {error}"),
                        )
                        .await
                    }
                }
            } else {
                let title = command
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default();
                if title.is_empty() || title.chars().count() > 120 {
                    return send_error(
                        socket,
                        None,
                        "invalid_command",
                        "O nome da conversa precisa ter entre 1 e 120 caracteres.",
                    )
                    .await;
                }
                match context.state.sessions().rename_session(session_id, title) {
                    Ok(()) => {}
                    Err(CoreError::UnknownSession(_)) => {
                        return send_error(
                            socket,
                            None,
                            "chat_missing",
                            "Essa conversa já não existe neste desktop.",
                        )
                        .await
                    }
                    Err(error) => {
                        return send_error(
                            socket,
                            None,
                            "chat_rename_failed",
                            &format!("Não foi possível renomear: {error}"),
                        )
                        .await
                    }
                }
            }
            crate::chat::emit_sessions(&context.app, &context.state);
            context.hub.publish(chat_sessions_event(&context.state));
        }
        // The paired companion is what authorises a command on this machine:
        // it cannot type a path that the desktop would then run unseen.
        "answer_command" => {
            let (Some(id), Some(approved)) = (
                command.get("id").and_then(Value::as_str),
                command.get("approved").and_then(Value::as_bool),
            ) else {
                return send_error(
                    socket,
                    None,
                    "invalid_command",
                    "id and approved are required",
                )
                .await;
            };
            if !crate::consent::answer(&context.hub, id, approved) {
                return send_error(
                    socket,
                    None,
                    "command_not_pending",
                    "Esse pedido já foi respondido ou expirou.",
                )
                .await;
            }
        }
        "request_projects" => {
            let event = project_event(&context.state);
            let _ = socket.send(Message::Text(event.to_string().into())).await;
        }
        "open_project" => {
            let Some(requested) = command.get("path").and_then(Value::as_str) else {
                return send_error(socket, None, "invalid_command", "path is required").await;
            };
            if context.state.task_running() {
                return send_error(
                    socket,
                    None,
                    "task_running",
                    "A IA está trabalhando neste projeto. Interrompa a execução antes de trocar.",
                )
                .await;
            }
            let canonical = match fs::canonicalize(requested) {
                Ok(path) if path.is_dir() => path,
                Ok(_) => {
                    return send_error(
                        socket,
                        None,
                        "project_not_found",
                        "Esse caminho não é uma pasta.",
                    )
                    .await
                }
                Err(_) => {
                    return send_error(
                        socket,
                        None,
                        "project_not_found",
                        &format!("A pasta {requested} não existe neste computador."),
                    )
                    .await
                }
            };
            let target = canonical.to_string_lossy().to_string();
            let allow_any = context.state.bridge_settings().allow_any_project;
            let recents = context.state.recent_projects();
            // The desktop owner decides: recent projects only, or any folder.
            if !project_allowed(allow_any, &recents, &target) {
                return send_error(
                    socket,
                    None,
                    "project_not_allowed",
                    "O celular só pode abrir os projetos recentes. Ative “Permitir troca livre de projetos” no Vektoris do computador para abrir outra pasta.",
                )
                .await;
            }
            match context.state.open_workspace(&target) {
                Ok(payload) => {
                    // A project with no conversation yet gets one, exactly like the
                    // window does when the user opens a folder there.
                    let created = if sessions_for_workspace(&context.state).is_empty() {
                        context
                            .state
                            .sessions()
                            .create_session(&payload.workspace.root, None)
                            .ok()
                    } else {
                        None
                    };
                    crate::commands::emit_patches(&context.app, &context.state);
                    crate::commands::emit_status(&context.app, &context.state);
                    crate::chat::emit_sessions(&context.app, &context.state);
                    let _ = context.app.emit(
                        crate::state::EVENT_PROJECT_CHANGED,
                        json!({ "name": payload.workspace.name, "root": payload.workspace.root }),
                    );
                    let _ = context.app.emit(
                        crate::state::EVENT_TOAST,
                        json!({
                            "kind": "info",
                            "message": format!("Projeto trocado pelo celular: {}", payload.workspace.name),
                        }),
                    );
                    // Every client reloads from the hello: the chat list and the
                    // project name of the previous workspace no longer apply.
                    context.hub.publish(hello_event(&context.state));
                    context.hub.publish(project_event(&context.state));
                    context
                        .hub
                        .publish(chat_history_event(&context.state, created.as_ref()));
                    if let Some(detail) = created {
                        let _ = context.app.emit(
                            crate::chat::EVENT_CHAT_OPEN,
                            json!({ "sessionId": detail.summary.id }),
                        );
                    }
                }
                Err(error) => {
                    send_error(
                        socket,
                        None,
                        "project_open_failed",
                        &format!("Não foi possível abrir {requested}: {error}"),
                    )
                    .await
                }
            }
        }
        "request_chat" => {
            let workspace_root = context
                .state
                .lock_workspace()
                .map(|workspace| workspace.root.to_string_lossy().to_string())
                .unwrap_or_default();
            let sessions = match context
                .state
                .sessions()
                .list_sessions(Some(&workspace_root))
            {
                Ok(sessions) => sessions,
                Err(error) => {
                    return send_error(socket, None, "chat_unavailable", &error.to_string()).await
                }
            };
            let requested = command.get("sessionId").and_then(Value::as_str);
            let session_id = requested
                .map(ToOwned::to_owned)
                .or_else(|| sessions.first().map(|session| session.id.clone()));
            let detail = match session_id {
                Some(id) => match context.state.sessions().get_session(&id) {
                    Ok(detail) => Some(detail),
                    Err(error) => {
                        return send_error(socket, None, "chat_not_found", &error.to_string()).await
                    }
                },
                None => None,
            };
            let event = json!({
                "type": "chat_history",
                "sessions": sessions,
                "session": detail,
            });
            let _ = socket.send(Message::Text(event.to_string().into())).await;
        }
        "prompt" => {
            let prompt = command
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if prompt.is_empty() {
                return send_error(socket, None, "invalid_command", "prompt is required").await;
            }
            let task_id = context
                .state
                .lock_workspace()
                .map(|workspace| workspace.task.id.clone())
                .unwrap_or_else(|_| "0000".to_string());
            let entry = TimelineEntry::new(
                &task_id,
                "system",
                format!("LAN companion prompt received: {prompt}"),
            );
            if let Ok(mut timeline) = context.state.lock_timeline() {
                timeline.push(entry.clone());
            }
            let session_id = command.get("sessionId").and_then(Value::as_str);
            let _ = context.app.emit(
                "vektoris://bridge-prompt",
                json!({ "prompt": prompt, "sessionId": session_id, "autoDispatch": true }),
            );
            context
                .hub
                .publish(json!({ "type": "timeline_append", "entry": entry }));
        }
        _ => {
            send_error(
                socket,
                None,
                "unsupported_command",
                "command is not supported",
            )
            .await
        }
    }
}

async fn send_error(socket: &mut WebSocket, task_id: Option<&str>, code: &str, message: &str) {
    let event = json!({ "type": "error", "taskId": task_id, "error": { "code": code, "message": message, "retryable": false } });
    let _ = socket.send(Message::Text(event.to_string().into())).await;
}

fn hello_event(state: &AppState) -> Value {
    let workspace = state.lock_workspace().map(|value| value.view()).ok();
    let patches = state
        .lock_patches()
        .map(|patches| patches.list().iter().map(patch_summary).collect::<Vec<_>>())
        .unwrap_or_default();
    let workspace_root = state
        .lock_workspace()
        .map(|workspace| workspace.root.to_string_lossy().to_string())
        .unwrap_or_default();
    let sessions = state
        .sessions()
        .list_sessions(Some(&workspace_root))
        .unwrap_or_default();
    // The phone compares this with its own build: a mismatch means one of the
    // two is older, and saying so beats a command it cannot parse.
    let desktop_version = env!("CARGO_PKG_VERSION");
    json!({
        "type": "server_hello", "protocolVersion": PROTOCOL_VERSION,
        "workspaceName": workspace.as_ref().map(|value| value.name.clone()).unwrap_or_else(|| "Vektoris".to_string()),
        "serverTime": now(), "providers": [], "pendingPatches": patches, "sessions": sessions,
        "desktopVersion": desktop_version,
        "pendingCommands": crate::consent::pending(&state.inner.bridge),
        "commands": crate::consent::TOOLS.iter().map(|tool| json!({ "id": tool.id, "description": tool.description })).collect::<Vec<_>>()
    })
}

fn workspace_root(state: &AppState) -> String {
    state
        .lock_workspace()
        .map(|workspace| workspace.root.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn sessions_for_workspace(state: &AppState) -> Vec<vektoris_core::session::SessionSummary> {
    let root = workspace_root(state);
    let scope = if root.is_empty() {
        None
    } else {
        Some(root.as_str())
    };
    state.sessions().list_sessions(scope).unwrap_or_default()
}

fn chat_sessions_event(state: &AppState) -> Value {
    json!({ "type": "chat_sessions", "sessions": sessions_for_workspace(state) })
}

fn chat_history_event(
    state: &AppState,
    session: Option<&vektoris_core::session::SessionDetail>,
) -> Value {
    json!({
        "type": "chat_history",
        "sessions": sessions_for_workspace(state),
        "session": session,
    })
}

/// The project list frozen into the event the phone renders.
fn project_event(state: &AppState) -> Value {
    let project = |(name, path): (String, String)| json!({ "name": name, "path": path });
    let current = state.current_project().map(project);
    let recents = state
        .recent_projects()
        .into_iter()
        .map(project)
        .collect::<Vec<_>>();
    json!({
        "type": "projects",
        "current": current,
        "recents": recents,
        "allowAnyPath": state.bridge_settings().allow_any_project,
    })
}

/// Compares folders by their resolved path, so `/home/x/proj/` and a symlink
/// to it count as the same project when the phone asks for a recent one.
fn same_project(left: &str, right: &str) -> bool {
    let resolve = |value: &str| {
        fs::canonicalize(value)
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|_| value.trim_end_matches('/').to_string())
    };
    resolve(left) == resolve(right)
}

/// The security gate for `open_project`: free choice only when the desktop
/// owner turned it on, otherwise the folder must already be a recent project.
fn project_allowed(allow_any: bool, recents: &[(String, String)], target: &str) -> bool {
    allow_any || recents.iter().any(|(_, path)| same_project(path, target))
}

fn patch_summary(patch: &vektoris_core::patch::PatchRecord) -> Value {
    json!({ "id": patch.id, "filePath": patch.file_path, "changeType": patch.change_type, "status": patch.status, "additions": patch.additions, "deletions": patch.deletions, "generatedByModel": patch.generated_by_model, "providerId": patch.provider_id, "timestamp": patch.timestamp })
}

pub fn publish_state(hub: &BridgeHub, state: &AppState) {
    let patches = state
        .lock_patches()
        .map(|patches| patches.list().iter().map(patch_summary).collect::<Vec<_>>())
        .unwrap_or_default();
    hub.publish(json!({ "type": "patches_updated", "patches": patches }));
}

/// Extra hosts from `VEKTORIS_BRIDGE_HOSTS` (comma separated `host`,
/// `host:port` or `ws(s)://base-url`). Covers a MagicDNS name, a reverse proxy
/// or a tunnel when automatic detection is not enough.
fn configured_hosts() -> Vec<String> {
    std::env::var("VEKTORIS_BRIDGE_HOSTS")
        .map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Tailscale gives every node an address inside 100.64.0.0/10 that stays
/// reachable from any other node in the tailnet. Advertising it in the pairing
/// payload is what lets the same QR code work at home and away.
fn tailnet_addresses() -> Vec<String> {
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    interfaces
        .into_iter()
        .filter(|interface| !interface.is_loopback())
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(ip) => {
                let octets = ip.octets();
                let shared_range = octets[0] == 100 && (64..=127).contains(&octets[1]);
                let tailscale_named = interface.name.to_ascii_lowercase().contains("tailscale");
                (shared_range || tailscale_named).then(|| ip.to_string())
            }
            IpAddr::V6(_) => None,
        })
        .collect()
}

fn merge_hosts(primary: &str, candidates: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for candidate in candidates {
        let host = candidate.trim().to_string();
        if host.is_empty() || host == primary || hosts.contains(&host) {
            continue;
        }
        hosts.push(host);
    }
    hosts
}

fn local_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip.to_string()),
        IpAddr::V6(ip) => Some(ip.to_string()),
    }
}

pub fn pairing_qr_base64(hub: &BridgeHub) -> Option<String> {
    let svg = hub.pairing()?.qr_svg;
    Some(format!(
        "data:image/svg+xml;base64,{}",
        BASE64.encode(svg.as_bytes())
    ))
}
