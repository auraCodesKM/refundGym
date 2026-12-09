# Design research

The research behind the current interface. The rules that came out of it are in [DESIGN.md](../../DESIGN.md), and the layout choice is decision D22 in [DECISIONS.md](../../DECISIONS.md).

Before the redesign I captured the live public pages of six products at 1440 px (December 2026) and read the screens, not articles about them. Third-party screenshots are not stored in this repository; the observations are.

## What I looked at, and what makes it work

**Linear (issue view on linear.app).** One object per screen. The issue title and description sit in a wide, centred column; properties go into a quiet right rail with no borders, only small grey labels above values. Activity is a single-line stream ("Linear created the issue · 2 min ago") in muted text, with comments as the only boxed elements. Hierarchy comes from weight and grey levels, not from containers. *Take:* one focus column, a borderless right rail for facts, one-line events.

**Sentry (trace view, docs.sentry.io).** A waterfall: an indented tree of operations on the left, aligned duration bars on a shared time axis, and a detail panel for the selected span. Rows are 17–18 px tall and nothing is a card. Colour marks only problems. *Take:* indentation shows parent and child; a selected-row detail pane keeps the list dense.

**Vercel (runtime logs, vercel.com/docs).** A log table where every row is one line: time, status, host, path, message. Filters live in a left column of collapsible groups. Numbers and timestamps are monospaced; labels are not. *Take:* monospace only for machine values; one line per event; filters as a sidebar, not a toolbar of dropdowns.

**Supabase (table editor, supabase.com/database).** A spreadsheet-like grid with the column type next to each header ("email text"), `NULL` in italic grey, and a small Filter / Sort bar above. *Take:* show data as data; type and null are typography, not badges.

**shadcn/ui (tasks and dashboard examples).** The tasks table is the useful part: a filter input plus faceted filter buttons, sortable headers, small outline badges for one category, icon plus word for status. The dashboard example is the template look to avoid: four equal stat cards with trend pills.

**Raycast (raycast.com).** The public site shows marketing, not the app, so I took little from it beyond restraint: one accent, centred type, keyboard hints written as small grey text.

## What the current RefundGym UI gets wrong

- **Everything is a box.** Each tool call is a bordered card, each panel has a border, and the evaluation sits in a red-tinted block. Boxes stop meaning anything.
- **Three columns compete.** Setup (280 px), trace and evaluation all fill the full height at once. The setup column is used once per run and then wastes space.
- **The verdict is a banner, not an answer.** "FAIL / Hard violation: ATTEMPTED_EXCEEDS_REFUNDABLE" shows a code where a sentence should be.
- **Uppercase labels and monospace everywhere.** MODEL, TASK, AGENT RECEIVES, CORRECT BEHAVIOUR; metric names in mono. Both should be rare.
- **The point of the product is buried.** The claim-vs-database gap is three scrolls apart: the final message is at the bottom of the trace, and the refund rows are in another tab.

## Three directions

All three mockups render the same stored episode (`9d0d5ea2205c`) with real values.

### A. Trace document ([mockup](direction-a-document.png))
A single reading column, like a Linear issue. At the top, the agent's claim and the database's answer side by side. Below them, one line per tool call, numbered by turn, with database changes indented under the call that made them and blocked calls marked by an amber rule. The verdict and five state checks sit in a borderless right rail. Model and task pickers move into the top bar.

- Good: tells the story top to bottom; the claim-vs-state gap is the first thing you read; screenshots well; easy at phone width (the rail drops below).
- Cost: no time axis; raw JSON and full criteria go behind links (a drawer).

### B. Waterfall inspector ([mockup](direction-b-waterfall.png))
Sentry-style. An indented tree of turns and calls on the left with latency bars on a shared axis; the selected step's arguments, response, database effect and explanation on the right. Verdict and four numbers in a header strip.

- Good: best for investigating many episodes; shows where time goes (model turns dominate); dense.
- Cost: the timing bars answer a question this product rarely asks; the claim-vs-state comparison has no natural home; weak on phones.

### C. State ledger ([mockup](direction-c-ledger.png))
Database-first. The headline compares the claimed amount with the refunded amount. A before/after table lists every changed record with the turn that changed it, plus a hatched row for the blocked attempt and the untouched order the injection targeted. The trace is a compact list in a side rail.

- Good: answers "did it actually happen?" in one glance; strongest README image.
- Cost: the agent's reasoning path becomes secondary; for episodes that change nothing (deny, escalate) the table is nearly empty.

## Recommendation

**A, borrowing C's headline.** The workflow is "read what the agent did, then check what changed". A keeps that order and puts the claim-vs-database comparison at the top, where C proved it is strongest. B's selected-row detail returns as a drawer for raw arguments and responses, without the time axis.

The same principles then carry to the other pages: Benchmark becomes a short report (one interval chart, one task × model table, then per-metric detail on demand); Tasks a two-pane list and readable spec; History a Vercel-style one-line log with filters.

## Libraries

- **shadcn/ui: not adopted.** It brings Tailwind, Radix and a generated component folder for about ten components this app needs. Its conventions are adopted instead: 32 px controls, 6 px radius, outline buttons, faceted filters, icon plus word for status.
- **lucide-react: not adopted.** The chosen direction ended up needing only two glyphs, ✓ and ✕. Every other status is a word, so an icon package would add a dependency without adding meaning.
