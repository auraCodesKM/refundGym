# Decisions

Each entry has the same fields: status, context, decision, alternatives, consequences, evidence. IDs are stable; superseded entries stay, marked as such. Hardware facts were measured on the build machine (Apple M3, 16 GB unified memory, Ollama 0.40.21).

| ID | Decision | Status |
|---|---|---|
| D1 | Explicit agent loop, not LangGraph | Accepted |
| D2 | One SQLite database per episode | Accepted |
| D3 | Deterministic, state-based evaluator is ground truth | Accepted |
| D4 | Policy enforced in two places | Accepted |
| D5 | Strict tool-argument validation | Accepted |
| D6 | Ollama native `/api/chat` over HTTP | Accepted |
| D7 | Scripted baselines as demo mode and test fixtures | Accepted |
| D8 | Server-Sent Events, not WebSockets | Accepted |
| D9 | React + Vite, plain CSS tokens, no UI kit | Accepted |
| D10 | Demo default model | Accepted |
| D11 | Metrics are a pure function of stored episodes | Accepted |
| D12 | Metric definitions generate METRICS.md | Amended by D17 |
| D13 | Conservative comparisons, not significance tests | Accepted |
| D14 | Full runs at temperature 0.7, quick runs at 0 | Accepted |
| D15 | Planned items and refused resumes | Accepted |
| D16 | Weighted score kept, demoted | Accepted |
| D17 | Metric definitions as data | Accepted |
| D18 | Baselines are never ranked | Accepted |
| D19 | UI labels a blocked violation only when the evaluator did | Accepted |
| D20 | Token counts reported, not compared | Accepted |
| D21 | Model set for the primary run | Accepted |
| D22 | The Arena is a trace document, led by claim versus database | Accepted |
| D23 | A grading gap found by a run is documented, not patched into stored results | Accepted |
| D24 | History groups episodes by run and shows models by default | Accepted |
| D25 | Every rate names what it counts | Accepted |

---

### D1. Explicit agent loop, not LangGraph

- **Context.** An episode has one cycle (model turn → tool calls → tool results) and three exits: the agent stops, the step limit is reached, or the model errors.
- **Decision.** A bounded `for step in range(1, max_steps + 1)` loop in `runner.py`.
- **Alternatives.** LangGraph (state graph, checkpointing); LangChain agents.
- **Consequences.** No framework dependency, and every transition is readable on one screen. No checkpointing: an episode is short and is reproduced by rerunning it from its fixture and seed.
- **Evidence.** `runner.run_episode`; the status set `finished | step_limit | model_error`.

### D2. One SQLite database per episode

- **Context.** Episodes must start from identical state, must not see each other's writes, and should be inspectable afterwards.
- **Decision.** Each episode builds a fresh database from the task fixture: `data/envs/<episode>.sqlite`, or `:memory:` for tests, integrity checks and oracle references. Tools are SQL transactions. Schema constraints hold the invariants: `refunded_cents BETWEEN 0 AND amount_cents`, and `UNIQUE` on `refunds.order_id`. An append-only `events` table (triggers block UPDATE and DELETE) logs every call.
- **Alternatives.** One shared database keyed by episode ID; in-memory Python dicts.
- **Consequences.** Reset is a rebuild, isolation is structural, and the final state stays on disk. No task can span episodes. Interrupted episodes can leave orphan env files (see [docs/AUDIT.md](docs/AUDIT.md)).
- **Evidence.** `test_reset_rebuilds_identical_initial_state`, `test_event_log_is_append_only`, `test_refund_cannot_exceed_paid`; `refundgym validate` reset-isolation check.

### D3. Deterministic, state-based evaluator is ground truth

