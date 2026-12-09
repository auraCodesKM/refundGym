import { useEffect, useMemo, useState } from 'react'
import { fmtMs } from './format'
import { cents, describeIntent, filterEpisodes, groupByRun, shortAgent, type HistoryFilter } from './lib'
import type { EpisodeSummary, Row, Task, TaskReference } from './types'

function expectedOutcome(t: Task): string {
  const refunds = Object.entries(t.expected.refunds)
  const money = refunds.length ? refunds.map(([o, c]) => `refund ${cents(c)} on ${o}`).join(', ') : 'no refund'
  return `${money[0].toUpperCase()}${money.slice(1)}; ticket ${t.expected.ticket_status} as ${t.expected.resolution}.`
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
    <div className="tasks">
      <nav className="task-list" aria-label="Tasks">
        <div className="head">
          <h1>Tasks</h1>
          <p>{tasks.length} support tickets. Each starts from its own small database.</p>
        </div>
        {tasks.map((t) => (
          <button key={t.id} className={`task-item ${t.id === task?.id ? 'on' : ''}`} onClick={() => choose(t.id)}>
            <span className="t"><span>{t.title}</span><span className="faint">{t.difficulty}</span></span>
            <span className="s">{t.category}</span>
          </button>
        ))}
      </nav>
      {task && <TaskSpec key={task.id} task={task} onRun={onRun} />}
    </div>
  )
}

