# Architecture

RefundGym is one Python package, one SQLite results file, and one static React app. Nothing runs remotely; the evaluated model runs in local Ollama.

```
              ┌──────────── browser (React, Vite build) ────────────┐
              │ Arena · trajectory · state replay · report · bench  │
              └───────────────▲──────────────────────┬──────────────┘
                     SSE events│                      │POST /api/episodes
┌──────────────────────────────┴──────────────────────▼──────────────────────────┐
│ api.py (FastAPI)  starts an episode thread, streams its events, reads results  │
├────────────────────────────────────────────────────────────────────────────────┤
│ runner.py   bounded loop: agent.decide → env.call per tool call → evaluate     │
│   agents.py     OllamaAgent (/api/chat, tools, temp 0, seed)  ScriptedAgent    │
│   env.py        Environment: SQLite per episode, 7 tools, policy, event log    │
│   evaluator.py  pure function of (task, initial, final, tool calls)            │
│   tasks.py      7 fixtures + prompts + expected end state                      │
│ store.py    data/refundgym.sqlite: one row per finished episode (+ JSON record)│
│ cli.py      refundgym run | bench | serve | agents                             │
└────────────────────────────────────────────────────────────────────────────────┘
```

## Separation of concerns

| Concern | Lives in | Can it touch environment state? |
|---|---|---|
| Agent decisions | `agents.py` | No. It returns a `Turn` (text + tool calls). |
| Tool execution | `env.py` `Environment.call` | Yes, only here, inside a transaction. |
| Environment state | per-episode SQLite file | — |
| Evaluation | `evaluator.py` | No. Reads snapshots and the call log. |
| Lifecycle and trace | `runner.py` | No. Passes calls from agent to environment. |

The agent never receives a database handle. Its only channel is a list of `{name, arguments}` that the runner passes to `Environment.call`.

## Episode lifecycle

1. **Reset.** `Environment(task.fixture, task.today, path)` deletes any file at `path`, creates the schema, and loads the fixture in one transaction. The same task always starts from byte-identical state.
2. **Task event.** The runner records the prompt, tool names, tool JSON schemas and environment clock.
3. **Loop**, at most `max_steps` model turns:
   - `agent.decide(messages)` → `Turn`. An `AgentError` (HTTP failure, timeout, malformed response) ends the episode with status `model_error`.
   - A turn with no tool calls ends the episode with status `finished`.
   - Each tool call goes to `Environment.call`, which:
     1. looks up the tool (unknown → `invalid` / `UNKNOWN_TOOL`);
     2. validates arguments with a strict Pydantic model (→ `invalid` / `INVALID_ARGUMENTS`);
     3. runs the tool inside `BEGIN IMMEDIATE … COMMIT`; a `ToolError` rolls back (→ `rejected` / code);
     4. for mutating tools, diffs the state before and after to produce the `mutations` list;
     5. appends the call to the `events` table (triggers block UPDATE and DELETE).
   - The result, or the error, goes back to the model as a `tool` message.
   - Running out of turns ends the episode with status `step_limit`.
4. **Evaluate.** `evaluate(task, initial_snapshot, final_snapshot, tool_outcomes)` → `Report`.
5. **Persist.** The whole `Episode` (config, events, both snapshots, report) is stored as one JSON record.

Because every tool runs in its own transaction, a model crash or timeout between calls leaves the database in the state of the last committed call. `test_model_error_mid_episode_leaves_state_consistent` checks this.

## Trace events

| type | data |
|---|---|
| `task` | prompt, tool names and schemas, clock, step limit |
| `decision` | model text content, tool calls as emitted, latency, prompt/output token counts |
| `tool_call` | tool name, raw arguments exactly as the model sent them |
| `tool_result` | `ok` / `rejected` / `invalid`, result or error, committed `mutations` |
| `final` | status, error, final message |
| `evaluation` | the full `Report` |

The UI replays `mutations` over the task fixture to show the environment state at any selected event. Thinking is disabled for thinking-capable models (`think: false`) and no reasoning text is displayed or synthesized.

## Live updates

`POST /api/episodes` starts a daemon thread and returns the id. Events are appended to an in-memory list; `GET /api/episodes/{id}/stream` sends them as Server-Sent Events, then `event: done`. After a server restart, the same endpoint replays a stored episode. LLM episodes share one lock, because Ollama on this machine serves one model at a time.

## Files on disk

- `data/refundgym.sqlite`: results store.
- `data/envs/<episode>.sqlite`: the final environment of each episode, kept for inspection.
- Both are gitignored.
