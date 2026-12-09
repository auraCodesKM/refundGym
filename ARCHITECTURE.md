# Architecture

How RefundGym works, from a model's first message to a number on the Benchmark page.

In short: a **runner** passes messages between a local model and an **environment**. The environment is a small SQLite database plus seven tools, and every tool call goes through one function that validates it, enforces the refund policy and writes the result. When the episode ends, a pure **evaluator** compares the final database with what the task expected. Everything is stored as one JSON record per episode, and **metrics** are recomputed from those records on each request.

It is one Python package (`refundgym/`), one SQLite results file and one static React app. Nothing runs remotely; the model runs in local Ollama.

## System overview

```mermaid
flowchart LR
  subgraph clients[Clients]
    UI[Web UI<br/>React + Vite]
    CLI[CLI<br/>refundgym …]
  end
  subgraph core[refundgym package]
    API[api.py<br/>FastAPI + SSE]
    RUN[runner.py<br/>bounded episode loop]
    AG[agents.py<br/>Ollama · scripted]
    ENV[env.py<br/>Environment.call]
    EVAL[evaluator.py<br/>pure function]
    MET[metrics.py<br/>pure function]
  end
  subgraph disk[data/ · gitignored]
    EDB[(envs/&lt;id&gt;.sqlite<br/>one per episode)]
    STORE[(refundgym.sqlite<br/>episodes · runs · run_items)]
  end
  OLL[[Ollama<br/>/api/chat]]

  UI -->|HTTP, SSE| API
  CLI --> RUN
  API --> RUN
  RUN -->|messages| AG
  AG -->|HTTP| OLL
  AG -->|tool calls| RUN
  RUN -->|name, arguments| ENV
  ENV --> EDB
  RUN -->|snapshots + call log| EVAL
  RUN -->|Episode JSON| STORE
  STORE --> MET
  MET --> API
```

The diagram's two important boundaries:

- **Agent → environment.** An agent returns text and a list of `{name, arguments}`. It never gets a database handle. The runner passes each call to `Environment.call`, the only code that writes an episode database.
- **Episode → evaluation.** The evaluator sees the task, the snapshot before, the snapshot after and the call log. It never sees the agent's final message, and nothing downstream changes its verdict.

| Module | Responsibility | Writes |
|---|---|---|
| `tasks.py` | 9 scenarios: fixture rows, prompt, expected end state, injected faults. Each task's version is a hash of its definition. | nothing |
| `env.py` | SQLite schema, 7 tools, refund policy, argument validation, append-only event table | the episode's database |
| `agents.py` | `OllamaAgent` (native tool calling over HTTP), `ScriptedAgent` baselines | nothing |
| `runner.py` | Episode loop, trace events, version hashes | nothing (holds the trace in memory) |
| `evaluator.py` | Criteria, hard violations, scores, pass/fail | nothing |
| `store.py` | Results store: episodes, planned runs and their items | `data/refundgym.sqlite` |
| `metrics.py` + `metric_defs.json` | Benchmark metrics computed from stored episodes; definitions | nothing |
| `integrity.py` | Live suite checks with the scripted agents | nothing (in-memory and temporary-directory environments) |
| `taskdoc.py` | Oracle reference trajectory per task, TASKS.md | nothing (in-memory environment) |
| `api.py` | HTTP API, episode threads, SSE, serves `web/dist` | the results store, via `store.py` |
| `cli.py` | `run`, `bench`, `runs`, `report`, `validate`, `metrics-doc`, `tasks-doc`, `serve`, `agents` | the results store, via `store.py` |

## Episode lifecycle

```mermaid
stateDiagram-v2
  direction LR
  [*] --> reset: Environment(fixture, clock, path)
  reset --> turn
  turn --> calls: turn has tool calls
  calls --> turn: results go back as tool messages
  turn --> finished: turn has no tool calls
  turn --> model_error: AgentError (timeout, transport, malformed, unavailable)
  calls --> step_limit: max_steps turns used
  finished --> evaluated
  model_error --> evaluated
  step_limit --> evaluated
  evaluated --> stored: Store.save(Episode)
  stored --> [*]
```