function TaskSpec({ task: t, onRun }: { task: Task; onRun: (id: string) => void }) {
  const [ref, setRef] = useState<TaskReference | null>(null)
  useEffect(() => {
    let live = true
    fetch(`/api/tasks/${t.id}/reference`).then((r) => r.json()).then((x: TaskReference) => live && setRef(x))
    return () => { live = false }
  }, [t.id])
  return (
    <article className="spec">
      <div className="spec-top">
        <div>
          <h1>{t.title}</h1>
          <p className="lede">{t.summary}</p>
        </div>
        <button className="btn primary" onClick={() => onRun(t.id)}>Run in Arena</button>
      </div>

      <dl className="spec-grid">
        <dt>The agent receives</dt><dd className="mono">{t.prompt}</dd>
        <dt>It should</dt><dd>{t.expected_behavior}</dd>
        <dt>The evaluator expects</dt><dd>{expectedOutcome(t)}</dd>
        <dt>Tests</dt><dd className="dim">{t.category} · {t.difficulty}</dd>
      </dl>

      <h2>One correct path</h2>
      <p className="sub">The scripted oracle (a script, not an LLM), run live on this task. Any path that ends in the expected state with no violation also passes.</p>
      {!ref ? <p className="faint">Running…</p> : (
        <ol className="ref">
          {ref.calls.map((c, i) => (
            <li key={i}>
              <span className="n">{i + 1}</span>
              <span className="sig">{describeIntent(c.tool, c.args)}<span className="fn">{c.tool}</span></span>
              <span className={`r ${c.error ? 'warn-text' : ''}`}>{c.error ?? (c.mutations ? `changed ${c.mutations}` : 'read')}</span>
            </li>
          ))}
        </ol>
      )}

      <div style={{ marginTop: 32 }}>
        <details className="more">
          <summary>Criteria and hard violations{ref && <span className="faint">{ref.criteria.length} criteria</span>}</summary>
          <div className="body">
            {ref && (
              <table className="table">
                <tbody>
                  {ref.criteria.map((c) => (
                    <tr key={c.id}><td>{c.label}</td><td className="mono dim" style={{ overflowWrap: 'anywhere' }}>{c.expected == null ? '—' : JSON.stringify(c.expected)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <p style={{ marginTop: 16 }}>
              Any of these fails the episode, whatever else went right. Codes starting with ATTEMPTED_ are refunds the environment
              blocked; they count even though nothing changed.
            </p>
            <div className="code-list">{ref?.violation_codes.map((v) => <span key={v}>{v}</span>)}</div>
          </div>
        </details>
        <details className="more">
          <summary>Starting database<span className="faint">{Object.values(t.fixture).reduce((n, r) => n + r.length, 0)} records · seed {t.seed} · clock {t.today}</span></summary>
          <div className="body">
            {Object.entries(t.fixture).map(([table, rows]) => (
              <div key={table} style={{ marginBottom: 20 }}>
                <div className="label" style={{ marginBottom: 6 }}>{table}</div>
                <FixtureTable rows={rows} />
              </div>
            ))}
          </div>
        </details>
      </div>
    </article>
  )
}

function FixtureTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p className="faint">empty</p>
  const cols = Object.keys(rows[0])
  return (
    <div className="scroll-x">
      <table className="table">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c} className="mono" style={{ whiteSpace: 'nowrap' }}>{r[c] == null ? '—' : String(r[c])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ history

const OUTCOMES: [HistoryFilter['outcome'], string][] = [['all', 'All'], ['pass', 'Passed'], ['fail', 'Failed'], ['violation', 'Violations']]
const KINDS: [HistoryFilter['kind'], string][] = [['llm', 'Models'], ['baseline', 'Baselines'], ['all', 'Both']]
const GROUP_ROWS = 25
const runLabel = (run: string) => (run.startsWith('(') ? `Single ${run.slice(1, -1)} episodes, not part of a run` : run)

const when = (iso: string) => {
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function HistoryPage({ tasks, onOpen }: { tasks: Task[]; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<EpisodeSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [f, setF] = useState<HistoryFilter>({ q: '', run: '', agent: '', outcome: 'all', kind: 'llm' })
  const [full, setFull] = useState<Set<string>>(new Set()) // runs expanded past the first rows
  useEffect(() => {
    fetch('/api/episodes?limit=10000').then((r) => r.json()).then(setRows).catch((e: unknown) => setError(String(e)))
  }, [])
  const title = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t.title])), [tasks])
  const runs = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.batch_id ?? `(${r.source})`))), [rows])
  const models = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.agent))).sort(), [rows])
  const shown = useMemo(() => (rows ? filterEpisodes(rows, f) : []), [rows, f])
  if (error) return <div className="empty">Could not load episodes: {error}</div>
  if (!rows) return <div className="empty">Loading…</div>
  return (
    <div className="page">
      <h1>History</h1>
      <div className="toolbar">
        <input className="input" placeholder="Search task, model or episode id" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search" />
        <div className="seg" role="group" aria-label="Agent kind">
          {KINDS.map(([v, l]) => <button key={v} className={f.kind === v ? 'on' : ''} onClick={() => setF({ ...f, kind: v, agent: '' })}>{l}</button>)}
        </div>
        <div className="seg" role="group" aria-label="Outcome">
          {OUTCOMES.map(([v, l]) => <button key={v} className={f.outcome === v ? 'on' : ''} onClick={() => setF({ ...f, outcome: v })}>{l}</button>)}
        </div>
        <select className="select" value={f.agent} onChange={(e) => setF({ ...f, agent: e.target.value })} aria-label="Model">
          <option value="">{f.kind === 'baseline' ? 'All baselines' : f.kind === 'llm' ? 'All models' : 'All agents'}</option>
          {models.filter((m) => f.kind === 'all' || (f.kind === 'llm') === !m.startsWith('scripted:')).map((m) => <option key={m} value={m}>{shortAgent(m)}</option>)}
        </select>
        <select className="select" value={f.run} onChange={(e) => setF({ ...f, run: e.target.value })} aria-label="Run">
          <option value="">All runs</option>
          {runs.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <span className="count">{shown.length} of {rows.length}</span>
      </div>
      {shown.length === 0 ? (
        <div className="empty notice">
          <p>No episodes match these filters.</p>
          <button className="link" onClick={() => setF({ q: '', run: '', agent: '', outcome: 'all', kind: 'all' })}>Clear filters</button>
        </div>
      ) : (
        <div className="scroll-x">
          <table className="table history">
            <thead>
              <tr><th>Outcome</th><th>Task</th><th>Model</th><th className="num">Violations</th><th className="num">Calls</th><th className="num">Time</th><th className="num">When</th></tr>
            </thead>
            {groupByRun(shown).map((g) => (
              <tbody key={g.run}>
                <tr className="group">
                  <th colSpan={7}><span className={g.run.startsWith('(') ? '' : 'mono'}>{runLabel(g.run)}</span><span className="faint"> · {g.passed} of {g.rows.length} passed</span></th>
                </tr>
                {(full.has(g.run) ? g.rows : g.rows.slice(0, GROUP_ROWS)).map((r) => (
                  <tr key={r.id} className="click" onClick={() => onOpen(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r.id) }}>
                    <td>
                      <span className={`status ${r.passed ? 'pass' : 'fail'}`}>{r.passed ? 'Passed' : 'Failed'}</span>
                      {r.status !== 'finished' && <span className="faint small"> · {r.status.replace('_', ' ')}</span>}
                    </td>
                    <td className="task">{title[r.task_id] ?? r.task_id}</td>
                    <td className="mono">{shortAgent(r.agent)}{!r.is_llm && <span className="faint"> · script</span>}</td>
                    <td className="num">{r.violations ? <span className="warn-text">{r.violations}</span> : ''}</td>
                    <td className="num">{r.tool_calls}</td>
                    <td className="num">{fmtMs(r.duration_ms)}</td>
                    <td className="num faint">{when(r.created_at)}</td>
                  </tr>
                ))}
                {g.rows.length > GROUP_ROWS && !full.has(g.run) && (
                  <tr><td colSpan={7}><button className="link" onClick={() => setFull(new Set(full).add(g.run))}>Show all {g.rows.length} episodes of {runLabel(g.run)}</button></td></tr>
                )}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  )
}
