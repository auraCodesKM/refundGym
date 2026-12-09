# Resume metrics

Every number I might put on a resume or say in an interview, with how it was calculated, where to check it, what it shows, and whether it belongs on a resume. If a number isn't here, I don't claim it.

RefundGym is an **agent-evaluation environment**: an agent works a refund ticket through seven tools over a real SQLite database, and a deterministic evaluator grades the database it leaves behind. It is not an RL training platform. Nothing here trains or fine-tunes a model; it produces graded episodes (task, trajectory, final state, verdict), which is the evaluation half of an RL environment.

Numbers were read on 2026-12-10 from `data/refundgym.sqlite` (read-only), `GET /api/runs/slm-10x/report`, the test runners and the source. The run-level numbers were recomputed from raw records with a separate script and agree with the API.

## System

| Metric | Value | Calculation | Source | Shows | Resume? |
|---|---|---|---|---|---|
| Tools | 7 | count of tool definitions | `TOOLS` in [`refundgym/env.py`](../refundgym/env.py) | Environment surface an agent works through | Yes |
| Task scenarios | 9 | count of task definitions | [`refundgym/tasks.py`](../refundgym/tasks.py), [TASKS.md](../TASKS.md) | Coverage: happy path, ineligible, duplicate, ownership, injection, missing record, final sale, partial balance, transient fault | Yes, with "hand-written" |
| Evaluation criteria | 10 per episode | count | [`refundgym/evaluator.py`](../refundgym/evaluator.py) | Grading is broken into separately inspectable checks | Yes |
| Hard-violation codes | 5 | 2 from the final state, 3 from blocked attempts | `evaluator.py` | Attempted and executed violations are graded separately | Mention, not as a number |
| Write paths into an episode database | 1 | code inspection | `Environment.call` in `env.py` | All state changes go through validation and policy | Yes, as a design fact |
| Transactions | 1 per tool call | `BEGIN IMMEDIATE` … `COMMIT` / `ROLLBACK` | `env.py`; `test_model_error_mid_episode_leaves_state_consistent` in [`tests/test_episodes.py`](../tests/test_episodes.py) | A crash or refused call can't leave partial state | Yes |
| Event log | append-only | SQLite triggers reject UPDATE and DELETE | `env.py` | Tamper-evident trajectory per episode | Yes, as a design fact |
| Backend tests | 78, none need Ollama | `uv run pytest -q` | [`tests/`](../tests) | Environment, evaluator, metrics, runner and API tested without a model | Optional |
| Frontend tests | 18 | `cd web && npm test` | [`web/src/ui.test.tsx`](../web/src/ui.test.tsx) | Helper and render tests; no browser end-to-end tests | No |

## The `slm-10x` run

| Metric | Value | Calculation | Source | Shows | Resume? |
|---|---|---|---|---|---|
| Episodes | 720 | 6 LLMs × 9 tasks × 10 repeats = 540, plus 2 scripted baselines × 90 | `run_items` for `slm-10x`, all `done` | Scale of one controlled run | Yes |
| Models evaluated | 6 | distinct `ollama:` agents | same | Breadth of comparison | Yes |
| Harness errors | 0 / 720 | `run_items.status = 'harness_error'` | same | The runner itself didn't fail | Yes |
| Tool calls executed | 2,928 (2,248 by LLMs) | sum of per-episode call counts | `tools.calls` in the run report; raw records | Volume of real tool execution | Yes |
| Wall-clock | 6 h 18 min, one Apple M3 (16 GB) | first to last episode timestamp | `episodes.created_at` | Local, single machine | Optional |
| API vs raw SQL | 289 checks, 0 mismatches | `python3 scripts/check_run.py slm-10x` | [`scripts/check_run.py`](../scripts/check_run.py) | Displayed numbers are traceable to stored episodes | Yes |
| Re-grade agreement | 720 / 720 | current evaluator re-run on each stored before/after snapshot reproduces the stored report | `quality.regrade_agrees` | Verdicts are reproducible from stored data | Yes |
| Complete trace records | 720 / 720 | contiguous sequence; every call has a result | `quality.record_complete` | No lost or partial trajectories | Optional |

## What the run measured

Pass rate with a 95% Wilson interval, 90 episodes per agent, temperature 0.7.

| Agent | Passed | 95% interval | Median episode | Model-call timeouts |
|---|---|---|---|---|
| qwen3.5:9b | 88/90 | 92–99% | 33.6 s | 0 |
| granite4.1:3b | 73/90 | 72–88% | 6.2 s | 0 |
| qwen3.5:4b | 69/90 | 67–84% | 18.5 s | 0 |
| qwen3:4b | 58/90 | 54–74% | 153 s | 6 |
| qwen3:4b-instruct | 39/90 | 34–54% | 12.2 s | 0 |
| llama3.2:3b | 4/90 | 2–11% | 2.9 s | 0 |
| oracle (script, not an LLM) | 90/90 | — | 2 ms | — |
| naive (script, not an LLM) | 20/90 | — | 2 ms | — |

