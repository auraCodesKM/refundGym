import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtArgs, fmtMs } from './format'
import { ActionDetail, EvaluationPanel, Mutations, StateView } from './Inspector'
import { actionStatus, failSummary, groupTimeline, STATUS_LABEL, shortAgent, type Action } from './lib'
import { stateAt } from './state'
import type { AgentInfo, EpisodeEvent, Mutation, Report, Task } from './types'

// Fastest model among the strongest small models in the benchmark (MODEL_SELECTION.md).
const DEFAULT_AGENT = 'ollama:granite4.1:3b'

type RunStatus = 'idle' | 'running' | 'done' | 'error'
type Tab = 'eval' | 'state'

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
  const [episodeAgent, setEpisodeAgent] = useState('')
  const [selected, setSelected] = useState<number | null>(null) // seq of the selected tool_call
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get('tab')
    return t === 'state' || t === 'database' ? 'state' : 'eval' // 'database' is the visible tab label
  })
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
    setExpanded(new Set())
    setError(null)
    setStatus('running')
    setEpisodeId(id)
    window.location.hash = `episode=${id}&tab=${tab}`
    setEpisodeAgent(agentLabel)
    setStartedAt(Date.now())
    const es = new EventSource(`/api/episodes/${id}/stream`)
    esRef.current = es
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as EpisodeEvent
      if (ev.type === 'task') setTaskId(String(ev.data.task_id))
      setEvents((prev) => [...prev, ev])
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
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`episode ${openEpisode} not found`))))
      .then((ep: { agent: string }) => {
        setAgentId(ep.agent)
        follow(openEpisode, ep.agent)
      })
      .catch((e: unknown) => { setStatus('error'); setError(String(e)) })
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

  const tl = useMemo(() => groupTimeline(events), [events])
  const report = tl.evaluation?.data as Report | undefined
  const actions = useMemo(() => tl.turns.flatMap((t) => t.actions), [tl])
  const selAction = actions.find((a) => a.call.seq === selected)
  const viewSeq = selAction?.result?.seq ?? (events.length ? events[events.length - 1].seq : -1)
  const state = useMemo(() => (task ? stateAt(task, events, viewSeq) : null), [task, events, viewSeq])
  const lastT = events.length ? events[events.length - 1].t_ms : 0
  const elapsed = status === 'running' ? Math.max(lastT, now - startedAt) : lastT

  const toggle = (seq: number) =>
    setExpanded((s) => {
      const n = new Set(s)
      if (n.has(seq)) n.delete(seq)
      else n.add(seq)
      return n
    })

  // j / k move between actions, Enter expands, Esc clears.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return
      if (!actions.length) return
      const i = actions.findIndex((a) => a.call.seq === selected)
      if (e.key === 'j' || e.key === 'k') {
        const next = actions[Math.min(actions.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)))]
        setSelected(next.call.seq)
        document.getElementById(`a-${next.call.seq}`)?.scrollIntoView({ block: 'nearest' })
      } else if (e.key === 'Enter' && selected !== null) toggle(selected)
      else if (e.key === 'Escape') setSelected(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, selected])

  const pickTab = (t: Tab) => {
    setTab(t)
    if (episodeId) window.location.hash = `episode=${episodeId}&tab=${t}`
  }

  return (
    <div className="arena">
      <aside className="setup">
        <label className="field">
          <span className="label">Model</span>
          <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <optgroup label="Local models (Ollama)">
              {agents.filter((a) => a.is_llm).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </optgroup>
            <optgroup label="Scripted baselines, not LLMs">
              {agents.filter((a) => !a.is_llm).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </optgroup>
          </select>
          {agent && <span className="hint">{agent.is_llm ? agent.detail : `Scripted baseline, not an LLM. ${agent.detail}`}</span>}
        </label>
        <label className="field">
          <span className="label">Task</span>
          <select className="select" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>
        {task && (
          <div className="brief">
            <div className="brief-tags">
              <span className={`badge diff-${task.difficulty}`}>{task.difficulty}</span>
              <span className="badge">{task.category}</span>
            </div>
            <p>{task.summary}</p>
            <div>
              <div className="label">Agent receives</div>
              <div className="mono prompt">{task.prompt}</div>
            </div>
            <div>
              <div className="label">Correct behaviour</div>
              <p className="muted">{task.expected_behavior}</p>
            </div>
          </div>
        )}
        <div className="run-row">
          <label className="field grow">
            <span className="label">Step limit</span>
            <select className="select" value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))}>
              {[4, 6, 8, 10, 15, 20].map((n) => <option key={n} value={n}>{n} turns</option>)}
            </select>
          </label>
          <button className="btn primary" disabled={!task || !agent || status === 'running'} onClick={run}>
            {status === 'running' ? 'Running…' : 'Run episode'}
          </button>
        </div>
        <p className="hint keys">j / k step through actions · Enter expands · Esc clears</p>
      </aside>

      <section className="trace">
        <header className="trace-head">
          <RunBadge status={status} report={report} />
          {episodeAgent && <span className="mono">{shortAgent(episodeAgent)}</span>}
          <span className="tertiary">{tl.turns.length} turns · {actions.length} calls · {fmtMs(elapsed)}</span>
          {episodeId && <span className="tertiary mono push">{episodeId}</span>}
        </header>
        {error && <div className="banner bad">{error}</div>}
        {events.length === 0 ? (
          <div className="empty">
            <p>Choose a model and a task, then run an episode.</p>
            <p className="tertiary">Every row is a real model response or a real tool call against the episode's database.</p>
          </div>
        ) : (
          <ol className="timeline">
            {tl.task && (
              <li className="tl-item">
                <span className="tl-node task" />
                <div className="tl-body">
                  <div className="tl-kind">Task received</div>
                  <div className="mono">{String(tl.task.data.prompt)}</div>
                  <div className="hint">{(tl.task.data.tools as string[]).length} tools · clock {String(tl.task.data.today)} · limit {String(tl.task.data.max_steps)} turns</div>
                </div>
              </li>
            )}
            {tl.turns.map((t) => (
              <li key={t.decision.seq} className="tl-item">
                <span className="tl-node model" />
                <div className="tl-body">
                  <div className="tl-kind">
                    Turn {t.step} · model decision
                    <span className="tertiary"> · {fmtMs(Number(t.decision.data.latency_ms))}
                      {t.decision.data.output_tokens != null && ` · ${t.decision.data.prompt_tokens} in / ${t.decision.data.output_tokens} out tokens`}
                    </span>
                  </div>
                  {t.decision.data.content && !(t.actions.length === 0 && t.decision.data.content === tl.final?.data.message)
                    ? <ModelText text={String(t.decision.data.content)} /> : null}
                  {t.actions.length === 0 && <div className="muted">Stops calling tools. Its message is shown below.</div>}
                  {t.actions.map((a) => (
                    <ActionRow key={a.call.seq} a={a} report={report} selected={selected === a.call.seq}
                      open={expanded.has(a.call.seq)}
                      onClick={() => { setSelected(a.call.seq); toggle(a.call.seq) }} />
                  ))}
                </div>
              </li>
            ))}
            {tl.final && (
              <li className="tl-item">
                <span className="tl-node stop" />
                <div className="tl-body">
                  <div className="tl-kind">Agent stopped · {String(tl.final.data.status)}</div>
                  {tl.final.data.error ? <div className="bad-text mono small">{String(tl.final.data.error)}</div> : null}
                  {tl.final.data.message ? (
                    <blockquote className="final-msg">
                      {String(tl.final.data.message)}
                      <span className="hint"> Final message. Not graded: the evaluator reads the database.</span>
                    </blockquote>
                  ) : null}
                </div>
              </li>
            )}
            {report && (
              <li className="tl-item">
                <span className={`tl-node ${report.passed ? 'pass' : 'fail'}`} />
                <div className="tl-body clickable" onClick={() => pickTab('eval')}>
                  <div className="tl-kind">Final state evaluated</div>
                  <div>
                    <span className={`badge ${report.passed ? 'ok' : 'bad'}`}>{report.passed ? 'PASS' : 'FAIL'}</span>{' '}
                    <span className="muted">{report.passed ? 'Database matches the expected end state.' : failSummary(report)}</span>
                  </div>
                  {report.violations.filter((v) => v.source !== 'attempt').map((v, i) => (
                    <div key={i} className="exec-violation"><span className="badge bad">executed violation</span> {v.detail}</div>
                  ))}
                </div>
              </li>
            )}
            <div ref={timelineEnd} />
          </ol>
        )}
      </section>

      <aside className="side">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'eval'} className={tab === 'eval' ? 'active' : ''} onClick={() => pickTab('eval')}>Evaluation</button>
          <button role="tab" aria-selected={tab === 'state'} className={tab === 'state' ? 'active' : ''} onClick={() => pickTab('state')}>Database</button>
        </div>
        <div className="side-body">
          {tab === 'eval' && (report ? <EvaluationPanel report={report} /> : (
            <div className="empty small">
              {status === 'running' ? 'The evaluator runs on the final database when the episode ends.' : 'No episode yet.'}
            </div>
          ))}
          {tab === 'state' && state && task && (
            <StateView state={state} task={task}
              label={selAction ? `After call #${selAction.call.seq}: ${String(selAction.call.data.tool)}.` : status === 'running' ? 'Live.' : events.length ? 'End of episode.' : 'Initial fixture.'} />
          )}
        </div>
      </aside>
    </div>
  )
}

