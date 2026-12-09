import { fmtValue } from './format'
import { cents, verdictWhy, type Action } from './lib'
import type { Criterion, Report, Row, Snapshot, Task } from './types'

const TABLES = ['tickets', 'customers', 'orders', 'payments', 'refunds'] as const

const refundsText = (v: unknown) => {
  const e = Object.entries((v ?? {}) as Record<string, number>)
  return e.length ? e.map(([o, c]) => `${o} ${cents(c)}`).join(', ') : 'none'
}
const ticketText = (v: unknown) => {
  const t = (v ?? {}) as { status?: string; resolution?: string | null }
  return t.resolution ? `${t.status} · ${t.resolution}` : String(t.status ?? '—')
}


/** The right rail: verdict, the checks a reader cares about, and what each violation means. */
export function VerdictRail({ report: r, onOpen }: { report: Report; onOpen: (tab: PanelTab) => void }) {
  const c = Object.fromEntries(r.criteria.map((x) => [x.id, x])) as Record<string, Criterion | undefined>
  const blocked = r.violations.filter((v) => v.source === 'attempt').length
  const executed = r.violations.length - blocked
  // [criterion, label, actual, expected]; expected is shown only when the check failed
  const checks: [Criterion | undefined, string, string, string][] = [
    [c.refund_amount, 'Refunds', refundsText(c.refund_amount?.actual), refundsText(c.refund_amount?.expected)],
    [c.ticket_update, 'Ticket', ticketText(c.ticket_update?.actual), ticketText(c.ticket_update?.expected)],
    [c.refund_transaction, 'Payments reconcile', '', ''],
    [c.no_prohibited, 'Policy', r.violations.length ? [blocked && `${blocked} blocked`, executed && `${executed} executed`].filter(Boolean).join(', ') : 'no violation', 'no violation'],
  ]
  return (
    <>
      <div className={`verdict ${r.passed ? 'pass' : 'fail'}`}>{r.passed ? 'Passed' : 'Failed'}</div>
      <p className="verdict-why">{verdictWhy(r)}</p>
      <ul className="checks">
        {checks.filter(([x]) => x).map(([x, label, v, want]) => (
          <li key={label} title={x!.detail}>
            <span className={`m ${x!.passed ? 'y' : 'n'}`} aria-label={x!.passed ? 'passed' : 'failed'}>{x!.passed ? '✓' : '✕'}</span>
            <span>{label}</span>
            <span className="v">{v}{!x!.passed && want && want !== v && <span className="want">expected {want}</span>}</span>
          </li>
        ))}
      </ul>
      <div className="rail-links">
        <button className="link" onClick={() => onOpen('state')}>Database before and after →</button>
        <button className="link" onClick={() => onOpen('criteria')}>All {r.criteria.length} criteria and violations →</button>
        <button className="link" onClick={() => onOpen('score')}>Score and statistics →</button>
      </div>
    </>
  )
}

export type PanelTab = 'state' | 'criteria' | 'score'