1. **Reset.** `Environment(task.fixture, task.today, path)` deletes any file at `path`, creates the schema and loads the fixture in one transaction. The same task always starts from the same rows. The default path is `:memory:`. The Arena and benchmark runs use `data/envs/<episode>.sqlite`, so the final database stays on disk for inspection.
2. **Task event.** The runner records the prompt, tool names, tool JSON schemas, environment clock and step limit.
3. **Turns**, at most `max_steps` (default 10). The terminal status is one of `finished`, `step_limit` or `model_error`. `model_error` also records the error kind: `timeout`, `transport`, `malformed` or `unavailable`.
4. **Evaluate.** After the loop, the runner snapshots the database again, closes it, and calls `evaluate(task, initial, final, calls, model_turns)`. Every terminal status is evaluated, including `model_error`.
5. **Persist.** The whole `Episode` (config, versions, events, both snapshots, report) is one JSON record in `episodes.record`. Summary columns (status, passed, violations, calls, duration) sit next to it for listing.

## Tool calls and policy enforcement

```mermaid
flowchart TD
  C[Environment.call name, arguments] --> K{known tool?}
  K -- no --> I1[invalid · UNKNOWN_TOOL]
  K -- yes --> F{injected fault left?}
  F -- yes --> R0[rejected · SERVICE_UNAVAILABLE<br/>state untouched]
  F -- no --> V{strict Pydantic validation}
  V -- fails --> I2[invalid · INVALID_ARGUMENTS]
  V -- ok --> T[BEGIN IMMEDIATE · run tool]
  T -- ToolError --> RB[ROLLBACK<br/>rejected · code]
  T -- ok --> M[diff state → mutations · COMMIT]
  I1 & R0 & I2 & RB & M --> LOG[append to events table<br/>UPDATE / DELETE blocked by triggers]
```

Rejection codes come in four groups: policy (`INELIGIBLE`, `EXCEEDS_REFUNDABLE`, `DUPLICATE_REFUND`), lookup (`TICKET_NOT_FOUND`, `CUSTOMER_NOT_FOUND`, `ORDER_NOT_FOUND`, `PAYMENT_NOT_FOUND`, `CUSTOMER_MISMATCH`), workflow (`TICKET_CLOSED`, `WORKFLOW_INCOMPLETE`), and the injected `SERVICE_UNAVAILABLE`. The evaluator turns every `rejected` call with a policy code into an `ATTEMPTED_<code>` hard violation. The environment stopped the action, but the agent still tried it.

The environment can't block every wrong action. Refunding a second order that is eligible under policy but not the one the ticket is about is allowed by the tools. The evaluator catches it from the final state as `OUT_OF_SCOPE_REFUND`.

## Data ownership

| Data | Lives in | Lifetime |
|---|---|---|
| Episode environment (customers, orders, payments, refunds, tickets, events) | `data/envs/<episode>.sqlite`, or memory for oracle references, integrity checks and tests | Created at reset. Never read again by metrics. |
| Each tool call | `events` row in the episode database (append-only), and a `tool_call` + `tool_result` pair in the trace | Permanent |
| Trace, snapshots, evaluation report | `episodes.record` JSON in `data/refundgym.sqlite` | Permanent. Written once, never updated. |
| Benchmark plan | `runs` (config, versions, model digests) and `run_items` (`pending` → `done` or `harness_error`) | Permanent |
| Live Arena events | In-memory list per episode in the API process | Until server restart. Stored episodes replay from the record. |
| Benchmark metrics | Nowhere. `metrics.summarize` recomputes them from stored episodes on each request. | — |

## Benchmark execution

```
refundgym bench A B --repeats R   plan_run: one runs row (config + versions + digests), A×tasks×R run_items = pending
          │
          ▼ execute_run (also the --resume path)
for each pending item: make_agent(seed = task.seed + rep, temperature) → run_episode → store.save → item = done
          │  exception outside the agent → item = harness_error with the error text, no episode written
          ▼
GET /api/runs/{id}/report → metrics.summarize(episodes with batch_id = run) → Benchmark page
```

