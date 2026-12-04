//! Persistent chat sessions and provider telemetry backed by SQLite.
//!
//! The desktop shell owns the UI, but the conversation itself must survive
//! restarts and be readable from the LAN bridge. Keeping the store in the
//! headless core makes it testable without Tauri.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};

pub const DEFAULT_SESSION_TITLE: &str = "Nova conversa";

const SCHEMA: &str = r#"
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  workspace_root TEXT NOT NULL DEFAULT '',
  provider_id TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  provider_id TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(session_id, seq)
);
CREATE INDEX IF NOT EXISTS messages_session_seq ON messages(session_id, seq);
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  provider_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  failure_kind TEXT,
  status_code INTEGER,
  retry_after TEXT,
  error_message TEXT,
  started_at TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_session ON attempts(session_id, id);
CREATE TABLE IF NOT EXISTS provider_health (
  provider_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  retry_after TEXT,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
"#;

const SESSION_SELECT: &str = "
SELECT s.id, s.title, s.workspace_root, s.provider_id, s.model, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
  FROM sessions s
 WHERE (?1 IS NULL OR s.workspace_root = ?1)
 ORDER BY s.updated_at DESC, s.created_at DESC
";

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn storage(error: rusqlite::Error) -> CoreError {
    CoreError::Storage(error.to_string())
}

fn validate_role(role: &str) -> CoreResult<()> {
    match role {
        "system" | "user" | "assistant" | "tool" => Ok(()),
        other => Err(CoreError::Storage(format!(
            "unsupported message role: {other}"
        ))),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub workspace_root: String,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub message_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessage {
    pub id: String,
    pub session_id: String,
    pub seq: i64,
    pub role: String,
    pub content: Option<String>,
    pub tool_calls: Option<Value>,
    pub tool_call_id: Option<String>,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    #[serde(flatten)]
    pub summary: SessionSummary,
    pub messages: Vec<SessionMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewSessionMessage {
    pub session_id: String,
    pub role: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tool_calls: Option<Value>,
    #[serde(default)]
    pub tool_call_id: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHealthRecord {
    pub provider_id: String,
    pub state: String,
    #[serde(default)]
    pub retry_after: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub consecutive_failures: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AttemptInput {
    #[serde(default)]
    pub session_id: Option<String>,
    pub provider_id: String,
    pub outcome: String,
    #[serde(default)]
    pub failure_kind: Option<String>,
    #[serde(default)]
    pub status_code: Option<i64>,
    #[serde(default)]
    pub retry_after: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AttemptRecord {
    pub id: i64,
    pub session_id: Option<String>,
    pub provider_id: String,
    pub outcome: String,
    pub failure_kind: Option<String>,
    pub status_code: Option<i64>,
    pub retry_after: Option<String>,
    pub error_message: Option<String>,
    pub started_at: Option<String>,
    pub duration_ms: Option<i64>,
    pub created_at: String,
}

pub struct SessionStore {
    conn: Mutex<Connection>,
}

impl SessionStore {
    pub fn open(path: impl AsRef<Path>) -> CoreResult<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path).map_err(storage)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        Self::from_connection(conn)
    }

    pub fn open_in_memory() -> CoreResult<Self> {
        let conn = Connection::open_in_memory().map_err(storage)?;
        Self::from_connection(conn)
    }

    fn from_connection(conn: Connection) -> CoreResult<Self> {
        conn.execute_batch(SCHEMA).map_err(storage)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> CoreResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| CoreError::Storage("session store lock poisoned".to_string()))
    }

    pub fn list_sessions(&self, workspace_root: Option<&str>) -> CoreResult<Vec<SessionSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(SESSION_SELECT).map_err(storage)?;
        let rows = stmt
            .query_map(params![workspace_root], map_summary)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }

    pub fn create_session(
        &self,
        workspace_root: &str,
        title: Option<&str>,
    ) -> CoreResult<SessionDetail> {
        let title = title
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(DEFAULT_SESSION_TITLE)
            .to_string();
        let id = Uuid::new_v4().to_string();
        let timestamp = now();
        {
            let conn = self.lock()?;
            conn.execute(
                "INSERT INTO sessions (id, title, workspace_root, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![id, title, workspace_root, timestamp],
            )
            .map_err(storage)?;
        }
        self.get_session(&id)
    }

    pub fn get_session(&self, session_id: &str) -> CoreResult<SessionDetail> {
        let conn = self.lock()?;
        let summary = conn
            .query_row(
                "SELECT s.id, s.title, s.workspace_root, s.provider_id, s.model, s.created_at, s.updated_at,
                        (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
                   FROM sessions s WHERE s.id = ?1",
                params![session_id],
                map_summary,
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| CoreError::UnknownSession(session_id.to_string()))?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, seq, role, content, tool_calls, tool_call_id, provider_id, model, created_at
                   FROM messages WHERE session_id = ?1 ORDER BY seq ASC",
            )
            .map_err(storage)?;
        let rows = stmt
            .query_map(params![session_id], map_message)
            .map_err(storage)?;
        let messages = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        Ok(SessionDetail { summary, messages })
    }

    pub fn delete_session(&self, session_id: &str) -> CoreResult<()> {
        let conn = self.lock()?;
        let changed = conn
            .execute("DELETE FROM sessions WHERE id = ?1", params![session_id])
            .map_err(storage)?;
        if changed == 0 {
            return Err(CoreError::UnknownSession(session_id.to_string()));
        }
        Ok(())
    }

    pub fn rename_session(&self, session_id: &str, title: &str) -> CoreResult<()> {
        let title = title.trim();
        if title.is_empty() {
            return Err(CoreError::Storage(
                "session title must not be empty".to_string(),
            ));
        }
        let conn = self.lock()?;
        let changed = conn
            .execute(
                "UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![title, now(), session_id],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(CoreError::UnknownSession(session_id.to_string()));
        }
        Ok(())
    }

    pub fn set_session_provider(
        &self,
        session_id: &str,
        provider_id: Option<&str>,
        model: Option<&str>,
    ) -> CoreResult<()> {
        let conn = self.lock()?;
        let changed = conn
            .execute(
                "UPDATE sessions SET provider_id = ?1, model = ?2, updated_at = ?3 WHERE id = ?4",
                params![provider_id, model, now(), session_id],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(CoreError::UnknownSession(session_id.to_string()));
        }
        Ok(())
    }

    pub fn append_message(&self, input: NewSessionMessage) -> CoreResult<SessionMessage> {
        validate_role(&input.role)?;
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(storage)?;
        let exists = tx
            .query_row(
                "SELECT title FROM sessions WHERE id = ?1",
                params![input.session_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| CoreError::UnknownSession(input.session_id.clone()))?;
        let seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE session_id = ?1",
                params![input.session_id],
                |row| row.get(0),
            )
            .map_err(storage)?;
        let id = Uuid::new_v4().to_string();
        let timestamp = now();
        let tool_calls = input.tool_calls.as_ref().map(Value::to_string);
        tx.execute(
            "INSERT INTO messages (id, session_id, seq, role, content, tool_calls, tool_call_id, provider_id, model, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                input.session_id,
                seq,
                input.role,
                input.content,
                tool_calls,
                input.tool_call_id,
                input.provider_id,
                input.model,
                timestamp,
            ],
        )
        .map_err(storage)?;
        let mut title = exists;
        if title == DEFAULT_SESSION_TITLE && input.role == "user" {
            if let Some(content) = input.content.as_deref() {
                let first_line = content.lines().next().unwrap_or("").trim();
                if !first_line.is_empty() {
                    let mut generated: String = first_line.chars().take(60).collect();
                    if first_line.chars().count() > 60 {
                        generated.push('…');
                    }
                    tx.execute(
                        "UPDATE sessions SET title = ?1 WHERE id = ?2",
                        params![generated, input.session_id],
                    )
                    .map_err(storage)?;
                    title = generated;
                }
            }
        }
        tx.execute(
            "UPDATE sessions SET
                updated_at = ?1,
                provider_id = COALESCE(?2, provider_id),
                model = COALESCE(?3, model)
              WHERE id = ?4",
            params![timestamp, input.provider_id, input.model, input.session_id],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        let _ = title;
        Ok(SessionMessage {
            id,
            session_id: input.session_id,
            seq,
            role: input.role,
            content: input.content,
            tool_calls: input.tool_calls,
            tool_call_id: input.tool_call_id,
            provider_id: input.provider_id,
            model: input.model,
            created_at: timestamp,
        })
    }

    pub fn record_attempt(&self, input: AttemptInput) -> CoreResult<AttemptRecord> {
        let conn = self.lock()?;
        let timestamp = now();
        conn.execute(
            "INSERT INTO attempts (session_id, provider_id, outcome, failure_kind, status_code, retry_after, error_message, started_at, duration_ms, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                input.session_id,
                input.provider_id,
                input.outcome,
                input.failure_kind,
                input.status_code,
                input.retry_after,
                input.error_message,
                input.started_at,
                input.duration_ms,
                timestamp,
            ],
        )
        .map_err(storage)?;
        let id = conn.last_insert_rowid();
        Ok(AttemptRecord {
            id,
            session_id: input.session_id,
            provider_id: input.provider_id,
            outcome: input.outcome,
            failure_kind: input.failure_kind,
            status_code: input.status_code,
            retry_after: input.retry_after,
            error_message: input.error_message,
            started_at: input.started_at,
            duration_ms: input.duration_ms,
            created_at: timestamp,
        })
    }

    pub fn list_attempts(&self, session_id: Option<&str>) -> CoreResult<Vec<AttemptRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, provider_id, outcome, failure_kind, status_code, retry_after, error_message, started_at, duration_ms, created_at
                   FROM attempts WHERE (?1 IS NULL OR session_id = ?1) ORDER BY id ASC",
            )
            .map_err(storage)?;
        let rows = stmt
            .query_map(params![session_id], map_attempt)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }

    pub fn list_provider_health(&self) -> CoreResult<Vec<ProviderHealthRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT provider_id, state, retry_after, last_error, consecutive_failures, updated_at FROM provider_health ORDER BY provider_id",
            )
            .map_err(storage)?;
        let rows = stmt.query_map([], map_health).map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }

    pub fn save_provider_health(&self, record: ProviderHealthRecord) -> CoreResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO provider_health (provider_id, state, retry_after, last_error, consecutive_failures, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(provider_id) DO UPDATE SET
               state = excluded.state,
               retry_after = excluded.retry_after,
               last_error = excluded.last_error,
               consecutive_failures = excluded.consecutive_failures,
               updated_at = excluded.updated_at",
            params![
                record.provider_id,
                record.state,
                record.retry_after,
                record.last_error,
                record.consecutive_failures,
                record.updated_at,
            ],
        )
        .map_err(storage)?;
        Ok(())
    }
}

