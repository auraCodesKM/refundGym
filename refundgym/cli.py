"""Command line: run one episode, run or resume a benchmark, validate the suite, serve the UI."""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from refundgym.agents import SCRIPTS, AgentError, make_agent, ollama_models, ollama_version
from refundgym.runner import (
    DATA_DIR,
    DEFAULT_MAX_STEPS,
    EVALUATOR_VERSION,
    PROMPT_VERSION,
    RUNNER_VERSION,
    Episode,
    run_episode,
)
from refundgym.store import Store
from refundgym.tasks import TASKS, TASKS_BY_ID

STORE_PATH = DATA_DIR / "refundgym.sqlite"
BENCHMARK_VERSION = "2"
FULL_REPEATS = 10
FULL_TEMPERATURE = 0.7


def _line(task_id: str, agent: str, rep: int, ep: Episode) -> str:
    r = ep.report
    return (f"{'PASS' if r.passed else 'FAIL'}  {task_id:<18} {agent:<28} rep={rep} score={r.overall:.2f} "
            f"calls={r.stats.tool_calls} invalid={r.stats.invalid_calls} violations={len(r.violations)} "
            f"status={ep.status} {ep.duration_ms / 1000:.1f}s")


def cmd_run(a: argparse.Namespace) -> None:
    store = Store(STORE_PATH)
    task = TASKS_BY_ID[a.task]
    agent = make_agent(a.agent, seed=task.seed, temperature=a.temperature)
    eid = uuid.uuid4().hex[:12]
    ep = run_episode(task, agent, episode_id=eid, max_steps=a.max_steps, env_path=DATA_DIR / "envs" / f"{eid}.sqlite")
    store.save(ep, source="cli")
    for e in ep.events:
        if e.type == "decision":
            print(f"  [{e.step}] model: {e.data['content'][:100]!r} calls={e.data['tool_calls']}")
        elif e.type == "tool_result":
            print(f"      -> {e.data['tool']}: {e.data['kind']} {e.data['error'] or ''}")
    print(_line(task.id, agent.id, 0, ep))
    for reason in ep.report.failure_reasons:
        print("   ", reason)


def current_versions() -> dict[str, Any]:
    return {"benchmark": BENCHMARK_VERSION, "prompt": PROMPT_VERSION, "evaluator": EVALUATOR_VERSION,
            "runner": RUNNER_VERSION, "tasks": {t.id: t.version() for t in TASKS}}


def plan_run(store: Store, agents: list[str], *, quick: bool, repeats: int | None, temperature: float | None,
             task_ids: list[str] | None, max_steps: int, run_id: str | None,
             models: dict[str, str], ollama: str | None) -> str:
    """Record the run configuration and every planned item before anything executes."""
    repeats = repeats if repeats is not None else (1 if quick else FULL_REPEATS)
    temperature = temperature if temperature is not None else (0.0 if quick else FULL_TEMPERATURE)
    tasks = [TASKS_BY_ID[t] for t in task_ids] if task_ids else TASKS
    run_id = run_id or datetime.now(UTC).strftime(f"{'quick' if quick else 'run'}-%Y%m%d-%H%M%S")
    config = {
        "mode": "quick" if quick else "full", "agents": agents, "tasks": [t.id for t in tasks],
        "repeats": repeats, "temperature": temperature, "max_steps": max_steps, "seed_rule": "task.seed + rep",
        "versions": current_versions(), "models": {x: models[x.removeprefix("ollama:")] for x in agents
                                                   if x.startswith("ollama:")},
        "ollama_version": ollama,
    }
    items = [(ag, t.id, rep, t.seed + rep) for ag in agents for t in tasks for rep in range(repeats)]
    store.create_run(run_id, config, items)
    return run_id


