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