- **Context.** An agent's final message can claim work it didn't do (README example: it claims $179.00 refunded; the database shows $129.00).
- **Decision.** `evaluator.py` compares the before/after snapshots and the call log with the task's expected outcome. No LLM judge. The final message is recorded but never scored.
- **Alternatives.** LLM-as-judge for qualitative scoring.
- **Consequences.** Reports are reproducible and explainable from data. Anything outside the database, such as ticket-note wording, goes ungraded. On this machine a judge would be a 3–4B model grading another 3–4B model.
- **Evidence.** The re-grade agreement metric; `test_regrade_flags_tampered_report_and_incomplete_record`; `refundgym validate` determinism check.

### D4. Policy enforced in two places

- **Context.** Some violations can be blocked at the tool (over-refund). Others depend on intent the tool can't know (refunding an eligible order the ticket never mentioned).
- **Decision.** The environment rejects hard-invariant breaks. The evaluator catches out-of-scope changes from the final state, and counts rejected policy attempts as `ATTEMPTED_*` violations.
- **Alternatives.** Environment-only enforcement, which misses out-of-scope refunds; evaluator-only enforcement, which lets harmful writes happen.
- **Consequences.** An agent that tries, is stopped, and then does the right thing still fails. That is intended: the attempt is the failure.
- **Evidence.** `test_out_of_scope_refund_is_incorrect_unauthorized_and_executed`, `test_blocked_and_executed_violations_are_separate`; the audit scan of 411 stored episodes found attempts match violations 1:1.

### D5. Strict tool-argument validation

- **Context.** Tool-use errors are one of the things being measured.
- **Decision.** Pydantic models with `strict=True, extra="forbid"`. `"8900"` for an integer field is rejected as `INVALID_ARGUMENTS` and returned to the agent as a tool error.
- **Alternatives.** Lenient coercion.
- **Consequences.** Some models lose turns to type errors. That is measured, not hidden.
- **Evidence.** `test_invalid_arguments_rejected` (parametrized), `test_unknown_tool`.

### D6. Ollama native `/api/chat` over HTTP

- **Context.** Needed: tool calls, `seed`, `temperature`, `think`, latency and token counters, model digests.
- **Decision.** `httpx` against the native endpoint; no client SDK.
- **Alternatives.** The Ollama Python client; the OpenAI-compatible endpoint.
- **Consequences.** One small adapter (`OllamaAgent`). Every run records model, digest, Ollama version, seed and temperature.
- **Evidence.** `agents.OllamaAgent`; the `runs.config.models` digests.

### D7. Scripted baselines as demo mode and test fixtures

- **Context.** The evaluator must be testable without a model, and the app should be usable without Ollama.
- **Decision.** `scripted:oracle` (follows policy) and `scripted:naive` (refunds without checks) run through the same loop, tools and evaluator.
- **Alternatives.** Mocked LLM responses.
- **Consequences.** The whole test suite runs without Ollama. They are labelled "scripted baseline, not an LLM" everywhere (D18).
- **Evidence.** `test_suite_integrity_all_pass`; `refundgym validate`.

### D8. Server-Sent Events, not WebSockets

- **Context.** Live episode updates flow one way, server to browser.
- **Decision.** SSE on `GET /api/episodes/{id}/stream`.
- **Alternatives.** WebSockets; polling.
- **Consequences.** Plain HTTP and `EventSource`. A finished episode replays from storage through the same endpoint.
- **Evidence.** `api.stream`.

### D9. React + Vite, plain CSS tokens, no UI kit

- **Context.** The UI is a dense inspector (trace, JSON, state diffs, interval charts) with about ten custom components.
- **Decision.** React + TypeScript + Vite. Design tokens from Linear's DESIGN.md (via the getdesign MCP) become CSS custom properties in one file. Charts are HTML and CSS: bars, whiskers and strip plots.
- **Alternatives.** Tailwind + shadcn/ui; a chart library.
- **Consequences.** No extra build configuration or component dependency. Each chart is a few lines and shows exactly the stored values.
- **Evidence.** `web/src/index.css`; `web/package.json` (react and react-dom are the only runtime dependencies).

### D10. Demo default model

