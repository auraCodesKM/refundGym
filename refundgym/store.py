"""Results store: finished episodes, benchmark runs and their planned items.

`episodes` keeps the full record as JSON. A benchmark `run` records its configuration (models, versions,
temperature, repeats) once; `run_items` lists every planned (agent, task, repeat) so a run can be resumed and
missing results are visible instead of silently absent.
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from refundgym.runner import Episode

SCHEMA = """
CREATE TABLE IF NOT EXISTS episodes(
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, task_id TEXT NOT NULL, agent TEXT NOT NULL,
  is_llm INTEGER NOT NULL, source TEXT NOT NULL, batch_id TEXT, status TEXT NOT NULL,
  passed INTEGER NOT NULL, score REAL NOT NULL, violations INTEGER NOT NULL, tool_calls INTEGER NOT NULL,
  invalid_calls INTEGER NOT NULL, steps INTEGER NOT NULL, duration_ms INTEGER NOT NULL, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, config TEXT NOT NULL, legacy INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS run_items(
  run_id TEXT NOT NULL REFERENCES runs(id), agent TEXT NOT NULL, task_id TEXT NOT NULL, rep INTEGER NOT NULL,
  seed INTEGER, status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'harness_error')),
  episode_id TEXT, error TEXT, PRIMARY KEY (run_id, agent, task_id, rep));