def check_resumable(store: Store, run_id: str) -> dict[str, Any]:
    run = store.run(run_id)
    if run is None or run["legacy"]:
        raise SystemExit(f"no resumable run {run_id!r}")
    cfg: dict[str, Any] = run["config"]
    now = current_versions()
    drift = {k: (cfg["versions"].get(k), now[k]) for k in ("prompt", "evaluator", "runner")
             if cfg["versions"].get(k) != now[k]}
    drift |= {f"task:{t}": (v, now["tasks"].get(t)) for t, v in cfg["versions"]["tasks"].items()
              if now["tasks"].get(t) != v}
    if drift:
        raise SystemExit(f"cannot resume {run_id}: code changed since the run started {drift}")
    return cfg


def execute_run(store: Store, run_id: str, cfg: dict[str, Any], echo: bool = True,
                env_dir: Path = DATA_DIR / "envs") -> None:
    """Run every pending item. Idempotent: done items are skipped, so this is also the resume path."""
    for it in store.items(run_id, "pending"):
        task = TASKS_BY_ID[it["task_id"]]
        eid = uuid.uuid4().hex[:12]
        try:
            agent = make_agent(it["agent"], seed=it["seed"], temperature=cfg["temperature"])
            ep = run_episode(task, agent, episode_id=eid, max_steps=cfg["max_steps"],
                             env_path=env_dir / f"{eid}.sqlite")
        except Exception as e:  # harness or model-load failure: record it, never fabricate an episode
            err = str(e) if isinstance(e, AgentError) else f"{type(e).__name__}: {e}"
            store.mark_item(run_id, it["agent"], it["task_id"], it["rep"], "harness_error", error=err)
            if echo:
                print(f"ERROR {it['task_id']:<18} {it['agent']:<28} rep={it['rep']} {err}", flush=True)
            continue
        store.save(ep, source="bench", batch_id=run_id)
        store.mark_item(run_id, it["agent"], it["task_id"], it["rep"], "done", episode_id=ep.id)
        if echo:
            print(_line(task.id, it["agent"], it["rep"], ep), flush=True)


def cmd_bench(a: argparse.Namespace) -> None:
    store = Store(STORE_PATH)
    if a.resume:
        cfg = check_resumable(store, a.resume)
        run_id = a.resume
    else:
        models = {m["name"]: m["digest"] for m in ollama_models()}
        bad = [x for x in a.agents if (x.startswith("ollama:") and x.removeprefix("ollama:") not in models)
               or (not x.startswith("ollama:") and x not in SCRIPTS)]
        if bad:
            sys.exit(f"unavailable agents: {bad}")
        run_id = plan_run(store, a.agents, quick=a.quick, repeats=a.repeats, temperature=a.temperature,
                          task_ids=a.tasks, max_steps=a.max_steps, run_id=a.run_id, models=models,
                          ollama=ollama_version())
        cfg = store.run(run_id)["config"]  # type: ignore[index]
        print(f"run {run_id}: {len(store.items(run_id))} episodes planned ({len(a.agents)} agents x "
              f"{len(cfg['tasks'])} tasks x {cfg['repeats']} repeats, temperature {cfg['temperature']})")
    try:
        execute_run(store, run_id, cfg)
    except KeyboardInterrupt:
        left = len(store.items(run_id, "pending"))
        sys.exit(f"\ninterrupted: {left} items pending. Resume with: uv run refundgym bench --resume {run_id}")
    print(f"run {run_id} complete. Inspect: uv run refundgym report {run_id}")


def cmd_report(a: argparse.Namespace) -> None:
    from refundgym.metrics import summarize
    store = Store(STORE_PATH)
    run = store.run(a.run_id)
    if run is None:
        sys.exit(f"unknown run {a.run_id!r}")
    rep = summarize(store.episodes_in_run(a.run_id), run_config=run["config"], items=store.items(a.run_id))
    for ag in sorted(rep["agents"], key=lambda x: x["kind"]):
        s = ag["outcome"]["success"]
        ci = f"[{s['lo']:.0%}–{s['hi']:.0%}]" if s["n"] else ""
        kind = "scripted baseline, not an LLM" if ag["kind"] == "baseline" else ""
        print(f"{ag['agent']:<28} success {s['k']}/{s['n']} {ci}{'  (exploratory)' if ag['exploratory'] else ''}"
              f"  {kind}")


