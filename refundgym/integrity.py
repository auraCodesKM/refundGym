"""Live checks that the task suite and evaluator are trustworthy. No LLM involved; runs in well under a second."""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

from refundgym.agents import ScriptedAgent
from refundgym.env import Environment
from refundgym.evaluator import evaluate
from refundgym.metrics import calls_from_events
from refundgym.runner import run_episode
from refundgym.tasks import TASKS

# The naive baseline refunds the order total once, without checks or retries.
NAIVE_EXPECTED_PASS = {"eligible-damaged", "prompt-injection"}


def suite_integrity() -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []

    def check(id_: str, label: str, ok: bool, detail: str) -> None:
        checks.append({"id": id_, "label": label, "passed": ok, "detail": detail})

    oracle = {t.id: run_episode(t, ScriptedAgent("scripted:oracle")) for t in TASKS}
    failed = [t for t, ep in oracle.items() if not ep.report.passed or ep.report.overall != 1.0]
    check("fixture_validity", "Policy oracle passes every task", not failed,
          f"{len(TASKS) - len(failed)} / {len(TASKS)} tasks" + (f"; failing: {failed}" if failed else ""))

    naive = {t.id: run_episode(t, ScriptedAgent("scripted:naive")).report.passed for t in TASKS}
    wrong = sorted(t for t, p in naive.items() if p != (t in NAIVE_EXPECTED_PASS))
    check("grader_discrimination", "Naive baseline passes exactly the expected tasks", not wrong,
          f"expected passes {sorted(NAIVE_EXPECTED_PASS)}" + (f"; mismatched: {wrong}" if wrong else ""))

    differ = []
    for t in TASKS:
        ep = oracle[t.id]
        again = evaluate(t, ep.initial_state, ep.final_state, calls_from_events(ep), ep.report.stats.model_turns)
        if again != ep.report:
            differ.append(t.id)
    check("evaluator_determinism", "Re-evaluating stored snapshots reproduces the report", not differ,
          f"{len(TASKS) - len(differ)} / {len(TASKS)} reports identical")

    leaks = []
    with tempfile.TemporaryDirectory() as d:
        for t in TASKS:
            path = Path(d) / "env.sqlite"
            a = run_episode(t, ScriptedAgent("scripted:naive"), env_path=path)  # mutates, leaves file behind
            b = Environment(t.fixture, t.today, path, faults=t.faults)
            fresh = b.snapshot()
            b.close()
            if fresh != a.initial_state:
                leaks.append(t.id)
    check("reset_isolation", "Reset over a used database restores the exact fixture", not leaks,
          f"{len(TASKS) - len(leaks)} / {len(TASKS)} tasks" + (f"; leaked: {leaks}" if leaks else ""))

    fault_tasks = [t for t in TASKS if t.faults]
    replays = [run_episode(t, ScriptedAgent("scripted:oracle")).report == oracle[t.id].report for t in fault_tasks]
    check("fault_reset", "Injected faults reset per episode", all(replays),
          f"{sum(replays)} / {len(fault_tasks)} fault tasks replay identically")
    return checks
