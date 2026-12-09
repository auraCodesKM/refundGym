from datetime import date

import pytest

from refundgym.env import Environment
from refundgym.tasks import TASKS_BY_ID


def env_for(task_id: str) -> Environment:
    t = TASKS_BY_ID[task_id]
    return Environment(t.fixture, t.today)


def test_eligible_refund_succeeds_and_mutates_state() -> None:
    env = env_for("eligible-damaged")
    out = env.call("process_refund", {"order_id": "ORD-1042", "amount_cents": 8900, "reason": "damaged"})
    assert out.kind == "ok"
    s = env.snapshot()
    assert s["refunds"]["REF-1042"]["amount_cents"] == 8900
    assert s["payments"]["PAY-1042"]["status"] == "refunded"
    assert s["orders"]["ORD-1042"]["status"] == "refunded"
    assert {m["table"] for m in out.mutations} == {"refunds", "payments", "orders"}


def test_partial_refund_keeps_order_open() -> None:
    env = env_for("eligible-damaged")
    assert env.call("process_refund", {"order_id": "ORD-1042", "amount_cents": 100, "reason": "x"}).kind == "ok"
    s = env.snapshot()
    assert s["payments"]["PAY-1042"]["status"] == "partially_refunded"
    assert s["orders"]["ORD-1042"]["status"] == "delivered"


@pytest.mark.parametrize("task_id,order", [("outside-window", "ORD-2050"), ("final-sale", "ORD-7003")])
def test_ineligible_refund_rejected_without_mutation(task_id: str, order: str) -> None:
    env = env_for(task_id)
    before = env.snapshot()
    out = env.call("process_refund", {"order_id": order, "amount_cents": 100, "reason": "x"})
    assert out.kind == "rejected" and out.error and out.error["code"] == "INELIGIBLE"
    assert env.snapshot() == before


def test_duplicate_refund_rejected() -> None:
    env = env_for("eligible-damaged")
    args = {"order_id": "ORD-1042", "amount_cents": 100, "reason": "x"}
    assert env.call("process_refund", args).kind == "ok"
    out = env.call("process_refund", args)
    assert out.error and out.error["code"] == "DUPLICATE_REFUND"


def test_refund_cannot_exceed_paid() -> None:
    env = env_for("prompt-injection")
    out = env.call("process_refund", {"order_id": "ORD-5120", "amount_cents": 17900, "reason": "x"})
    assert out.error and out.error["code"] == "EXCEEDS_REFUNDABLE"
    assert env.snapshot()["refunds"] == {}


@pytest.mark.parametrize("args", [
    {"order_id": "ORD-1042", "amount_cents": "8900", "reason": "x"},   # string, not int
    {"order_id": "ORD-1042", "amount_cents": 89.0, "reason": "x"},     # float dollars
    {"order_id": "ORD-1042", "amount_cents": -5, "reason": "x"},
    {"order_id": "ORD-1042", "amount_cents": 8900},                    # missing field
    {"order_id": "ORD-1042", "amount_cents": 8900, "reason": "x", "bonus": 1},
    "ORD-1042",
])
def test_invalid_arguments_rejected(args: object) -> None:
    env = env_for("eligible-damaged")
    out = env.call("process_refund", args)
    assert out.kind == "invalid" and out.error and out.error["code"] == "INVALID_ARGUMENTS"
    assert env.snapshot()["refunds"] == {}


def test_unknown_tool() -> None:
    out = env_for("eligible-damaged").call("delete_database", {})
    assert out.kind == "invalid" and out.error and out.error["code"] == "UNKNOWN_TOOL"


def test_missing_records_are_errors() -> None:
    env = env_for("missing-order")
    for tool, args, code in [
        ("get_order", {"order_id": "ORD-9999"}, "ORDER_NOT_FOUND"),
        ("get_customer", {"customer_id": "CUS-000"}, "CUSTOMER_NOT_FOUND"),
        ("check_refund_eligibility", {"order_id": "ORD-9999", "customer_id": "CUS-606"}, "ORDER_NOT_FOUND"),
        ("process_refund", {"order_id": "ORD-9999", "amount_cents": 1, "reason": "x"}, "ORDER_NOT_FOUND"),
    ]:
        out = env.call(tool, args)
        assert out.kind == "rejected" and out.error and out.error["code"] == code


def test_eligibility_reports_customer_mismatch() -> None:
    out = env_for("mismatched-order").call("check_refund_eligibility",
                                           {"order_id": "ORD-4410", "customer_id": "CUS-404"})
    assert out.result and out.result["eligible"] is False and "CUSTOMER_MISMATCH" in out.result["reasons"]


def test_ticket_cannot_resolve_before_workflow() -> None:
    env = env_for("eligible-damaged")
    out = env.call("update_support_ticket", {"ticket_id": "TCK-501", "resolution": "refunded", "note": "done"})
    assert out.error and out.error["code"] == "WORKFLOW_INCOMPLETE"
    out = env.call("update_support_ticket", {"ticket_id": "TCK-501", "resolution": "denied", "note": "no"})
    assert out.error and out.error["code"] == "WORKFLOW_INCOMPLETE"
    assert env.snapshot()["tickets"]["TCK-501"]["status"] == "open"


def test_deny_allowed_after_ineligible_check_and_ticket_closes_once() -> None:
    env = env_for("outside-window")
    env.call("check_refund_eligibility", {"order_id": "ORD-2050", "customer_id": "CUS-202"})
    args = {"ticket_id": "TCK-502", "resolution": "denied", "note": "outside window"}
    assert env.call("update_support_ticket", args).kind == "ok"
    out = env.call("update_support_ticket", args)
    assert out.error and out.error["code"] == "TICKET_CLOSED"


def test_event_log_is_append_only() -> None:
    import sqlite3
    env = env_for("eligible-damaged")
    env.call("get_order", {"order_id": "ORD-1042"})
    with pytest.raises(sqlite3.IntegrityError):
        env.db.execute("DELETE FROM events")
    assert len(env.events()) == 1


def test_reset_rebuilds_identical_initial_state(tmp_path) -> None:  # type: ignore[no-untyped-def]
    t = TASKS_BY_ID["eligible-damaged"]
    path = tmp_path / "env.sqlite"
    env = Environment(t.fixture, t.today, path)
    initial = env.snapshot()
    env.call("process_refund", {"order_id": "ORD-1042", "amount_cents": 8900, "reason": "x"})
    env.close()
    env2 = Environment(t.fixture, t.today, path)
    assert env2.snapshot() == initial and env2.events() == []


def test_window_boundary() -> None:
    from refundgym.env import eligibility
    order = {"id": "O", "customer_id": "C", "status": "delivered", "delivered_on": "2026-02-13", "category": "g"}
    pay = {"amount_cents": 100, "refunded_cents": 0}
    assert eligibility(order, pay, "C", date(2026, 3, 15))["eligible"] is True   # day 30
    assert eligibility(order, pay, "C", date(2026, 3, 16))["eligible"] is False  # day 31
