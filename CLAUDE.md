# RefundGym agent rules

These rules override pstack / poteto-mode playbook steps that spawn extra agents. All pstack skills stay installed; follow their workflows minus the agent fan-out below.

## Agents
- One primary Claude agent (the main thread) does implementation directly. Do not delegate code-writing to a subagent, even where a playbook (feature, bug-fix, perf-issue, refactoring, hillclimb) says "delegate implementation".
- No swarms, agent teams, parallel subagents, or worktree fan-out unless the user explicitly asks in that message.
- No `interrogate` panels. The poteto-mode triggers "fan-out → swarm" and "contested design → interrogate" become: do it in the main thread and flag the contested point to the user.
- `arena`: only when the user asks, and always one runner (Opus medium). The feature playbook's "mandatory arena" step does not apply. There is no cross-judge.
- Reviews: one reviewer subagent (Opus high) only when the user explicitly requests an architecture, security, or final review. No automatic review rounds, verifier swarms, or second opinions.
- Never describe multiple Opus runs as independent review or model consensus.

## Kept from pstack
Playbook steps that need no extra agents still apply: name the data shape first, root-cause bug fixes, smallest diff, prove it works against the real artifact, unslop prose.

## Commands
- Backend checks: `uv run pytest -q && uv run ruff check refundgym tests && uv run mypy`
- Frontend checks: `cd web && npm run build && npm run lint && npm test`
- One episode: `uv run refundgym run <task-id> --agent ollama:qwen3:4b-instruct` (or `scripted:oracle`)
- Benchmark: `uv run refundgym bench <agent…>` (full: 10 repeats, temp 0.7; never launch automatically) or `--quick`; resume with `--resume <run-id>`; `uv run refundgym report <run-id>`
- Suite integrity: `uv run refundgym validate`. Regenerate docs: `uv run refundgym metrics-doc > METRICS.md` and `uv run refundgym tasks-doc > TASKS.md` (tests fail when stale)
- Serve UI + API on :8000 (after `npm run build`): `uv run refundgym serve`
- Frontend dev server with proxy to :8000: `cd web && npm run dev`

## Project rules
- The evaluator (`refundgym/evaluator.py`) is the source of truth. Never score from the agent's final message, never add an LLM judge that can override it.
- Agents change state only through `Environment.call`. No other code path writes to an episode database.
- Never report benchmark numbers that were not produced by `refundgym bench` and stored in `data/refundgym.sqlite`.
- Every metric shown in the UI needs an entry in `refundgym/metric_defs.json`; metric logic lives in `metrics.py`; the frontend only formats values and sums counts it receives.
- Scripted agents are baselines, not LLMs; label them so everywhere.
- `data/` is generated and gitignored. Never commit databases, model files or `.env`.
