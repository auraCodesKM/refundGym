# Design

The visual system of the RefundGym UI. How the numbers on screen are produced is in [EVALUATION.md](EVALUATION.md).

## Source

Neutrals, radii, spacing rhythm and type weights come from Linear's DESIGN.md, read through the getdesign MCP (`get_design` and `export_tokens` for `linear.app`). The layout, components and status semantics are RefundGym's own. All tokens are CSS custom properties in `web/src/index.css`, with no Tailwind and no component library (D9).

## Tokens

| Role | Token | Value | Use |
|---|---|---|---|
| Canvas | `--canvas` | `#08090a` | page background |
| Surfaces | `--surface-1..3` | `#0f1011` `#141516` `#18191a` | raised rows, selected rows, active nav |
| Hairlines | `--hairline` / `--hairline-strong` | `#23252a` / `#34343a` | separators, control borders |
| Ink | `--ink` `--ink-muted` `--ink-subtle` `--ink-tertiary` | `#f7f8f8` `#d0d6e0` `#8a8f98` `#62666d` | four text levels, nothing else |
| Accent | `--accent` / `--accent-hover` | `#5e6ad2` / `#828fff` | primary action, focus, selection, interval whiskers, state diffs |
| Success | `--ok` | `#27a644` | executed call, PASS, passed episode |
| Blocked / warning | `--warn` | `#d9a23a` | rejected or blocked call, exploratory badge |
| Failure | `--bad` | `#e5484d` | FAIL, executed violation, invalid call |
| Type | `--text-xs..xl` | 11 / 12 / 13 / 15 / 20 px | Inter for UI, JetBrains Mono / SF Mono for ids, tool calls, numbers |
| Space | `--s1..s6` | 4 / 8 / 12 / 16 / 24 / 32 px | 4 px grid |
| Radius | `--r-xs..lg` | 4 / 6 / 8 / 12 px | badges 999 px |

## Borders and surfaces

- One-pixel `--hairline` separates rows and panes. `--hairline-strong` borders controls and selected items. There is no shadow, except under the episode drawer, which floats above the page.
- Depth comes from surface steps (`--canvas` → `--surface-1..3`), not from elevation.
- Dashed borders mean "outside the system" in diagrams (Ollama, clients). Amber borders mark blocked rows; accent-tinted borders mark changed database records.

## Interaction states

| State | Treatment |
|---|---|
| Hover | Surface steps up one level (`--surface-1` → `--surface-2`) |
| Selected | `--surface-2` or `--surface-3` plus `--hairline-strong` border |
| Focus | 2 px `--accent-focus` outline, keyboard only (`:focus-visible`) |
| Disabled | 50% opacity, default cursor |
| Running | One pulsing dot in the trace header. Nothing else animates. |
| Loading | Plain text ("Loading…", "Running…"), no skeletons or spinners |
| Empty | One sentence saying why, plus the command or action that fills it |

## Component conventions

- **Badge**: pill, 11 px, status-tinted background. Used for PASS/FAIL, difficulty, category and run flags.
- **Rate cell**: `k/n` in ink, `p%` in subtle ink, interval underneath in tertiary mono. It is a button that opens the episodes behind it.
- **Disclosure**: native `<details>` with a chevron and a right-aligned count. Closed by default, except violations, and expected vs actual on failed episodes.
- **Action row**: status square, `tool(args)` in mono, status label on the right. Committed changes appear on the next line as `table.field old → new`.
- **Chart**: horizontal bars on a 0–100% axis with a 95% interval whisker, or a strip plot with one dot per episode. No pie charts, gauges or 3-D. Every chart shows its denominator.

## Brand

- **Mark** (`docs/brand/mark-light.svg`, `mark-dark.svg`): brackets for the sealed environment, around a hollow ring (initial state) linked to a solid accent dot (verified final state). Ink is `#16171a` on light backgrounds and `#f7f8f8` on dark; the dot is always `--accent`.
- **Favicon**: the same geometry inlined in `web/index.html`. It follows `prefers-color-scheme`.
- **Motion**: in the app header, the dot travels from the ring to its place once on load and on hover (700 ms) and does not move otherwise. `prefers-reduced-motion: reduce` disables it.
- **Wordmark**: "Refund" in 600 weight ink, "Gym" in 450 weight subtle ink, set in the UI font. No custom lettering.

## Rules

- **Colour means status.** Green, amber and red appear only on things that succeeded, were blocked, or failed. Accent is for interaction. Everything else is neutral ink on neutral surfaces.
- **Blocked is amber, executed is red.** A rejected refund the evaluator counts as a violation gets an amber row with a red flag and the label `blocked · violation`. The violation card says `blocked · database unchanged`. Blocked and executed counts are never added into one number.
- **Verdict first, detail on request.** Each screen opens on the answer (PASS/FAIL and four checks in the Arena; success with intervals on the Benchmark page). Criteria, expected-vs-actual state, the weighted score, raw JSON and configuration sit behind `<details>` disclosures.
- **Every rate shows k/n.** Rates render as `13/20 65%` with the Wilson interval underneath. An empty denominator renders `n = 0`, never `0%`. A median or p95 the sample can't support renders `n too small`.
- **Every aggregate opens its episodes.** Bars, heat cells, metric cells and outcome segments open a drawer listing the episodes behind them; each episode opens in the Arena.
- **Baselines are muted and separate.** Scripted agents are drawn in tertiary ink, under the label "Scripted baselines · not LLMs, not ranked", after a separator in tables.
- **No decoration.** No gradients, glows, illustrations, emoji or animated filler. The one animation is a pulsing dot while an episode is running.
- **Keyboard.** In the Arena, `j`/`k` step through calls, `Enter` expands one, `Esc` clears. `Esc` closes the episode drawer.

## Screens

| Screen | Answers | Layout |
|---|---|---|
| Arena | What did the agent get, do, and get allowed; why the verdict | setup (280 px) · timeline · evaluation/database tabs (400 px); stacks below 960 px |
| Benchmark | Which model succeeds, on what, at what cost, with which failures | run facts → 7 numbered sections → all metrics → definitions |
| Tasks | What each scenario tests and what correct looks like | list · detail with the oracle's reference trajectory, criteria, fixture |
| History | Find any stored episode | search plus run/model/outcome filters, newest 500 rows |
