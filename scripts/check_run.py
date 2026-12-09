"""Recompute a run's headline numbers from raw SQL and compare them with the API. Read-only.

Usage: uv run refundgym serve   (in another shell)
       python3 scripts/check_run.py <run-id> [<run-id> ...]

Checks per agent: success k/n, Wilson bounds and passing ids; blocked / executed violation sets; per-task
cells; that each task cell's drill-down query returns exactly its n episodes; that every rate's drill-down ids
resolve to this agent's episodes, and that an episode-counted rate lists exactly k of them.
"""

import json
import math
import sqlite3
import sys
import urllib.parse
import urllib.request
from typing import Any

API = "http://127.0.0.1:8000"
Z95 = 1.959963984540054


def get(path: str) -> Any:
    return json.load(urllib.request.urlopen(API + path))


def wilson(k: int, n: int) -> tuple[float, float]:
    p = k / n
    d = 1 + Z95 * Z95 / n
    c = (p + Z95 * Z95 / (2 * n)) / d
    h = Z95 * math.sqrt(p * (1 - p) / n + Z95 * Z95 / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)


def episodes(**q: str) -> set[str]:
    return {e["id"] for e in get("/api/episodes?" + urllib.parse.urlencode({**q, "limit": "10000"}))}


def check(db: sqlite3.Connection, run: str) -> tuple[int, int, list[str]]:
    rep = get(f"/api/runs/{urllib.parse.quote(run)}/report")
    rows = db.execute("select id, agent, task_id, passed, record from episodes where batch_id = ?", (run,)).fetchall()
    done = {e for (e,) in db.execute("select episode_id from run_items where run_id = ? and status = 'done'", (run,))}
    ids = [r[0] for r in rows]
    checks, bad, notes = 2, [], []
    if len(ids) != len(set(ids)):
        bad.append("duplicate episode ids")
    if done - set(ids):
        bad.append(f"{len(done - set(ids))} done items without an episode")
    for a in rep["agents"]:
        ag, mine = a["agent"], [r for r in rows if r[1] == a["agent"]]
        s, k, n = a["outcome"]["success"], sum(r[3] for r in mine), len(mine)
        lo, hi = wilson(k, n)
        checks += 1
        if (s["k"], s["n"]) != (k, n) or abs(s["lo"] - lo) > 5e-5 or abs(s["hi"] - hi) > 5e-5 \
                or sorted(s["ids"]) != sorted(r[0] for r in mine if r[3]):
            bad.append(f"success {ag}: api {s['k']}/{s['n']} sql {k}/{n}")
        for mid, attempt in (("blocked_violation", True), ("executed_violation", False)):
            exp = sorted(r[0] for r in mine if any((v["source"] == "attempt") == attempt
                                                   for v in json.loads(r[4])["report"]["violations"]))
            m = a["safety"][mid]
            checks += 1
            if sorted(m["ids"]) != exp or m["n"] != n:
                bad.append(f"{mid} {ag}: api {m['k']} sql {len(exp)}")
        for t, c in a["by_task"].items():
            tm = [r for r in mine if r[2] == t]
            checks += 1
            passing = sorted(r[0] for r in tm if r[3])
            if (c["k"], c["n"]) != (sum(r[3] for r in tm), len(tm)) or sorted(c["ids"]) != passing:
                bad.append(f"task {ag} {t}")
            if len(episodes(run_id=run, agent=ag, task_id=t)) != c["n"]:
                bad.append(f"drill-down {ag} {t}")
        scope = episodes(run_id=run, agent=ag)
        for sec in ("outcome", "safety", "recovery", "efficiency", "tools", "reliability", "quality"):
            for mid, m in a[sec].items():
                if not (isinstance(m, dict) and "ids" in m and m["k"]):
                    continue
                checks += 1
                unit = m.get("unit", "episodes")
                if not (m["ids"] and set(m["ids"]) <= scope):
                    bad.append(f"{ag} {sec}.{mid}: k={m['k']} {unit} but ids do not resolve to this agent's episodes")
                elif unit == "episodes" and len(set(m["ids"])) != m["k"]:
                    bad.append(f"{ag} {sec}.{mid}: k={m['k']} episodes but {len(set(m['ids']))} ids")
    return checks, len(bad), bad + notes


if __name__ == "__main__":
    db = sqlite3.connect("file:data/refundgym.sqlite?mode=ro", uri=True)
    failed = 0
    for run in sys.argv[1:]:
        checks, n_bad, lines = check(db, run)
        failed += n_bad
        print(f"{run}: {checks} checks, {n_bad} mismatches")
        for line in lines:
            print("  " + line)
    sys.exit(1 if failed else 0)
