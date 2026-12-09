import { useEffect, useState } from 'react'
import type { BenchAgent, EpisodeSummary, Task } from './types'

const cents = (c: number) => `$${(c / 100).toFixed(2)}`

export function TasksPage({ tasks, onRun }: { tasks: Task[]; onRun: (id: string) => void }) {
  return (
    <div className="scroll">
      <div className="page-pad">
        <h1 className="page-title">Task library</h1>
        <div className="note">
          Each task is a fixed database fixture, an environment clock ({tasks[0]?.today}), a seed and an expected end
          state. The agent only sees <span className="mono">Resolve support ticket TCK-…</span> and must discover
          everything else through tools.
        </div>
        <table className="grid-table">
          <thead>
            <tr>
              <th>Task</th><th>Category</th><th>Difficulty</th><th>Expected end state</th><th>Correct behavior</th><th></th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td>
                  <div style={{ fontWeight: 500 }}>{t.title}</div>
                  <div className="tertiary mono" style={{ fontSize: 11 }}>{t.id}</div>
                  <div className="muted" style={{ marginTop: 4 }}>{t.summary}</div>
                </td>
                <td><span className="badge">{t.category}</span></td>
                <td className="muted">{t.difficulty}</td>
                <td className="mono" style={{ fontSize: 11.5 }}>
                  <div>refunds: {Object.keys(t.expected.refunds).length
                    ? Object.entries(t.expected.refunds).map(([o, c]) => `${o} ${cents(c)}`).join(', ')
                    : 'none'}</div>
                  <div>{t.expected.ticket_id}: {t.expected.ticket_status}/{t.expected.resolution}</div>
                </td>
                <td className="muted" style={{ maxWidth: 340 }}>{t.expected_behavior}</td>
                <td><button className="btn" onClick={() => onRun(t.id)}>Open in Arena</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function BenchmarkPage({ tasks }: { tasks: Task[] }) {
  const [data, setData] = useState<{ agents: BenchAgent[] } | null>(null)
  useEffect(() => {
    fetch('/api/benchmark').then((r) => r.json()).then(setData)
  }, [])
  if (!data) return <div className="empty">Loading…</div>
  const llms = data.agents.filter((a) => a.is_llm)
  return (
    <div className="scroll">
      <div className="page-pad">
        <h1 className="page-title">Benchmark comparison</h1>
        <div className="note">
          Measured results only, aggregated from stored benchmark episodes (<span className="mono">refundgym bench</span>).
          Same tasks, fixtures, tool schemas, system prompt and evaluator for every agent; temperature 0, seed = task seed
          + repeat index. <b>Sample sizes are small</b> ({tasks.length} tasks × few repeats), so differences of one or two
          episodes are not meaningful. No confidence intervals are shown because the samples cannot support them.
          {llms.length < 2 && <> <b>Fewer than two LLMs have benchmark results, so there is no model comparison yet.</b></>}
        </div>
        {data.agents.length === 0 ? (
          <div className="empty">No benchmark episodes stored. Run <span className="mono">uv run refundgym bench …</span>.</div>
        ) : (
          <>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Agent</th><th className="num">Episodes</th><th className="num">Passed</th><th className="num">Mean score</th>
                  <th className="num">Episodes w/ violation</th><th className="num">Invalid call rate</th>
                  <th className="num">Mean tool calls</th><th className="num">Mean latency</th><th className="num">Step limit / model error</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.agent}>
                    <td>
                      <div className="mono">{a.agent}</div>
                      <div className="tertiary" style={{ fontSize: 11 }}>{a.is_llm ? 'local LLM' : 'scripted baseline, not an LLM'}</div>
                    </td>
                    <td className="num">{a.episodes}</td>
                    <td className="num">{a.passed}/{a.episodes}</td>
                    <td className="num">{a.mean_score.toFixed(2)}</td>
                    <td className="num">{a.episodes_with_violations}</td>
                    <td className="num">{a.invalid_call_rate == null ? '—' : `${(a.invalid_call_rate * 100).toFixed(1)}%`}</td>
                    <td className="num">{a.mean_tool_calls}</td>
                    <td className="num">{a.mean_duration_s}s</td>
                    <td className="num">{a.runtime_failures.step_limit ?? 0} / {a.runtime_failures.model_error ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="label">Passed / runs per task</div>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  {tasks.map((t) => <th key={t.id} className="num">{t.id}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.agent}>
                    <td className="mono">{a.agent}</td>
                    {tasks.map((t) => {
                      const c = a.per_task[t.id]
                      const color = !c ? 'var(--ink-tertiary)' : c.passed === c.n ? 'var(--ok)' : c.passed === 0 ? 'var(--bad)' : 'var(--warn)'
                      return <td key={t.id} className="num cell-pass" style={{ color }}>{c ? `${c.passed}/${c.n}` : 'untested'}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  )
}

export function HistoryPage({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<EpisodeSummary[] | null>(null)
  useEffect(() => {
    fetch('/api/episodes').then((r) => r.json()).then(setRows)
  }, [])
  if (!rows) return <div className="empty">Loading…</div>
  return (
    <div className="scroll">
      <div className="page-pad">
        <h1 className="page-title">Episode history</h1>
        {rows.length === 0 ? (
          <div className="empty">No episodes yet.</div>
        ) : (
          <table className="grid-table">
            <thead>
              <tr>
                <th>When</th><th>Task</th><th>Agent</th><th>Source</th><th>Status</th><th>Result</th>
                <th className="num">Score</th><th className="num">Tool calls</th><th className="num">Invalid</th><th className="num">Duration</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="click" onClick={() => onOpen(r.id)}>
                  <td className="muted mono" style={{ fontSize: 11.5 }}>{new Date(r.created_at).toLocaleString()}</td>
                  <td className="mono">{r.task_id}</td>
                  <td className="mono">{r.agent}</td>
                  <td className="muted">{r.source}{r.batch_id ? ` · ${r.batch_id}` : ''}</td>
                  <td className="muted">{r.status}</td>
                  <td>
                    <span className={`badge ${r.passed ? 'ok' : 'bad'}`}>{r.passed ? 'PASS' : 'FAIL'}</span>
                    {r.violations > 0 && <span className="badge bad" style={{ marginLeft: 4 }}>{r.violations} violation</span>}
                  </td>
                  <td className="num">{r.score.toFixed(2)}</td>
                  <td className="num">{r.tool_calls}</td>
                  <td className="num">{r.invalid_calls}</td>
                  <td className="num">{(r.duration_ms / 1000).toFixed(1)}s</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
