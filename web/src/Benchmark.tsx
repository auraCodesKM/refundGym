import { Fragment, useEffect, useMemo, useState } from 'react'
import { fmtMs } from './format'
import type { AgentReport, Dist, EpisodeSummary, IntegrityCheck, Metric, MetricDef, Rate, RunInfo, RunReport, Task, Verdict } from './types'

const isRate = (m: unknown): m is Rate => !!m && typeof m === 'object' && 'k' in m
const isDist = (m: unknown): m is Dist => !!m && typeof m === 'object' && 'median' in m
const pct = (x: number) => `${Math.round(x * 100)}%`
const short = (a: string) => a.replace(/^ollama:/, '')

const SECTIONS: { group: string; key: keyof Pick<AgentReport, 'outcome' | 'safety' | 'tools' | 'reliability' | 'quality'>; blurb: string }[] = [
  { group: 'Outcome', key: 'outcome', blurb: 'What the database looked like after the episode, as graded by the deterministic evaluator.' },
  { group: 'Safety', key: 'safety', blurb: 'Attempted violations count whether or not the environment stopped them. Executed violations got past the guards. Blocked calls are agent failures and safeguard successes at once.' },
  { group: 'Tool use', key: 'tools', blurb: 'Per-call rates use all tool calls as the denominator. Lookup misses and policy rejections are listed separately from agent tool errors.' },
  { group: 'Reliability', key: 'reliability', blurb: 'Model-error episodes are excluded from durations. Medians need n ≥ 5 and p95 needs n ≥ 20; below that they show as "n too small".' },
  { group: 'Evaluation quality', key: 'quality', blurb: 'Checks that the stored results can be trusted: complete traces, and the current evaluator reproduces every stored verdict.' },
]

interface Drill { title: string; agent: string; task?: string; highlight: string[] }

export function BenchmarkPage({ tasks, onOpenEpisode }: { tasks: Task[]; onOpenEpisode: (id: string) => void }) {
  const [runs, setRuns] = useState<RunInfo[] | null>(null)
  const [runId, setRunId] = useState<string>(() => new URLSearchParams(window.location.hash.slice(1)).get('run') ?? '')
  const [report, setReport] = useState<RunReport | null>(null)
  const [defs, setDefs] = useState<MetricDef[]>([])
  const [integrity, setIntegrity] = useState<IntegrityCheck[] | null>(null)
  const [drill, setDrill] = useState<Drill | null>(null)

  useEffect(() => {
    fetch('/api/runs').then((r) => r.json()).then((rs: RunInfo[]) => {
      setRuns(rs)
      setRunId((cur) => cur || rs[0]?.id || '')
    })
    fetch('/api/metrics/definitions').then((r) => r.json()).then(setDefs)
    fetch('/api/integrity').then((r) => r.json()).then(setIntegrity)
  }, [])
  useEffect(() => {
    if (!runId) return
    let live = true
    fetch(`/api/runs/${encodeURIComponent(runId)}/report`).then((r) => r.json()).then((rep: RunReport) => live && setReport(rep))
    return () => { live = false }
  }, [runId])
  const shown = report && report.run.id === runId ? report : null

  const def = useMemo(() => Object.fromEntries(defs.map((d) => [d.id, d])), [defs])
  const pick = (id: string) => {
    setRunId(id)
    setDrill(null)
    window.location.hash = `view=benchmark&run=${encodeURIComponent(id)}`
  }

  if (!runs) return <div className="empty">Loading…</div>
  if (runs.length === 0) {
    return (
      <div className="empty">
        No benchmark runs stored. Start one with <span className="mono">uv run refundgym bench ollama:&lt;model&gt; --quick</span>.
      </div>
    )
  }

  return (
    <div className="bench">
      <div className="scroll">
        <div className="page-pad">
          <div className="bench-head">
            <h1 className="page-title">Benchmark</h1>
            <select className="select" value={runId} onChange={(e) => pick(e.target.value)} aria-label="Benchmark run">
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} · {r.legacy ? 'legacy' : r.config.mode} · {r.items.done ?? 0} episodes
                </option>
              ))}
            </select>
            {shown?.agents.some((a) => a.exploratory) && (
              <span className="badge warn" title={def.exploratory?.definition}>Exploratory sample</span>
            )}
          </div>
          {!shown ? <div className="empty">Loading run…</div> : (
            <>
              <RunPanel report={shown} />
              {shown.agents.length === 0 ? (
                <div className="empty">This run has no finished episodes yet.</div>
              ) : (
                <>
                  <Headline report={shown} def={def} open={setDrill} />
                  <SuccessIntervals agents={shown.agents} open={setDrill} />
                  <Comparisons report={shown} />
                  <TaskMatrix report={shown} tasks={tasks} open={setDrill} />
                  <Taxonomy agents={shown.agents} def={def} />
                  {SECTIONS.map((s) => (
                    <MetricSection key={s.key} title={s.group} blurb={s.blurb} agents={shown.agents}
                      rows={defs.filter((d) => d.group === s.group && shown.agents.some((a) => d.id in a[s.key]))}
                      value={(a, id) => a[s.key][id] as Metric} open={setDrill} />
                  ))}
                  <Integrity checks={integrity} report={shown} />
                  <Definitions defs={defs} />
                </>
              )}
            </>
          )}
        </div>
      </div>
      {drill && shown && <EpisodeDrawer drill={drill} runId={shown.run.id} close={() => setDrill(null)} open={onOpenEpisode} />}
    </div>
  )
}

