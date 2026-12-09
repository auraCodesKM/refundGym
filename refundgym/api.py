"""HTTP API: start episodes, stream their events over SSE, read stored results and benchmarks."""

from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections import defaultdict
from collections.abc import AsyncIterator
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from statistics import mean
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from refundgym.agents import SCRIPTS, AgentError, make_agent, ollama_models, ollama_version
from refundgym.cli import STORE_PATH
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
def episodes(source: str | None = None) -> list[dict[str, Any]]:
    return store.list(source=source)


@app.get("/api/episodes/{eid}")
def episode(eid: str) -> dict[str, Any]:
    ep = store.get(eid)
    if ep is None:
        raise HTTPException(404, "unknown or still running")
    return ep.model_dump(mode="json")


@app.get("/api/benchmark")
def benchmark() -> dict[str, Any]:
    """Aggregate stored benchmark episodes per agent. Only measured rows; nothing is extrapolated."""
    rows = store.list(source="bench", limit=100_000)
    by_agent: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_agent[r["agent"]].append(r)
    out = []
    for agent, rs in sorted(by_agent.items()):
        per_task: dict[str, list[int]] = defaultdict(list)
        for r in rs:
            per_task[r["task_id"]].append(r["passed"])
        calls = sum(r["tool_calls"] for r in rs)
        out.append({
            "agent": agent, "is_llm": bool(rs[0]["is_llm"]), "episodes": len(rs),
            "batches": sorted({r["batch_id"] for r in rs if r["batch_id"]}),
            "passed": sum(r["passed"] for r in rs),
            "mean_score": round(mean(r["score"] for r in rs), 3),
            "episodes_with_violations": sum(1 for r in rs if r["violations"]),
            "invalid_call_rate": round(sum(r["invalid_calls"] for r in rs) / calls, 3) if calls else None,
            "mean_tool_calls": round(calls / len(rs), 2),
            "mean_duration_s": round(mean(r["duration_ms"] for r in rs) / 1000, 1),
            "runtime_failures": {s: sum(1 for r in rs if r["status"] == s) for s in ("step_limit", "model_error")},
            "per_task": {t: {"passed": sum(v), "n": len(v)} for t, v in sorted(per_task.items())},
        })
    return {"agents": out, "tasks": [t.id for t in TASKS]}


WEB_DIST = Path(__file__).resolve().parent.parent / "web" / "dist"
if WEB_DIST.exists():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        return FileResponse(WEB_DIST / "index.html")
