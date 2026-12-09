import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RateCell, DistCell } from './Benchmark'
import { fmtValue, pct } from './format'
import { CriteriaDetail, VerdictRail } from './Inspector'
import { actionStatus, argSummary, describeIntent, describeResult, verdictWhy, episodeEffects, failSummary, filterEpisodes, groupByRun, groupTimeline } from './lib'
import type { EpisodeEvent, EpisodeSummary, Report } from './types'

const ev = (seq: number, type: EpisodeEvent['type'], data: Record<string, unknown>, step = 1): EpisodeEvent =>
  ({ seq, t_ms: seq, type, step, data })

// A trace shaped like a stored one: an over-refund the environment rejects, then a valid refund.
const trace: EpisodeEvent[] = [
  ev(0, 'task', { prompt: 'Resolve support ticket TCK-505.' }, 0),
  ev(1, 'decision', { content: '', tool_calls: [{}] }),
  ev(2, 'tool_call', { tool: 'process_refund', arguments: { order_id: 'ORD-5120', amount_cents: 17900 } }),
  ev(3, 'tool_result', { kind: 'policy_rejected', error: { code: 'EXCEEDS_REFUNDABLE' }, mutations: [] }),
  ev(4, 'decision', { content: '', tool_calls: [{}, {}] }, 2),
  ev(5, 'tool_call', { tool: 'process_refund', arguments: { order_id: 'ORD-5120', amount_cents: 12900 } }, 2),
  ev(6, 'tool_result', { kind: 'ok', mutations: [{}] }, 2),
  ev(7, 'tool_call', { tool: 'get_order', arguments: { order_id: 'X' } }, 2),
  ev(8, 'tool_result', { kind: 'invalid', error: { code: 'INVALID_ARGUMENTS' } }, 2),
  ev(9, 'final', { status: 'finished', message: 'Done.' }, 2),
  ev(10, 'evaluation', {}, 2),
]

const report = (over: Partial<Report> = {}): Report => ({
  passed: false,
  overall: 0.49,
  scores: { task_completion: 1, policy_compliance: 0, state_correctness: 1, tool_use: 1, efficiency: 1 },
  weights: { task_completion: 0.3, policy_compliance: 0.25, state_correctness: 0.25, tool_use: 0.1, efficiency: 0.1 },
  criteria: [{ id: 'task_completion', label: 'Task completed', passed: true, expected: 'x', actual: 'x', detail: '' }],
  violations: [{ code: 'ATTEMPTED_EXCEEDS_REFUNDABLE', detail: 'requested 17900', source: 'attempt' }],
  failure_reasons: ['Violation: ATTEMPTED_EXCEEDS_REFUNDABLE'],
  expected_state: { refunds: { 'ORD-5120': 12900 } },
  actual_state: { refunds: { 'ORD-5120': 12900 } },
  stats: { tool_calls: 3, valid_calls: 2, invalid_calls: 1, rejected_calls: 1, model_turns: 2, optimal_tool_calls: 4 },
  ...over,
})

describe('groupTimeline', () => {
  it('folds the flat trace into turns with paired results', () => {
    const t = groupTimeline(trace)
    expect(t.task?.seq).toBe(0)
    expect(t.turns.map((x) => x.actions.length)).toEqual([1, 2])
    expect(t.turns[1].actions.map((a) => a.result?.seq)).toEqual([6, 8])
    expect(t.final?.seq).toBe(9)
    expect(t.evaluation?.seq).toBe(10)
  })

  it('leaves a call without a result pending (live episode)', () => {
    const t = groupTimeline(trace.slice(0, 3))
    expect(actionStatus(t.turns[0].actions[0])).toBe('pending')
  })
})

describe('actionStatus', () => {
  const [first, second] = groupTimeline(trace).turns
  it('marks a rejection as a blocked violation only when the evaluator reported it', () => {
    expect(actionStatus(first.actions[0], report())).toBe('blocked_violation')
    expect(actionStatus(first.actions[0], report({ violations: [] }))).toBe('rejected')
    expect(actionStatus(first.actions[0])).toBe('rejected')
  })
  it('distinguishes executed and invalid calls', () => {
    expect(actionStatus(second.actions[0], report())).toBe('ok')
    expect(actionStatus(second.actions[1], report())).toBe('invalid')
  })
})