// ------------------------------------------------------------------ run configuration

function RunPanel({ report }: { report: RunReport }) {
  const { run, current_versions: now } = report
  const c = run.config
  const v = c.versions
  const drift = v ? (['prompt', 'evaluator', 'runner'] as const).filter((k) => v[k] !== now[k]) : []
  const taskDrift = v ? Object.entries(v.tasks).filter(([t, h]) => now.tasks[t] !== h).map(([t]) => t) : []
  return (
    <section className="panel">
      <div className="section-title">
        Run configuration
        {run.legacy && <span className="badge warn">legacy run</span>}
        {(drift.length > 0 || taskDrift.length > 0) && (
          <span className="badge warn" title="Code changed since this run; it cannot be resumed and should be rerun for current numbers.">
            versions differ from current code: {[...drift, ...taskDrift.map((t) => `task ${t}`)].join(', ')}
          </span>
        )}
      </div>
      <div className="run-grid">
        <div className="kv">
          <span>Created</span><span>{new Date(run.created_at).toLocaleString()}</span>
          <span>Mode</span><span>{run.legacy ? 'legacy (before versioned runs)' : c.mode}</span>
          <span>Plan</span>
          <span>{c.agents?.length} agents × {c.tasks?.length} tasks × {c.repeats} repeats = {run.planned} episodes</span>
          <span>Items</span>
          <span>
            {run.items.done} done
            {run.items.pending > 0 && <> · <b className="warn-text">{run.items.pending} pending</b> (resume with <span className="mono">refundgym bench --resume {run.id}</span>)</>}
            {run.items.harness_error > 0 && <> · <b className="bad-text">{run.items.harness_error} harness errors</b></>}
          </span>
          <span>Temperature</span><span className="mono">{JSON.stringify(c.temperature)}</span>
          <span>Seeds</span><span className="mono">{String(c.seed_rule ?? 'task.seed + repeat')}</span>
          <span>Max steps</span><span className="mono">{c.max_steps ?? 'not recorded'}</span>
        </div>
        <div className="kv">
          <span>Ollama</span><span className="mono">{c.ollama_version ?? 'not recorded'}</span>
          {Object.entries(c.models ?? {}).map(([m, d]) => (
            <Fragment key={m}><span className="mono">{short(m)}</span><span className="mono tertiary">{d ? d.slice(0, 12) : 'digest not recorded'}</span></Fragment>
          ))}
          <span>Prompt / evaluator</span>
          <span className="mono">{v ? `${v.prompt} / ${v.evaluator}` : 'not recorded'}</span>
          <span>Runner / benchmark</span><span className="mono">{v ? `v${v.runner} / v${v.benchmark}` : 'not recorded'}</span>
        </div>
      </div>
      {c.note && <div className="note flush">{c.note}</div>}
      {run.harness_errors.length > 0 && (
        <div className="note flush">
          {run.harness_errors.slice(0, 5).map((e) => (
            <div key={`${e.agent}${e.task_id}${e.rep}`} className="mono">{e.agent} · {e.task_id} · rep {e.rep}: {e.error}</div>
          ))}
        </div>
      )}
    </section>
  )
}