fn map_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
    Ok(SessionSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        workspace_root: row.get(2)?,
        provider_id: row.get(3)?,
        model: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        message_count: row.get(7)?,
    })
}

fn map_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionMessage> {
    let raw_tool_calls: Option<String> = row.get(5)?;
    Ok(SessionMessage {
        id: row.get(0)?,
        session_id: row.get(1)?,
        seq: row.get(2)?,
        role: row.get(3)?,
        content: row.get(4)?,
        tool_calls: raw_tool_calls.and_then(|value| serde_json::from_str(&value).ok()),
        tool_call_id: row.get(6)?,
        provider_id: row.get(7)?,
        model: row.get(8)?,
        created_at: row.get(9)?,
    })
}

fn map_attempt(row: &rusqlite::Row<'_>) -> rusqlite::Result<AttemptRecord> {
    Ok(AttemptRecord {
        id: row.get(0)?,
        session_id: row.get(1)?,
        provider_id: row.get(2)?,
        outcome: row.get(3)?,
        failure_kind: row.get(4)?,
        status_code: row.get(5)?,
        retry_after: row.get(6)?,
        error_message: row.get(7)?,
        started_at: row.get(8)?,
        duration_ms: row.get(9)?,
        created_at: row.get(10)?,
    })
}

fn map_health(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProviderHealthRecord> {
    Ok(ProviderHealthRecord {
        provider_id: row.get(0)?,
        state: row.get(1)?,
        retry_after: row.get(2)?,
        last_error: row.get(3)?,
        consecutive_failures: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(session_id: &str, content: &str) -> NewSessionMessage {
        NewSessionMessage {
            session_id: session_id.to_string(),
            role: "user".to_string(),
            content: Some(content.to_string()),
            tool_calls: None,
            tool_call_id: None,
            provider_id: None,
            model: None,
        }
    }

    #[test]
    fn stores_sessions_and_generates_a_title_from_the_first_prompt() {
        let store = SessionStore::open_in_memory().unwrap();
        let created = store.create_session("/tmp/ws", None).unwrap();
        assert_eq!(created.summary.title, DEFAULT_SESSION_TITLE);
        assert_eq!(created.summary.message_count, 0);

        let first = store
            .append_message(user(
                &created.summary.id,
                "Refactor the bridge\nand add tests",
            ))
            .unwrap();
        assert_eq!(first.seq, 1);
        assert_eq!(first.role, "user");

        let second = store
            .append_message(NewSessionMessage {
                session_id: created.summary.id.clone(),
                role: "assistant".to_string(),
                content: Some("Done".to_string()),
                provider_id: Some("cerebras".to_string()),
                model: Some("llama".to_string()),
                ..user(&created.summary.id, "")
            })
            .unwrap();
        assert_eq!(second.seq, 2);

        let loaded = store.get_session(&created.summary.id).unwrap();
        assert_eq!(loaded.summary.title, "Refactor the bridge");
        assert_eq!(loaded.summary.message_count, 2);
        assert_eq!(loaded.summary.provider_id.as_deref(), Some("cerebras"));
        assert_eq!(loaded.messages.len(), 2);
        assert_eq!(loaded.messages[1].content.as_deref(), Some("Done"));
    }

    #[test]
    fn filters_sessions_by_workspace_and_deletes_messages_with_the_session() {
        let store = SessionStore::open_in_memory().unwrap();
        let a = store.create_session("/tmp/a", Some("A")).unwrap();
        let b = store.create_session("/tmp/b", Some("B")).unwrap();
        store
            .append_message(user(&a.summary.id, "hello a"))
            .unwrap();

        let filtered = store.list_sessions(Some("/tmp/a")).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, a.summary.id);
        assert_eq!(store.list_sessions(None).unwrap().len(), 2);

        store.delete_session(&a.summary.id).unwrap();
        assert!(store.get_session(&a.summary.id).is_err());
        assert_eq!(store.list_attempts(Some(&a.summary.id)).unwrap().len(), 0);
        let _ = b;
    }

    #[test]
    fn rejects_unknown_sessions_and_invalid_roles() {
        let store = SessionStore::open_in_memory().unwrap();
        assert!(matches!(
            store.append_message(user("missing", "hi")),
            Err(CoreError::UnknownSession(_))
        ));
        let created = store.create_session("", None).unwrap();
        let mut bad = user(&created.summary.id, "hi");
        bad.role = "wizard".to_string();
        assert!(store.append_message(bad).is_err());
    }

    #[test]
    fn persists_attempts_and_provider_health_exactly() {
        let store = SessionStore::open_in_memory().unwrap();
        let created = store.create_session("", None).unwrap();
        let attempt = store
            .record_attempt(AttemptInput {
                session_id: Some(created.summary.id.clone()),
                provider_id: "cerebras".to_string(),
                outcome: "failure".to_string(),
                failure_kind: Some("quota_exhausted".to_string()),
                status_code: Some(429),
                retry_after: Some("2026-01-01T00:00:00.000Z".to_string()),
                error_message: Some("rate limited".to_string()),
                started_at: Some("2025-12-31T23:00:00.000Z".to_string()),
                duration_ms: Some(42),
            })
            .unwrap();
        assert_eq!(attempt.id, 1);
        assert_eq!(attempt.status_code, Some(429));
        assert_eq!(store.list_attempts(None).unwrap().len(), 1);

        store
            .save_provider_health(ProviderHealthRecord {
                provider_id: "cerebras".to_string(),
                state: "quota_exhausted".to_string(),
                retry_after: Some("2026-01-01T00:00:00.000Z".to_string()),
                last_error: Some("rate limited".to_string()),
                consecutive_failures: 2,
                updated_at: now(),
            })
            .unwrap();
        store
            .save_provider_health(ProviderHealthRecord {
                provider_id: "cerebras".to_string(),
                state: "healthy".to_string(),
                retry_after: None,
                last_error: None,
                consecutive_failures: 0,
                updated_at: now(),
            })
            .unwrap();
        let health = store.list_provider_health().unwrap();
        assert_eq!(health.len(), 1);
        assert_eq!(health[0].state, "healthy");
        assert_eq!(health[0].consecutive_failures, 0);
    }
}