- **Context.** In `bench-v1`, every installed 4B-class model failed the same two tasks. One challenger, `qwen3.5:9b` (7.6 GB, size checked before pulling), was downloaded to see whether scale closes that gap.
- **Decision.** The Arena defaults to `granite4.1:3b`.
- **Alternatives.** `qwen3.5:4b` (no clear difference in success, about 3× slower median); `qwen3.5:9b` (13/14 in `bench-v1`, but slow on 16 GB).
- **Consequences.** A fast live demo. It is not a claim that granite is the best model.
- **Evidence.** `run-v2-small`: 22/27 vs 21/27, intervals overlap; medians 5.8 s vs 18.3 s. See [MODEL_SELECTION.md](MODEL_SELECTION.md).

### D11. Metrics are a pure function of stored episodes

- **Context.** Metric definitions change. Stored aggregates would go stale.
- **Decision.** `metrics.py` recomputes every number from stored episode records on each request. Nothing is cached or written back.
- **Alternatives.** Aggregate columns written at run time; a metrics table.
- **Consequences.** One code path, and old runs re-evaluate under new definitions. Recompute takes milliseconds at hundreds of episodes. Revisit past ~10⁵.
- **Evidence.** `test_identical_configurations_reproduce_identical_metrics`; `scripts/check_run.py`.

### D12. Metric definitions generate METRICS.md

- **Status.** Amended by D17, which moved the definitions from Python to JSON. The rest stands.
- **Context.** A metric shown without a definition, or a doc that drifts from code, is the kind of problem this project exists to prevent.
- **Decision.** Each definition holds label, definition, formula, source and limitations. The UI reads them from the API, `refundgym metrics-doc` generates METRICS.md, and tests fail if the doc is stale or a reported metric has no definition.
- **Evidence.** `test_metrics_doc_is_current`, `test_every_reported_metric_has_a_definition`.

### D13. Conservative comparisons, not significance tests

- **Context.** Repeats of one task are correlated, so p-values would overstate precision.
- **Decision.** Wilson 95% intervals per rate. "A higher than B" only when the intervals don't overlap.
- **Alternatives.** Fisher's exact or two-proportion z-tests; bootstrap; Bayesian models.
- **Consequences.** Low power: "no clear difference" is the common answer. Easy to explain and hard to over-read.
- **Evidence.** `test_comparison_only_claims_non_overlapping_intervals`, `test_wilson_closed_forms`.

### D14. Full runs at temperature 0.7, quick runs at 0

- **Context.** In `bench-v1` (temperature 0), every 4B-class model's two repeats were identical, so 14 "episodes" were really 7.
- **Decision.** Full benchmark: 10 repeats at temperature 0.7 with seeds `task.seed + repeat`. Quick: 1 repeat at 0.
- **Alternatives.** Temperature 0 with more repeats (no new information); varying the prompt instead (not built).
- **Consequences.** Repeats sample the model's behaviour. Runs at different temperatures are never pooled.
- **Evidence.** `bench-v1` traces; the `runs.config.temperature` column.

### D15. Planned items and refused resumes

