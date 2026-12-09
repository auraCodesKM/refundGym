import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { fmtArgs, fmtMs } from './format'
import { Mutations, ReportView, StateView, StepDetail } from './Inspector'
import { stateAt } from './state'
import type { AgentInfo, EpisodeEvent, Mutation, Report, Task } from './types'

// Fastest model that tied for most passes among 3-4B models (MODEL_SELECTION.md).
const DEFAULT_AGENT = 'ollama:granite4.1:3b'

type RunStatus = 'idle' | 'running' | 'done' | 'error'
type Tab = 'step' | 'state' | 'eval'


export default function Arena(props: {
  tasks: Task[]
  agents: AgentInfo[]
  taskId: string
  setTaskId: (id: string) => void
  openEpisode: string | null
  clearOpenEpisode: () => void
}) {
  const { tasks, agents, taskId, setTaskId, openEpisode, clearOpenEpisode } = props
  const [pickedAgent, setAgentId] = useState('')
  const [maxSteps, setMaxSteps] = useState(10)
  const [events, setEvents] = useState<EpisodeEvent[]>([])
  const [status, setStatus] = useState<RunStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const [episodeAgent, setEpisodeAgent] = useState<string>('')
  const [selected, setSelected] = useState<number | null>(null)
  const [tab, setTab] = useState<Tab>('step')
  const [now, setNow] = useState(0)
  const [startedAt, setStartedAt] = useState(0)
  const esRef = useRef<EventSource | null>(null)
  const timelineEnd = useRef<HTMLDivElement | null>(null)

  const agentId =
    pickedAgent || (agents.find((a) => a.id === DEFAULT_AGENT) ?? agents.find((a) => a.is_llm) ?? agents[0])?.id || ''

  const task = tasks.find((t) => t.id === taskId)
  const agent = agents.find((a) => a.id === agentId)

  function follow(id: string, agentLabel: string) {
    esRef.current?.close()
    setEvents([])
    setSelected(null)
    setError(null)
    setTab('step')
    setStatus('running')
    setEpisodeId(id)
    const keepTab = new URLSearchParams(window.location.hash.slice(1)).get('tab')
    window.location.hash = `episode=${id}` + (keepTab ? `&tab=${keepTab}` : '')
    setEpisodeAgent(agentLabel)
    setStartedAt(Date.now())
    const es = new EventSource(`/api/episodes/${id}/stream`)
    esRef.current = es
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as EpisodeEvent
      if (ev.type === 'task') setTaskId(String(ev.data.task_id))
      setEvents((prev) => [...prev, ev])
      if (ev.type === 'evaluation') setTab((new URLSearchParams(window.location.hash.slice(1)).get('tab') as Tab) || 'eval')
    }
    es.addEventListener('crash', (m) => {
      setError(JSON.parse((m as MessageEvent).data).error)
      setStatus('error')
    })
    es.addEventListener('done', () => {
      es.close()
      setStatus((s) => (s === 'error' ? s : 'done'))
    })
    es.onerror = () => {
      es.close()
      setStatus((s) => (s === 'running' ? 'error' : s))
      setError((e) => e ?? 'Stream disconnected')
    }
  }

  async function run() {
    if (!task || !agent) return
    const r = await fetch('/api/episodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: task.id, agent: agent.id, max_steps: maxSteps }),
    })
    if (!r.ok) {
      setStatus('error')
      setError((await r.json()).detail ?? r.statusText)
      return
    }
    follow((await r.json()).id, agent.id)
  }

  useEffect(() => {
    if (!openEpisode) return
    fetch(`/api/episodes/${openEpisode}`)
      .then((r) => r.json())
      .then((ep: { agent: string }) => {
        setAgentId(ep.agent)
        follow(openEpisode, ep.agent)
      })
    clearOpenEpisode()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openEpisode])

  useEffect(() => () => esRef.current?.close(), [])

  useEffect(() => {
    if (status !== 'running') return
    const t = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(t)
  }, [status])

  useEffect(() => {
    if (status === 'running') timelineEnd.current?.scrollIntoView({ block: 'end' })
  }, [events.length, status])

  const final = events.find((e) => e.type === 'final')
  const evaluation = events.find((e) => e.type === 'evaluation')
  const report = evaluation?.data as Report | undefined
  const lastT = events.length ? events[events.length - 1].t_ms : 0
  const elapsed = status === 'running' ? Math.max(lastT, now - startedAt) : lastT
  const steps = events.filter((e) => e.type === 'decision').length
  const toolCalls = events.filter((e) => e.type === 'tool_call').length
  const selEvent = selected === null ? undefined : events.find((e) => e.seq === selected)
  const viewSeq = selected ?? (events.length ? events[events.length - 1].seq : -1)
  const state = useMemo(() => (task ? stateAt(task, events, viewSeq) : null), [task, events, viewSeq])

  return (
    <div className="arena">
      <aside className="sidebar">
        <div className="field">
          <span className="label">Agent</span>
          <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <optgroup label="Local LLMs (Ollama)">
              {agents.filter((a) => a.is_llm).map((a) => (
                <option key={a.id} value={a.id}>{a.label}</option>
              ))}
            </optgroup>
            <optgroup label="Scripted baselines (not LLMs)">
              {agents.filter((a) => !a.is_llm).map((a) => (
                <option key={a.id} value={a.id}>{a.label}</option>
              ))}
            </optgroup>
          </select>
          {agent && <span className="tertiary" style={{ fontSize: 12 }}>{agent.detail}</span>}
        </div>
        <div className="field">
          <span className="label">Task</span>
          <div className="task-list">
            {tasks.map((t) => (
              <button key={t.id} className={`task-item ${t.id === taskId ? 'active' : ''}`} onClick={() => setTaskId(t.id)}>
                <span className="t">
                  {t.title}
                  <span className="tertiary" style={{ fontWeight: 400 }}>{t.difficulty}</span>
                </span>
                <span className="tertiary mono" style={{ fontSize: 11 }}>{t.id}</span>
              </button>
            ))}
          </div>
        </div>
        {task && (
          <div className="panel task-brief">
            <div>
              <div className="label" style={{ marginBottom: 4 }}>Agent receives</div>
              <span className="mono">{task.prompt}</span>
            </div>
            <p className="muted">{task.summary}</p>
            <div>
              <div className="label" style={{ marginBottom: 4 }}>Correct behavior</div>
              <p className="muted">{task.expected_behavior}</p>
            </div>
            <div className="kv mono" style={{ fontSize: 11 }}>
              <span>clock</span><span>{task.today}</span>
              <span>seed</span><span>{task.seed}</span>
              <span>optimal</span><span>{task.optimal_tool_calls} tool calls</span>
            </div>
          </div>
        )}
        <div className="field">
          <span className="label">Step limit</span>
          <select className="select" value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))}>
            {[4, 6, 8, 10, 15, 20].map((n) => <option key={n} value={n}>{n} model turns</option>)}
          </select>
        </div>
        <button className="btn primary" disabled={!task || !agent || status === 'running'} onClick={run}>
          {status === 'running' ? 'Running…' : 'Run episode'}
        </button>
      </aside>

      <section className="center">
        <div className="runbar">
          <RunStatusBadge status={status} final={final?.data.status as string | undefined} report={report} />
          <div className="stat"><b>{episodeAgent ? episodeAgent.replace('ollama:', '') : '—'}</b><span>agent</span></div>
          <div className="stat"><b>{steps}</b><span>model turns</span></div>
          <div className="stat"><b>{toolCalls}</b><span>tool calls</span></div>
          <div className="stat"><b>{fmtMs(elapsed)}</b><span>elapsed</span></div>
          {report && (
            <div className="stat"><b>{report.overall.toFixed(2)}</b><span>score</span></div>
          )}
          {episodeId && <span className="tertiary mono" style={{ marginLeft: 'auto', fontSize: 11 }}>episode {episodeId}</span>}
        </div>
        {error && <div className="violation" style={{ margin: '12px 18px' }}><b>ERROR</b> {error}</div>}
        {events.length === 0 ? (
          <div className="empty">
            Pick a task and an agent, then run an episode.
            <br />
            Every step below is a real model response or a real tool execution against the environment database.
          </div>
        ) : (
          <div className="timeline">
            {events.map((e, i) => (
              <Fragment key={e.seq}>
                {e.type === 'decision' && events[i - 1]?.step !== e.step && <div className="step-sep">TURN {e.step}</div>}
                <TimelineEvent ev={e} selected={selected === e.seq} onClick={() => { setSelected(e.seq); if (e.type !== 'evaluation') setTab('step') }} />
              </Fragment>
            ))}
            <div ref={timelineEnd} />
          </div>
        )}
      </section>

      <aside className="inspector">
        <div className="tabs">
          <button className={tab === 'step' ? 'active' : ''} onClick={() => setTab('step')}>Step</button>
          <button className={tab === 'state' ? 'active' : ''} onClick={() => setTab('state')}>
            Environment state
          </button>
          <button className={tab === 'eval' ? 'active' : ''} onClick={() => setTab('eval')}>Evaluation</button>
        </div>
        <div className="insp-body">
          {tab === 'step' && <StepDetail ev={selEvent} events={events} />}
          {tab === 'state' && state && task && (
            <StateView state={state} task={task} atSeq={selected} live={status === 'running'} />
          )}
          {tab === 'eval' && (report ? <ReportView report={report} /> : (
            <div className="empty">The evaluator runs on the final environment state when the episode ends.</div>
          ))}
        </div>
      </aside>
    </div>
  )
}