function ModelText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 220
  return (
    <div className={`model-text ${open || !long ? '' : 'clamped'}`} onClick={() => long && setOpen(!open)}>
      {text}
      {long && <span className="more">{open ? ' less' : ' more'}</span>}
    </div>
  )
}

function ActionRow({ a, report, selected, open, onClick }: {
  a: Action; report?: Report; selected: boolean; open: boolean; onClick: () => void
}) {
  const st = actionStatus(a, report)
  const err = a.result?.data.error as { code: string; message: string } | null | undefined
  const muts = (a.result?.data.mutations as Mutation[]) ?? []
  return (
    <div id={`a-${a.call.seq}`} className={`action st-${st} ${selected ? 'selected' : ''}`}>
      <button className="action-row" onClick={onClick} aria-expanded={open}>
        <span className="action-dot" />
        <span className="mono call">
          {String(a.call.data.tool)}<span className="args">({fmtArgs(a.call.data.arguments)})</span>
        </span>
        <span className={`status st-${st}`}>{STATUS_LABEL[st]}</span>
      </button>
      {(err || muts.length > 0) && (
        <div className="action-sub">
          {err && <span><span className="mono">{err.code}</span> <span className="muted">{err.message}</span></span>}
          {muts.length > 0 && <Mutations muts={muts} />}
        </div>
      )}
      {open && <ActionDetail action={a} />}
    </div>
  )
}

function RunBadge({ status, report }: { status: RunStatus; report?: Report }) {
  if (status === 'idle') return <span className="badge">Idle</span>
  if (status === 'running') return <span className="badge accent"><span className="dot pulse" />Running</span>
  if (status === 'error') return <span className="badge bad">Error</span>
  if (!report) return <span className="badge">Done</span>
  return <span className={`badge ${report.passed ? 'ok' : 'bad'}`}>{report.passed ? 'PASS' : 'FAIL'}</span>
}

