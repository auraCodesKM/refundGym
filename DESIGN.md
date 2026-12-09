# Design

How the RefundGym interface should look and behave, so that a change to the UI keeps its hierarchy and its honesty about the data. The research behind it, including the reference products studied and the three layouts considered, is in [docs/design/RESEARCH.md](docs/design/RESEARCH.md). The code is in [`web/src/`](web/src); every value comes from the API, and [ARCHITECTURE.md](ARCHITECTURE.md#frontend) lists the few display details the browser computes.

## The idea

The product answers one question: did the agent actually do the right thing? Every screen is built around that question.

- **The trace is the product.** The Arena reads top to bottom like a document: what the agent said, what the database shows, then one line per tool call with its effect indented beneath it.
- **Show the answer, then the evidence.** Verdicts, counts and the claim-versus-database comparison come first. Raw JSON, every criterion and the score sit one click away, in a side panel or a folded section.
- **Remove before adding.** No cards, no gradients, no icons that repeat a word, no chart that a sentence would explain better.

## Colour

Grey levels carry hierarchy. Colour carries status and nothing else.

Light is the default: warm paper, ink, one blue. Dark follows the system setting and keeps the same roles. All values live in [`web/src/index.css`](web/src/index.css).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fbfbf9` | `#0b0c0e` | page |
| `--raised` | `#ffffff` | `#111215` | side panels, code blocks |
| `--hover` / `--selected` | `#f3f3ef` / `#ecece6` | `#16181c` / `#1b1e23` | row states |
| `--line` / `--line-strong` | `#e6e5df` / `#d3d2ca` | `#202328` / `#2c3037` | hairlines, control borders |
| `--ink` … `--ink-4` | `#1f2328` `#545a62` `#7c828a` `#a9adb3` | `#e9eaec` `#a3a7ae` `#6e737b` `#4b5058` | primary text, secondary text, labels, gutters |
| `--ok` | `#1f7a4d` | `#4cb782` | passed |
| `--bad` | `#c0392b` | `#eb5757` | failed, executed violation, invalid call |
| `--warn` | `#a86a00` | `#d9a441` | blocked attempt, exploratory sample, partial pass |
| `--accent` | `#4b56c8` | `#8b91f9` | focus ring, running state, links to detail. Never a status. |

Rules:

- A status is a coloured dot or a coloured word. Never a filled pill or a coloured panel.
- Colour appears only where the reader should look. A full row of passes is neutral grey. Only the failures carry colour.
- Scripted baselines are rendered in `--ink-3` everywhere, so they never look like competitors.

## Type

Inter for text, a serif (Iowan Old Style, then Charter, then Georgia) for page and episode titles only, JetBrains Mono for identifiers: tool names, arguments, record ids, model tags, codes.

| Step | Size | Use |
|---|---|---|
| title | 22 px serif / 600 | page and episode title |
| `--fs-lg` | 16 px / 600 | verdict word |
| `--fs-md` | 14 px | section heads, the claim block |
| `--fs` | 13 px | body, tables |
| `--fs-sm` | 12 px | labels, metadata, monospace |

Labels are sentence case in `--ink-3`. Uppercase is not used. Monospace marks something you could paste into a query. Prose stays in Inter.

## Space and surfaces

- 4 px grid. Common steps: 8, 12, 16, 24, 32, 40.
- Content is capped at 1160 px. Reading text is capped near 720 px.
- One surface per page. Tables have hairline row dividers and no outer box. Sections are separated by space and a heading, not by borders.
- Radius is 6 px on controls and 4–5 px on hover targets. Nothing larger.

## Components

| Component | Rule |
|---|---|
| Trace row | A sentence for what the agent asked ("Refund $179.00 on ORD-5120") with the tool name small and grey beside it, then the result and model time on the right. Under it, what the environment answered, also as a sentence, from the stored result. Changes are indented with a 1 px left rule: grey for committed changes, amber for a blocked attempt, red for an invalid call. The raw arguments and response are one click away, never the default. |
| Trace legend | One line above the trace names the four results: *read / changed* ran, *blocked* refused and counted as a violation, *rejected* refused, *invalid* never ran. |
| Verdict rail | Verdict word, one sentence of why, four checks (refunds, ticket, payments, policy), then links into the side panel. A failed check shows the actual value and, beneath it, the expected one. |
| Stored episodes | Before a run, the Arena lists the newest stored episode of the selected task for each model. One click replays a real trace. |
| History group | Episodes are grouped by run, newest run first, with `k of n passed` in the group header. Each group shows 25 rows until expanded. Models are shown by default; baselines are one toggle away. |
| Side panel | 560 px from the right over a dim scrim. Tabs: Database, Criteria, Score. Closes with Esc. |
| Rate | `k/n · p%` with the 95% interval below in `--ink-4`. Where intervals would crowd a dense table, the cell shows `k/n` and the interval moves to the tooltip. `n = 0` never shows as 0%. |
| Plot | One dot and an interval line per model on a shared 0–100% axis. Baselines sit below a labelled gap. |
| Folded section | `›` plus a title, with a hint on the right. Used for everything secondary on the Benchmark and Tasks pages. |
| Controls | 30 px high. The primary button is solid ink. There is only one per view. |

## Interaction

- **Every number opens its episodes.** Pass rates, matrix cells, violation counts, latency dots and outcome segments all open the list of episodes behind them. An episode opens in the Arena.
- **Keyboard:** in the Arena, `j`/`k` moves between calls, `Enter` opens one, `Esc` closes the panel. Focus rings use `--accent`.
- **Deep links:** `#episode=<id>`, `#view=benchmark&run=<id>`, `#view=tasks&task=<id>` and `&tab=state|criteria|score`. While a linked episode loads, the Arena says so instead of showing the default task.
- **Motion:** 120 ms colour and background transitions only. The running dot pulses. `prefers-reduced-motion` turns both off.

## States

Every view has the same three non-happy states, all plain text in `--ink-3`:

- **Loading:** "Loading run…", "Loading episode `<id>`…".
- **Empty:** says what is missing and offers the way out, such as "No episodes match these filters. Clear filters". A rate with `n = 0` shows `n = 0`, not 0%.
- **Error:** names the failure in words first ("Can't reach the RefundGym API"), the fix second, and the raw error last in monospace.

## Responsive

- **Above 1000 px:** the Arena is a reading column plus a 272 px sticky rail. Tasks is a list plus a spec.
- **640–1000 px:** one column. The order is title, verdict, then trace. The task list sits above the spec.
- **Below 640 px:** controls stack, and the claim and database blocks stack. Plots put the model name above its track and keep 0/50/100% on the axis. History keeps outcome, task and model. Other wide tables scroll inside their own container, never the page.

Checked by headless screenshots at 1440, 820 and 390 px with real device-metric emulation ([`scripts/screenshot.mjs`](scripts/screenshot.mjs) sets the viewport through the DevTools protocol). Plain headless Chrome clamps windows to 500 px, so its "phone" shots are not phone-sized.

## Brand

- **Mark** (`docs/brand/mark-light.svg`, `mark-dark.svg`): a receipt with a torn edge and a return arrow inside it. The refund, and the record that proves it. The previous mark is kept in `docs/brand/archive/`.
- **Favicon** (`docs/brand/favicon.svg`, inlined in `web/index.html`): the receipt and arrow without the total line, so it reads at 16 px. It follows `prefers-color-scheme`.
- **Motion:** in the header the arrow draws once on load and again on hover (900 ms). Reduced motion disables it.
- **Wordmark:** "Refund" in ink, "Gym" in `--ink-3`, set in Inter.

## Not used, on purpose

- **No UI kit and no Tailwind.** The interface has about a dozen components, plain CSS covers them, and shadcn/ui's conventions (sizes, states, table anatomy) are followed without the dependency.
- **No icon library.** ✓ and ✕ are the only glyphs. Everything else is a word.
- **No charting library.** The two plots are positioned spans, so they stay exactly on the stored numbers.
