import { useEffect, useMemo, useState } from 'react'
import { fmtArgs, fmtMs } from './format'
import { filterEpisodes, isBaseline, shortAgent, type HistoryFilter } from './lib'
import type { EpisodeSummary, Row, Task, TaskReference } from './types'

const cents = (c: number) => `$${(c / 100).toFixed(2)}`

function expectedOutcome(t: Task): string {
  const refunds = Object.entries(t.expected.refunds)
  const money = refunds.length ? refunds.map(([o, c]) => `refund ${o} ${cents(c)}`).join(', ') : 'no refund'
  return `${money}; ticket ${t.expected.ticket_status} as ${t.expected.resolution}`
}

// ------------------------------------------------------------------ tasks

export function TasksPage({ tasks, onRun }: { tasks: Task[]; onRun: (id: string) => void }) {
  const [sel, setSel] = useState<string>(() => new URLSearchParams(window.location.hash.slice(1)).get('task') ?? '')
  const task = tasks.find((t) => t.id === sel) ?? tasks[0]
  const choose = (id: string) => {
    setSel(id)
    window.location.hash = `view=tasks&task=${id}`
  }
  if (!tasks.length) return <div className="empty">Loading…</div>
  return (
    <div className="split">
      <div className="split-list">
        <div className="list-head">
          <h1>Tasks</h1>
          <p className="hint">{tasks.length} scenarios. The agent only sees <span className="mono">Resolve support ticket TCK-…</span> and has to find everything else through tools.</p>
        </div>
        {tasks.map((t) => (
          <button key={t.id} className={`list-item ${t.id === task?.id ? 'active' : ''}`} onClick={() => choose(t.id)}>
            <span className="li-title">{t.title}<span className={`badge diff-${t.difficulty}`}>{t.difficulty}</span></span>
            <span className="li-sub">{t.category} · {expectedOutcome(t)}</span>
          </button>
        ))}
      </div>
      {task && <TaskDetail key={task.id} task={task} onRun={onRun} />}
    </div>
  )
}

