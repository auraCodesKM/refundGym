import { useEffect, useState } from 'react'
import type { EpisodeSummary, Task } from './types'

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
