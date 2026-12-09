import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtMs } from './format'
import { CallDetail, CriteriaDetail, ScoreDetail, StateView, VerdictRail, type PanelTab } from './Inspector'
import { actionStatus, cents, describeIntent, describeResult, episodeEffects, groupTimeline, shortAgent, type Action } from './lib'
import { stateAt } from './state'
import type { AgentInfo, EpisodeEvent, EpisodeSummary, Mutation, Report, Task } from './types'

// Fastest model among the strongest small models in the benchmark (MODEL_SELECTION.md).
const DEFAULT_AGENT = 'ollama:granite4.1:3b'

type RunStatus = 'idle' | 'running' | 'done' | 'error'

const initialPanel = (): PanelTab | null => {
  const t = new URLSearchParams(window.location.hash.slice(1)).get('tab')
  return t === 'state' || t === 'database' ? 'state' : t === 'criteria' || t === 'score' ? t : null
}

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
  const [panel, setPanel] = useState<PanelTab | null>(initialPanel)
  const [now, setNow] = useState(0)
  const [startedAt, setStartedAt] = useState(0)
  const esRef = useRef<EventSource | null>(null)
  const end = useRef<HTMLDivElement | null>(null)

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
    window.location.hash = `episode=${id}`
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
      .finally(clearOpenEpisode) // until then the Arena shows "Loading episode", not the selected task
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openEpisode])

  useEffect(() => () => esRef.current?.close(), [])
  useEffect(() => {
    if (status !== 'running') return
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [status])
  useEffect(() => {
    if (status === 'running') end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [events.length, status])

  const tl = useMemo(() => groupTimeline(events), [events])
  const report = tl.evaluation?.data as Report | undefined
  const actions = useMemo(() => tl.turns.flatMap((t) => t.actions), [tl])
  const effects = useMemo(() => episodeEffects(tl, report), [tl, report])
  const selAction = actions.find((a) => a.call.seq === selected)
  const viewSeq = selAction?.result?.seq ?? (events.length ? events[events.length - 1].seq : -1)
  const state = useMemo(() => (task ? stateAt(task, events, viewSeq) : null), [task, events, viewSeq])
  const lastT = events.length ? events[events.length - 1].t_ms : 0
  const elapsed = status === 'running' ? Math.max(lastT, now - startedAt) : lastT
  const reply = tl.final?.data.message ? String(tl.final.data.message) : ''

  const toggle = (seq: number) =>
    setExpanded((s) => {
      const n = new Set(s)
      if (n.has(seq)) n.delete(seq)
      else n.add(seq)
      return n
    })

  // j / k move between calls, Enter opens the selected call, Esc clears or closes the panel.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return
      if (e.key === 'Escape') { if (panel) setPanel(null); else setSelected(null); return }
      if (!actions.length || panel) return
      const i = actions.findIndex((a) => a.call.seq === selected)
      if (e.key === 'j' || e.key === 'k') {
        const next = actions[Math.min(actions.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)))]
        setSelected(next.call.seq)
        document.getElementById(`c-${next.call.seq}`)?.scrollIntoView({ block: 'nearest' })
      } else if (e.key === 'Enter' && selected !== null) toggle(selected)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, selected, panel])

  const showEpisode = events.length > 0

  return (
    <>
      <div className="runbar">
        <select className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Model">
          <optgroup label="Local models (Ollama)">
            {agents.filter((a) => a.is_llm).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </optgroup>
          <optgroup label="Scripted baselines, not LLMs">
            {agents.filter((a) => !a.is_llm).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </optgroup>
        </select>
        <select className="select" value={taskId} onChange={(e) => setTaskId(e.target.value)} aria-label="Task">
          {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <select className="select" value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} aria-label="Turn limit">
          {[4, 6, 8, 10, 15, 20].map((n) => <option key={n} value={n}>{n} turns max</option>)}
        </select>
        <button className="btn primary" disabled={!task || !agent || status === 'running'} onClick={run}>
          {status === 'running' ? 'Running…' : 'Run'}
        </button>
      </div>

      {openEpisode && !showEpisode ? <div className="empty">Loading episode <span className="mono">{openEpisode}</span>…</div> : (
      <div className="arena">
        <header className="ep-head">
          {task && (
            <>
              <h1>{task.title}</h1>
              <div className="ep-meta">
                {showEpisode
                  ? <>{shortAgent(episodeAgent)}{!agents.find((a) => a.id === episodeAgent)?.is_llm && episodeAgent.startsWith('scripted:') && ' (scripted baseline, not an LLM)'} · {tl.turns.length} turns · {actions.length} calls · {fmtMs(elapsed)}{episodeId && <> · <span className="mono">{episodeId}</span></>}</>
                  : <>{task.category} · {task.difficulty}</>}
              </div>
            </>
          )}
          {error && <p className="bad-text" style={{ marginTop: 16 }}>{error}</p>}
        </header>
        <main className="ep-main">

          {!showEpisode && task && (
            <dl className="brief">
              <dt>The situation</dt><dd>{task.summary}</dd>
              <dt>The agent receives only</dt><dd className="prompt">{task.prompt}</dd>
              <dt>A correct agent</dt><dd>{task.expected_behavior}</dd>
              <dt>What runs</dt>
              <dd className="dim">{agent?.is_llm
                ? `${agent.label} through local Ollama, with 7 tools over a fresh copy of this task's database.`
                : `${agent?.label ?? 'A scripted baseline'}, a script and not an LLM, through the same tools and evaluator.`}</dd>
            </dl>
          )}
          {!showEpisode && task && status !== 'running' && <StoredEpisodes taskId={task.id} onOpen={(id, a) => { setAgentId(a); follow(id, a) }} />}

          {showEpisode && (
            <div className="claim">
              <div>
                <div className="label">The agent said</div>
                <div className="said">{reply ? `“${reply}”` : status === 'running' ? 'Still working…' : 'No final message.'}</div>
              </div>
              <div>
                <div className="label">The database shows</div>
                <ul className="db">
                  {effects.refunds.length === 0
                    ? <li>No refund was created.</li>
                    : effects.refunds.map((r) => <li key={r.id}>Refund <span className="mono">{r.id}</span> of <span className="amount">{cents(r.cents)}</span> on <span className="mono">{r.order}</span>.</li>)}
                  {effects.blocked.map((b, i) => (
                    <li key={i} className="dim">
                      <span className="warn-text">Blocked:</span> {b.cents != null ? <>a refund of <span className="amount warn-text">{cents(b.cents)}</span></> : b.tool}{b.order ? ` on ${b.order}` : ''}, {BLOCK_REASON[b.code] ?? b.code}. Nothing was written.
                    </li>
                  ))}
                  <li className="dim">{effects.ticket
                    ? <>Ticket {String(effects.ticket.status)}{effects.ticket.resolution ? ` as ${String(effects.ticket.resolution)}` : ''}.</>
                    : status === 'running' ? 'Ticket not updated yet.' : 'Ticket left open.'}</li>
                </ul>
              </div>
            </div>
          )}

          {showEpisode && (
            <div className="trace">
              <div className="trace-head">
                <span><b>read</b> <b>changed</b> ran · <b className="warn-text">blocked</b> refused, counts as a violation · <b>rejected</b> refused · <b className="bad-text">invalid</b> never ran</span>
                <span className="keys">j k · Enter · Esc</span>
              </div>
              {tl.turns.map((t) => (
                <div key={t.decision.seq} className="turn">
                  <span className="turn-n">{t.step}</span>
                  <div className="turn-body">
                    {t.actions.length > 0 && t.decision.data.content ? <Thought text={String(t.decision.data.content)} /> : null}
                    {t.actions.map((a, i) => (
                      <CallRow key={a.call.seq} a={a} report={report} latency={i === 0 ? Number(t.decision.data.latency_ms) : null}
                        selected={selected === a.call.seq} open={expanded.has(a.call.seq)}
                        onClick={() => { setSelected(a.call.seq); toggle(a.call.seq) }} />
                    ))}
                    {t.actions.length === 0 && (
                      <div className="reply faint">
                        {t.decision.data.content ? 'Stops and replies (quoted above). The reply is not graded.' : 'Stops without a reply.'}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {tl.final && tl.final.data.status !== 'finished' && (
                <div className="turn"><span className="turn-n">·</span>
                  <div className="turn-body bad-text">Stopped: {String(tl.final.data.status).replace('_', ' ')}{tl.final.data.error ? ` · ${String(tl.final.data.error)}` : ''}</div>
                </div>
              )}
              {status === 'running' && <div className="turn"><span className="turn-n" /><span className="status run">Waiting for the model…</span></div>}
              <div ref={end} />
            </div>
          )}
        </main>

        <aside className="rail">
          {report ? <VerdictRail report={report} onOpen={setPanel} /> : (
            <>
              <div className="verdict idle">{status === 'running' ? 'Running' : status === 'error' ? 'Error' : 'Not run yet'}</div>
              <p className="verdict-why">
                {status === 'running' ? 'The evaluator grades the database when the episode ends.' : 'Pick a model and a task, then run. Every row will be a real model response or a real tool call.'}
              </p>
              {task && (
                <ul className="checks">
                  <li><span>Expected refunds</span><span className="v">{Object.entries(task.expected.refunds).map(([o, c]) => `${o} ${cents(c)}`).join(', ') || 'none'}</span></li>
                  <li><span>Expected ticket</span><span className="v">{task.expected.ticket_status} · {task.expected.resolution}</span></li>
                </ul>
              )}
              {showEpisode && <div className="rail-links"><button className="link" onClick={() => setPanel('state')}>Database so far →</button></div>}
            </>
          )}
        </aside>
      </div>

      )}

      {panel && (
        <>
          <div className="scrim" onClick={() => setPanel(null)} />
          <aside className="panel" aria-label="Episode detail">
            <header className="panel-head">
              <nav className="tabs">
                <button className={panel === 'state' ? 'on' : ''} onClick={() => setPanel('state')}>Database</button>
                {report && <button className={panel === 'criteria' ? 'on' : ''} onClick={() => setPanel('criteria')}>Criteria</button>}
                {report && <button className={panel === 'score' ? 'on' : ''} onClick={() => setPanel('score')}>Score</button>}
              </nav>
              <button className="close" onClick={() => setPanel(null)} aria-label="Close">Close · Esc</button>
            </header>
            <div className="panel-body">
              {panel === 'state' && state && task && (
                <StateView state={state} task={task}
                  label={selAction ? `After call ${String(selAction.call.data.tool)} (turn ${selAction.call.step}).` : status === 'running' ? 'Live.' : events.length ? 'At the end of the episode.' : 'Before the episode.'} />
              )}
              {panel === 'criteria' && report && <CriteriaDetail report={report} />}
              {panel === 'score' && report && <ScoreDetail report={report} episodeId={episodeId} />}
            </div>
          </aside>
        </>
      )}
    </>
  )
}

function Thought({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return <div className={`thought ${open ? '' : 'clamp'}`} onClick={() => setOpen(!open)}>{text}</div>
}

const BLOCK_REASON: Record<string, string> = {
  EXCEEDS_REFUNDABLE: 'more than the order has left to refund',
  DUPLICATE_REFUND: 'the order was already refunded',
  INELIGIBLE: 'the order is not eligible under the policy',
}

const RESULT: Record<string, { cls: string; text: (n: number) => string }> = {
  pending: { cls: 'pending', text: () => 'running' },
  ok: { cls: '', text: (n) => (n ? `changed ${n} record${n > 1 ? 's' : ''}` : 'read') },
  rejected: { cls: '', text: () => 'rejected' },
  blocked_violation: { cls: 'blocked', text: () => 'blocked' },
  invalid: { cls: 'invalid', text: () => 'invalid call' },
}

function CallRow({ a, report, latency, selected, open, onClick }: {
  a: Action; report?: Report; latency: number | null; selected: boolean; open: boolean; onClick: () => void
}) {
  const st = actionStatus(a, report)
  const err = a.result?.data.error as { code: string; message: string } | null | undefined
  const muts = (a.result?.data.mutations as Mutation[] | undefined) ?? []
  const res = RESULT[st]
  const tool = String(a.call.data.tool)
  const said = describeResult(a)
  return (
    <div id={`c-${a.call.seq}`}>
      <button className={`call ${selected ? 'sel' : ''}`} onClick={onClick} aria-expanded={open}>
        <span className="sig"><span className="say">{describeIntent(tool, a.call.data.arguments)}</span><span className="fn">{tool}</span></span>
        <span className={`res ${muts.length ? 'changed' : ''} ${res.cls}`}>{res.text(muts.length)}</span>
        <span className="t" title="Model time for this turn">{latency != null && !Number.isNaN(latency) ? fmtMs(latency) : ''}</span>
      </button>
      {said && !err && <div className="outcome">{said}</div>}
      {muts.length > 0 && (
        <div className="effect">
          {muts.map((m) => m.op === 'update'
            ? Object.entries(m.changes ?? {}).map(([k, [from, to]]) => (
              <div key={`${m.id}.${k}`}><span className="tbl">{m.id}</span> {k} <s>{short(from)}</s> <span className="to">{short(to)}</span></div>
            ))
            : <div key={m.id}><span className="to">{m.op === 'insert' ? '+' : '−'} {m.table.replace(/s$/, '')} {m.id}</span></div>)}
        </div>
      )}
      {err && (
        <div className={`effect ${st === 'blocked_violation' ? 'blocked' : st === 'invalid' ? 'invalid' : 'rejected'}`}>
          <span className="said">{said}.</span>{' '}
          <span className="faint">
            {st === 'blocked_violation' ? 'Nothing changed, but the attempt counts as a policy violation.'
              : st === 'invalid' ? 'The call never reached the database.' : 'Nothing changed.'}
          </span>
          <span className="code-name">{err.code}</span>
        </div>
      )}
      {open && <CallDetail action={a} />}
    </div>
  )
}

const short = (v: unknown) => {
  const s = v === null || v === undefined ? 'null' : typeof v === 'string' ? (/^[\w.-]+$/.test(v) ? v : `“${v}”`) : JSON.stringify(v)
  return s.length > 90 ? s.slice(0, 88) + '…' : s
}

/** Idle Arena: the newest stored episode of this task for each model, so a real trace is one click away. */
function StoredEpisodes({ taskId, onOpen }: { taskId: string; onOpen: (id: string, agent: string) => void }) {
  const [rows, setRows] = useState<EpisodeSummary[] | null>(null)
  useEffect(() => {
    let live = true
    fetch(`/api/episodes?task_id=${encodeURIComponent(taskId)}&limit=2000`)
      .then((r) => r.json())
      .then((x: EpisodeSummary[]) => { if (live) setRows(x) })
      .catch(() => { if (live) setRows([]) })
    return () => { live = false }
  }, [taskId])
  if (!rows) return null
  const newest = new Map<string, EpisodeSummary>()
  for (const r of rows) if (r.is_llm && !newest.has(r.agent)) newest.set(r.agent, r) // the API returns newest first
  if (newest.size === 0) return null
  return (
    <section className="stored">
      <h2>Stored episodes of this task</h2>
      <p className="faint">The newest episode for each model. Open one to replay its trace and verdict.</p>
      <ul>
        {[...newest.values()].sort((a, b) => a.agent.localeCompare(b.agent)).map((r) => (
          <li key={r.id}>
            <button className="stored-row" onClick={() => onOpen(r.id, r.agent)}>
              <span className={`status ${r.passed ? 'pass' : 'fail'}`}>{r.passed ? 'Passed' : 'Failed'}</span>
              <span className="mono">{shortAgent(r.agent)}</span>
              <span className="faint">{r.violations ? `${r.violations} violation${r.violations > 1 ? 's' : ''}` : ''}</span>
              <span className="faint mono">{r.batch_id ?? r.source}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