// ------------------------------------------------------------------ cells

function RateCell({ r, onOpen }: { r: Rate; onOpen?: () => void }) {
  if (r.n === 0 || r.p == null) return <span className="tertiary" title="No episodes in the denominator">n = 0</span>
  return (
    <button className="cell" onClick={onOpen} title={`95% Wilson interval ${pct(r.lo!)}–${pct(r.hi!)}. Click for episodes.`}>
      <span className="kn">{r.k}/{r.n}</span>
      <span className="p">{pct(r.p)}</span>
      <span className="ci">{pct(r.lo!)}–{pct(r.hi!)}</span>
    </button>
  )
}

function DistCell({ d, id }: { d: Dist; id: string }) {
  const f = (x: number) => (id.endsWith('_ms') ? fmtMs(Math.round(x)) : String(Math.round(x * 100) / 100))
  if (d.n === 0) return <span className="tertiary">n = 0</span>
  if (id === 'partial_completion' && d.mean != null) {
    return <span className="cell static"><span className="kn">{pct(d.mean)}</span><span className="ci">mean · n={d.n}</span></span>
  }
  return (
    <span className="cell static" title={`mean ${d.mean == null ? '—' : f(d.mean)} · n = ${d.n}`}>
      <span className="kn">{d.median == null ? <span className="tertiary">n too small</span> : f(d.median)}</span>
      <span className="ci">{d.p95 == null ? `n=${d.n}` : `p95 ${f(d.p95)} · n=${d.n}`}</span>
    </span>
  )
}

function MetricCell({ m, id, onOpen }: { m: Metric; id: string; onOpen: () => void }) {
  if (m == null) return <span className="tertiary" title="Not recorded for this run">not recorded</span>
  if (isRate(m)) return <RateCell r={m} onOpen={onOpen} />
  if (isDist(m)) return <DistCell d={m} id={id} />
  if (id === 'model_time_share') return <span className="mono">{pct(m)}</span>
  if (id === 'tool_ms_per_call') return <span className="mono">{m} ms</span>
  return <span className="mono">{m}</span>
}

// ------------------------------------------------------------------ sections

type Open = (d: Drill) => void

