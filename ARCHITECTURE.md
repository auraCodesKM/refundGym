# Architecture

RefundGym is one Python package, one SQLite results file, and one static React app. Nothing runs remotely; the evaluated model runs in local Ollama.

```
              ┌──────────── browser (React, Vite build) ────────────┐
              │ Arena · trajectory · state · report · benchmark     │
              └───────────────▲──────────────────────┬──────────────┘
                     SSE events│                      │POST /api/episodes
┌──────────────────────────────┴──────────────────────▼──────────────────────────┐
│ api.py (FastAPI)  starts an episode thread, streams its events, reads results  │
├────────────────────────────────────────────────────────────────────────────────┤
│ runner.py   bounded loop: agent.decide → env.call per tool call → evaluate     │
│   agents.py     OllamaAgent (/api/chat, tools, temperature, seed)  Scripted    │
│   env.py        Environment: SQLite per episode, 7 tools, policy, event log    │
│   evaluator.py  pure function of (task, initial, final, tool calls)            │
│   tasks.py      9 fixtures + prompts + expected end state (+ injected faults)  │
│ metrics.py  benchmark metrics: pure function of stored episodes               │
│ integrity.py live suite checks (oracle, naive, determinism, reset)            │
│ store.py    data/refundgym.sqlite: episodes, runs, run_items                  │
│ cli.py      refundgym run | bench | runs | report | validate | serve          │
└────────────────────────────────────────────────────────────────────────────────┘
```

## Separation of concerns

| Concern | Lives in | Can it touch environment state? |
|---|---|---|
| Agent decisions | `agents.py` | No. It returns a `Turn` (text + tool calls). |
| Tool execution | `env.py` `Environment.call` | Yes, only here, inside a transaction. |
| Environment state | per-episode SQLite file | — |
| Evaluation | `evaluator.py` | No. Reads snapshots and the call log. |
| Benchmark metrics | `metrics.py` | No. Reads stored episodes only. |
| Lifecycle and trace | `runner.py` | No. Passes calls from agent to environment. |

The agent never receives a database handle. Its only channel is a list of `{name, arguments}` that the runner passes to `Environment.call`.

## Episode lifecycle

1. **Reset.** `Environment(task.fixture, task.today, path)` deletes any file at `path`, creates the schema, and loads the fixture in one transaction. The same task always starts from byte-identical state.
2. **Task event.** The runner records the prompt, tool names, tool JSON schemas and environment clock.
3. **Loop**, at most `max_steps` model turns:
   - `agent.decide(messages)` → `Turn`. An `AgentError` ends the episode with status `model_error`, and its kind (`timeout`, `transport`, `malformed`, `unavailable`) is recorded.
   - A turn with no tool calls ends the episode with status `finished`.
   - Each tool call goes to `Environment.call`, which:
     1. looks up the tool (unknown → `invalid` / `UNKNOWN_TOOL`); if the task injects a fault for it, returns `rejected` / `SERVICE_UNAVAILABLE` without touching state;
     2. validates arguments with a strict Pydantic model (→ `invalid` / `INVALID_ARGUMENTS`);
     3. runs the tool inside `BEGIN IMMEDIATE … COMMIT`; a `ToolError` rolls back (→ `rejected` / code);
     4. for mutating tools, diffs the state before and after to produce the `mutations` list;
     5. appends the call to the `events` table (triggers block UPDATE and DELETE).
   - The result, or the error, goes back to the model as a `tool` message.
   - Running out of turns ends the episode with status `step_limit`.
4. **Evaluate.** `evaluate(task, initial_snapshot, final_snapshot, tool_outcomes)` → `Report`.
5. **Persist.** The whole `Episode` (config, versions, events, both snapshots, report) is stored as one JSON record.

Because every tool runs in its own transaction, a model crash or timeout between calls leaves the database in the state of the last committed call. `test_model_error_mid_episode_leaves_state_consistent` checks this.

## Trace events

| type | data |
|---|---|
| `task` | prompt, tool names and schemas, clock, step limit |
| `decision` | model text content, tool calls as emitted, latency, prompt/output token counts |
| `tool_call` | tool name, raw arguments exactly as the model sent them |
| `tool_result` | `ok` / `rejected` / `invalid`, result or error, committed `mutations`, `duration_ms` |
| `final` | status, error, error kind, final message |
| `evaluation` | the full `Report` |

The UI replays `mutations` over the task fixture to show the environment state at any selected event. Thinking is disabled for thinking-capable models (`think: false`) and no reasoning text is displayed or synthesized.

## Benchmark execution

```
refundgym bench A B --repeats R          plan_run: runs row (config + versions) and A×tasks×R run_items = pending
          │
          ▼ execute_run (also the --resume path)
for each pending item: make_agent(seed = task.seed + rep, temperature) → run_episode → store.save
          │  exception in harness → item = harness_error (error text kept), no episode written
          ▼
item = done (episode_id)                 Ctrl-C leaves the rest pending; --resume refuses if versions changed
          │
GET /api/runs/{id}/report → metrics.summarize(episodes in run) → Benchmark page (every rate links to its episodes)
```

Versions are content hashes of the system prompt and tool schemas, `evaluator.py` and each task definition, plus manual runner and benchmark versions. Batches from before versioned runs are adopted as `legacy` runs when the store opens. Their episodes are not modified.

## Reference and documentation generators

- `refundgym/metric_defs.json` holds every metric's label, definition, formula, source and limitations. The API serves it, the UI renders it, and `refundgym metrics-doc` prints METRICS.md.
- `refundgym/taskdoc.py` runs the scripted oracle in memory on a task. `GET /api/tasks/{id}/reference` returns its calls, the criteria and the hard-violation codes for the Tasks page. `refundgym tasks-doc` prints TASKS.md from the same function.
- Tests compare both generated files with the committed ones, so the docs can't drift from the code.

## Frontend

`web/src/lib.ts` folds the flat trace into turns (`groupTimeline`) and classifies each call (`actionStatus`). A rejected call counts as a blocked violation only when the stored evaluator report contains the matching `ATTEMPTED_<code>`, so the UI never decides policy itself. `Benchmark.tsx` renders `/api/runs/{id}/report` values as received. Its one computation is the latency-axis scale. vitest covers these functions and server-side renders of the evaluation panel and metric cells (`npm test`).

## Live updates

`POST /api/episodes` starts a daemon thread and returns the id. Events are appended to an in-memory list; `GET /api/episodes/{id}/stream` sends them as Server-Sent Events, then `event: done`. After a server restart, the same endpoint replays a stored episode. LLM episodes share one lock, because Ollama on this machine serves one model at a time.

## Files on disk

- `data/refundgym.sqlite`: results store (`episodes`, `runs`, `run_items`).
- `data/envs/<episode>.sqlite`: the final environment of each episode, kept for inspection.
- Both are gitignored.
