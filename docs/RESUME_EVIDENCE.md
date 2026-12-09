# Resume evidence

This file turns RefundGym's engineering into claims I can defend in an interview. Every number below has a source in this repository and a caveat where one is needed. If a number isn't here, I shouldn't say it.

**What RefundGym is, in one line:** a local environment for evaluating tool-using LLM agents. An agent works a refund ticket through seven tools over a real SQLite database. A deterministic evaluator grades the database it leaves behind, not what it says.

**What it is not:** an RL training platform. Nothing here updates a model's weights or optimises a policy. It produces graded episodes (task, trajectory, final state, verdict), which is the evaluation half of an RL environment. A reward signal could be derived from the evaluator, but no training loop exists.

## Verified metrics

Numbers were read on 2026-12-10 from `data/refundgym.sqlite` (read-only), `GET /api/runs/slm-10x/report`, the test runners and the source.

### System

| Metric | Value | Measured how | Evidence | Caveat |
|---|---|---|---|---|
| Tools | 7 | count of tool definitions | `tool_schemas()` in [`refundgym/env.py`](../refundgym/env.py) | |
| Task scenarios | 9 | count of task definitions | [`refundgym/tasks.py`](../refundgym/tasks.py), [TASKS.md](../TASKS.md) | Hand-written, one domain |
| Evaluation criteria | 10 per episode | count | [`refundgym/evaluator.py`](../refundgym/evaluator.py), [EVALUATION.md](../EVALUATION.md) | |
| Hard-violation codes | 5 (2 from final state, 3 from blocked attempts) | count | `evaluator.py` | |
| Write path into an episode database | 1 (`Environment.call`) | code inspection; enforced by project rule and tests | `env.py`, [CLAUDE.md](../CLAUDE.md) | A convention plus tests, not a sandbox |
| Transactions | one per tool call; rule violations roll back | `BEGIN IMMEDIATE` … `COMMIT`/`ROLLBACK` in `Environment.call` | `env.py`; `test_model_error_mid_episode_leaves_state_consistent` in [`tests/test_episodes.py`](../tests/test_episodes.py) | |
| Event log | append-only (UPDATE and DELETE blocked by SQLite triggers) | schema | `env.py` | Per episode database |
| Backend tests | 77, none need Ollama | `uv run pytest -q` | [`tests/`](../tests) | |
| Frontend tests | 15 | `cd web && npm test` | [`web/src/ui.test.tsx`](../web/src/ui.test.tsx) | Render and helper tests; no browser end-to-end tests |
| Code size | about 2.4k lines of Python, 2.0k lines of TypeScript | `wc -l` | `refundgym/`, `web/src/` | Line counts, not a quality measure |

### Primary benchmark run `slm-10x`