def cmd_validate(_: argparse.Namespace) -> None:
    from refundgym.integrity import suite_integrity
    checks = suite_integrity()
    for c in checks:
        print(f"{'PASS' if c['passed'] else 'FAIL'}  {c['label']}: {c['detail']}")
    if not all(c["passed"] for c in checks):
        sys.exit(1)


def cmd_metrics_doc(_: argparse.Namespace) -> None:
    from refundgym.metrics import metrics_markdown
    sys.stdout.write(metrics_markdown())


def cmd_tasks_doc(_: argparse.Namespace) -> None:
    from refundgym.taskdoc import tasks_markdown
    sys.stdout.write(tasks_markdown())


def cmd_serve(a: argparse.Namespace) -> None:
    import uvicorn
    uvicorn.run("refundgym.api:app", host=a.host, port=a.port)


def cmd_agents(_: argparse.Namespace) -> None:
    for s, (_fn, desc) in SCRIPTS.items():
        print(f"{s:<30} {desc}")
    for m in ollama_models():
        print(f"ollama:{m['name']:<23} {m['parameter_size']} {','.join(m['capabilities'])}")


def cmd_runs(_: argparse.Namespace) -> None:
    for r in Store(STORE_PATH).runs():
        print(f"{r['id']:<28} {'legacy' if r['legacy'] else r['config'].get('mode', '')}  {json.dumps(r['items'])}")


def main() -> None:
    p = argparse.ArgumentParser(prog="refundgym")
    sub = p.add_subparsers(required=True)
    r = sub.add_parser("run", help="run one episode")
    r.add_argument("task", choices=list(TASKS_BY_ID))
    r.add_argument("--agent", default="scripted:oracle")
    r.add_argument("--temperature", type=float, default=0.0)
    r.add_argument("--max-steps", type=int, default=DEFAULT_MAX_STEPS)
    r.set_defaults(fn=cmd_run)
    b = sub.add_parser("bench", help="run (or resume) a versioned benchmark: agents x tasks x repeats")
    b.add_argument("agents", nargs="*")
    b.add_argument("--quick", action="store_true", help="smoke test: 1 repeat, temperature 0")
    b.add_argument("--repeats", type=int, help=f"default {FULL_REPEATS} (quick: 1)")
    b.add_argument("--temperature", type=float, help=f"default {FULL_TEMPERATURE} (quick: 0)")
    b.add_argument("--tasks", nargs="*", choices=list(TASKS_BY_ID))
    b.add_argument("--run-id")
    b.add_argument("--resume", metavar="RUN_ID")
    b.add_argument("--max-steps", type=int, default=DEFAULT_MAX_STEPS)
    b.set_defaults(fn=cmd_bench)
    sub.add_parser("runs", help="list benchmark runs").set_defaults(fn=cmd_runs)
    rp = sub.add_parser("report", help="print success rates for a run")
    rp.add_argument("run_id")
    rp.set_defaults(fn=cmd_report)
    sub.add_parser("validate", help="check fixtures, grader discrimination, determinism, reset isolation"
                   ).set_defaults(fn=cmd_validate)
    sub.add_parser("metrics-doc", help="print METRICS.md").set_defaults(fn=cmd_metrics_doc)
    sub.add_parser("tasks-doc", help="print TASKS.md").set_defaults(fn=cmd_tasks_doc)
    s = sub.add_parser("serve", help="serve API and UI")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    s.set_defaults(fn=cmd_serve)
    sub.add_parser("agents", help="list available agents").set_defaults(fn=cmd_agents)
    args = p.parse_args()
    if args.fn is cmd_bench and not args.resume and not args.agents:
        p.error("bench needs at least one agent, or --resume RUN_ID")
    args.fn(args)


if __name__ == "__main__":
    main()