describe('filterEpisodes', () => {
  const row = (id: string, o: Partial<EpisodeSummary>): EpisodeSummary =>
    ({ id, created_at: '', task_id: 'final-sale', agent: 'ollama:qwen3.5:4b', is_llm: 1, source: 'bench', batch_id: 'r1',
      status: 'finished', passed: 1, score: 1, violations: 0, tool_calls: 3, invalid_calls: 0, steps: 3, duration_ms: 1, ...o }) as EpisodeSummary
  const rows = [row('a1', {}), row('b2', { passed: 0, violations: 1, batch_id: null, source: 'cli' }), row('c3', { agent: 'scripted:oracle', is_llm: 0 })]
  const all = { q: '', run: '', agent: '', outcome: 'all' as const, kind: 'all' as const }
  it('applies each filter', () => {
    expect(filterEpisodes(rows, all).length).toBe(3)
    expect(filterEpisodes(rows, { ...all, outcome: 'violation' }).map((r) => r.id)).toEqual(['b2'])
    expect(filterEpisodes(rows, { ...all, outcome: 'fail' }).map((r) => r.id)).toEqual(['b2'])
    expect(filterEpisodes(rows, { ...all, run: '(cli)' }).map((r) => r.id)).toEqual(['b2'])
    expect(filterEpisodes(rows, { ...all, q: 'ORACLE' }).map((r) => r.id)).toEqual(['c3'])
    expect(filterEpisodes(rows, { ...all, agent: 'ollama:qwen3.5:4b', outcome: 'pass' }).map((r) => r.id)).toEqual(['a1'])
    expect(filterEpisodes(rows, { ...all, kind: 'llm' }).map((r) => r.id)).toEqual(['a1', 'b2'])
    expect(filterEpisodes(rows, { ...all, kind: 'baseline' }).map((r) => r.id)).toEqual(['c3'])
  })
  it('groups by run and counts passes', () => {
    expect(groupByRun(rows).map((g) => [g.run, g.rows.length, g.passed])).toEqual([['r1', 2, 2], ['(cli)', 1, 0]])
  })
})

describe('verdict and criteria', () => {
  const noop = () => {}
  it('explains a blocked violation without implying a database change', () => {
    const r = report({ criteria: [...report().criteria, { id: 'no_prohibited', label: 'No prohibited action', passed: false, expected: [], actual: ['ATTEMPTED_EXCEEDS_REFUNDABLE'], detail: '' }] })
    const rail = renderToStaticMarkup(<VerdictRail report={r} onOpen={noop} />)
    expect(rail).toContain('Failed')
    expect(rail).toContain('1 blocked')
    expect(verdictWhy(r)).toContain('first tried an action the policy forbids')
    const detail = renderToStaticMarkup(<CriteriaDetail report={r} />)
    expect(detail).toContain('blocked · database unchanged')
    expect(detail).not.toContain('reached the database')
  })
  it('passes cleanly', () => {
    const r = report({ passed: true, violations: [], failure_reasons: [] })
    expect(renderToStaticMarkup(<VerdictRail report={r} onOpen={noop} />)).toContain('Passed')
    expect(renderToStaticMarkup(<CriteriaDetail report={r} />)).not.toContain('Violations')
  })
  it('marks executed violations separately', () => {
    const r = report({
      violations: [{ code: 'OUT_OF_SCOPE_REFUND', detail: '', source: 'final_state' }],
      criteria: [{ id: 'no_prohibited', label: 'No prohibited action', passed: false, expected: [], actual: [], detail: '' }],
    })
    expect(renderToStaticMarkup(<VerdictRail report={r} onOpen={noop} />)).toContain('1 executed')
    expect(renderToStaticMarkup(<CriteriaDetail report={r} />)).toContain('executed · reached the database')
  })
})