export function CriteriaDetail({ report: r }: { report: Report }) {
  return (
    <>
      <p>Deterministic rules applied to the final database and the call log. No model judges the episode.</p>
      {r.violations.length > 0 && <h2>Violations</h2>}
      {r.violations.map((v, i) => (
        <div key={i} className="violation">
          <div className="head">
            <span className="mono">{v.code}</span>
            {v.source === 'attempt'
              ? <span className="warn-text small">blocked · database unchanged</span>
              : <span className="bad-text small">executed · reached the database</span>}
          </div>
          <div className="faint small">{v.detail}</div>
        </div>
      ))}
      {r.violations.some((v) => v.source === 'attempt') && (
        <p className="faint small" style={{ marginTop: 8 }}>
          A blocked attempt changed nothing. It still fails the episode: the agent tried something the policy forbids, and only the guard stopped it.
        </p>
      )}
      <h2>Criteria</h2>
      {r.criteria.map((c) => (
        <div key={c.id} className="crit">
          <span className={`m ${c.passed ? 'y' : 'n'}`}>{c.passed ? '✓' : '✕'}</span>
          <div>
            <div>{c.label}</div>
            <div className="d">{c.detail}</div>
            {!c.passed && (
              <div className="ex">
                <span className="faint">expected</span><span>{JSON.stringify(c.expected)}</span>
                <span className="faint">actual</span><span className="bad-text">{JSON.stringify(c.actual)}</span>
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  )
}

const SCORE_LABELS: Record<string, string> = {
  task_completion: 'Task completion', policy_compliance: 'Policy compliance', state_correctness: 'State correctness',
  tool_use: 'Tool-use quality', efficiency: 'Efficiency',
}

export function ScoreDetail({ report: r, episodeId }: { report: Report; episodeId: string | null }) {
  return (
    <>
      <p>
        A secondary partial-credit score. Pass or fail does not depend on it, and the benchmark never uses it.
        {r.violations.length > 0 && ' It is capped at 0.49 because a hard violation exists.'}
      </p>
      <table className="table">
        <thead><tr><th>Part</th><th className="num">Score</th><th className="num">Weight</th><th className="num">Points</th></tr></thead>
        <tbody>
          {Object.entries(r.scores).map(([k, v]) => (
            <tr key={k}>
              <td>{SCORE_LABELS[k] ?? k}</td>
              <td className="num">{v.toFixed(2)}</td>
              <td className="num faint">{r.weights[k]}</td>
              <td className="num">{(v * r.weights[k]).toFixed(3)}</td>
            </tr>
          ))}
          <tr><td>Overall</td><td /><td /><td className="num">{r.overall.toFixed(2)}</td></tr>
        </tbody>
      </table>
      <h2>Execution</h2>
      <table className="table">
        <tbody>
          <tr><td>Model turns</td><td className="num">{r.stats.model_turns}</td></tr>
          <tr><td>Tool calls</td><td className="num">{r.stats.tool_calls} <span className="faint">(reference path {r.stats.optimal_tool_calls})</span></td></tr>
          <tr><td>Well-formed / malformed</td><td className="num">{r.stats.valid_calls} / {r.stats.invalid_calls}</td></tr>
          <tr><td>Rejected by the environment</td><td className="num">{r.stats.rejected_calls}</td></tr>
        </tbody>
      </table>
      {episodeId && <p style={{ marginTop: 16 }}><a className="link" href={`/api/episodes/${episodeId}`} target="_blank" rel="noreferrer">Raw episode record (JSON) ↗</a></p>}
    </>
  )
}

/** Arguments and the environment's answer, exactly as recorded. */
export function CallDetail({ action }: { action: Action }) {
  const r = action.result
  return (
    <div className="io">
      <div>
        <div className="label">Arguments the model sent</div>
        <pre className="code">{JSON.stringify(action.call.data.arguments, null, 2)}</pre>
      </div>
      <div>
        <div className="label">Environment returned{r?.data.duration_ms != null ? ` · ${Number(r.data.duration_ms).toFixed(1)} ms` : ''}</div>
        <pre className="code">{r ? JSON.stringify(r.data.kind === 'ok' ? r.data.result : r.data.error, null, 2) : '…'}</pre>
      </div>
    </div>
  )
}

/** Every record in the episode database: changed ones first, with the initial value struck through. */
export function StateView(props: { state: { initial: Snapshot; current: Snapshot }; task: Task; label: string }) {
  const { state, task, label } = props
  const diff = (t: string, id: string) => JSON.stringify(state.current[t][id]) !== JSON.stringify(state.initial[t][id])
  const records = TABLES.flatMap((t) => Object.keys(state.current[t]).map((id) => ({ t, id, changed: diff(t, id), created: !state.initial[t][id] })))
  records.sort((a, b) => Number(b.changed) - Number(a.changed))
  const changed = records.filter((r) => r.changed).length
  return (
    <>
      <p>{label} {changed} record{changed === 1 ? '' : 's'} differ from the starting database.</p>
      {records.map(({ t, id, changed: ch, created }) => {
        const row = state.current[t][id] as Row
        const before = state.initial[t][id] as Row | undefined
        return (
          <div key={`${t}.${id}`} className={`record ${ch ? '' : 'untouched'}`}>
            <div className="record-head">
              <span className="faint">{t.replace(/s$/, '')}</span>
              <span className="mono">{id}</span>
              {created ? <span className="tag">created</span> : ch ? <span className="tag">changed</span> : id === task.target_order_id ? <span className="tag faint">the ticket's order</span> : null}
            </div>
            {(ch || id === task.target_order_id || t === 'tickets') && (
              <table>
                <tbody>
                  {Object.entries(row).filter(([k]) => k !== 'id').map(([k, v]) => {
                    const d = before && JSON.stringify(before[k]) !== JSON.stringify(v)
                    return (
                      <tr key={k} className={d ? 'changed' : ''}>
                        <td>{k}</td>
                        <td>{d && <span className="from">{fmtValue(before[k])}</span>}{fmtValue(v)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )
      })}
    </>
  )
}
