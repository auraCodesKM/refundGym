"""Results store: one SQLite table of finished episodes, full record kept as JSON."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from refundgym.runner import Episode

SCHEMA = """
CREATE TABLE IF NOT EXISTS episodes(
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, task_id TEXT NOT NULL, agent TEXT NOT NULL,
  is_llm INTEGER NOT NULL, source TEXT NOT NULL, batch_id TEXT, status TEXT NOT NULL,
  passed INTEGER NOT NULL, score REAL NOT NULL, violations INTEGER NOT NULL, tool_calls INTEGER NOT NULL,
  invalid_calls INTEGER NOT NULL, steps INTEGER NOT NULL, duration_ms INTEGER NOT NULL, record TEXT NOT NULL);
"""

SUMMARY_COLS = ("id", "created_at", "task_id", "agent", "is_llm", "source", "batch_id", "status", "passed", "score",
                "violations", "tool_calls", "invalid_calls", "steps", "duration_ms")


class Store:
    def __init__(self, path: str | Path) -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._mem = sqlite3.connect(self.path, check_same_thread=False) if self.path == ":memory:" else None
        with self._conn() as c:
            c.executescript(SCHEMA)

    def _conn(self) -> sqlite3.Connection:
        if self._mem is not None:
            return self._mem
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        return c

    def save(self, ep: Episode, *, source: str, batch_id: str | None = None) -> None:
        r = ep.report
        with self._conn() as c:
            c.execute(
                f"INSERT INTO episodes ({', '.join(SUMMARY_COLS)}, record) VALUES ({', '.join('?' * 16)})",
                (ep.id, ep.started_at, ep.task_id, ep.agent, int(ep.is_llm), source, batch_id, ep.status,
                 int(r.passed), r.overall, len(r.violations), r.stats.tool_calls, r.stats.invalid_calls, ep.steps,
                 ep.duration_ms, ep.model_dump_json()),
            )

    def list(self, *, source: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        sql = f"SELECT {', '.join(SUMMARY_COLS)} FROM episodes"
        params: tuple[Any, ...] = ()
        if source:
            sql, params = sql + " WHERE source = ?", (source,)
        with self._conn() as c:
            c.row_factory = sqlite3.Row
            return [dict(r) for r in c.execute(sql + " ORDER BY created_at DESC LIMIT ?", (*params, limit))]

    def get(self, episode_id: str) -> Episode | None:
        with self._conn() as c:
            row = c.execute("SELECT record FROM episodes WHERE id = ?", (episode_id,)).fetchone()
        return Episode.model_validate_json(row[0]) if row else None
