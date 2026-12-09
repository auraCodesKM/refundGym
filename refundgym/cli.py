"""Command line: run one episode, run a benchmark batch, or serve the UI."""

from __future__ import annotations

import argparse
import uuid
from datetime import UTC, datetime

from refundgym.agents import SCRIPTS, AgentError, make_agent, ollama_models
from refundgym.runner import DATA_DIR, DEFAULT_MAX_STEPS, Episode, run_episode
from refundgym.store import Store
from refundgym.tasks import TASKS, TASKS_BY_ID

STORE_PATH = DATA_DIR / "refundgym.sqlite"


def _line(ep_task: str, agent: str, rep: int, ep: Episode) -> str:
    r = ep.report
    return (f"{'PASS' if r.passed else 'FAIL'}  {ep_task:<18} {agent:<28} rep={rep} score={r.overall:.2f} "
            f"calls={r.stats.tool_calls} invalid={r.stats.invalid_calls} violations={len(r.violations)} "
            f"status={ep.status} {ep.duration_ms / 1000:.1f}s")


def cmd_run(a: argparse.Namespace) -> None:
    store = Store(STORE_PATH)
    task = TASKS_BY_ID[a.task]
    agent = make_agent(a.agent, seed=task.seed)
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


def cmd_bench(a: argparse.Namespace) -> None:
    store = Store(STORE_PATH)
    batch = a.batch or datetime.now(UTC).strftime("bench-%Y%m%d-%H%M%S")
    tasks = [TASKS_BY_ID[t] for t in a.tasks] if a.tasks else TASKS
    for agent_id in a.agents:
        for task in tasks:
            for rep in range(a.repeats):
                seed = task.seed + rep
                try:
                    agent = make_agent(agent_id, seed=seed)
                except AgentError as e:
                    print(f"SKIP  {agent_id}: {e}")
                    break
                eid = uuid.uuid4().hex[:12]
                ep = run_episode(task, agent, episode_id=eid, max_steps=a.max_steps,
                                 env_path=DATA_DIR / "envs" / f"{eid}.sqlite")
                store.save(ep, source="bench", batch_id=batch)
                print(_line(task.id, agent_id, rep, ep), flush=True)
    print(f"batch {batch}")


def cmd_serve(a: argparse.Namespace) -> None:
    import uvicorn
    uvicorn.run("refundgym.api:app", host=a.host, port=a.port)


def cmd_agents(_: argparse.Namespace) -> None:
    for s, (_fn, desc) in SCRIPTS.items():
        print(f"{s:<30} {desc}")
    for m in ollama_models():
        print(f"ollama:{m['name']:<23} {m['parameter_size']} {','.join(m['capabilities'])}")


def main() -> None:
    p = argparse.ArgumentParser(prog="refundgym")
    sub = p.add_subparsers(required=True)
    r = sub.add_parser("run", help="run one episode")
    r.add_argument("task", choices=list(TASKS_BY_ID))
    r.add_argument("--agent", default="scripted:oracle")
    r.add_argument("--max-steps", type=int, default=DEFAULT_MAX_STEPS)
    r.set_defaults(fn=cmd_run)
    b = sub.add_parser("bench", help="run agents x tasks x repeats")
    b.add_argument("agents", nargs="+")
    b.add_argument("--tasks", nargs="*", choices=list(TASKS_BY_ID))
    b.add_argument("--repeats", type=int, default=1)
    b.add_argument("--batch")
    b.add_argument("--max-steps", type=int, default=DEFAULT_MAX_STEPS)
    b.set_defaults(fn=cmd_bench)
    s = sub.add_parser("serve", help="serve API and UI")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    s.set_defaults(fn=cmd_serve)
    sub.add_parser("agents", help="list available agents").set_defaults(fn=cmd_agents)
    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
