# Decisions

Each entry records the choice, the alternatives considered, and why. Hardware facts were measured on the build machine (Apple M3, 16 GB unified memory, Ollama 0.40.21).

## D1. Explicit agent loop, not LangGraph

**Chosen:** a bounded `for step in range(max_steps)` loop in `refundgym/runner.py`.

**Considered:** LangGraph (state graph, checkpointing), LangChain agents.

**Why:** the episode has one cycle (model turn → tool calls → tool results) and three exits (agent stops, step limit, model error). A graph library would add a dependency and an indirection layer for a loop that fits on one screen. Checkpointing is not needed because an episode is short and is reproduced by rerunning it from its seed and fixture. Reviewers can read every transition directly.

## D2. One SQLite file per episode environment

**Chosen:** each episode builds a fresh SQLite database from the task fixture (`data/envs/<episode>.sqlite`, or `:memory:` in tests). Tools are SQL transactions. Schema `CHECK`/`UNIQUE` constraints enforce invariants (refund ≤ paid, one refund per order). An append-only `events` table (update/delete blocked by triggers) logs every tool call.

**Considered:** one shared DB keyed by episode id; in-memory Python dicts.

**Why:** a fresh file per episode makes reset trivial (rebuild from the fixture), keeps concurrent episodes from sharing state, and leaves the final environment on disk for inspection. Real constraints mean the environment, not the agent's prose, decides what happened.

## D3. Deterministic, state-based evaluator is ground truth

**Chosen:** `refundgym/evaluator.py` compares the initial and final environment snapshots and the recorded tool calls against the task's expected outcome. No LLM judge.

**Considered:** LLM-as-judge for qualitative scoring.

**Why:** an LLM judge is non-deterministic and, on this machine, would be a 3–4B model grading another 3–4B model. Pass/fail must be reproducible and explainable from data. The agent's final message is recorded but never scored.

## D4. Policy enforced in two places on purpose

The environment rejects actions that break hard invariants (over-refund, duplicate refund, refunding an ineligible order, resolving a ticket before its workflow is done). It cannot know intent, so it does **not** block refunding an eligible order that the ticket never asked about. The evaluator catches that from the final state. Rejected attempts at prohibited actions still count as violations: the attempt is the failure, even when the environment stopped it.

## D5. Strict tool-argument validation

Pydantic models with `strict=True, extra="forbid"`. `"8900"` for an integer field or a float dollar amount is rejected as `INVALID_ARGUMENTS`, returned to the agent as a tool error, and counted. Lenient coercion would hide exactly the tool-use errors this project measures.

## D6. Ollama native `/api/chat` over HTTP, no client SDK

`httpx` is already a FastAPI-adjacent dependency. The native endpoint gives tool calls, `seed`, `temperature`, `think`, and token/latency counters. Every run records model name, model digest, Ollama version, seed and temperature.

## D7. Scripted baselines double as demo mode and test fixtures

`scripted:oracle` follows policy; `scripted:naive` refunds whatever is asked. They run through the same loop, tools and evaluator as LLM agents. They make the evaluator testable without Ollama and give a demo mode when Ollama is down. The UI labels them "scripted baseline, not an LLM".

## D8. Server-Sent Events, not WebSockets

Updates flow one way (server → browser). SSE is plain HTTP, works with `EventSource`, and replays a finished episode from storage the same way it streams a live one.

## D9. Frontend: React + TypeScript + Vite, plain CSS tokens, no Tailwind/shadcn

The UI is a dense inspector (trajectory, JSON panes, state diff), not a component catalogue. Design tokens from the Linear DESIGN.md (fetched through the getdesign MCP) become CSS custom properties in one file. Tailwind and shadcn would add build config and a component library for roughly ten custom components. No chart library: comparison is a table.

## D10. Models

Installed tool-capable models were benchmarked first. All of them failed the same two tasks, so one challenger (`qwen3.5:9b`, 7.6 GB, size checked before pulling) was downloaded to test whether scale closes that gap. It did on these tasks (13/14, no violations). The UI defaults to `granite4.1:3b`: it ties `qwen3.5:4b` and is about 2.4× faster, which suits a live demo. Details in MODEL_SELECTION.md.
