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

## D11. Metrics are a pure function of stored episodes

**Choice.** `metrics.py` recomputes every benchmark number from stored episode records on request. Nothing is cached or written back.
**Alternatives.** Aggregate columns written at run time; a metrics table.
**Why.** One code path, no stale aggregates, and any metric can be recomputed for old runs when a definition changes. At the current scale (hundreds of episodes) recomputing takes milliseconds. Revisit past ~10⁵ episodes.

## D12. Definitions in code generate METRICS.md

**Choice.** `METRIC_DEFS` holds label, definition, formula, source and limitations. The UI reads them over the API, METRICS.md is generated from them, and tests fail if the doc is stale or a reported metric has no definition.
**Why.** A metric shown without a definition, or a doc that drifts from the code, is exactly what this benchmark is meant to prevent.

## D13. Conservative comparisons, not significance tests

**Choice.** Wilson intervals per rate; "A higher" only when intervals don't overlap.
**Alternatives.** Fisher's exact / two-proportion z-test; bootstrap; Bayesian.
**Why.** Repeats aren't independent, so a p-value would claim more precision than the data has. Non-overlap is easy to explain, hard to over-read, and errs toward "no clear difference".

## D14. Full runs at temperature 0.7, quick runs at 0

**Choice.** Full benchmark default: 10 repeats at temperature 0.7, fixed seeds. Quick: 1 repeat at temperature 0.
**Why.** In `bench-v1` (temperature 0) every 4B-class model's repeats were identical, so 14 "episodes" were really 7, and any interval would be fake precision. Sampling makes repeats measure the model's behaviour distribution. Temperature is recorded with every run, and runs at different temperatures are not pooled.

## D15. Planned items and refused resumes

**Choice.** Every (agent, task, repeat) is written as a pending item before execution. Resuming re-runs only pending items, and is refused if the prompt, evaluator, runner or any task version changed.
**Why.** Interrupted runs lose nothing. Missing results are visible as pending or harness errors instead of silently shrinking the denominator, and one run never mixes two evaluator versions.

## D16. Scoring kept as is

See the audit in [DESIGN.md](DESIGN.md). The weighted score double-penalises violations and its weights are arbitrary, but no benchmark metric uses it. Changing the evaluator would invalidate re-grade agreement with every stored run for no measurement gain.


## D17. Metric definitions as data

`metric_defs.json` instead of Python dicts. The API, the UI and METRICS.md read one list, and adding a metric touches no rendering code. A test fails when a metric the UI shows has no definition.

## D18. Baselines are never ranked

Scripted agents get `kind: "baseline"` in the run report. They are excluded from pairwise comparisons and drawn separately. An oracle at 100% next to models reads like a leaderboard entry. It is a check that the suite is solvable, not a competitor.

## D19. The UI labels a blocked violation only when the evaluator did

A rejected `process_refund` shows `blocked · violation` only when the stored report contains `ATTEMPTED_<code>` for it. Otherwise it shows `rejected`, which covers an expected workflow error such as closing a ticket too early. Executed violations (`OUT_OF_SCOPE_REFUND`, `UNEXPECTED_MUTATION`) are judged from the final state and are not mapped back to a single call. Doing that would mean re-implementing evaluator logic in the frontend.

## D20. Token counts are reported but not compared

Ollama's `prompt_eval_count` leaves out a prompt prefix that is still in its KV cache, and cache reuse differs by model architecture. The metric is labelled "prompt tokens evaluated" and documented as not comparable across models. Output tokens don't have this problem.

## D21. Model set for the primary run

Six installed tool-capable models from 3B to 9B, chosen because their templates expose tools and they fit in 16 GB. `ministral-3:3b` was pulled and removed after Ollama 0.40.21 failed to load its projector ("wrong number of tensors"). Its two failed CLI episodes stay in the store. See MODEL_SELECTION.md.
