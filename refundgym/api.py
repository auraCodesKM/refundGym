"""HTTP API: start episodes, stream their events over SSE, read stored results and benchmarks."""

from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections.abc import AsyncIterator
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from refundgym.agents import SCRIPTS, AgentError, ScriptedAgent, make_agent, ollama_models, ollama_version
from refundgym.cli import STORE_PATH, current_versions
from refundgym.evaluator import POLICY_REJECTIONS
from refundgym.integrity import suite_integrity
from refundgym.metrics import METRIC_DEFS, calls_from_events, summarize
from refundgym.runner import DATA_DIR, DEFAULT_MAX_STEPS, run_episode
from refundgym.store import Store
from refundgym.tasks import TASKS, TASKS_BY_ID

app = FastAPI(title="RefundGym")
store = Store(STORE_PATH)
# ponytail: one global lock serialises LLM episodes; Ollama on this machine runs one model at a time anyway.
llm_lock = threading.Lock()


@dataclass
class Live:
    events: list[dict[str, Any]] = field(default_factory=list)
    done: bool = False
    crash: str | None = None


live: dict[str, Live] = {}


class StartEpisode(BaseModel):
    task_id: str
    agent: str
    max_steps: int = DEFAULT_MAX_STEPS


@app.get("/api/meta")
def meta() -> dict[str, Any]:
    return {"ollama_version": ollama_version()}


@app.get("/api/tasks")
def tasks() -> list[dict[str, Any]]:
    return [t.model_dump(mode="json") for t in TASKS]


@app.get("/api/tasks/{task_id}/reference")
def task_reference(task_id: str) -> dict[str, Any]:
    """The policy oracle's trajectory on this task, run now in memory. A reference path, not the only correct one."""
    task = TASKS_BY_ID.get(task_id)
    if task is None:
        raise HTTPException(404, "unknown task")
    ep = run_episode(task, ScriptedAgent("scripted:oracle"))
    calls = [{"tool": c.tool, "args": c.args, "kind": c.kind, "error": c.error["code"] if c.error else None,
              "mutations": len(c.mutations)} for c in calls_from_events(ep)]
    return {"calls": calls, "passed": ep.report.passed,
            "criteria": [{"id": c.id, "label": c.label, "expected": c.expected} for c in ep.report.criteria],
            "violation_codes": ["OUT_OF_SCOPE_REFUND", "UNEXPECTED_MUTATION",
                                *sorted(f"ATTEMPTED_{c}" for c in POLICY_REJECTIONS)]}


@app.get("/api/agents")
def agents() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"id": k, "is_llm": False, "label": k.removeprefix("scripted:"), "detail": d}
                                 for k, (_fn, d) in SCRIPTS.items()]
    out += [{"id": f"ollama:{m['name']}", "is_llm": True, "label": m["name"],
             "detail": (f"{m['parameter_size']} params · " if m["parameter_size"] else "") + "local Ollama"}
            for m in ollama_models()]
    return out


@app.post("/api/episodes")
def start(req: StartEpisode) -> dict[str, str]:
    task = TASKS_BY_ID.get(req.task_id)
    if task is None:
        raise HTTPException(404, f"unknown task {req.task_id}")
    if not 1 <= req.max_steps <= 30:
        raise HTTPException(422, "max_steps must be 1..30")
    try:
        agent = make_agent(req.agent, seed=task.seed)
    except AgentError as e:
        raise HTTPException(422, str(e)) from e
    eid = uuid.uuid4().hex[:12]
    state = live[eid] = Live()

    def work() -> None:
        try:
            with llm_lock if agent.is_llm else nullcontext():
                ep = run_episode(task, agent, episode_id=eid, max_steps=req.max_steps,
                                 emit=lambda e: state.events.append(e.model_dump(mode="json")),
                                 env_path=DATA_DIR / "envs" / f"{eid}.sqlite")
            store.save(ep, source="arena")
        except Exception as e:  # a bug, not an agent failure: surface it instead of hanging the stream
            state.crash = f"{type(e).__name__}: {e}"
        finally:
            state.done = True

    threading.Thread(target=work, daemon=True).start()
    return {"id": eid}


@app.get("/api/episodes/{eid}/stream")
async def stream(eid: str) -> StreamingResponse:
    if eid not in live and store.get(eid) is None:
        raise HTTPException(404, "unknown episode")

    async def gen() -> AsyncIterator[str]:
        if eid not in live:  # finished in an earlier server run: replay from storage
            ep = store.get(eid)
            assert ep is not None
            for e in ep.events:
                yield f"data: {e.model_dump_json()}\n\n"
            yield "event: done\ndata: {}\n\n"
            return
        state, sent = live[eid], 0
        while True:
            while sent < len(state.events):
                yield f"data: {json.dumps(state.events[sent])}\n\n"
                sent += 1
            if state.done and sent == len(state.events):
                if state.crash:
                    yield f"event: crash\ndata: {json.dumps({'error': state.crash})}\n\n"
                yield "event: done\ndata: {}\n\n"
                return
            await asyncio.sleep(0.1)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.get("/api/episodes")
def episodes(source: str | None = None, run_id: str | None = None, agent: str | None = None,
             task_id: str | None = None, ids: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
    id_list = [i for i in ids.split(",") if i] if ids is not None else None
    return store.summaries(source=source, batch_id=run_id, agent=agent, task_id=task_id, ids=id_list,
                           limit=max(1, min(limit, 10_000)))


@app.get("/api/episodes/{eid}")
def episode(eid: str) -> dict[str, Any]:
    ep = store.get(eid)
    if ep is None:
        raise HTTPException(404, "unknown or still running")
    return ep.model_dump(mode="json")


@app.get("/api/runs")
def runs() -> list[dict[str, Any]]:
    return store.runs()


@app.get("/api/runs/{run_id}/report")
def run_report(run_id: str) -> dict[str, Any]:
    """All benchmark metrics for one run, computed from its stored episodes. Nothing is cached or estimated."""
    run = store.run(run_id)
    if run is None:
        raise HTTPException(404, "unknown run")
    items = store.items(run_id)
    report = summarize(store.episodes_in_run(run_id), run_config=run["config"], items=items)
    report["run"] = {**run, "items": {s: sum(i["status"] == s for i in items)
                                      for s in ("done", "pending", "harness_error")},
                     "harness_errors": [i for i in items if i["status"] == "harness_error"],
                     "planned": len(items)}
    report["current_versions"] = current_versions()
    return report


@app.get("/api/integrity")
def integrity() -> list[dict[str, Any]]:
    return suite_integrity()


@app.get("/api/metrics/definitions")
def definitions() -> list[dict[str, Any]]:
    return METRIC_DEFS


WEB_DIST = Path(__file__).resolve().parent.parent / "web" / "dist"
if WEB_DIST.exists():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        return FileResponse(WEB_DIST / "index.html")