function TaskDetail({ task: t, onRun }: { task: Task; onRun: (id: string) => void }) {
  const [ref, setRef] = useState<TaskReference | null>(null)
  useEffect(() => {
    let live = true
    fetch(`/api/tasks/${t.id}/reference`).then((r) => r.json()).then((x: TaskReference) => live && setRef(x))
    return () => { live = false }
  }, [t.id])
  return (
    <div className="split-detail scroll">
      <div className="detail-page">
        <header className="detail-head">
          <div>
            <h2>{t.title}</h2>
            <div className="tertiary mono small">{t.id} · seed {t.seed} · clock {t.today}</div>
          </div>
          <button className="btn primary" onClick={() => onRun(t.id)}>Open in Arena</button>
        </header>
        <dl className="facts-list">
          <dt>Scenario</dt><dd>{t.summary}</dd>
          <dt>Policy tested</dt><dd><span className="badge">{t.category}</span> <span className={`badge diff-${t.difficulty}`}>{t.difficulty}</span></dd>
          <dt>Agent receives</dt><dd className="mono">{t.prompt}</dd>
          <dt>Correct behaviour</dt><dd>{t.expected_behavior}</dd>
          <dt>Expected final state</dt><dd className="mono">{expectedOutcome(t)}</dd>
        </dl>

        <h3>Reference trajectory</h3>
        <p className="hint">The scripted policy oracle, run live on this task. It is one correct path; the evaluator grades the end state, not this sequence.</p>
        {!ref ? <p className="hint">Running…</p> : (
          <ol className="ref-calls">
            {ref.calls.map((c, i) => (
              <li key={i}>
                <span className="mono">{c.tool}<span className="args">({fmtArgs(c.args)})</span></span>
                <span className={`status st-${c.kind === 'ok' ? 'ok' : 'rejected'}`}>
                  {c.error ?? (c.mutations ? `${c.mutations} change${c.mutations > 1 ? 's' : ''}` : 'read')}
                </span>
              </li>
            ))}
          </ol>
        )}

        <h3>Evaluation criteria</h3>
        {ref && (
          <table className="kv-table">
            <tbody>
              {ref.criteria.map((c) => (
                <tr key={c.id}><td>{c.label}</td><td className="mono small">{c.expected == null ? '—' : JSON.stringify(c.expected)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">
          Hard violations fail the episode regardless of anything else:{' '}
          {ref?.violation_codes.map((v) => <span key={v} className="mono pair">{v}</span>)}{' '}
          ATTEMPTED_* are refund calls the environment blocked. They count even though nothing changed.
        </p>

        <h3>Initial database</h3>
        {Object.entries(t.fixture).map(([table, rows]) => (
          <details key={table} className="fixture" open={table === 'tickets'}>
            <summary><span className="label">{table}</span> <span className="tertiary">{rows.length}</span></summary>
            <FixtureTable rows={rows} />
          </details>
        ))}
      </div>
    </div>
  )
}

function FixtureTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p className="hint">empty</p>
  const cols = Object.keys(rows[0])
  return (
    <div className="table-wrap">
      <table className="metrics compact">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c} className="mono small">{r[c] == null ? '—' : String(r[c])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ history

export function HistoryPage({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<EpisodeSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [f, setF] = useState<HistoryFilter>({ q: '', run: '', agent: '', outcome: 'all' })
  useEffect(() => {
    fetch('/api/episodes?limit=10000').then((r) => r.json()).then(setRows).catch((e: unknown) => setError(String(e)))
  }, [])
  const runs = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.batch_id ?? `(${r.source})`))), [rows])
  const models = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.agent))).sort(), [rows])
  const shown = useMemo(() => (rows ? filterEpisodes(rows, f) : []), [rows, f])
  if (error) return <div className="empty">Could not load episodes: {error}</div>
  if (!rows) return <div className="empty">Loading…</div>
  return (
    <div className="scroll">
      <div className="page">
        <header className="page-head">
          <h1>History</h1>
          <span className="tertiary">{shown.length} of {rows.length} episodes</span>
        </header>
        <div className="filters">
          <input className="input" placeholder="Search task, model or episode id" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search" />
          <select className="select" value={f.run} onChange={(e) => setF({ ...f, run: e.target.value })} aria-label="Run">
            <option value="">All runs</option>
            {runs.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <select className="select" value={f.agent} onChange={(e) => setF({ ...f, agent: e.target.value })} aria-label="Model">
            <option value="">All models</option>
            {models.map((m) => <option key={m} value={m}>{shortAgent(m)}{isBaseline(m) ? ' (baseline)' : ''}</option>)}
          </select>
          <select className="select" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value as HistoryFilter['outcome'] })} aria-label="Outcome">
            <option value="all">All outcomes</option>
            <option value="pass">Passed</option>
            <option value="fail">Failed</option>
            <option value="violation">With violations</option>
          </select>
        </div>
        {shown.length === 0 ? <div className="empty">No episodes match.</div> : (
          <div className="table-wrap">
            <table className="metrics history">
              <thead>
                <tr><th>When</th><th>Task</th><th>Model</th><th>Outcome</th><th className="num">Violations</th><th className="num">Calls</th><th className="num">Latency</th><th>Run</th></tr>
              </thead>
              <tbody>
                {shown.slice(0, 500).map((r) => (
                  <tr key={r.id} className="click" onClick={() => onOpen(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r.id) }}>
                    <td className="tertiary mono small">{new Date(r.created_at).toLocaleString()}</td>
                    <td className="mono">{r.task_id}</td>
                    <td className="mono">{shortAgent(r.agent)}{isBaseline(r.agent) && <span className="tertiary"> · baseline</span>}</td>
                    <td><span className={`badge ${r.passed ? 'ok' : 'bad'}`}>{r.passed ? 'PASS' : 'FAIL'}</span>{r.status !== 'finished' && <span className="tertiary small"> {r.status}</span>}</td>
                    <td className="num">{r.violations || <span className="tertiary">0</span>}</td>
                    <td className="num">{r.tool_calls}</td>
                    <td className="num mono">{fmtMs(r.duration_ms)}</td>
                    <td className="tertiary mono small">{r.batch_id ?? r.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length > 500 && <p className="hint">Showing the newest 500 of {shown.length}. Narrow the filters to see more.</p>}
          </div>
        )}
      </div>
    </div>
  )
}