"""

SUMMARY_COLS = ("id", "created_at", "task_id", "agent", "is_llm", "source", "batch_id", "status", "passed", "score",
                "violations", "tool_calls", "invalid_calls", "steps", "duration_ms")

ItemStatus = Literal["pending", "done", "harness_error"]


class Store:
    def __init__(self, path: str | Path) -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._mem = sqlite3.connect(self.path, check_same_thread=False) if self.path == ":memory:" else None
        with self._conn() as c:
            c.executescript(SCHEMA)
        self._adopt_legacy_batches()

    def _conn(self) -> sqlite3.Connection:
        c = self._mem if self._mem is not None else sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        return c

    # ------------------------------------------------------------ episodes

    def save(self, ep: Episode, *, source: str, batch_id: str | None = None) -> None:
        r = ep.report
        with self._conn() as c:
            c.execute(
                f"INSERT INTO episodes ({', '.join(SUMMARY_COLS)}, record) VALUES ({', '.join('?' * 16)})",
                (ep.id, ep.started_at, ep.task_id, ep.agent, int(ep.is_llm), source, batch_id, ep.status,
                 int(r.passed), r.overall, len(r.violations), r.stats.tool_calls, r.stats.invalid_calls, ep.steps,
                 ep.duration_ms, ep.model_dump_json()),
            )

    def summaries(self, *, source: str | None = None, batch_id: str | None = None, agent: str | None = None,
             task_id: str | None = None, ids: list[str] | None = None, limit: int = 500) -> list[dict[str, Any]]:
        where, params = [], []
        for col, val in (("source", source), ("batch_id", batch_id), ("agent", agent), ("task_id", task_id)):
            if val is not None:
                where.append(f"{col} = ?")
                params.append(val)
        if ids is not None:
            where.append(f"id IN ({', '.join('?' * len(ids))})" if ids else "0")
            params += ids
        sql = f"SELECT {', '.join(SUMMARY_COLS)} FROM episodes"
        if where:
            sql += " WHERE " + " AND ".join(where)
        with self._conn() as c:
            return [dict(r) for r in c.execute(sql + " ORDER BY created_at DESC LIMIT ?", (*params, limit))]

    def get(self, episode_id: str) -> Episode | None:
        with self._conn() as c:
            row = c.execute("SELECT record FROM episodes WHERE id = ?", (episode_id,)).fetchone()
        return Episode.model_validate_json(row[0]) if row else None

    def episodes_in_run(self, run_id: str) -> list[Episode]:
        with self._conn() as c:
            rows = c.execute("SELECT record FROM episodes WHERE batch_id = ? ORDER BY created_at", (run_id,))
            return [Episode.model_validate_json(r[0]) for r in rows]

    # ------------------------------------------------------------ runs

    def create_run(self, run_id: str, config: dict[str, Any],
                   items: Sequence[tuple[str, str, int, int | None]]) -> None:
        with self._conn() as c:
            c.execute("INSERT INTO runs (id, created_at, config) VALUES (?, ?, ?)",
                      (run_id, datetime.now(UTC).isoformat(), json.dumps(config)))
            c.executemany("INSERT INTO run_items (run_id, agent, task_id, rep, seed, status) "
                          "VALUES (?, ?, ?, ?, ?, 'pending')", [(run_id, *i) for i in items])

    def run(self, run_id: str) -> dict[str, Any] | None:
        with self._conn() as c:
            row = c.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        return {**dict(row), "config": json.loads(row["config"]), "legacy": bool(row["legacy"])} if row else None

    def runs(self) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = [dict(r) for r in c.execute("SELECT * FROM runs ORDER BY created_at DESC")]
            counts: dict[str, dict[str, int]] = defaultdict(dict)
            for r in c.execute("SELECT run_id, status, count(*) n FROM run_items GROUP BY run_id, status"):
                counts[r["run_id"]][r["status"]] = r["n"]
        return [{**r, "config": json.loads(r["config"]), "legacy": bool(r["legacy"]),
                 "items": counts.get(r["id"], {})} for r in rows]

    def items(self, run_id: str, status: ItemStatus | None = None) -> list[dict[str, Any]]:
        sql, params = "SELECT * FROM run_items WHERE run_id = ?", [run_id]
        if status:
            sql, params = sql + " AND status = ?", [run_id, status]
        with self._conn() as c:
            return [dict(r) for r in c.execute(sql + " ORDER BY agent, task_id, rep", params)]

    def mark_item(self, run_id: str, agent: str, task_id: str, rep: int, status: ItemStatus,
                  episode_id: str | None = None, error: str | None = None) -> None:
        with self._conn() as c:
            c.execute("UPDATE run_items SET status = ?, episode_id = ?, error = ? "
                      "WHERE run_id = ? AND agent = ? AND task_id = ? AND rep = ?",
                      (status, episode_id, error, run_id, agent, task_id, rep))

    def _adopt_legacy_batches(self) -> None:
        """Give batches recorded before runs existed a run row, marked legacy. Episodes are never modified."""
        with self._conn() as c:
            batches = [r[0] for r in c.execute(
                "SELECT DISTINCT batch_id FROM episodes WHERE batch_id IS NOT NULL "
                "AND batch_id NOT IN (SELECT id FROM runs)")]
            for b in batches:
                eps = [Episode.model_validate_json(r[0]) for r in c.execute(
                    "SELECT record FROM episodes WHERE batch_id = ? ORDER BY created_at", (b,))]
                reps: dict[tuple[str, str], int] = defaultdict(int)
                items = []
                for ep in eps:
                    key = (ep.agent, ep.task_id)
                    items.append((b, ep.agent, ep.task_id, reps[key], ep.config.get("seed"), "done", ep.id))
                    reps[key] += 1
                temps = sorted({ep.config.get("temperature") for ep in eps if ep.is_llm}, key=str)
                config = {
                    "legacy": True,
                    "note": "Recorded before benchmark runs were versioned; prompt, task and evaluator versions "
                            "were not stored. Configuration below is reconstructed from episode records.",
                    "agents": sorted({ep.agent for ep in eps}), "tasks": sorted({ep.task_id for ep in eps}),
                    "repeats": max(reps.values(), default=0), "temperature": temps[0] if len(temps) == 1 else temps,
                    "models": {ep.agent: ep.config.get("digest") for ep in eps if ep.is_llm},
                    "ollama_version": next((ep.config.get("ollama_version") for ep in eps if ep.is_llm), None),
                }
                c.execute("INSERT INTO runs (id, created_at, config, legacy) VALUES (?, ?, ?, 1)",
                          (b, eps[0].started_at if eps else datetime.now(UTC).isoformat(), json.dumps(config)))
                c.executemany("INSERT INTO run_items (run_id, agent, task_id, rep, seed, status, episode_id) "
                              "VALUES (?, ?, ?, ?, ?, ?, ?)", items)
