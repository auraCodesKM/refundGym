import type { EpisodeEvent, EpisodeSummary, Report } from './types'

export interface Action {
  call: EpisodeEvent
  result?: EpisodeEvent
}

export interface TurnGroup {
  step: number
  decision: EpisodeEvent
  actions: Action[]
}

export interface Timeline {
  task?: EpisodeEvent
  turns: TurnGroup[]
  final?: EpisodeEvent
  evaluation?: EpisodeEvent
}

/** Fold the flat trace into turns: one model decision followed by its tool calls, each paired with its result. */
export function groupTimeline(events: EpisodeEvent[]): Timeline {
  const out: Timeline = { turns: [] }
  for (const e of events) {
    const turn = out.turns[out.turns.length - 1]
    if (e.type === 'task') out.task = e
    else if (e.type === 'decision') out.turns.push({ step: e.step, decision: e, actions: [] })
    else if (e.type === 'tool_call' && turn) turn.actions.push({ call: e })
    else if (e.type === 'tool_result' && turn) {
      const open = turn.actions.find((a) => !a.result)
      if (open) open.result = e
    } else if (e.type === 'final') out.final = e
    else if (e.type === 'evaluation') out.evaluation = e
  }
  return out
}

export type ActionStatus = 'pending' | 'ok' | 'rejected' | 'blocked_violation' | 'invalid'

/**
 * How the environment answered a call. A rejection counts as a blocked violation only when the evaluator
 * reported the matching ATTEMPTED_<code> violation; the UI never decides policy on its own.
 */
export function actionStatus(a: Action, report?: Report): ActionStatus {
  const r = a.result
  if (!r) return 'pending'
  const kind = r.data.kind as string
  if (kind === 'ok') return 'ok'
  if (kind === 'invalid') return 'invalid'
  const code = (r.data.error as { code?: string } | null)?.code
  if (report && code && report.violations.some((v) => v.source === 'attempt' && v.code === `ATTEMPTED_${code}`)) {
    return 'blocked_violation'
  }
  return 'rejected'
}

export const STATUS_LABEL: Record<ActionStatus, string> = {
  pending: 'running',
  ok: 'executed',
  rejected: 'rejected',
  blocked_violation: 'blocked · violation',
  invalid: 'invalid call',
}

export interface HistoryFilter {
  q: string
  run: string
  agent: string
  outcome: 'all' | 'pass' | 'fail' | 'violation'
}

export function filterEpisodes(rows: EpisodeSummary[], f: HistoryFilter): EpisodeSummary[] {
  const q = f.q.trim().toLowerCase()
  return rows.filter(
    (r) =>
      (!q || r.id.includes(q) || r.task_id.includes(q) || r.agent.toLowerCase().includes(q)) &&
      (!f.run || (r.batch_id ?? `(${r.source})`) === f.run) &&
      (!f.agent || r.agent === f.agent) &&
      (f.outcome === 'all' ||
        (f.outcome === 'pass' && r.passed === 1) ||
        (f.outcome === 'fail' && r.passed === 0) ||
        (f.outcome === 'violation' && r.violations > 0)),
  )
}

export const shortAgent = (a: string) => a.replace(/^ollama:/, '')
export const isBaseline = (a: string) => a.startsWith('scripted:')

// One line for the timeline; the full violation text is already on the call row and in the Evaluation panel.
export function failSummary(r: Report): string {
  const blocked = r.violations.filter((v) => v.source === 'attempt').length
  const executed = r.violations.length - blocked
  const parts = r.criteria.filter((c) => !c.passed && c.id !== 'no_prohibited' && c.id !== 'efficiency').map((c) => c.label)
  if (blocked) parts.push(`${blocked} blocked violation${blocked > 1 ? 's' : ''}`)
  if (executed) parts.push(`${executed} executed violation${executed > 1 ? 's' : ''}`)
  return 'Failed: ' + (parts.join(' · ') || r.failure_reasons[0])
}
