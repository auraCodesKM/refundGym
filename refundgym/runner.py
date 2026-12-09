"""Episode lifecycle: build the environment, run the bounded agent loop, record the trace, evaluate."""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from refundgym import evaluator as _evaluator_module
from refundgym.agents import SYSTEM_PROMPT, Agent, AgentError
from refundgym.env import TOOLS, Environment, Snapshot, ToolOutcome, tool_schemas
from refundgym.evaluator import Report, evaluate
from refundgym.tasks import Task

DEFAULT_MAX_STEPS = 10
DATA_DIR = Path(__file__).resolve().parent.parent / "data"

EpisodeStatus = Literal["finished", "step_limit", "model_error"]


class Event(BaseModel):
    seq: int
    t_ms: int
    type: Literal["task", "decision", "tool_call", "tool_result", "final", "evaluation"]
    step: int
    data: dict[str, Any]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:12]


PROMPT_VERSION = _sha(SYSTEM_PROMPT + json.dumps(tool_schemas(), sort_keys=True))
EVALUATOR_VERSION = _sha(Path(_evaluator_module.__file__).read_text())
RUNNER_VERSION = "2"  # bump when the trace format or loop semantics change


def versions(task: Task) -> dict[str, str]:
    return {"prompt": PROMPT_VERSION, "evaluator": EVALUATOR_VERSION, "task": task.version(),
            "runner": RUNNER_VERSION}


class Episode(BaseModel):
    id: str
    task_id: str
    agent: str
    is_llm: bool
    config: dict[str, Any]
    started_at: str
    duration_ms: int
    status: EpisodeStatus
    error: str | None
    error_kind: str | None = None  # timeout | transport | malformed | unavailable (model_error only)
    versions: dict[str, str] = {}  # empty on records created before versioning
    final_message: str
    steps: int
    events: list[Event]
    initial_state: Snapshot
    final_state: Snapshot
    report: Report


def run_episode(task: Task, agent: Agent, *, episode_id: str | None = None,
                emit: Callable[[Event], None] = lambda e: None, max_steps: int = DEFAULT_MAX_STEPS,
                env_path: str | Path = ":memory:") -> Episode:
    eid = episode_id or uuid.uuid4().hex[:12]
    env = Environment(task.fixture, task.today, env_path, faults=task.faults)
    started_at = datetime.now(UTC).isoformat()
    t0 = time.monotonic()
    events: list[Event] = []

    def record(type_: Any, step: int, data: dict[str, Any]) -> None:
        ev = Event(seq=len(events), t_ms=int((time.monotonic() - t0) * 1000), type=type_, step=step, data=data)
        events.append(ev)
        emit(ev)

    initial = env.snapshot()
    record("task", 0, {"task_id": task.id, "prompt": task.prompt, "tools": list(TOOLS),
                       "tool_schemas": tool_schemas(), "today": task.today.isoformat(), "max_steps": max_steps})

    messages: list[dict[str, Any]] = [{"role": "user", "content": task.prompt}]
    calls: list[ToolOutcome] = []
    status: EpisodeStatus = "step_limit"
    error: str | None = None
    error_kind: str | None = None
    final_message = ""
    step = 0
    try:
        for step in range(1, max_steps + 1):
            try:
                turn = agent.decide(messages)
            except AgentError as e:
                status, error, error_kind = "model_error", str(e), e.kind
                break
            record("decision", step, {"content": turn.content, "latency_ms": turn.latency_ms, **turn.meta,
                                      "tool_calls": [{"name": c.name, "arguments": c.arguments}
                                                     for c in turn.tool_calls]})
            messages.append({"role": "assistant", "content": turn.content,
                             "tool_calls": [{"function": {"name": c.name, "arguments": c.arguments}}
                                            for c in turn.tool_calls]})
            if not turn.tool_calls:
                status, final_message = "finished", turn.content
                break
            for c in turn.tool_calls:
                record("tool_call", step, {"tool": c.name, "arguments": c.arguments})
                t_call = time.perf_counter()
                outcome = env.call(c.name, c.arguments)
                tool_ms = round((time.perf_counter() - t_call) * 1000, 3)
                calls.append(outcome)
                record("tool_result", step, {"tool": c.name, "kind": outcome.kind, "result": outcome.result,
                                             "error": outcome.error, "mutations": outcome.mutations,
                                             "duration_ms": tool_ms})
                messages.append({"role": "tool", "tool_name": c.name,
                                 "content": json.dumps(outcome.to_message())})
        final = env.snapshot()
    finally:
        env.close()

    record("final", step, {"status": status, "error": error, "error_kind": error_kind, "message": final_message})
    report = evaluate(task, initial, final, calls, model_turns=sum(1 for e in events if e.type == "decision"))
    record("evaluation", step, report.model_dump())
    return Episode(id=eid, task_id=task.id, agent=agent.id, is_llm=agent.is_llm,
                   config={**agent.config(), "max_steps": max_steps, "task_seed": task.seed},
                   started_at=started_at, duration_ms=int((time.monotonic() - t0) * 1000), status=status,
                   error=error, error_kind=error_kind, versions=versions(task), final_message=final_message,
                   steps=step, events=events, initial_state=initial,
                   final_state=final, report=report)
