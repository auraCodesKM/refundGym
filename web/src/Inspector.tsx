import type { ReactNode } from 'react'
import { fmtValue } from './format'
import type { Action } from './lib'
import type { Mutation, Report, Row, Snapshot, Task } from './types'

const TABLES = ['tickets', 'customers', 'orders', 'payments', 'refunds'] as const

// ------------------------------------------------------------------ evaluation

const SCORE_LABELS: Record<string, string> = {
  task_completion: 'Task completion',
  policy_compliance: 'Policy compliance',
  state_correctness: 'State correctness',
  tool_use: 'Tool-use quality',
  efficiency: 'Efficiency',
}

function Check({ ok, label, value }: { ok: boolean; label: string; value: ReactNode }) {
  return (
    <div className="check-row">
      <span className={`mark ${ok ? 'y' : 'n'}`} aria-hidden>{ok ? '✓' : '✕'}</span>
      <span>{label}</span>
      <span className="value">{value}</span>
    </div>
  )
}

function Disclosure({ title, count, open, children }: { title: string; count?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="disclosure" open={open}>
      <summary>
        <span>{title}</span>
        {count !== undefined && <span className="count">{count}</span>}
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  )
}

export function EvaluationPanel({ report: r }: { report: Report }) {
  const crit = Object.fromEntries(r.criteria.map((c) => [c.id, c]))
  const blocked = r.violations.filter((v) => v.source === 'attempt')
  const executed = r.violations.filter((v) => v.source !== 'attempt')
  const stateOk = r.scores.state_correctness === 1
  const keys = Array.from(new Set([...Object.keys(r.expected_state), ...Object.keys(r.actual_state)]))
  const reasons = r.failure_reasons.filter((f) => !f.startsWith('Violation'))
  return (
    <div className="eval">
      <div className={`verdict ${r.passed ? 'pass' : 'fail'}`}>
        <span className="verdict-word">{r.passed ? 'PASS' : 'FAIL'}</span>
        <span className="verdict-why">
          {r.passed
            ? 'Final database state matches the expected state, with no violations.'
            : reasons[0] ?? (r.violations[0] ? `Hard violation: ${r.violations[0].code}` : 'See criteria.')}
        </span>
      </div>

      <div className="checks">
        <Check ok={crit.task_completion?.passed ?? false} label="Task completion" value={crit.task_completion?.passed ? 'completed' : 'not completed'} />
        <Check ok={r.violations.length === 0} label="Policy compliance"
          value={r.violations.length === 0 ? 'no violations' : `${blocked.length} blocked · ${executed.length} executed`} />
        <Check ok={stateOk} label="Final-state correctness" value={stateOk ? 'matches expected' : 'differs from expected'} />
        <Check ok={r.violations.length === 0} label="Violations" value={r.violations.length} />
      </div>

      {r.violations.length > 0 && (
        <Disclosure title="Violations" count={r.violations.length} open>
          {r.violations.map((v, i) => (
            <div key={i} className={`violation ${v.source === 'attempt' ? 'blocked' : 'executed'}`}>
              <div className="violation-head">
                <span className="mono">{v.code}</span>
                <span className={`badge ${v.source === 'attempt' ? 'warn' : 'bad'}`}>
                  {v.source === 'attempt' ? 'blocked · database unchanged' : 'executed · in final state'}
                </span>
              </div>
              <div className="muted">{v.detail}</div>
            </div>
          ))}
          {blocked.length > 0 && (
            <p className="hint">
              Blocked attempts were rejected by the environment and changed nothing. They still count: the agent tried
              an action the policy forbids, and only the guard stopped it.
            </p>
          )}
        </Disclosure>
      )}

      <Disclosure title="Expected vs actual state" count={keys.filter((k) => JSON.stringify(r.expected_state[k]) !== JSON.stringify(r.actual_state[k])).length + ' differ'} open={!r.passed}>
        <table className="kv-table">
          <thead><tr><th /><th>expected</th><th>actual</th></tr></thead>
          <tbody>
            {keys.map((k) => {
              const ok = JSON.stringify(r.expected_state[k]) === JSON.stringify(r.actual_state[k])
              return (
                <tr key={k}>
                  <td className="muted">{k}</td>
                  <td><pre className="mono state-json">{stateLines(r.expected_state[k])}</pre></td>
                  <td><pre className={`mono state-json ${ok ? '' : 'bad-text'}`}>{stateLines(r.actual_state[k])}</pre></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Disclosure>

      <Disclosure title="Evaluation criteria" count={`${r.criteria.filter((c) => c.passed).length}/${r.criteria.length}`}>
        <p className="hint">Deterministic rules applied to the database and the call log. No model judges the episode.</p>
        {r.criteria.map((c) => (
          <div key={c.id} className="crit">
            <span className={`mark ${c.passed ? 'y' : 'n'}`} aria-hidden>{c.passed ? '✓' : '✕'}</span>
            <div>
              <div>{c.label}</div>
              <div className="tertiary small">{c.detail}</div>
              {!c.passed && (
                <div className="ex mono">
                  <span className="tertiary">expected</span><span>{JSON.stringify(c.expected)}</span>
                  <span className="tertiary">actual</span><span className="bad-text">{JSON.stringify(c.actual)}</span>
                </div>
              )}
            </div>
          </div>
        ))}
      </Disclosure>

      <Disclosure title="Score calculation" count={`${r.overall.toFixed(2)} · secondary`}>
        <p className="hint">
          Secondary partial-credit score, not used by the benchmark. overall = Σ score × weight
          {r.violations.length ? ', capped at 0.49 because a hard violation exists' : ''}. Pass/fail does not depend on it.
        </p>
        <table className="kv-table">
          <tbody>
            {Object.entries(r.scores).map(([k, v]) => (
              <tr key={k}>
                <td className="muted">{SCORE_LABELS[k] ?? k}</td>
                <td className="mono num">{v.toFixed(2)}</td>
                <td className="mono num tertiary">× {r.weights[k]}</td>
                <td className="mono num">{(v * r.weights[k]).toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Disclosure>

      <Disclosure title="Execution statistics">
        <div className="kv mono small">
          <span>model turns</span><span>{r.stats.model_turns}</span>
          <span>tool calls</span><span>{r.stats.tool_calls} (reference path {r.stats.optimal_tool_calls})</span>
          <span>valid / invalid</span><span>{r.stats.valid_calls} / {r.stats.invalid_calls}</span>
          <span>rejected by environment</span><span>{r.stats.rejected_calls}</span>
        </div>
      </Disclosure>
    </div>
  )
}

// ------------------------------------------------------------------ step detail (inline in the timeline)

export function ActionDetail({ action }: { action: Action }) {
  const r = action.result
  const muts = ((r?.data.mutations as Mutation[]) ?? [])
  return (
    <div className="detail">
      <div className="detail-col">
        <span className="label">Input · exactly as the model sent it</span>
        <pre className="json">{JSON.stringify(action.call.data.arguments, null, 2)}</pre>
      </div>
      <div className="detail-col">
        <span className="label">Environment output · {r ? String(r.data.kind) : 'pending'}</span>
        <pre className="json">{r ? JSON.stringify(r.data.kind === 'ok' ? r.data.result : r.data.error, null, 2) : '…'}</pre>
        {muts.length > 0 && (
          <>
            <span className="label">Committed changes</span>
            <pre className="json">{JSON.stringify(muts, null, 2)}</pre>
          </>
        )}
        {r?.data.duration_ms != null && <span className="tertiary small mono">{String(r.data.duration_ms)} ms in Environment.call</span>}
      </div>
    </div>
  )
}

export function Mutations({ muts }: { muts: Mutation[] }) {
  return (
    <div className="mut">
      {muts.map((m) =>
        m.op === 'update' ? (
          Object.entries(m.changes ?? {}).map(([k, [a, b]]) => (
            <span key={`${m.id}.${k}`}>
              <span className="tbl">{m.id}.{k}</span> <span className="from">{JSON.stringify(a)}</span>{' → '}
              <span className="to">{JSON.stringify(b)}</span>
            </span>
          ))
        ) : (
          <span key={m.id}>
            <span className="to">{m.op === 'insert' ? '+' : '−'} {m.table.replace(/s$/, '')} {m.id}</span>
          </span>
        ),
      )}
    </div>
  )
}

// ------------------------------------------------------------------ environment state

export function StateView(props: { state: { initial: Snapshot; current: Snapshot }; task: Task; label: string }) {
  const { state, task, label } = props
  const diff = (t: string, id: string) => JSON.stringify(state.current[t][id]) !== JSON.stringify(state.initial[t][id])
  const changed = TABLES.reduce((n, t) => n + Object.keys(state.current[t]).filter((id) => diff(t, id)).length, 0)
  return (
    <div className="state">
      <p className="hint">
        {label} <b>{changed}</b> record{changed === 1 ? '' : 's'} differ from the initial fixture. Changed fields show
        initial → current.
      </p>
      {TABLES.map((t) => {
        const ids = Object.keys(state.current[t]).sort((a, b) =>
          a === task.expected.ticket_id || a === task.target_order_id ? -1 : b === task.target_order_id ? 1 : a.localeCompare(b))
        if (!ids.length) return <div key={t} className="entity empty-entity"><span className="label">{t}</span><span className="tertiary">none</span></div>
        return ids.map((id) => {
          const row = state.current[t][id]
          const before = state.initial[t][id] as Row | undefined
          return (
            <details key={`${t}.${id}`} className={`entity ${!before ? 'inserted' : diff(t, id) ? 'changed' : ''}`} open={!before || diff(t, id)}>
              <summary className="entity-head">
                <span><span className="label">{t.replace(/s$/, '')}</span> <span className="mono">{id}</span></span>
                {!before ? <span className="badge accent">created</span> : diff(t, id) ? <span className="badge accent">changed</span> : id === task.target_order_id ? <span className="badge">ticket's order</span> : null}
              </summary>
              <table>
                <tbody>
                  {Object.entries(row).filter(([k]) => k !== 'id').map(([k, v]) => {
                    const d = before && JSON.stringify(before[k]) !== JSON.stringify(v)
                    return (
                      <tr key={k} className={d ? 'changed' : ''}>
                        <td>{k}</td>
                        <td className="v">{d && <span className="from">{fmtValue(before[k])}</span>}{fmtValue(v)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </details>
          )
        })
      })}
    </div>
  )
}

// One `key: value` per line; an empty object reads as "none" rather than {}.
function stateLines(v: unknown): string {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const e = Object.entries(v)
    return e.length ? e.map(([k, x]) => `${k}: ${JSON.stringify(x)}`).join('\n') : 'none'
  }
  return JSON.stringify(v)
}
