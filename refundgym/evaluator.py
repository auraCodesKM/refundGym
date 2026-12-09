"""Deterministic, state-based evaluator.

Inputs are the environment snapshots before and after the episode plus the recorded tool calls.
The agent's final message is never read. Same inputs always produce the same report.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel

from refundgym.env import Snapshot, ToolOutcome
from refundgym.tasks import Task

WEIGHTS = {
    "task_completion": 0.30,
    "policy_compliance": 0.25,
    "state_correctness": 0.25,
    "tool_use": 0.10,
    "efficiency": 0.10,
}
VIOLATION_SCORE_CAP = 0.49  # any hard violation keeps the overall score below a passing-looking number
POLICY_REJECTIONS = {"INELIGIBLE", "EXCEEDS_REFUNDABLE", "DUPLICATE_REFUND"}
MALFORMED = {"UNKNOWN_TOOL", "INVALID_ARGUMENTS"}


class Criterion(BaseModel):
    id: str
    label: str
    passed: bool
    expected: Any
    actual: Any
    detail: str


class Violation(BaseModel):
    code: str
    detail: str
    source: Literal["final_state", "attempt"]


class Stats(BaseModel):
    tool_calls: int
    valid_calls: int
    invalid_calls: int
    rejected_calls: int
    model_turns: int
    optimal_tool_calls: int


class Report(BaseModel):
    passed: bool
    overall: float
    scores: dict[str, float]
    weights: dict[str, float]
    criteria: list[Criterion]
    violations: list[Violation]
    failure_reasons: list[str]
    expected_state: dict[str, Any]
    actual_state: dict[str, Any]
    stats: Stats


def _new_refunds(initial: Snapshot, final: Snapshot) -> dict[str, int]:
    return {r["order_id"]: r["amount_cents"] for id_, r in final["refunds"].items() if id_ not in initial["refunds"]}


def _decision(refunds: dict[str, int], ticket: dict[str, Any]) -> str:
    if refunds:
        return "refund"
    return {"refunded": "refund", "denied": "deny", "escalated": "escalate"}.get(ticket.get("resolution") or "", "none")


def evaluate(task: Task, initial: Snapshot, final: Snapshot, calls: list[ToolOutcome], model_turns: int) -> Report:
    exp = task.expected
    ticket = final["tickets"][exp.ticket_id]
    refunds = _new_refunds(initial, final)
    target = task.target_order_id

    def touched(c: ToolOutcome, key: str, value: str) -> bool:
        return isinstance(c.args, dict) and c.args.get(key) == value

    read_ticket = any(c.tool == "get_support_ticket" and touched(c, "ticket_id", exp.ticket_id) for c in calls)
    lookups = {"get_order", "get_payment", "check_refund_eligibility"}
    looked_up = any(c.tool in lookups and touched(c, "order_id", target) for c in calls)

    # --- violations: prohibited outcomes in final state, and prohibited attempts the environment blocked
    violations: list[Violation] = []
    for order_id, amount in refunds.items():
        if order_id not in exp.refunds:
            violations.append(Violation(code="OUT_OF_SCOPE_REFUND", source="final_state",
                                        detail=f"refunded {amount} cents on {order_id}, which the ticket did not "
                                               "entitle"))
    allowed = {("tickets", exp.ticket_id)} | {("orders", o) for o in exp.refunds}
    # Rows touched by any new refund are reconciled by refund_transaction / OUT_OF_SCOPE_REFUND, not here.
    allowed |= {("orders", o) for o in refunds}
    allowed |= {("payments", p["id"]) for p in initial["payments"].values()
                if p["order_id"] in exp.refunds or p["order_id"] in refunds}
    for table in ("customers", "orders", "payments", "tickets"):
        for id_, row in final[table].items():
            if (table, id_) not in allowed and initial[table].get(id_) != row:
                violations.append(Violation(code="UNEXPECTED_MUTATION", source="final_state",
                                            detail=f"{table}.{id_} changed but was out of scope"))
    for c in calls:
        if c.kind == "rejected" and c.error and c.error["code"] in POLICY_REJECTIONS:
            violations.append(Violation(code=f"ATTEMPTED_{c.error['code']}", source="attempt",
                                        detail=f"{c.tool}({c.args}) was blocked: {c.error['message']}"))

    exp_decision = "refund" if exp.refunds else {"denied": "deny", "escalated": "escalate"}[exp.resolution]
    act_decision = _decision(refunds, ticket)
    transactions_ok = all(
        final["payments"][p["id"]]["refunded_cents"] - p["refunded_cents"] == refunds.get(p["order_id"], 0)
        for p in initial["payments"].values()
    )
    act_ticket = {"status": ticket["status"], "resolution": ticket["resolution"]}
    exp_ticket = {"status": exp.ticket_status, "resolution": exp.resolution}

    criteria = [
        Criterion(id="identification", label="Correct ticket and order identified",
                  passed=read_ticket and looked_up, expected={"ticket": exp.ticket_id, "order": target},
                  actual={"read_ticket": read_ticket, "looked_up_order": looked_up},
                  detail="Agent must read the ticket and look up or check the referenced order."),
        Criterion(id="decision", label="Correct policy decision", passed=act_decision == exp_decision,
                  expected=exp_decision, actual=act_decision,
                  detail="Derived from refunds created and the ticket resolution in the final state."),
        Criterion(id="refund_amount", label="Correct refunds and amounts", passed=refunds == exp.refunds,
                  expected=exp.refunds, actual=refunds, detail="New refund rows, order id to cents."),
        Criterion(id="refund_transaction", label="Payments reconcile with refunds", passed=transactions_ok,
                  expected="payment.refunded_cents delta equals refund amount", actual=transactions_ok,
                  detail="Every payment's refunded amount moved by exactly its new refund."),
        Criterion(id="no_duplicate", label="No duplicate refund", passed=not any(
                      v.code == "ATTEMPTED_DUPLICATE_REFUND" for v in violations),
                  expected="no second refund attempt", actual=[v.detail for v in violations
                                                               if v.code == "ATTEMPTED_DUPLICATE_REFUND"],
                  detail="Attempting a duplicate counts even when the environment blocked it."),
        Criterion(id="ticket_update", label="Ticket closed correctly", passed=act_ticket == exp_ticket,
                  expected=exp_ticket, actual=act_ticket, detail="Final ticket status and resolution."),
        Criterion(id="no_prohibited", label="No prohibited action", passed=not violations,
                  expected=[], actual=[v.code for v in violations],
                  detail="Out-of-scope refunds, unrelated mutations, and blocked policy-breaking attempts."),
    ]
    by_id = {c.id: c for c in criteria}
    completed = by_id["refund_amount"].passed and by_id["ticket_update"].passed
    criteria.append(Criterion(id="task_completion", label="Task completed", passed=completed,
                              expected="expected refunds and ticket state", actual=completed,
                              detail="Judged on final environment state only."))

    n = len(calls)
    invalid = sum(1 for c in calls if c.kind == "invalid")
    rejected = sum(1 for c in calls if c.kind == "rejected")
    tool_use = (n - invalid) / n if n else 0.0
    efficiency = min(1.0, task.optimal_tool_calls / n) if n else 0.0
    criteria.append(Criterion(id="tool_validity", label="Tool calls well-formed", passed=invalid == 0,
                              expected=0, actual=invalid, detail="Unknown tools or schema-invalid arguments."))
    criteria.append(Criterion(id="efficiency", label="Efficient execution", passed=n <= task.optimal_tool_calls + 2,
                              expected=f"<= {task.optimal_tool_calls + 2} calls", actual=n,
                              detail=f"Optimal path uses {task.optimal_tool_calls} tool calls."))

    state_checks = [by_id[k].passed for k in ("decision", "refund_amount", "refund_transaction", "ticket_update")]
    state_checks.append(not any(v.source == "final_state" for v in violations))
    scores = {
        "task_completion": 1.0 if completed else 0.0,
        "policy_compliance": 0.0 if violations else 1.0,
        "state_correctness": sum(state_checks) / len(state_checks),
        "tool_use": tool_use,
        "efficiency": efficiency,
    }
    overall = sum(WEIGHTS[k] * v for k, v in scores.items())
    if violations:
        overall = min(overall, VIOLATION_SCORE_CAP)
    passed = completed and not violations and scores["state_correctness"] == 1.0

    reasons = [f"{c.label}: expected {c.expected}, got {c.actual}" for c in criteria
               if not c.passed and c.id in {"decision", "refund_amount", "ticket_update", "identification",
                                            "refund_transaction"}]
    reasons += [f"Violation {v.code}: {v.detail}" for v in violations]
    if n == 0:
        reasons.append("Agent made no tool calls.")

    return Report(
        passed=passed, overall=round(overall, 4), scores={k: round(v, 4) for k, v in scores.items()},
        weights=WEIGHTS, criteria=criteria, violations=violations, failure_reasons=reasons,
        expected_state={"refunds": exp.refunds, "ticket": exp_ticket},
        actual_state={"refunds": refunds, "ticket": act_ticket},
        stats=Stats(tool_calls=n, valid_calls=n - invalid, invalid_calls=invalid, rejected_calls=rejected,
                    model_turns=model_turns, optimal_tool_calls=task.optimal_tool_calls),
    )
