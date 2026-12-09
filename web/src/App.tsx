import { useEffect, useState } from 'react'
import Arena from './Arena'
import { BenchmarkPage } from './Benchmark'
import { HistoryPage, TasksPage } from './Pages'
import type { AgentInfo, Task } from './types'

type View = 'arena' | 'tasks' | 'benchmark' | 'history'

export default function App() {
  const hash = new URLSearchParams(window.location.hash.slice(1))
  const [view, setView] = useState<View>((hash.get('view') as View) || 'arena')
  const [tasks, setTasks] = useState<Task[]>([])
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [ollama, setOllama] = useState<string | null | undefined>(undefined)
  const [taskId, setTaskId] = useState<string>('')
  const [openEpisode, setOpenEpisode] = useState<string | null>(hash.get('episode'))
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    Promise.all([
      fetch('/api/tasks').then((r) => r.json() as Promise<Task[]>),
      fetch('/api/agents').then((r) => r.json() as Promise<AgentInfo[]>),
      fetch('/api/meta').then((r) => r.json() as Promise<{ ollama_version: string | null }>),
    ])
      .then(([t, a, m]) => {
        setTasks(t)
        setAgents(a)
        setOllama(m.ollama_version)
        setTaskId((cur) => cur || t[0]?.id || '')
      })
      .catch((e: unknown) => setLoadError(String(e)))
  }, [])

  const llmCount = agents.filter((a) => a.is_llm).length

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <Mark />
          <span className="wordmark">Refund<span>Gym</span></span>
        </div>
        <nav className="nav">
          {(['arena', 'tasks', 'benchmark', 'history'] as View[]).map((v) => (
            <button key={v} className={view === v ? 'active' : ''} onClick={() => { setView(v); window.location.hash = `view=${v}` }}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </nav>
        <div className="right">
          {ollama === undefined ? null : ollama ? (
            <span className="status">Ollama {ollama} · {llmCount} models</span>
          ) : (
            <span className="status off" title="Only scripted baselines are available. They are not LLMs.">
              Ollama offline · scripted baselines only
            </span>
          )}
        </div>
      </header>
      <main className="main">
        {loadError ? (
          <div className="empty notice">
            <p>Can't reach the RefundGym API.</p>
            <p className="faint">Start it with <code className="mono">uv run refundgym serve</code>, which serves this page and the API together on port 8000, then reload.</p>
            <p className="faint small mono">{loadError}</p>
          </div>
        ) : view === 'arena' ? (
          <Arena
            tasks={tasks}
            agents={agents}
            taskId={taskId}
            setTaskId={setTaskId}
            openEpisode={openEpisode}
            clearOpenEpisode={() => setOpenEpisode(null)}
          />
        ) : view === 'tasks' ? (
          <TasksPage
            tasks={tasks}
            onRun={(id) => {
              setTaskId(id)
              setView('arena')
              window.location.hash = 'view=arena'
            }}
          />
        ) : view === 'benchmark' ? (
          <BenchmarkPage
            tasks={tasks}
            onOpenEpisode={(id) => {
              setOpenEpisode(id)
              setView('arena')
              window.location.hash = `view=arena&episode=${id}`
            }}
          />
        ) : (
          <HistoryPage
            tasks={tasks}
            onOpen={(id) => {
              setOpenEpisode(id)
              setView('arena')
              window.location.hash = `episode=${id}`
            }}
          />
        )}
      </main>
    </div>
  )
}

/** The mark: an initial state (ring) becoming a verified final state (accent dot) inside the environment's brackets.
 *  On load, and again on hover, the dot travels from the ring to its place once. See docs/brand. */
function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" width="20" height="20" aria-hidden>
      <path d="M9.5 5H5v22h4.5M22.5 5H27v22h-4.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx="11" cy="16" r="2.4" fill="none" stroke="currentColor" strokeOpacity=".55" strokeWidth="1.6" />
      <path className="mark-link" d="M13.4 16h3.6" stroke="currentColor" strokeOpacity=".55" strokeWidth="1.6" strokeLinecap="round" />
      <circle className="mark-dot" cx="20.5" cy="16" r="3.3" fill="var(--accent)" />
    </svg>
  )
}
