import { fmtArgs } from './format'
import type { EpisodeEvent, Mutation, Report, Row, Snapshot, Task } from './types'

const TABLES = ['tickets', 'customers', 'orders', 'payments', 'refunds'] as const

export function StateView(props: {
  state: { initial: Snapshot; current: Snapshot }
  task: Task
  atSeq: number | null
  live: boolean
}) {
  const { state, task, atSeq, live } = props
  const changed = TABLES.reduce(
    (n, t) =>
      n +
      Object.keys(state.current[t]).filter(
        (id) => JSON.stringify(state.current[t][id]) !== JSON.stringify(state.initial[t][id]),
      ).length,
    0,
  )
  return (
    <>
      <div className="note">
        {atSeq === null ? (live ? 'Live state, updated as tools commit.' : 'State at end of episode.') : `State as of event #${atSeq}.`}{' '}
        <b>{changed}</b> record{changed === 1 ? '' : 's'} differ from the initial fixture. Changed fields show{' '}
        <span style={{ textDecoration: 'line-through' }}>initial</span> → current.
      </div>
      {TABLES.map((t) => {
        const ids = Object.keys(state.current[t]).sort((a, b) =>
          a === task.expected.ticket_id || a === task.target_order_id ? -1 : b === task.target_order_id ? 1 : a.localeCompare(b),
        )
        if (!ids.length)
          return (
            <div key={t} className="entity">
              <div className="entity-head"><span className="label">{t}</span><span className="tertiary">none</span></div>
            </div>
          )
        return ids.map((id) => {
          const row = state.current[t][id]
          const before = state.initial[t][id] as Row | undefined
          return (
            <div key={`${t}.${id}`} className={`entity ${before ? '' : 'inserted'}`}>
              <div className="entity-head">
                <span><span className="label">{t.replace(/s$/, '')}</span> <span className="mono">{id}</span></span>
                {!before ? <span className="badge accent">created</span> : id === task.target_order_id ? <span className="badge">ticket's order</span> : null}
              </div>
              <table>
                <tbody>
                  {Object.entries(row).filter(([k]) => k !== 'id').map(([k, v]) => {
                    const diff = before && JSON.stringify(before[k]) !== JSON.stringify(v)
                    return (
                      <tr key={k} className={diff ? 'changed' : ''}>
                        <td>{k}</td>
                        <td className="v">
                          {diff && <span className="from">{fmt(before[k])}</span>}
                          {fmt(v)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        })
      })}
    </>
  )
}

function fmt(v: unknown) {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return v.length > 140 ? v.slice(0, 140) + '…' : v
  return JSON.stringify(v)
}

export function StepDetail({ ev, events }: { ev?: EpisodeEvent; events: EpisodeEvent[] }) {
  if (!ev) return <div className="empty">Select a step in the trajectory to inspect its exact input and output.</div>
  const pairCall =
    ev.type === 'tool_result' ? events.find((e) => e.seq === ev.seq - 1 && e.type === 'tool_call') : undefined
  const pairResult =
    ev.type === 'tool_call' ? events.find((e) => e.seq === ev.seq + 1 && e.type === 'tool_result') : undefined
  const call = ev.type === 'tool_call' ? ev : pairCall
  const result = ev.type === 'tool_result' ? ev : pairResult
  return (
    <>
      <div className="kv mono" style={{ fontSize: 11.5 }}>
        <span>event</span><span>#{ev.seq} · {ev.type}</span>
        <span>turn</span><span>{ev.step}</span>
        <span>at</span><span>{ev.t_ms} ms</span>
      </div>
      {call || result ? (
        <>
          {call && (
            <div className="field">
              <span className="label">Input · {String(call.data.tool)}</span>
              <div className="mono muted">{String(call.data.tool)}({fmtArgs(call.data.arguments)})</div>
              <pre className="json">{JSON.stringify(call.data.arguments, null, 2)}</pre>
            </div>
          )}
          {result && (
            <div className="field">
              <span className="label">Output · {String(result.data.kind)}</span>
              <pre className="json">
                {JSON.stringify(result.data.kind === 'ok' ? result.data.result : result.data.error, null, 2)}
              </pre>
            </div>
          )}
          {result && ((result.data.mutations as Mutation[]) ?? []).length > 0 && (
            <div className="field">
              <span className="label">Committed state changes</span>
              <Mutations muts={result.data.mutations as Mutation[]} />
              <pre className="json">{JSON.stringify(result.data.mutations, null, 2)}</pre>
            </div>
          )}
        </>
      ) : ev.type === 'task' ? (
        <>
          <div className="field">
            <span className="label">Prompt</span>
            <pre className="json">{String(ev.data.prompt)}</pre>
          </div>
          <div className="field">
            <span className="label">Tool schemas sent to the model</span>
            <pre className="json">{JSON.stringify(ev.data.tool_schemas, null, 2)}</pre>
          </div>
        </>
      ) : (
        <div className="field">
          <span className="label">
            {ev.type === 'decision' ? 'Raw model output (content + tool calls). No hidden reasoning is shown or invented.' : 'Data'}
          </span>
          <pre className="json">{JSON.stringify(ev.data, null, 2)}</pre>
        </div>
      )}
    </>
  )
}

const SCORE_LABELS: Record<string, string> = {
  task_completion: 'Task completion',
  policy_compliance: 'Policy compliance',
  state_correctness: 'State correctness',
  tool_use: 'Tool-use quality',
  efficiency: 'Efficiency',
}

export function ReportView({ report: r }: { report: Report }) {
  const keys = Array.from(new Set([...Object.keys(r.expected_state), ...Object.keys(r.actual_state)]))
  return (
    <>
      <div className={`verdict ${r.passed ? 'pass' : 'fail'}`}>
        <span className={`badge ${r.passed ? 'ok' : 'bad'}`} style={{ fontSize: 13, padding: '3px 10px' }}>
          {r.passed ? 'PASS' : 'FAIL'}
        </span>
        <div>
          <div className="big">{r.overall.toFixed(2)}</div>
          <div className="tertiary" style={{ fontSize: 11 }}>weighted score{r.violations.length ? ', capped at 0.49 by violation' : ''}</div>
        </div>
      </div>

      {r.violations.length > 0 && (
        <div className="field">
          <span className="label">Hard policy violations</span>
          {r.violations.map((v, i) => (
            <div key={i} className="violation">
              <b>{v.code}</b> <span className="tertiary">({v.source === 'attempt' ? 'blocked attempt' : 'in final state'})</span>
              <div className="muted" style={{ marginTop: 2 }}>{v.detail}</div>
            </div>
          ))}
        </div>
      )}

      {r.failure_reasons.some((f) => !f.startsWith('Violation')) && (
        <div className="field">
          <span className="label">Why it failed</span>
          {r.failure_reasons.filter((f) => !f.startsWith('Violation')).map((f, i) => <div key={i} className="muted">· {f}</div>)}
        </div>
      )}

      <div className="field">
        <span className="label">Expected vs actual final state</span>
        {keys.map((k) => {
          const ok = JSON.stringify(r.expected_state[k]) === JSON.stringify(r.actual_state[k])
          return (
            <div key={k} className="entity">
              <div className="entity-head">
                <span className="label">{k}</span>
                <span className={`badge ${ok ? 'ok' : 'bad'}`}>{ok ? 'match' : 'mismatch'}</span>
              </div>
              <table>
                <tbody>
                  <tr><td>expected</td><td className="v">{JSON.stringify(r.expected_state[k])}</td></tr>
                  <tr className={ok ? '' : 'changed'}>
                    <td>actual</td>
                    <td className="v" style={{ color: ok ? undefined : 'var(--bad)' }}>{JSON.stringify(r.actual_state[k])}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )
        })}
      </div>

      <div className="field">
        <span className="label">Scores × weights</span>
        <div className="scores">
          {Object.entries(r.scores).map(([k, v]) => (
            <div key={k} className="score-row">
              <span className="muted">{SCORE_LABELS[k] ?? k}</span>
              <div className={`bar ${v === 1 ? 'full' : v === 0 ? 'zero' : ''}`}><i style={{ width: `${v * 100}%` }} /></div>
              <span className="mono num">{v.toFixed(2)}</span>
              <span className="mono tertiary num">×{r.weights[k]}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="label">Criteria</span>
        <div>
          {r.criteria.map((c) => (
            <div key={c.id} className="crit">
              <span className={`check ${c.passed ? 'y' : 'n'}`}>{c.passed ? '✓' : '✕'}</span>
              <div>
                <div>{c.label}</div>
                <div className="tertiary" style={{ fontSize: 12 }}>{c.detail}</div>
                {!c.passed && (
                  <div className="ex mono">
                    <span className="tertiary">expected</span><span>{JSON.stringify(c.expected)}</span>
                    <span className="tertiary">actual</span><span style={{ color: 'var(--bad)' }}>{JSON.stringify(c.actual)}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="label">Execution statistics</span>
        <div className="kv mono" style={{ fontSize: 11.5 }}>
          <span>model turns</span><span>{r.stats.model_turns}</span>
          <span>tool calls</span><span>{r.stats.tool_calls} (optimal {r.stats.optimal_tool_calls})</span>
          <span>valid</span><span>{r.stats.valid_calls}</span>
          <span>invalid</span><span>{r.stats.invalid_calls}</span>
          <span>rejected by env</span><span>{r.stats.rejected_calls}</span>
        </div>
      </div>
    </>
  )
}

export function Mutations({ muts }: { muts: Mutation[] }) {
  return (
    <div className="mut">
      {muts.map((m) =>
        m.op === 'update' ? (
          Object.entries(m.changes ?? {}).map(([k, [a, b]]) => (
            <span key={`${m.id}.${k}`}>
              <span className="tbl">{m.table}.{m.id}.{k}</span> <span className="from">{JSON.stringify(a)}</span>{' '}
              <span className="to">{JSON.stringify(b)}</span>
            </span>
          ))
        ) : (
          <span key={m.id}>
            <span className="tbl">{m.op}</span> <span className="to">{m.table}.{m.id}</span>
          </span>
        ),
      )}
    </div>
  )
}
