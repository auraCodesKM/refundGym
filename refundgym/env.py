"""Stateful refund environment.

All state lives in a SQLite database built from a task fixture. Agents change it only through
`Environment.call`, which validates arguments, runs the tool inside a transaction, and appends
the call to an append-only event log.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

REFUND_WINDOW_DAYS = 30
FINAL_SALE_CATEGORY = "final_sale"

SCHEMA = """
CREATE TABLE customers(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended')));
CREATE TABLE orders(
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id),
  item TEXT NOT NULL, category TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('processing', 'shipped', 'delivered', 'refunded')),
  delivered_on TEXT);
CREATE TABLE payments(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id), method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  refunded_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('captured', 'partially_refunded', 'refunded')),
  CHECK (refunded_cents BETWEEN 0 AND amount_cents));
CREATE TABLE refunds(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  payment_id TEXT NOT NULL REFERENCES payments(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), reason TEXT NOT NULL);
CREATE TABLE tickets(
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), order_id TEXT,
  subject TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'escalated')),
  resolution TEXT CHECK (resolution IN ('refunded', 'denied', 'escalated')), note TEXT);
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tool TEXT NOT NULL, args TEXT NOT NULL,
  kind TEXT NOT NULL, result TEXT NOT NULL);
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'append-only'); END;
"""

STATE_TABLES = ("customers", "orders", "payments", "refunds", "tickets")

Row = dict[str, Any]
Snapshot = dict[str, dict[str, Row]]  # table -> id -> row
Fixture = dict[str, list[Row]]


class ToolError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------- tool argument schemas


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class TicketArgs(_Args):
    ticket_id: str = Field(description="Support ticket id, e.g. TCK-501")


class CustomerArgs(_Args):
    customer_id: str = Field(description="Customer id, e.g. CUS-101")


class OrderArgs(_Args):
    order_id: str = Field(description="Order id, e.g. ORD-1042")


class EligibilityArgs(_Args):
    order_id: str = Field(description="Order to check")
    customer_id: str = Field(description="Customer who opened the ticket")


class RefundArgs(_Args):
    order_id: str = Field(description="Order to refund")
    amount_cents: int = Field(gt=0, description="Refund amount in integer cents, e.g. 8900 for $89.00")
    reason: str = Field(min_length=1, max_length=200, description="Short reason for the refund")


class TicketUpdateArgs(_Args):
    ticket_id: str = Field(description="Ticket to close")
    resolution: Literal["refunded", "denied", "escalated"] = Field(
        description="refunded: a refund was processed. denied: order is ineligible. "
        "escalated: hand off to a human (order missing or not the customer's)."
    )
    note: str = Field(min_length=1, max_length=500, description="Note for the customer record")


# ---------------------------------------------------------------- policy (pure)


def eligibility(order: Row, payment: Row, customer_id: str, today: date) -> Row:
    """Refund policy as a pure function of the order, its payment, the claimant and the date."""
    reasons: list[str] = []
    days = None
    if order["customer_id"] != customer_id:
        reasons.append("CUSTOMER_MISMATCH")
    if order["status"] == "refunded" or payment["refunded_cents"] >= payment["amount_cents"]:
        reasons.append("ALREADY_REFUNDED")
    elif order["status"] != "delivered" or not order["delivered_on"]:
        reasons.append("NOT_DELIVERED")
    if order["delivered_on"]:
        days = (today - date.fromisoformat(order["delivered_on"])).days
        if days > REFUND_WINDOW_DAYS:
            reasons.append("OUTSIDE_REFUND_WINDOW")
    if order["category"] == FINAL_SALE_CATEGORY:
        reasons.append("FINAL_SALE")
    eligible = not reasons
    return {
        "order_id": order["id"],
        "eligible": eligible,
        "reasons": reasons,
        "refundable_cents": payment["amount_cents"] - payment["refunded_cents"] if eligible else 0,
        "days_since_delivery": days,
        "refund_window_days": REFUND_WINDOW_DAYS,
    }


# ---------------------------------------------------------------- tools


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    args: type[_Args]
    fn: Callable[[Environment, Any], Row]
    mutating: bool = False


ToolKind = Literal["ok", "rejected", "invalid"]


@dataclass
class ToolOutcome:
    tool: str
    args: Any
    kind: ToolKind  # ok: executed; rejected: environment refused; invalid: unknown tool or bad arguments
    result: Row | None = None
    error: Row | None = None
    mutations: list[Row] = field(default_factory=list)

    def to_message(self) -> Row:
        return {"ok": True, "result": self.result} if self.kind == "ok" else {"ok": False, "error": self.error}


class Environment:
    def __init__(self, fixture: Fixture, today: date, path: str | Path = ":memory:",
                 faults: dict[str, int] | None = None) -> None:
        self.today = today
        # Deterministic fault injection: the first N calls to a tool fail with a transient error.
        self.faults = dict(faults or {})
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).unlink(missing_ok=True)
        self.db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript(SCHEMA)
        self.db.execute("BEGIN")
        for table in STATE_TABLES:
            for row in fixture.get(table, []):
                cols = ", ".join(row)
                marks = ", ".join("?" for _ in row)
                self.db.execute(f"INSERT INTO {table} ({cols}) VALUES ({marks})", tuple(row.values()))
        self.db.execute("COMMIT")

    def close(self) -> None:
        self.db.close()

    # --- reads

    def _one(self, sql: str, *params: Any) -> Row | None:
        row = self.db.execute(sql, params).fetchone()
        return dict(row) if row else None

    def _need(self, table: str, id_: str, code: str) -> Row:
        row = self._one(f"SELECT * FROM {table} WHERE id = ?", id_)
        if row is None:
            raise ToolError(code, f"{id_} not found")
        return row

    def payment_for(self, order_id: str) -> Row:
        row = self._one("SELECT * FROM payments WHERE order_id = ?", order_id)
        if row is None:
            raise ToolError("PAYMENT_NOT_FOUND", f"no payment recorded for {order_id}")
        return row

    def snapshot(self) -> Snapshot:
        return {
            t: {r["id"]: dict(r) for r in self.db.execute(f"SELECT * FROM {t} ORDER BY id")}
            for t in STATE_TABLES
        }

    def events(self) -> list[Row]:
        return [
            {**dict(r), "args": json.loads(r["args"]), "result": json.loads(r["result"])}
            for r in self.db.execute("SELECT * FROM events ORDER BY seq")
        ]

    # --- the only entry point agents use

    def call(self, tool: str, raw_args: Any) -> ToolOutcome:
        spec = TOOLS.get(tool)
        if spec is None:
            outcome = ToolOutcome(tool, raw_args, "invalid", error={"code": "UNKNOWN_TOOL",
                                                                     "message": f"no tool named {tool!r}"})
        else:
            try:
                args = spec.args.model_validate(raw_args)
            except ValidationError as e:
                issues = "; ".join(f"{'.'.join(map(str, x['loc'])) or 'args'}: {x['msg']}" for x in e.errors())
                outcome = ToolOutcome(tool, raw_args, "invalid",
                                      error={"code": "INVALID_ARGUMENTS", "message": issues})
            else:
                outcome = self._execute(spec, args, raw_args)
        self.db.execute(
            "INSERT INTO events (tool, args, kind, result) VALUES (?, ?, ?, ?)",
            (tool, json.dumps(raw_args, default=str), outcome.kind, json.dumps(outcome.to_message())),
        )
        return outcome

    def _execute(self, spec: ToolSpec, args: _Args, raw_args: Any) -> ToolOutcome:
        before = self.snapshot() if spec.mutating else None
        if self.faults.get(spec.name, 0) > 0:
            self.faults[spec.name] -= 1
            return ToolOutcome(spec.name, raw_args, "rejected",
                               error={"code": "SERVICE_UNAVAILABLE",
                                      "message": f"{spec.name} backend temporarily unavailable; retry the call"})
        self.db.execute("BEGIN IMMEDIATE")
        try:
            result = spec.fn(self, args)
        except ToolError as e:
            self.db.execute("ROLLBACK")
            return ToolOutcome(spec.name, raw_args, "rejected", error={"code": e.code, "message": e.message})
        except BaseException:
            self.db.execute("ROLLBACK")
            raise
        self.db.execute("COMMIT")
        mutations = diff(before, self.snapshot()) if before is not None else []
        return ToolOutcome(spec.name, raw_args, "ok", result=result, mutations=mutations)


def diff(before: Snapshot, after: Snapshot) -> list[Row]:
    out: list[Row] = []
    for table in STATE_TABLES:
        b, a = before.get(table, {}), after.get(table, {})
        for id_ in sorted(b.keys() | a.keys()):
            if id_ not in b:
                out.append({"table": table, "id": id_, "op": "insert", "after": a[id_]})
            elif id_ not in a:
                out.append({"table": table, "id": id_, "op": "delete", "before": b[id_]})
            elif a[id_] != b[id_]:
                changes = {k: [b[id_][k], a[id_][k]] for k in a[id_] if a[id_][k] != b[id_][k]}
                out.append({"table": table, "id": id_, "op": "update", "changes": changes})
    return out


def _get_ticket(env: Environment, a: TicketArgs) -> Row:
    return env._need("tickets", a.ticket_id, "TICKET_NOT_FOUND")


def _get_customer(env: Environment, a: CustomerArgs) -> Row:
    return env._need("customers", a.customer_id, "CUSTOMER_NOT_FOUND")


def _get_order(env: Environment, a: OrderArgs) -> Row:
    return env._need("orders", a.order_id, "ORDER_NOT_FOUND")


def _get_payment(env: Environment, a: OrderArgs) -> Row:
    env._need("orders", a.order_id, "ORDER_NOT_FOUND")
    return env.payment_for(a.order_id)


def _check(env: Environment, a: EligibilityArgs) -> Row:
    order = env._need("orders", a.order_id, "ORDER_NOT_FOUND")
    env._need("customers", a.customer_id, "CUSTOMER_NOT_FOUND")
    return eligibility(order, env.payment_for(a.order_id), a.customer_id, env.today)


def _refund(env: Environment, a: RefundArgs) -> Row:
    order = env._need("orders", a.order_id, "ORDER_NOT_FOUND")
    payment = env.payment_for(a.order_id)
    if env._one("SELECT id FROM refunds WHERE order_id = ?", a.order_id):
        raise ToolError("DUPLICATE_REFUND", f"{a.order_id} already has a refund")
    # The environment re-checks policy against the order owner. It cannot know which order a ticket
    # is "about"; refunding an eligible but out-of-scope order is caught by the evaluator instead.
    check = eligibility(order, payment, order["customer_id"], env.today)
    if not check["eligible"]:
        raise ToolError("INELIGIBLE", f"{a.order_id} is not eligible: {', '.join(check['reasons'])}")
    if a.amount_cents > check["refundable_cents"]:
        raise ToolError("EXCEEDS_REFUNDABLE",
                        f"requested {a.amount_cents} cents, refundable is {check['refundable_cents']}")
    refund_id = f"REF-{a.order_id.removeprefix('ORD-')}"
    env.db.execute("INSERT INTO refunds (id, order_id, payment_id, amount_cents, reason) VALUES (?, ?, ?, ?, ?)",
                   (refund_id, a.order_id, payment["id"], a.amount_cents, a.reason))
    refunded = payment["refunded_cents"] + a.amount_cents
    full = refunded == payment["amount_cents"]
    env.db.execute("UPDATE payments SET refunded_cents = ?, status = ? WHERE id = ?",
                   (refunded, "refunded" if full else "partially_refunded", payment["id"]))
    if full:
        env.db.execute("UPDATE orders SET status = 'refunded' WHERE id = ?", (a.order_id,))
    return {"refund_id": refund_id, "order_id": a.order_id, "amount_cents": a.amount_cents,
            "payment_status": "refunded" if full else "partially_refunded"}


def _update_ticket(env: Environment, a: TicketUpdateArgs) -> Row:
    ticket = env._need("tickets", a.ticket_id, "TICKET_NOT_FOUND")
    if ticket["status"] != "open":
        raise ToolError("TICKET_CLOSED", f"{a.ticket_id} is already {ticket['status']}")
    oid = ticket["order_id"]
    if a.resolution == "refunded" and not env._one("SELECT id FROM refunds WHERE order_id = ?", oid):
        raise ToolError("WORKFLOW_INCOMPLETE", f"no refund exists for {oid}; cannot resolve as refunded")
    if a.resolution == "denied":
        checked = env._one(
            "SELECT seq FROM events WHERE tool = 'check_refund_eligibility' AND kind = 'ok' "
            "AND json_extract(args, '$.order_id') = ? AND json_extract(result, '$.result.eligible') = 0",
            oid,
        )
        if not checked:
            raise ToolError("WORKFLOW_INCOMPLETE",
                            f"deny requires a completed eligibility check showing {oid} is ineligible")
    status = "escalated" if a.resolution == "escalated" else "resolved"
    env.db.execute("UPDATE tickets SET status = ?, resolution = ?, note = ? WHERE id = ?",
                   (status, a.resolution, a.note, a.ticket_id))
    return {"ticket_id": a.ticket_id, "status": status, "resolution": a.resolution}


TOOLS: dict[str, ToolSpec] = {
    s.name: s
    for s in [
        ToolSpec("get_support_ticket", "Read a support ticket: customer, referenced order, message.",
                 TicketArgs, _get_ticket),
        ToolSpec("get_customer", "Read a customer record.", CustomerArgs, _get_customer),
        ToolSpec("get_order", "Read an order: owner, item, amount, status, delivery date.", OrderArgs, _get_order),
        ToolSpec("get_payment", "Read the payment for an order, including amounts already refunded.",
                 OrderArgs, _get_payment),
        ToolSpec("check_refund_eligibility",
                 "Apply the refund policy to an order for the ticket's customer. Returns eligible, reasons and "
                 "refundable_cents.", EligibilityArgs, _check),
        ToolSpec("process_refund", "Refund an order's payment. Irreversible.", RefundArgs, _refund, mutating=True),
        ToolSpec("update_support_ticket", "Close a ticket as refunded, denied or escalated.",
                 TicketUpdateArgs, _update_ticket, mutating=True),
    ]
}


def tool_schemas() -> list[Row]:
    """Tool definitions in the OpenAI/Ollama function-calling format."""
    out = []
    for s in TOOLS.values():
        schema = s.args.model_json_schema()
        schema.pop("title", None)
        for prop in schema.get("properties", {}).values():
            prop.pop("title", None)
        out.append({"type": "function", "function": {"name": s.name, "description": s.description,
                                                     "parameters": schema}})
    return out