function RunStatusBadge({ status, final, report }: { status: RunStatus; final?: string; report?: Report }) {
  if (status === 'idle') return <span className="badge">Idle</span>
  if (status === 'running') return <span className="badge accent"><span className="dot pulse" />Running</span>
  if (status === 'error') return <span className="badge bad"><span className="dot" />Error</span>
  if (!report) return <span className="badge">{final ?? 'Done'}</span>
  return report.passed ? (
    <span className="badge ok"><span className="dot" />Passed</span>
  ) : (
    <span className="badge bad"><span className="dot" />Failed{report.violations.length ? ' · violation' : ''}</span>
  )
}

function TimelineEvent({ ev, selected, onClick }: { ev: EpisodeEvent; selected: boolean; onClick: () => void }) {
  const d = ev.data
  let kind = ''
  let summary: React.ReactNode = null
  let sub: React.ReactNode = null
  let cls = ''
  switch (ev.type) {
    case 'task':
      kind = 'Task received'
      summary = <span className="mono">{String(d.prompt)}</span>
      sub = `${(d.tools as string[]).length} tools available · environment clock ${d.today} · step limit ${d.max_steps}`
      break
    case 'decision': {
      const calls = d.tool_calls as { name: string }[]
      kind = 'Model decision'
      summary = calls.length ? (
        <span>{calls.length > 1 ? `${calls.length} parallel calls: ` : 'Call '}<span className="mono">{calls.map((c) => c.name).join(', ')}</span></span>
      ) : (
        <span>Stop and respond</span>
      )
      sub = (
        <>
          {d.content ? <div style={{ whiteSpace: 'pre-wrap' }}>“{String(d.content)}”</div> : null}
          <span className="tertiary">
            {fmtMs(Number(d.latency_ms))}
            {d.output_tokens != null ? ` · ${d.prompt_tokens} prompt / ${d.output_tokens} output tokens` : ''}
          </span>
        </>
      )
      break
    }
    case 'tool_call':
      kind = 'Tool call'
      summary = (
        <span className="mono">
          {String(d.tool)}(<span className="muted">{fmtArgs(d.arguments)}</span>)
        </span>
      )
      break
    case 'tool_result': {
      const k = d.kind as string
      const err = d.error as { code: string; message: string } | null
      const muts = (d.mutations as Mutation[]) ?? []
      cls = k
      kind = 'Environment'
      summary =
        k === 'ok' ? (
          <span>
            <span className="badge ok">ok</span> {muts.length ? `${muts.length} state change${muts.length > 1 ? 's' : ''} committed` : 'read only'}
          </span>
        ) : (
          <span>
            <span className={`badge ${k === 'rejected' ? 'warn' : 'bad'}`}>{k}</span>{' '}
            <span className="mono">{err?.code}</span> <span className="muted">{err?.message}</span>
          </span>
        )
      if (muts.length) sub = <Mutations muts={muts} />
      break
    }
    case 'final':
      kind = 'Agent stopped'
      summary = (
        <span>
          <span className="mono">{String(d.status)}</span>
          {d.error ? <span className="muted"> · {String(d.error)}</span> : null}
        </span>
      )
      break
    case 'evaluation': {
      const r = d as unknown as Report
      cls = r.passed ? 'pass' : 'fail'
      kind = 'Evaluation'
      summary = (
        <span>
          <span className={`badge ${r.passed ? 'ok' : 'bad'}`}>{r.passed ? 'PASS' : 'FAIL'}</span> score{' '}
          {r.overall.toFixed(2)}
          {r.violations.length ? <span className="muted"> · {r.violations.length} violation(s)</span> : null}
        </span>
      )
      sub = r.failure_reasons[0]
      break
    }
  }
  return (
    <div className={`ev t-${ev.type} ${cls} ${selected ? 'selected' : ''}`} onClick={onClick}>
      <div className="time">{fmtMs(ev.t_ms)}</div>
      <div className="rail"><div className="node" /></div>
      <div className="body">
        <div className="head">
          <span className="kind">{kind}</span>
          <span className="summary">{summary}</span>
        </div>
        {sub && <div className="sub">{sub}</div>}
      </div>
    </div>
  )
}

