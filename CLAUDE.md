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