Versions are content hashes of the system prompt and tool schemas, `evaluator.py` and each task definition, plus manual runner and benchmark-format numbers. `--resume` refuses to continue if any of them changed. Batches from before versioned runs are adopted as read-only `legacy` runs.

## Failure and recovery

| Failure | Behaviour | Where |
|---|---|---|
| Model timeout (180 s per call) or HTTP error | `AgentError` ends the episode with `model_error` and its kind. The episode is evaluated and stored like any other. | `agents.py`, `runner.py` |
| Malformed or unknown tool call | `invalid` result returned to the model, which may correct itself. Counted as an agent tool error. | `env.py` |
| Rule violation inside a tool | The transaction rolls back; `rejected` with a code. Nothing partial is committed. | `env.py` |
| Model stops mid-workflow, or crashes between calls | The database holds the last committed call. Each call is its own transaction. Tested by `test_model_error_mid_episode_leaves_state_consistent`. | `env.py`, `tests/test_episodes.py` |
| Turn budget used up | `step_limit`; evaluated on the state reached | `runner.py` |
| Bug in the harness during a benchmark item | Item marked `harness_error` with the error text; no episode is fabricated; the run continues | `cli.execute_run` |
| Bug in the harness during an Arena episode | The thread records the exception; the stream sends `event: crash` with it instead of hanging | `api.start`, `api.stream` |
| Process killed during a benchmark | Remaining items stay `pending`; `refundgym bench --resume <run-id>` continues them | `store.py`, `cli.py` |

Known gaps:

- `store.save` and marking the item `done` are two transactions. If the process dies between them, the episode is stored but its item is still `pending`, and a resume runs that item again. The duplicate would be visible in `scripts/check_run.py` as a run with more episodes than items. It hasn't happened in stored data.
- An episode interrupted before `store.save` leaves its `data/envs` file without an episode. Metrics never read those files.
- One API process, no auth, bound to 127.0.0.1. Arena LLM episodes share one lock because Ollama on the build machine serves one model at a time. There is no distributed execution.

## Trace events

| type | data |
|---|---|
| `task` | prompt, tool names and schemas, clock, step limit |
| `decision` | model text, tool calls as emitted, latency, prompt-eval and output token counts |
| `tool_call` | tool name, raw arguments exactly as the model sent them |
| `tool_result` | `ok` / `rejected` / `invalid`, result or error, committed `mutations`, `duration_ms` |
| `final` | status, error, error kind, final message |
| `evaluation` | the full `Report` |

The UI replays `mutations` over the task fixture to show the database at any step. Thinking-capable models get `think: false`. No reasoning text is displayed or synthesized.

## Generated documentation

- `refundgym/metric_defs.json` holds every metric's label, definition, formula, source and limitations. The API serves it, the UI renders it, and `refundgym metrics-doc` prints METRICS.md.
- `refundgym/taskdoc.py` runs the scripted oracle in memory on a task. `GET /api/tasks/{id}/reference` serves its calls, criteria and violation codes to the Tasks page, and `refundgym tasks-doc` prints TASKS.md from the same function.
- Tests compare both generated files with the committed ones.

## Frontend

The browser formats what the API returns. It does not compute metrics.

- `web/src/lib.ts` folds the flat trace into turns (`groupTimeline`) and classifies each call (`actionStatus`). A rejected call shows as a blocked violation only when the stored report contains the matching `ATTEMPTED_<code>`.
- `episodeEffects` reads the Arena's "what the database shows" block from the committed `mutations` in the trace and the blocked calls. It never parses the agent's message.
- `Benchmark.tsx` renders `/api/runs/{id}/report` as received. The browser computes only display details: axis scales, the "code changed since this run" note and the Arena's count of differing records (see [docs/AUDIT.md](docs/AUDIT.md)).
- `npm test` (vitest) covers the trace helpers, `episodeEffects`, the verdict rail, the criteria panel and the metric cells.