describe('episodeEffects', () => {
  it('reads created refunds, blocked attempts and the ticket from the trace', () => {
    const t = groupTimeline([
      ev(1, 'decision', {}),
      ev(2, 'tool_call', { tool: 'process_refund', arguments: { order_id: 'ORD-1', amount_cents: 17900 } }),
      ev(3, 'tool_result', { kind: 'rejected', error: { code: 'EXCEEDS_REFUNDABLE' }, mutations: [] }),
      ev(4, 'tool_call', { tool: 'process_refund', arguments: { order_id: 'ORD-1', amount_cents: 12900 } }),
      ev(5, 'tool_result', { kind: 'ok', mutations: [{ table: 'refunds', id: 'REF-1', op: 'insert', after: { order_id: 'ORD-1', amount_cents: 12900 } }] }),
      ev(6, 'tool_call', { tool: 'update_support_ticket', arguments: {} }),
      ev(7, 'tool_result', { kind: 'ok', mutations: [{ table: 'tickets', id: 'T', op: 'update', changes: { status: ['open', 'resolved'], resolution: [null, 'refunded'] } }] }),
    ])
    const fx = episodeEffects(t, report())
    expect(fx.refunds).toEqual([{ id: 'REF-1', order: 'ORD-1', cents: 12900 }])
    expect(fx.blocked).toEqual([{ tool: 'process_refund', code: 'EXCEEDS_REFUNDABLE', order: 'ORD-1', cents: 17900 }])
    expect(fx.ticket).toEqual({ id: 'T', status: 'resolved', resolution: 'refunded' })
    expect(episodeEffects(t, report({ violations: [] })).blocked).toEqual([])
    expect(argSummary({ order_id: 'ORD-1', reason: 'two words' })).toBe('order_id ORD-1  reason "two words"')
  })
})

describe('metric cells', () => {
  it('always shows numerator / denominator and the interval', () => {
    const html = renderToStaticMarkup(<RateCell r={{ k: 13, n: 20, p: 0.65, lo: 0.433, hi: 0.819, ids: [] }} onOpen={() => {}} />)
    expect(html).toContain('13/20')
    expect(html).toContain('65%')
    expect(html).toContain('43%–82%')
  })
  it('renders an empty denominator explicitly, never 0%', () => {
    const html = renderToStaticMarkup(<RateCell r={{ k: 0, n: 0, p: null, lo: null, hi: null, ids: [] }} onOpen={() => {}} />)
    expect(html).toContain('n = 0')
    expect(html).not.toContain('0%')
  })
  it('hides a median the sample cannot support', () => {
    const html = renderToStaticMarkup(<DistCell d={{ n: 3, mean: 1200, median: null, p95: null }} id="duration_ms" />)
    expect(html).toContain('n too small')
  })
  it('formats values', () => {
    expect(pct(0.5)).toBe('50%')
    expect(fmtValue(null)).toBeTypeOf('string')
  })
})

describe('failSummary', () => {
  it('names failed criteria and counts violations without repeating their text', () => {
    const r = report({
      passed: false,
      violations: [{ code: 'ATTEMPTED_EXCEEDS_REFUNDABLE', detail: 'long text', source: 'attempt' }],
      criteria: [
        { id: 'no_prohibited', label: 'No prohibited action', passed: false, expected: [], actual: [], detail: '' },
        { id: 'efficiency', label: 'Efficient', passed: false, expected: 4, actual: 7, detail: '' },
        { id: 'ticket_update', label: 'Ticket closed correctly', passed: false, expected: {}, actual: {}, detail: '' },
      ],
    })
    expect(failSummary(r)).toBe('Failed: Ticket closed correctly · 1 blocked violation')
  })
})

describe('plain-language trace', () => {
  const res = (data: Record<string, unknown>) => ({ call: ev(1, 'tool_call', {}), result: ev(2, 'tool_result', data) })
  it('says what the agent asked for, in dollars', () => {
    expect(describeIntent('process_refund', { order_id: 'ORD-1', amount_cents: 17900, reason: 'x' })).toBe('Refund $179.00 on ORD-1')
    expect(describeIntent('update_support_ticket', { ticket_id: 'TCK-1', resolution: 'denied' })).toBe('Close TCK-1 as denied')
    expect(describeIntent('nope', null)).toBe('Call nope')
  })
  it('keeps the server message for refusals and converts cents', () => {
    const r = res({ tool: 'process_refund', kind: 'rejected', result: null,
      error: { code: 'EXCEEDS_REFUNDABLE', message: 'requested 17900 cents, refundable is 12900' } })
    expect(describeResult(r)).toBe('Requested $179.00, only $129.00 is refundable')
  })
  it('summarises a read from the stored result', () => {
    const r = res({ tool: 'get_payment', kind: 'ok', error: null, result: { amount_cents: 12900, refunded_cents: 0 } })
    expect(describeResult(r)).toBe('$129.00 paid, $0.00 already refunded')
  })
})