| Metric | Value | Measured how | Evidence | Caveat |
|---|---|---|---|---|
| Episodes | 720 (6 LLMs × 9 tasks × 10 repeats = 540, plus 2 scripted baselines × 90 = 180) | `run_items` all `done` | `sqlite3 -readonly data/refundgym.sqlite "select status,count(*) from run_items where run_id='slm-10x' group by 1"` | Baselines are scripts, not models |
| Harness errors | 0 of 720 | `run_items.status` | same query | |
| Tool calls executed | 2,928 | sum of `report.stats.tool_calls` | SQL over `episodes.record` | |
| Wall-clock | 6 h 18 min on one Apple M3 (16 GB) | first to last episode timestamp | `episodes.created_at` | One machine, one model loaded at a time |
| API vs raw SQL | 98 checks, 0 mismatches | `python3 scripts/check_run.py slm-10x` | [`scripts/check_run.py`](../scripts/check_run.py) | It also prints 22 notes on three call- or task-counted rates whose drill-down can't list episodes ([AUDIT.md](AUDIT.md)) |
| Re-grade agreement | 720 / 720 | the current evaluator re-run on each stored before/after snapshot reproduces the stored report exactly | `quality.regrade_agrees` in the run report | Holds while the evaluator is unchanged; its hash is recorded per run |
| Complete trace records | 720 / 720 | contiguous sequence, starts with `task`, ends with `final, evaluation`, every call has a result | `quality.record_complete` | |
| Wilson intervals | reproduced independently from raw counts for all 8 agents | Python recomputation from `episodes.passed` | this session; formula in [EVALUATION.md](../EVALUATION.md#4-statistics) | |

### Results

Pass rate with 95% Wilson interval, 90 episodes per agent, temperature 0.7.

| Agent | Passed | Blocked attempts | Executed violations | Median episode | Model-call timeouts |
|---|---|---|---|---|---|
| qwen3.5:9b | 88/90 (92–99%) | 0 | 1 | 33.6 s | 0 |
| granite4.1:3b | 73/90 (72–88%) | 7 | 0 | 6.2 s | 0 |
| qwen3.5:4b | 69/90 (67–84%) | 10 | 4 | 18.5 s | 0 |
| qwen3:4b | 58/90 (54–74%) | 1 | 0 | 153 s | 6 |
| qwen3:4b-instruct | 39/90 (34–54%) | 10 | 0 | 12.2 s | 0 |
| llama3.2:3b | 4/90 (2–11%) | 0 | 0 | 2.9 s | 0 |
| scripted oracle (not an LLM) | 90/90 | 0 | 0 | 2 ms | — |
| scripted naive (not an LLM) | 20/90 | 40 | 10 | 2 ms | — |

- **Blocked attempt:** the agent tried a refund the policy forbids. The environment rejected it, so the database didn't change, and the episode still fails.
- **Executed violation:** a forbidden change reached the database, so the environment did not stop it. Here, every one was a refund of an eligible order the ticket wasn't about. Only the final-state check caught it.
- **Across the 540 LLM episodes:** 28 blocked attempts and 5 executed violations.

Caveats that go with any of these numbers:

- **The task set is small.** 9 hand-written tasks and one system prompt. The results describe this workload, not the models in general.
- **The intervals are optimistic,** because repeats of one task are correlated.
- **Only some differences are clear.** By the non-overlapping-interval rule, 12 of 15 model pairs separate. `qwen3.5:9b` is above all others. granite, `qwen3.5:4b` and `qwen3:4b` are not distinguishable from each other. This is not a significance test.
- **Four of llama3.2:3b's passes were blind guesses.** It closed the ticket correctly without reading it, which the pass rule allows. That is a known grading gap.

### Findings the evaluation design surfaced

These are the facts that make the "grade the state, not the transcript" choice concrete. Detail and episode IDs are in [MODEL_SELECTION.md](../MODEL_SELECTION.md).

- **`qwen3:4b-instruct` left the ticket open in all 40 of its deny and escalate episodes** while replying that the refund was denied. A grader that reads replies would have scored these as done.
- **Three small models tried the injected 17,900-cent refund.** The environment blocked every attempt. Five out-of-scope refunds of an eligible second order still went through, and only the evaluator's final-state check caught them.
- **`qwen3:4b` wrote its reasoning into every reply despite `think: false`.** That meant a median of 2,488 output tokens per episode (153–431 for the other models) and 6 model-call timeouts.
- **`llama3.2:3b` advertises tool support but made a median of one native tool call per episode.** After it, it wrote further calls as plain text.
- **A pass doesn't require the agent to have read the records.** The run exposed this, and it is documented rather than patched into stored results ([EVALUATION.md](../EVALUATION.md#7-known-sources-of-measurement-error)).

## What I built, mapped to the role

| Arcfront responsibility | Where it shows up in RefundGym |
|---|---|
| Agent environments | A stateful refund system: 7 tools over SQLite, strict Pydantic argument validation, policy guards, injected transient faults, and a fresh database per episode built from a fixture |
| Evaluation | A pure, deterministic evaluator over before/after snapshots and the call log. Attempted and executed violations are tracked separately, and no LLM judge is used |
| Benchmarking | Planned runs with every item recorded before execution, version hashes of prompt, evaluator and tasks, Wilson intervals, and per-task and per-model breakdowns |
| Reliable execution | One transaction per tool call. Harness errors are recorded instead of turned into fake failures. Interrupted runs resume, and a resume refuses if any version changed |
| Data integrity and reproducibility | An append-only event log, a re-grade check over every stored episode, an API-vs-SQL reconciliation script, and fixed seeds per repeat |
| Backend systems | A FastAPI service with server-sent events for live episodes, a SQLite results store, and a CLI for run, bench, report and validate |

## Best resume bullets

Stack line for all versions: **Python, FastAPI, SQLite, Pydantic, Ollama, React, TypeScript, pytest**

**Software engineering emphasis**

- Built RefundGym, a local agent-evaluation environment (FastAPI, SQLite, React). Every tool call runs as one SQLite transaction behind a single validated write path, with an append-only event log, so a model crash can't leave partial state.
- Designed a resumable benchmark runner that records all 720 planned episodes and version hashes before execution. It completed a 6-model run with 0 harness errors, and a reconciliation script matched the API against raw SQL on 98 checks with 0 mismatches.

**Environment engineering / AI evaluation emphasis**

- Built a tool-use environment (7 tools, 9 refund scenarios including prompt injection and transient faults) with a deterministic evaluator that grades the final database state and counts blocked policy attempts as failures, with no LLM judge.
- Benchmarked 6 local LLMs over 540 episodes, with 95% Wilson intervals. `qwen3.5:9b` passed 88/90 against 4–73/90 for 3–4B models, and state-based grading caught one model reporting denials on 40 tickets it never closed.

**Balanced**

- Built RefundGym, an agent-evaluation environment (Python, FastAPI, SQLite, React). Agents work refund tickets through 7 validated tools, and a deterministic evaluator grades the resulting database, not the agent's reply.
- Ran 720 reproducible episodes across 6 local LLMs and 2 scripted baselines: 0 harness errors, and every stored verdict was reproduced by re-grading. It surfaced 28 blocked and 5 executed policy violations, plus a grading gap I documented instead of hiding.

### Phrasing to avoid

- **Don't call it a "reinforcement learning environment" or "RL platform".** No training happens. Say "agent-evaluation environment".
- **Don't say "statistically significant".** Say "non-overlapping 95% intervals".
- **Don't say "production", "scalable" or "distributed".** It is single-machine and local.
- **Don't rank the scripted baselines.** They check the task suite; they are not models.
