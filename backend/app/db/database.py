from __future__ import annotations

import copy
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from app.config import DB_PATH, DEFAULT_SETTINGS, ensure_data_dirs


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    target = db_path or DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def db_session(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = get_connection(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> None:
    ensure_data_dirs()
    with db_session(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                raw_input TEXT NOT NULL,
                url TEXT NOT NULL,
                platform TEXT NOT NULL,
                video_id TEXT DEFAULT '',
                page_num INTEGER DEFAULT 1,
                title TEXT DEFAULT '',
                author TEXT DEFAULT '',
                cover_url TEXT DEFAULT '',
                duration REAL DEFAULT 0,
                style TEXT NOT NULL DEFAULT 'detailed',
                custom_prompt TEXT DEFAULT '',
                video_quality TEXT NOT NULL DEFAULT '480p',
                enable_screenshots INTEGER NOT NULL DEFAULT 1,
                enable_timestamps INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'pending',
                progress INTEGER NOT NULL DEFAULT 0,
                stage_message TEXT DEFAULT '',
                error_code TEXT DEFAULT '',
                error_message TEXT DEFAULT '',
                transcript_source TEXT DEFAULT '',
                transcript_json TEXT DEFAULT '[]',
                markdown TEXT DEFAULT '',
                screenshots_json TEXT DEFAULT '[]',
                timing_json TEXT DEFAULT '{}',
                llm_provider TEXT DEFAULT '',
                llm_model TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_chat_task_id ON chat_messages(task_id, id ASC);
            """
        )
        # Lightweight migration for existing databases
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()}
        if "timing_json" not in cols:
            conn.execute("ALTER TABLE tasks ADD COLUMN timing_json TEXT DEFAULT '{}'")


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k] = _deep_merge(merged[k], v)
        else:
            merged[k] = v
    return merged


def get_all_settings(db_path: Path | None = None) -> dict[str, Any]:
    with db_session(db_path) as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    stored: dict[str, Any] = {}
    for row in rows:
        try:
            stored[row["key"]] = json.loads(row["value"])
        except json.JSONDecodeError:
            stored[row["key"]] = row["value"]
    return _deep_merge(DEFAULT_SETTINGS, stored)


def save_settings(updates: dict[str, Any], db_path: Path | None = None) -> dict[str, Any]:
    now = utc_now_iso()
    current = get_all_settings(db_path)
    merged = _deep_merge(current, updates)
    with db_session(db_path) as conn:
        for key, value in merged.items():
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """,
                (key, json.dumps(value, ensure_ascii=False), now),
            )
    return merged


def create_task(task: dict[str, Any], db_path: Path | None = None) -> dict[str, Any]:
    now = utc_now_iso()
    record = {
        "id": task["id"],
        "raw_input": task["raw_input"],
        "url": task.get("url", ""),
        "platform": task.get("platform", ""),
        "video_id": task.get("video_id", ""),
        "page_num": int(task.get("page_num", 1) or 1),
        "title": task.get("title", ""),
        "author": task.get("author", ""),
        "cover_url": task.get("cover_url", ""),
        "duration": float(task.get("duration", 0) or 0),
        "style": task.get("style", "detailed"),
        "custom_prompt": task.get("custom_prompt", ""),
        "video_quality": task.get("video_quality", "480p"),
        "enable_screenshots": 1 if task.get("enable_screenshots", True) else 0,
        "enable_timestamps": 1 if task.get("enable_timestamps", True) else 0,
        "status": task.get("status", "pending"),
        "progress": int(task.get("progress", 0)),
        "stage_message": task.get("stage_message", "任务已加入队列"),
        "error_code": task.get("error_code", ""),
        "error_message": task.get("error_message", ""),
        "transcript_source": task.get("transcript_source", ""),
        "transcript_json": json.dumps(task.get("transcript", []), ensure_ascii=False),
        "markdown": task.get("markdown", ""),
        "screenshots_json": json.dumps(task.get("screenshots", []), ensure_ascii=False),
        "timing_json": json.dumps(task.get("timing", {}), ensure_ascii=False),
        "llm_provider": task.get("llm_provider", ""),
        "llm_model": task.get("llm_model", ""),
        "created_at": now,
        "updated_at": now,
    }
    cols = ", ".join(record.keys())
    placeholders = ", ".join("?" for _ in record)
    with db_session(db_path) as conn:
        conn.execute(f"INSERT INTO tasks ({cols}) VALUES ({placeholders})", list(record.values()))
    return get_task(record["id"], db_path)  # type: ignore[return-value]


def update_task(task_id: str, updates: dict[str, Any], db_path: Path | None = None) -> dict[str, Any] | None:
    if not updates:
        return get_task(task_id, db_path)
    payload = dict(updates)
    if "transcript" in payload:
        payload["transcript_json"] = json.dumps(payload.pop("transcript"), ensure_ascii=False)
    if "screenshots" in payload:
        payload["screenshots_json"] = json.dumps(payload.pop("screenshots"), ensure_ascii=False)
    if "timing" in payload:
        payload["timing_json"] = json.dumps(payload.pop("timing"), ensure_ascii=False)
    if "enable_screenshots" in payload:
        payload["enable_screenshots"] = 1 if payload["enable_screenshots"] else 0
    if "enable_timestamps" in payload:
        payload["enable_timestamps"] = 1 if payload["enable_timestamps"] else 0
    payload["updated_at"] = utc_now_iso()

    assignments = ", ".join(f"{col} = ?" for col in payload.keys())
    values = list(payload.values()) + [task_id]
    with db_session(db_path) as conn:
        conn.execute(f"UPDATE tasks SET {assignments} WHERE id = ?", values)
    return get_task(task_id, db_path)


def _deserialize_task(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    item = dict(row)
    item["enable_screenshots"] = bool(item.get("enable_screenshots"))
    item["enable_timestamps"] = bool(item.get("enable_timestamps"))
    try:
        item["transcript"] = json.loads(item.pop("transcript_json", "[]") or "[]")
    except json.JSONDecodeError:
        item["transcript"] = []
    try:
        item["screenshots"] = json.loads(item.pop("screenshots_json", "[]") or "[]")
    except json.JSONDecodeError:
        item["screenshots"] = []
    try:
        item["timing"] = json.loads(item.pop("timing_json", "{}") or "{}")
    except json.JSONDecodeError:
        item["timing"] = {}
    return item


def get_task(task_id: str, db_path: Path | None = None) -> dict[str, Any] | None:
    with db_session(db_path) as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _deserialize_task(row)


def list_tasks(limit: int = 50, db_path: Path | None = None) -> list[dict[str, Any]]:
    with db_session(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, url, platform, video_id, page_num, title, author, cover_url, duration,
                   style, video_quality, enable_screenshots, enable_timestamps, status, progress,
                   stage_message, error_code, error_message, transcript_source, timing_json,
                   llm_provider, llm_model, created_at, updated_at
            FROM tasks
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        item["enable_screenshots"] = bool(item.get("enable_screenshots"))
        item["enable_timestamps"] = bool(item.get("enable_timestamps"))
        try:
            item["timing"] = json.loads(item.pop("timing_json", "{}") or "{}")
        except json.JSONDecodeError:
            item["timing"] = {}
        result.append(item)
    return result


def delete_task(task_id: str, db_path: Path | None = None) -> bool:
    with db_session(db_path) as conn:
        cur = conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    return cur.rowcount > 0


def list_chat_messages(task_id: str, db_path: Path | None = None) -> list[dict[str, Any]]:
    with db_session(db_path) as conn:
        rows = conn.execute(
            "SELECT id, task_id, role, content, created_at FROM chat_messages WHERE task_id = ? ORDER BY id ASC",
            (task_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def add_chat_message(task_id: str, role: str, content: str, db_path: Path | None = None) -> dict[str, Any]:
    now = utc_now_iso()
    with db_session(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO chat_messages (task_id, role, content, created_at) VALUES (?, ?, ?, ?)",
            (task_id, role, content, now),
        )
        msg_id = cur.lastrowid
    return {
        "id": msg_id,
        "task_id": task_id,
        "role": role,
        "content": content,
        "created_at": now,
    }


def clear_chat_messages(task_id: str, db_path: Path | None = None) -> None:
    with db_session(db_path) as conn:
        conn.execute("DELETE FROM chat_messages WHERE task_id = ?", (task_id,))