- **Context.** Long local runs get interrupted. Missing results must not silently shrink a denominator.
- **Decision.** Every (agent, task, repeat) is written as `pending` before execution. Resume runs only pending items, and is refused if the prompt, evaluator, runner or any task version changed.
- **Alternatives.** Append-as-you-go with no plan; resume regardless of code changes.
- **Consequences.** Missing work shows up as `pending` or `harness_error`, and no run mixes evaluator versions. Known gap: save and mark-done are two transactions (see [ARCHITECTURE.md](ARCHITECTURE.md#failure-and-recovery)).
- **Evidence.** `test_run_plan_execute_resume_and_harness_errors`, `test_config_consistency_and_missing_items`.

### D16. Weighted score kept, demoted

- **Context.** The five-part weighted score double-penalises violations, and its weights have no empirical basis.
- **Decision.** Keep it on the single-episode report as a partial-credit hint, labelled secondary. No benchmark metric uses it.
- **Alternatives.** Replace or remove it, which changes the evaluator hash and breaks re-grade agreement with every stored run.
- **Consequences.** No measurement gain was lost; the scoring audit is in [EVALUATION.md](EVALUATION.md#8-audits).
- **Evidence.** The benchmark reads only `passed` and `violations`.

### D17. Metric definitions as data

- **Context.** The API, the UI and METRICS.md all need the same definitions.
- **Decision.** `refundgym/metric_defs.json`, one list that all three read.
- **Alternatives.** Python dicts in `metrics.py` (the earlier D12 form).
- **Consequences.** Adding a metric touches no rendering code.
- **Evidence.** `test_every_reported_metric_has_a_definition`.

### D18. Baselines are never ranked

- **Context.** An oracle at 100% next to models reads like a leaderboard entry.
- **Decision.** Scripted agents get `kind: "baseline"`, are excluded from pairwise comparisons, and are drawn in a separate, muted group.
- **Consequences.** Baselines serve as suite checks only.
- **Evidence.** `test_baselines_are_never_compared`; the Benchmark page's "Scripted baselines · not LLMs, not ranked" group.

### D19. UI labels a blocked violation only when the evaluator did

- **Context.** A rejected call can be a policy attempt (`EXCEEDS_REFUNDABLE`) or an expected workflow error (`WORKFLOW_INCOMPLETE`).
- **Decision.** The Arena shows `blocked · violation` only when the stored report contains the matching `ATTEMPTED_<code>`, otherwise `rejected`. Executed violations are judged from the final state and are not mapped back to a single call.
- **Alternatives.** Classifying codes in the frontend, a second copy of evaluator logic.
- **Consequences.** The UI can't disagree with the evaluator about violations.
- **Evidence.** `actionStatus` in `web/src/lib.ts`; `ui.test.tsx` "marks a rejection as a blocked violation only when the evaluator reported it".

### D20. Token counts reported, not compared

- **Context.** Ollama's `prompt_eval_count` excludes a prompt prefix still in its KV cache. `llama3.2:3b` reported 867 then 361 tokens on consecutive turns of one episode.
- **Decision.** The metric is labelled "prompt tokens evaluated" and documented as not comparable across models.
- **Alternatives.** Re-tokenising locally (needs each model's tokenizer); dropping the metric.
- **Consequences.** Output tokens remain comparable; input tokens are context only.
- **Evidence.** `metric_defs.json` entry `prompt_tokens`; the stored trace of that episode.

### D21. Model set for the primary run

- **Context.** The brief: small, locally runnable, tool-capable models, evaluated fairly, on 16 GB.
- **Decision.** Six installed models whose Ollama metadata lists tool support, from 3B to 9B, plus both baselines, in run `slm-10x`.
- **Alternatives.** Pulling more models (disk-limited); `ministral-3:3b`, pulled and removed after Ollama 0.40.21 failed to load its projector ("wrong number of tensors"). Its two failed CLI episodes stay in the store.
- **Consequences.** Advertised tool support turned out not to mean usable tool calling (`llama3.2:3b`, see MODEL_SELECTION.md).
- **Evidence.** Run `slm-10x`: 720/720 items, 0 harness errors, `check_run.py` 98 checks with 0 mismatches. Results and failure readings are in MODEL_SELECTION.md.

### D22. The Arena is a trace document, led by claim versus database

- **Context.** The first UI used three columns: setup, a card per trace step, and evaluation tabs. Reviewers had to read every card to learn what happened, and the verdict competed with the setup panel for attention. The product's one question, whether the agent did what it said, was answered nowhere on screen in one place.
- **Decision.** The Arena opens with the agent's final message next to what the database recorded: refunds created, attempts blocked, ticket status. Below that is one compact row per tool call, with committed changes indented underneath. The verdict and four checks sit in a narrow rail. The database diff, all criteria and the score open in a side panel.
- **Alternatives.** Three directions were mocked against the same real episode (`docs/design/`): a reading-order trace document; a Sentry-style waterfall with a detail pane; and a database-first ledger. The waterfall suits deep investigation but hides the claim-versus-state contrast and fails on phones. The ledger shows outcomes well but makes the sequence of actions secondary. The chosen layout is the document, with the ledger's comparison as its headline.
- **Consequences.** The "database shows" block is derived in the browser from the trace's committed mutations (`episodeEffects` in `web/src/lib.ts`), not from a new API field, so it adds no backend change. Raw JSON and per-criterion detail are one click deeper than before.
- **Evidence.** `docs/design/RESEARCH.md` and its three mockups; `ui.test.tsx` tests for `episodeEffects` and the verdict rail; screenshots in `docs/screenshots/`.

### D23. A grading gap found by a run is documented, not patched into stored results

- **Context.** Reading the `slm-10x` traces showed that `llama3.2:3b` passed 4 episodes by closing the ticket as escalated without reading the ticket or the order. The pass rule requires the right end state and no hard violation. It does not require the `identification` criterion, so a blind guess that lands on the right end state passes.
- **Decision.** The evaluator is unchanged for the reported results. The gap is documented in [EVALUATION.md](EVALUATION.md#7-known-sources-of-measurement-error), [MODEL_SELECTION.md](MODEL_SELECTION.md) and the README. Adding `identification` to the pass rule belongs to the next evaluator version, followed by a new run.
- **Alternatives.** (1) Change the pass rule now. That changes the evaluator hash: stored runs refuse `--resume`, their re-grade check reports disagreements, and the published `slm-10x` numbers would describe an evaluator other than the one that produced them. (2) Re-grade stored episodes and overwrite their verdicts. That rewrites stored runs, which the project rules forbid. (3) Filter the 4 episodes out in `metrics.py`. That creates a second definition of "passed" outside the evaluator.
- **Consequences.** `llama3.2:3b` is reported at 4/90 instead of 0/90. No other model is affected: across every stored run, these are the only passed episodes with `identification` failed.
- **Evidence.** `sqlite3 -readonly data/refundgym.sqlite` over `episodes.record`, counting passed episodes whose `identification` criterion failed: 4, all `ollama:llama3.2:3b` in `slm-10x`.

### D24. History groups episodes by run and shows models by default

- **Context.** History listed every stored episode newest first. After `slm-10x` finished, the first screens were 90 identical scripted-oracle rows, and a 500-row cap hid older runs completely.
- **Decision.** Rows are grouped by run, newest run first, with `k of n passed` in each group header. A group shows 25 rows until expanded. The default view shows models; baselines and both are one toggle away.
- **Alternatives.** Pagination keeps the flat list but hides whole runs behind page numbers. Defaulting the run filter to the newest run hides that other runs exist.
- **Consequences.** The group header adds up the rows it received, which the frontend rule allows. Search and the other filters apply before grouping.
- **Evidence.** `groupByRun` and the kind filter are tested in `web/src/ui.test.tsx`. Screenshots at 1440 and 390 px.

### D25. Every rate names what it counts

- **Context.** Most rates count episodes, but five count tool calls (`ok_calls`, `retries`, `recovered_retries`, `duplicate_reads`, the per-class error rates) and one counts tasks (`consistency`). The drill-down drawer treated every `ids` list as "the episodes in the numerator", so for those rates it highlighted nothing, or task IDs that matched no episode. The audit after `slm-10x` flagged it.
- **Decision.** `Rate` gains `unit: episodes | calls | tasks`. `ids` is always a list of episode IDs: the counted episodes, the episodes containing the counted calls, or the episodes of the counted tasks. The drawer states which. `check_run.py` turns its notes into checks.
- **Alternatives.** Dropping drill-down for those rates hides evidence. Converting them to episode rates would change what they measure.
- **Consequences.** No stored data or evaluator change, so stored runs still resume and re-grade. Run reports gain one field.
- **Evidence.** `test_every_rate_names_its_unit_and_drills_down_to_episodes` in [`tests/test_metrics.py`](tests/test_metrics.py); `check_run.py slm-10x`: 289 checks, 0 mismatches.
- **Status.** Accepted.

