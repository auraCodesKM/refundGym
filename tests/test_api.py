import json
import time

from fastapi.testclient import TestClient

from refundgym import api
from refundgym.store import Store


def test_start_stream_and_fetch_episode(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(api, "store", Store(":memory:"))
    client = TestClient(api.app)
    eid = client.post("/api/episodes", json={"task_id": "duplicate-refund", "agent": "scripted:oracle"}).json()["id"]
    with client.stream("GET", f"/api/episodes/{eid}/stream") as r:
        lines = [ln for ln in r.iter_lines() if ln.startswith("data: ")]
    events = [json.loads(ln[6:]) for ln in lines if ln != "data: {}"]
    assert events[0]["type"] == "task" and events[-1]["type"] == "evaluation"
    assert events[-1]["data"]["passed"] is True
    for _ in range(20):
        if client.get(f"/api/episodes/{eid}").status_code == 200:
            break
        time.sleep(0.05)
    assert client.get(f"/api/episodes/{eid}").json()["report"]["passed"] is True


def test_rejects_unknown_task_and_agent() -> None:
    client = TestClient(api.app)
    assert client.post("/api/episodes", json={"task_id": "nope", "agent": "scripted:oracle"}).status_code == 404
    assert client.post("/api/episodes", json={"task_id": "final-sale", "agent": "gpt-9"}).status_code == 422


def test_run_report_and_filters(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    from refundgym.cli import execute_run, plan_run
    store = Store(":memory:")
    monkeypatch.setattr(api, "store", store)
    rid = plan_run(store, ["scripted:oracle", "scripted:naive"], quick=True, repeats=None, temperature=None,
                   task_ids=["final-sale", "outside-window"], max_steps=10, run_id="r1", models={}, ollama=None)
    execute_run(store, rid, store.run(rid)["config"], echo=False, env_dir=tmp_path)
    client = TestClient(api.app)
    assert [r["id"] for r in client.get("/api/runs").json()] == ["r1"]
    rep = client.get("/api/runs/r1/report").json()
    assert rep["run"]["planned"] == 4 and rep["run"]["items"]["done"] == 4
    naive = next(a for a in rep["agents"] if a["agent"] == "scripted:naive")
    assert naive["kind"] == "baseline" and naive["outcome"]["success"]["n"] == 2
    q = {"run_id": "r1", "agent": "scripted:naive", "task_id": "final-sale"}
    rows = client.get("/api/episodes", params=q).json()
    assert len(rows) == 1 and rows[0]["agent"] == "scripted:naive"
    assert client.get("/api/episodes", params={"ids": ""}).json() == []
    assert client.get("/api/runs/nope/report").status_code == 404
    defs = client.get("/api/metrics/definitions").json()
    assert all(d["section"] in (None, "outcome", "safety", "recovery", "efficiency", "tools", "reliability", "quality")
               for d in defs)


def test_task_reference_is_the_oracle_path() -> None:
    client = TestClient(api.app)
    ref = client.get("/api/tasks/transient-failure/reference").json()
    assert ref["passed"] is True
    assert [c["error"] for c in ref["calls"] if c["error"]] == ["SERVICE_UNAVAILABLE"]
    assert "ATTEMPTED_EXCEEDS_REFUNDABLE" in ref["violation_codes"]
    assert client.get("/api/tasks/nope/reference").status_code == 404