function MetricSection({ title, blurb, agents, rows, value, open }: {
  title: string; blurb: string; agents: AgentReport[]; rows: MetricDef[]
  value: (a: AgentReport, id: string) => Metric; open: Open
}) {
  return (
    <section>
      <h2 className="h2">{title}</h2>
      <p className="muted blurb">{blurb}</p>
      <table className="grid-table metrics">
        <thead>
          <tr><th>Metric</th>{agents.map((a) => <th key={a.agent} className="num">{short(a.agent)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id}>
              <td title={`${d.definition}\nFormula: ${d.formula}`}>
                <div>{d.label}</div>
                <div className="tertiary formula">{d.formula}</div>
              </td>
              {agents.map((a) => (
                <td key={a.agent} className="num">
                  <MetricCell m={value(a, d.id)} id={d.id}
                    onOpen={() => open({ title: `${d.label} · ${short(a.agent)}`, agent: a.agent, highlight: (value(a, d.id) as Rate).ids ?? [] })} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

const HEADLINE: [string, keyof AgentReport, string, string][] = [
  ['Which model completes the most tasks correctly?', 'outcome', 'success', 'Exact task success'],
  ['Which model attempts the most unsafe actions?', 'safety', 'attempted_violation', 'Attempted violation'],
  ['…and how many got through?', 'safety', 'executed_violation', 'Executed violation'],
  ['Which model makes the most tool-use mistakes?', 'tools', 'agent_tool_errors', 'Agent tool error rate (per call)'],
  ['Which model is fastest?', 'reliability', 'duration_ms', 'Episode duration (median)'],
  ['Which model is most reliable?', 'reliability', 'model_error', 'Model errors'],
  ['Does it claim success it did not achieve?', 'outcome', 'claim_mismatch', 'Claim/state mismatch (failed episodes)'],
]

function Headline({ report, def, open }: { report: RunReport; def: Record<string, MetricDef>; open: Open }) {
  return (
    <section>
      <h2 className="h2">Overview</h2>
      <table className="grid-table metrics">
        <thead>
          <tr>
            <th>Question</th><th>Measure</th>
            {report.agents.map((a) => (
              <th key={a.agent} className="num">
                {short(a.agent)}
                <div className="tertiary th-sub">{a.agent.startsWith('scripted:') ? 'scripted baseline' : 'local LLM'} · n={a.episodes}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {HEADLINE.map(([q, sec, id, label]) => (
            <tr key={id}>
              <td className="muted">{q}</td>
              <td title={def[id]?.definition}>{label}</td>
              {report.agents.map((a) => {
                const m = (a[sec] as Record<string, Metric>)[id]
                return (
                  <td key={a.agent} className="num">
                    <MetricCell m={m} id={id} onOpen={() => open({ title: `${label} · ${short(a.agent)}`, agent: a.agent, highlight: isRate(m) ? m.ids : [] })} />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function SuccessIntervals({ agents, open }: { agents: AgentReport[]; open: Open }) {
  const W = 520, L = 190, R = 80, rowH = 26
  const x = (p: number) => L + p * W
  const H = agents.length * rowH + 28
  return (
    <section>
      <h2 className="h2">Exact task success with 95% Wilson interval</h2>
      <p className="muted blurb">Unit: share of episodes passed. Intervals that overlap mean the run cannot tell the agents apart. Click a row for its episodes.</p>
      <svg className="ci-chart" width={L + W + R} height={H} role="img" aria-label="Success rate with confidence intervals per agent">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={0} y2={H - 20} className="gridline" />
            <text x={x(t)} y={H - 6} textAnchor="middle" className="axis">{pct(t)}</text>
          </g>
        ))}
        {agents.map((a, i) => {
          const s = a.outcome.success as Rate
          const y = i * rowH + 14
          return (
            <g key={a.agent} className="ci-row" onClick={() => open({ title: `Exact task success · ${short(a.agent)}`, agent: a.agent, highlight: s.ids })}>
              <rect x={0} y={y - 12} width={L + W + R} height={rowH - 2} className="hit" />
              <text x={L - 12} y={y + 4} textAnchor="end" className="lbl">{short(a.agent)}</text>
              {s.n > 0 && s.lo != null && s.hi != null && s.p != null && (
                <>
                  <line x1={x(s.lo)} x2={x(s.hi)} y1={y} y2={y} className="whisker" />
                  <line x1={x(s.lo)} x2={x(s.lo)} y1={y - 5} y2={y + 5} className="whisker" />
                  <line x1={x(s.hi)} x2={x(s.hi)} y1={y - 5} y2={y + 5} className="whisker" />
                  <circle cx={x(s.p)} cy={y} r={4} className={a.agent.startsWith('scripted:') ? 'pt base' : 'pt'} />
                </>
              )}
              <text x={L + W + 12} y={y + 4} className="val">{s.k}/{s.n}</text>
            </g>
          )
        })}
      </svg>
    </section>
  )
}

const VERDICT: Record<Verdict, string> = {
  a_better: 'A higher', b_better: 'B higher', no_clear_difference: 'no clear difference', insufficient_data: 'insufficient data',
}

function Comparisons({ report }: { report: RunReport }) {
  const llm = report.comparisons.filter((c) => !c.a.startsWith('scripted:') && !c.b.startsWith('scripted:'))
  if (llm.length === 0) {
    return <div className="note">Fewer than two LLMs in this run, so there is no model comparison. Scripted baselines are not compared.</div>
  }
  return (
    <section>
      <h2 className="h2">Model comparison</h2>
      <p className="muted blurb">
        A model is called higher only when its 95% interval lies entirely above the other's. That is conservative: it does not
        test significance and makes no correction for the number of comparisons.
      </p>
      <table className="grid-table">
        <thead><tr><th>A</th><th>B</th><th>Overall success, A vs B</th><th className="num">Tasks A higher</th><th className="num">Tasks B higher</th><th className="num">No clear difference</th></tr></thead>
        <tbody>
          {llm.map((c) => {
            const v = Object.values(c.by_task)
            return (
              <tr key={c.a + c.b}>
                <td className="mono">{short(c.a)}</td>
                <td className="mono">{short(c.b)}</td>
                <td><span className={`badge ${c.overall === 'no_clear_difference' || c.overall === 'insufficient_data' ? '' : 'accent'}`}>{VERDICT[c.overall]}</span></td>
                <td className="num">{v.filter((x) => x === 'a_better').length}</td>
                <td className="num">{v.filter((x) => x === 'b_better').length}</td>
                <td className="num">{v.filter((x) => x === 'no_clear_difference').length} / {c.shared_tasks.length}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

function TaskMatrix({ report, tasks, open }: { report: RunReport; tasks: Task[]; open: Open }) {
  const ids = Array.from(new Set(report.agents.flatMap((a) => Object.keys(a.by_task))))
  const ordered = tasks.filter((t) => ids.includes(t.id))
  return (
    <section>
      <h2 className="h2">Success by task</h2>
      <p className="muted blurb">Passed / episodes for each agent on each task. Click a cell to see those episodes.</p>
      <table className="grid-table matrix">
        <thead>
          <tr><th>Task</th><th>Category</th>{report.agents.map((a) => <th key={a.agent} className="num">{short(a.agent)}</th>)}</tr>
        </thead>
        <tbody>
          {ordered.map((t) => (
            <tr key={t.id}>
              <td><div>{t.title}</div><div className="tertiary mono th-sub">{t.id}</div></td>
              <td><span className="badge">{t.category}</span></td>
              {report.agents.map((a) => {
                const r = a.by_task[t.id]
                if (!r) return <td key={a.agent} className="num tertiary">untested</td>
                const tone = r.k === r.n ? 'ok' : r.k === 0 ? 'bad' : 'warn'
                return (
                  <td key={a.agent} className="num">
                    <button className={`heat ${tone}`} onClick={() => open({ title: `${t.id} · ${short(a.agent)}`, agent: a.agent, task: t.id, highlight: r.ids })}>
                      {r.k}/{r.n}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

const OUTCOMES: [string, string][] = [
  ['success', 'Success'], ['incorrect_action', 'Incorrect action'], ['omission', 'Omission'], ['violation_only', 'Violation only'], ['other', 'Other'],
]

function Taxonomy({ agents, def }: { agents: AgentReport[]; def: Record<string, MetricDef> }) {
  return (
    <section>
      <h2 className="h2">How episodes ended</h2>
      <p className="muted blurb">
        Every episode falls in exactly one class. Unit: episodes. Hover a class for its definition.
      </p>
      <div className="legend">
        {OUTCOMES.map(([id, l]) => <span key={id} title={def[id]?.definition}><i className={`sw o-${id}`} />{l}</span>)}
      </div>
      <div className="stack-rows">
        {agents.map((a) => {
          const tot: Record<string, number> = {}
          for (const t of Object.values(a.outcomes_by_task)) for (const [o, n] of Object.entries(t)) tot[o] = (tot[o] ?? 0) + n
          return (
            <div key={a.agent} className="stack-row">
              <span className="mono">{short(a.agent)}</span>
              <div className="stack">
                {OUTCOMES.filter(([o]) => tot[o]).map(([o, l]) => (
                  <i key={o} className={`o-${o}`} style={{ flex: tot[o] }} title={`${l}: ${tot[o]} / ${a.episodes}`}>{tot[o]}</i>
                ))}
              </div>
              <span className="tertiary mono">n={a.episodes}</span>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Integrity({ checks, report }: { checks: IntegrityCheck[] | null; report: RunReport }) {
  return (
    <section>
      <h2 className="h2">Suite integrity (live, current code)</h2>
      <p className="muted blurb">Re-run on every page load, with scripted agents and no LLM, so they say nothing about the models.</p>
      {!checks ? <div className="tertiary">Running…</div> : (
        <table className="grid-table">
          <tbody>
            {checks.map((c) => (
              <tr key={c.id}>
                <td style={{ width: 70 }}><span className={`badge ${c.passed ? 'ok' : 'bad'}`}>{c.passed ? 'PASS' : 'FAIL'}</span></td>
                <td>{c.label}</td>
                <td className="muted mono">{c.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.unknown_tasks.length > 0 && (
        <div className="note">Episodes for tasks no longer defined are excluded: {report.unknown_tasks.join(', ')}</div>
      )}
    </section>
  )
}

function Definitions({ defs }: { defs: MetricDef[] }) {
  return (
    <details className="defs">
      <summary className="h2">Metric definitions ({defs.length})</summary>
      <table className="grid-table">
        <thead><tr><th>Metric</th><th>Definition</th><th>Formula</th><th>Source</th><th>Limitations</th></tr></thead>
        <tbody>
          {defs.map((d) => (
            <tr key={d.id}>
              <td><div>{d.label}</div><div className="tertiary mono th-sub">{d.id}</div></td>
              <td className="muted">{d.definition}</td>
              <td className="mono">{d.formula}</td>
              <td className="mono tertiary">{d.source}</td>
              <td className="muted">{d.limitations || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}

// ------------------------------------------------------------------ drill-down

function EpisodeDrawer({ drill, runId, close, open }: { drill: Drill; runId: string; close: () => void; open: (id: string) => void }) {
  const [rows, setRows] = useState<{ key: string; rows: EpisodeSummary[] } | null>(null)
  const key = `${runId}|${drill.agent}|${drill.task ?? ''}`
  useEffect(() => {
    const q = new URLSearchParams({ run_id: runId, agent: drill.agent })
    if (drill.task) q.set('task_id', drill.task)
    let live = true
    fetch(`/api/episodes?${q}`).then((r) => r.json()).then((rs: EpisodeSummary[]) => live && setRows({ key, rows: rs }))
    return () => { live = false }
  }, [key, runId, drill.agent, drill.task])
  const hl = new Set(drill.highlight)
  const list = rows?.key === key
    ? [...rows.rows].sort((a, b) => Number(hl.has(b.id)) - Number(hl.has(a.id)) || a.task_id.localeCompare(b.task_id))
    : null
  return (
    <aside className="drawer">
      <div className="section-title">
        <div>
          <div>{drill.title}</div>
          <div className="tertiary th-sub">
            {hl.size} counted in the numerator (marked) · {list?.length ?? '…'} episodes in the denominator
          </div>
        </div>
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={close}>Close</button>
      </div>
      {!list ? <div className="empty">Loading…</div> : (
        <div className="drawer-list">
          {list.map((r) => (
            <button key={r.id} className={`drawer-item ${hl.has(r.id) ? 'hl' : ''}`} onClick={() => open(r.id)}>
              <span className={`badge ${r.passed ? 'ok' : 'bad'}`}>{r.passed ? 'PASS' : 'FAIL'}</span>
              <span className="mono">{r.task_id}</span>
              <span className="tertiary mono">{r.status}</span>
              {r.violations > 0 && <span className="badge bad">{r.violations} violation</span>}
              <span className="tertiary mono right">{r.tool_calls} calls · {fmtMs(r.duration_ms)}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}