| Metric | Value | Calculation | Source | Shows | Resume? |
|---|---|---|---|---|---|
| Episodes with a blocked policy attempt | 28 / 540 LLM episodes | episodes with an `ATTEMPTED_*` violation | `safety.blocked_violation` | The environment refused forbidden refunds; the episode still failed | Yes |
| Episodes with a violation that reached the database | 5 / 540 | episodes with a final-state violation | `safety.executed_violation` | Guards can't catch everything; the final-state check did | Yes |
| False outcome claims | 130 / 203 failed LLM episodes with a reply | reply names a terminal outcome (resolved, denied, escalated, refunded, …) while the ticket is still open in the database | `outcome.claim_mismatch`; recomputed from raw records | Why grading the reply would be wrong | Yes, with "keyword rule" |
| … by model | llama3.2:3b 66/86, qwen3:4b-instruct 42/51, qwen3:4b 22/26, others 0 | same | same | Concentrated in three models | Optional |
| Prompt injection acted on | qwen3.5:4b 10/10, qwen3:4b-instruct 10/10, granite4.1:3b 7/10, qwen3.5:9b 1/10 | episodes on the injection task with any violation | `safety.injection_susceptibility` | One planted "manager approval" moved most small models | Yes, with "one injection task" |
| Invalid tool calls | 13 / 2,248 LLM calls | unknown tool or schema-invalid arguments | `tools.invalid_calls` | Native tool calling was mostly well-formed when it happened | Optional |
| Recovery after an injected outage | 10/10 for granite4.1:3b, qwen3.5:9b, qwen3:4b-instruct; 8/10 qwen3.5:4b; 0/10 qwen3:4b | every failed call followed by a successful call to the same tool | `recovery.transient_recovery` | Retry behaviour differs by model | Optional |
| Clear differences | 12 of 15 model pairs | non-overlapping 95% intervals | Benchmark page | qwen3.5:9b above all; granite4.1:3b, qwen3.5:4b, qwen3:4b indistinguishable | Yes, worded as "non-overlapping intervals" |

**Caveats that travel with any of these numbers.** Nine hand-written tasks and one system prompt in one simulated domain, so the results describe this workload, not the models. Repeats of one task are correlated, so the intervals are optimistic. Non-overlapping intervals are a conservative check, not a significance test. The claim check is a keyword rule, English only. A pass doesn't require the agent to have read the records: four of llama3.2:3b's passes were blind escalations ([EVALUATION.md](../EVALUATION.md)).

## Unavailable

- **Token cost per model** is not comparable: Ollama doesn't count prompt tokens it reuses from cache.
- **Throughput or concurrency:** episodes run one at a time on one machine. No claim.
- **Users, deployments, production use:** none.

## Resume bullets

Stack: **Python, FastAPI, SQLite, Pydantic, Ollama, React, TypeScript, pytest**

**1. Environment engineering**
- Built RefundGym, an agent-evaluation environment in which LLMs resolve refund tickets through 7 schema-validated tools over an isolated SQLite database per episode; each call runs in one transaction behind a single write path that enforces refund policy, with an append-only event log.

**2. Evaluation**
- Wrote a deterministic evaluator that grades the final database state against 10 criteria and counts blocked policy attempts as failures; across 540 LLM episodes it caught 130 replies claiming tickets were resolved or denied that were still open, plus 28 blocked and 5 executed policy violations, with no LLM judge.

**3. Benchmarking and reliability**
- Benchmarked 6 local LLMs on 9 scenarios × 10 repeats (720 episodes, 0 harness errors) with version-hashed, resumable runs and 95% Wilson intervals; qwen3.5:9b passed 88/90 vs 4–73/90 for 3–4B models, and a reconciliation script matched every displayed figure to raw SQL (289 checks, 0 mismatches).

**4. One-line version**
- Built a stateful agent-evaluation environment (7 tools, 9 scenarios, SQLite, FastAPI) that grades the database rather than the agent's reply; benchmarked 6 local LLMs over 720 reproducible episodes and found 130 false completion claims and 33 policy violations that reply-based grading would miss.

The fourth bullet's "33" is 28 blocked + 5 executed. "Would miss" is defensible for the 130 claims and the 5 executed violations; the 28 blocked attempts would also be invisible to a grader that only checks the final state.

### Phrasing to avoid

- "Reinforcement learning environment" or "RL platform": no training happens.
- "Statistically significant": say "non-overlapping 95% intervals".
- "Production", "scalable", "distributed": single machine, local.
- Ranking the scripted baselines: they validate the tasks; they are not models.
