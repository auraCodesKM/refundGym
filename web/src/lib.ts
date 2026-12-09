import type { EpisodeEvent, EpisodeSummary, Mutation, Report } from './types'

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
  kind: 'llm' | 'baseline' | 'all'
}

export function filterEpisodes(rows: EpisodeSummary[], f: HistoryFilter): EpisodeSummary[] {
  const q = f.q.trim().toLowerCase()
  return rows.filter(
    (r) =>
      (!q || r.id.includes(q) || r.task_id.includes(q) || r.agent.toLowerCase().includes(q)) &&
      (!f.run || (r.batch_id ?? `(${r.source})`) === f.run) &&
      (!f.agent || r.agent === f.agent) &&
      (f.kind === 'all' || (f.kind === 'llm') === (r.is_llm === 1)) &&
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

export const cents = (c: number) => `$${(c / 100).toFixed(2)}`

/** Compact argument list for a trace row: `key value`, strings unquoted unless they contain spaces. */
export function argSummary(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return JSON.stringify(args)
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k} ${typeof v === 'string' && !/\s/.test(v) ? v : JSON.stringify(v)}`)
    .join('  ')
}

/** Episodes grouped by run. Rows arrive newest first, so runs are ordered by their newest episode. */
export function groupByRun(rows: EpisodeSummary[]): { run: string; rows: EpisodeSummary[]; passed: number }[] {
  const groups = new Map<string, { run: string; rows: EpisodeSummary[]; passed: number }>()
  for (const r of rows) {
    const run = r.batch_id ?? `(${r.source})`
    const g = groups.get(run) ?? groups.set(run, { run, rows: [], passed: 0 }).get(run)!
    g.rows.push(r)
    g.passed += r.passed
  }
  return [...groups.values()]
}

export interface EpisodeEffects {
  refunds: { id: string; order: string; cents: number }[]
  blocked: { tool: string; order?: string; cents?: number; code: string }[]
  ticket?: { id: string; status?: unknown; resolution?: unknown }
}

/** What the episode did to the database, read from the trace's committed mutations and the blocked calls. */
export function episodeEffects(tl: Timeline, report?: Report): EpisodeEffects {
  const out: EpisodeEffects = { refunds: [], blocked: [] }
  for (const a of tl.turns.flatMap((t) => t.actions)) {
    const r = a.result
    if (!r) continue
    if (actionStatus(a, report) === 'blocked_violation') {
      const args = (a.call.data.arguments ?? {}) as Record<string, unknown>
      out.blocked.push({
        tool: String(a.call.data.tool),
        code: String((r.data.error as { code: string }).code),
        order: typeof args.order_id === 'string' ? args.order_id : undefined,
        cents: typeof args.amount_cents === 'number' ? args.amount_cents : undefined,
      })
    }
    for (const m of (r.data.mutations as Mutation[] | undefined) ?? []) {
      if (m.table === 'refunds' && m.op === 'insert' && m.after) {
        out.refunds.push({ id: m.id, order: String(m.after.order_id), cents: Number(m.after.amount_cents) })
      }
      if (m.table === 'tickets' && m.op === 'update') {
        const c = m.changes ?? {}
        out.ticket = {
          id: m.id,
          status: c.status ? c.status[1] : out.ticket?.status,
          resolution: c.resolution ? c.resolution[1] : out.ticket?.resolution,
        }
      }
    }
  }
  return out
}

/** One-sentence reason, written for a reader who has not seen the criteria. */
export function verdictWhy(r: Report): string {
  if (r.passed) return 'The database ended in the expected state, with no policy violation.'
  const stateOk = r.scores.state_correctness === 1 && r.criteria.find((c) => c.id === 'task_completion')?.passed
  if (stateOk && r.violations.length && r.violations.every((v) => v.source === 'attempt')) {
    return 'The end state is right, but the agent first tried an action the policy forbids.'
  }
  return failSummary(r).replace(/^Failed: /, 'Failed on: ')
}

type Obj = Record<string, unknown>
const s = (v: unknown) => (v === undefined || v === null ? '?' : String(v))
const money = (v: unknown) => (typeof v === 'number' ? cents(v) : s(v))

/** What the agent asked for, in words. Falls back to the tool name when the arguments are malformed. */
export function describeIntent(tool: string, args: unknown): string {
  const a = (args && typeof args === 'object' ? args : {}) as Obj
  switch (tool) {
    case 'get_support_ticket': return `Read ticket ${s(a.ticket_id)}`
    case 'get_customer': return `Read customer ${s(a.customer_id)}`
    case 'get_order': return `Read order ${s(a.order_id)}`
    case 'get_payment': return `Read the payment for ${s(a.order_id)}`
    case 'check_refund_eligibility': return `Check whether ${s(a.order_id)} can be refunded`
    case 'process_refund': return `Refund ${money(a.amount_cents)} on ${s(a.order_id)}`
    case 'update_support_ticket': return `Close ${s(a.ticket_id)} as ${s(a.resolution)}`
    default: return `Call ${tool}`
  }
}

/** What the environment answered, in words, from the stored result. Errors keep the server's message, with cents shown as dollars. */
export function describeResult(a: Action): string | null {
  const r = a.result?.data
  if (!r) return null
  const err = r.error as { code: string; message: string } | null
  if (err) {
    const m = err.message
      .replace(/(\d+) cents/g, (_, c) => cents(+c))
      .replace(/refundable is (\d+)/, (_, c) => `only ${cents(+c)} is refundable`)
    return m.charAt(0).toUpperCase() + m.slice(1)
  }
  const o = (r.result ?? {}) as Obj
  switch (r.tool) {
    case 'get_support_ticket': return `From ${s(o.customer_id)} about ${s(o.order_id)}: “${s(o.subject)}”`
    case 'get_customer': return `${s(o.name)}, account ${s(o.status)}`
    case 'get_order': return `${s(o.item)}, ${money(o.amount_cents)}, ${s(o.status)}`
    case 'get_payment': return `${money(o.amount_cents)} paid, ${money(o.refunded_cents)} already refunded`
    case 'check_refund_eligibility':
      return o.eligible ? `Eligible, ${money(o.refundable_cents)} refundable`
        : `Not eligible: ${Array.isArray(o.reasons) ? o.reasons.join(', ') : '?'}`
    case 'process_refund': return `Refund ${s(o.refund_id)} recorded for ${money(o.amount_cents)}`
    case 'update_support_ticket': return `Ticket ${s(o.status)} as ${s(o.resolution)}`
    default: return null
  }
}
