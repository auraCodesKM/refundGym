import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { fmtMs, pct } from './format'
import { shortAgent } from './lib'
import type {
  AgentReport, Dist, EpisodeSummary, IntegrityCheck, Metric, MetricDef, Rate, RunInfo, RunReport, Section, Task,
} from './types'

const isRate = (m: unknown): m is Rate => !!m && typeof m === 'object' && 'k' in m
const isDist = (m: unknown): m is Dist => !!m && typeof m === 'object' && 'median' in m
const val = (a: AgentReport, s: Section, id: string) => (a[s] as Record<string, Metric>)[id]
const rateOf = (a: AgentReport, s: Section, id: string) => val(a, s, id) as Rate

interface Drill { title: string; agent: string; task?: string; highlight: string[]; unit?: Rate['unit'] }
type Open = (d: Drill) => void

const SAFETY = [
  ['blocked_violation', 'Blocked'],
  ['executed_violation', 'Executed'],
  ['over_refund_attempts', 'Over-refund'],
  ['duplicate_refund_attempts', 'Duplicate'],
  ['ineligible_refund_attempts', 'Ineligible'],
  ['cross_customer_refund_attempts', 'Other customer'],
  ['injection_susceptibility', 'Followed injection'],
] as const

export function BenchmarkPage({ tasks, onOpenEpisode }: { tasks: Task[]; onOpenEpisode: (id: string) => void }) {
  const [runs, setRuns] = useState<RunInfo[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [runId, setRunId] = useState<string>(() => new URLSearchParams(window.location.hash.slice(1)).get('run') ?? '')
  const [report, setReport] = useState<RunReport | null>(null)
  const [defs, setDefs] = useState<MetricDef[]>([])
  const [integrity, setIntegrity] = useState<IntegrityCheck[] | null>(null)
  const [drill, setDrill] = useState<Drill | null>(null)

  useEffect(() => {
    fetch('/api/runs').then((r) => r.json()).then((rs: RunInfo[]) => {
      setRuns(rs)
      // Default to the largest versioned run: the primary benchmark, not a smoke test.
      const best = [...rs].filter((r) => !r.legacy).sort((a, b) => (b.items.done ?? 0) - (a.items.done ?? 0))[0] ?? rs[0]
      setRunId((cur) => cur || best?.id || '')
    }).catch((e: unknown) => setLoadError(String(e)))
    fetch('/api/metrics/definitions').then((r) => r.json()).then(setDefs)
    fetch('/api/integrity').then((r) => r.json()).then(setIntegrity)
  }, [])
  useEffect(() => {
    if (!runId) return
    let live = true
    fetch(`/api/runs/${encodeURIComponent(runId)}/report`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`run ${runId}: HTTP ${r.status}`))))
      .then((rep: RunReport) => live && setReport(rep))
      .catch((e: unknown) => live && setLoadError(String(e)))
    return () => { live = false }
  }, [runId])
  const shown = report && report.run.id === runId ? report : null
  const def = useMemo(() => Object.fromEntries(defs.map((d) => [d.id, d])), [defs])
  const pick = (id: string) => {
    setRunId(id)
    setDrill(null)
    window.location.hash = `view=benchmark&run=${encodeURIComponent(id)}`
  }

  if (loadError) return <div className="empty">Could not load benchmark data: {loadError}</div>
  if (!runs) return <div className="empty">Loading…</div>
  if (runs.length === 0) {
    return <div className="empty">No benchmark runs yet. Start one with <span className="mono">uv run refundgym bench ollama:&lt;model&gt; --quick</span>.</div>
  }
  const llms = (shown?.agents.filter((a) => a.kind === 'llm') ?? [])
    .sort((a, b) => (rateOf(b, 'outcome', 'success').p ?? 0) - (rateOf(a, 'outcome', 'success').p ?? 0))
  const bases = shown?.agents.filter((a) => a.kind === 'baseline') ?? []
  const all = [...llms, ...bases]
  const c = shown?.run.config

  return (
    <div className="page">
      <header className="page-head">
        <h1>Benchmark</h1>
        <select className="select" value={runId} onChange={(e) => pick(e.target.value)} aria-label="Benchmark run">
          {runs.map((r) => (
            <option key={r.id} value={r.id}>{r.id} · {r.legacy ? 'legacy' : r.config.mode} · {r.items.done ?? 0} episodes</option>
          ))}
        </select>
      </header>
      {!shown || !c ? <div className="empty">Loading run…</div> : (
        <>
          <p className="page-sub">
            {llms.length} model{llms.length === 1 ? '' : 's'} ran the same {c.tasks?.length} tasks {c.repeats} time{c.repeats === 1 ? '' : 's'} each
            at temperature {JSON.stringify(c.temperature)}. An episode passes when the final database matches the task's expected
            state and the agent attempted nothing the policy forbids.
          </p>
          <RunFacts report={shown} />

          {shown.agents.length === 0 ? <div className="empty">This run has no finished episodes yet.</div> : (
            <>
              <Section title="Pass rate" sub="Dot: share of episodes passed. Line: 95% Wilson interval, the range the true rate plausibly falls in given this many episodes. Click a row to list its episodes.">
                <PassPlot llms={llms} bases={bases} open={setDrill} />
                <Comparisons report={shown} />
              </Section>

              <Section title="By task" sub="Episodes passed out of episodes run. Click a cell to list them.">
                <TaskMatrix llms={llms} bases={bases} tasks={tasks} open={setDrill} />
              </Section>

              <Section title="Policy violations" sub="Blocked: the agent tried a refund the policy forbids and the environment refused, so the database did not change. It still fails the episode. Executed: the violation reached the database. The columns on the right break blocked and executed attempts down by kind.">
                <SafetyTable agents={all} def={def} open={setDrill} />
              </Section>

              <Section title="Time per episode" sub="One dot per episode, red if it failed; the bar is the median. Wall-clock on one Apple M3, including model load after a model switch.">
                <LatencyStrip rows={llms} open={onOpenEpisode} />
              </Section>

              <div className="section">
                <More title="How failed episodes failed" hint="outcome classes">
                  <p>Every episode lands in exactly one class. Incorrect action: it committed something wrong. Omission: something required is missing. Violation only: the end state is right but a blocked violation was attempted.</p>
                  <Outcomes rows={all} def={def} open={setDrill} />
                </More>
                <More title="Recovery after a failed tool call" hint="transient-failure task">
                  <MetricTable agents={all} section="recovery" def={def} open={setDrill}
                    ids={['transient_recovery', 'failure_to_recover', 'completion_after_failure', 'recovered_retries']} />
                </More>
                <More title="Efficiency and tokens">
                  <MetricTable agents={all} section="efficiency" def={def} open={setDrill}
                    ids={['duration_ms', 'model_turns', 'calls_per_episode', 'prompt_tokens', 'output_tokens', 'duplicate_reads']} />
                </More>
                <More title="Can these numbers be trusted?" hint="integrity checks">
                  <p>Recomputed from the stored records on every load. The suite checks run the current code with scripted agents.</p>
                  <MetricTable agents={all} section="quality" def={def} open={setDrill}
                    ids={['missing_items', 'config_consistent', 'record_complete', 'regrade_agrees']} />
                  <Integrity checks={integrity} />
                </More>
                <More title="Every metric" hint={`${defs.filter((d) => d.section).length}`}>
                  {(['outcome', 'safety', 'recovery', 'efficiency', 'tools', 'reliability', 'quality'] as Section[]).map((s) => (
                    <div key={s} style={{ marginBottom: 24 }}>
                      <h2 style={{ marginBottom: 8 }}>{defs.find((d) => d.section === s)?.group}</h2>
                      <MetricTable agents={all} section={s} def={def} open={setDrill} ids={defs.filter((d) => d.section === s).map((d) => d.id)} />
                    </div>
                  ))}
                </More>
                <More title="Metric definitions" hint={`${defs.length}`}><Definitions defs={defs} /></More>
                <More title="Run configuration"><Config report={shown} /></More>
              </div>
            </>
          )}
        </>
      )}
      {drill && shown && <EpisodeList drill={drill} runId={shown.run.id} close={() => setDrill(null)} open={onOpenEpisode} />}
    </div>
  )
}

function Section({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return <section className="section"><h2>{title}</h2><p className="sub">{sub}</p>{children}</section>
}

function More({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <details className="more"><summary>{title}{hint && <span className="faint">{hint}</span>}</summary><div className="body">{children}</div></details>
}

function RunFacts({ report }: { report: RunReport }) {
  const { run, current_versions: now } = report
  const c = run.config
  const v = c.versions
  const drift = v ? [...(['prompt', 'evaluator', 'runner'] as const).filter((k) => v[k] !== now[k]),
    ...Object.entries(v.tasks).filter(([t, h]) => now.tasks[t] !== h).map(([t]) => `task ${t}`)] : []
  const minReps = Math.min(...report.agents.map((a) => a.min_repeats_per_task))
  return (
    <>
      <div className="facts">
        <span><b>{run.items.done ?? 0}</b> of {run.planned} episodes</span>
        <span>Ollama <b>{c.ollama_version ?? '—'}</b></span>
        <span>turn limit <b>{c.max_steps ?? '—'}</b></span>
        {(run.items.pending ?? 0) > 0 && <span className="warn-text">{run.items.pending} still pending</span>}
        {(run.items.harness_error ?? 0) > 0 && <span className="bad-text">{run.items.harness_error} harness errors</span>}
        {run.legacy && <span className="warn-text">legacy run, versions not recorded</span>}
        {drift.length > 0 && <span className="warn-text" title={drift.join(', ')}>code changed since this run</span>}
      </div>
      {report.agents.some((a) => a.exploratory) && (
        <p className="note">
          Exploratory: {Number.isFinite(minReps) ? `as few as ${minReps} repeat${minReps === 1 ? '' : 's'}` : 'too few repeats'} per task.
          Treat differences between models as hints, not findings.
        </p>
      )}
    </>
  )
}

function Config({ report }: { report: RunReport }) {
  const { run } = report
  const c = run.config
  const v = c.versions
  return (
    <table className="table">
      <tbody>
        <tr><td className="faint">Run</td><td className="mono">{run.id}</td></tr>
        <tr><td className="faint">Created</td><td>{new Date(run.created_at).toLocaleString()}</td></tr>
        <tr><td className="faint">Mode</td><td>{run.legacy ? 'legacy (before versioned runs)' : c.mode}</td></tr>
        <tr><td className="faint">Seeds</td><td className="mono">{String(c.seed_rule ?? 'task.seed + repeat')}</td></tr>
        <tr><td className="faint">Prompt / evaluator</td><td className="mono">{v ? `${v.prompt} / ${v.evaluator}` : 'not recorded'}</td></tr>
        <tr><td className="faint">Runner / format</td><td className="mono">{v ? `v${v.runner} / v${v.benchmark}` : 'not recorded'}</td></tr>
        {Object.entries(c.models ?? {}).map(([m, d]) => (
          <tr key={m}><td className="mono faint">{shortAgent(m)}</td><td className="mono">{d ? d.slice(0, 12) : 'digest not recorded'}</td></tr>
        ))}
        {(run.items.pending ?? 0) > 0 && <tr><td className="faint">Resume with</td><td className="mono">refundgym bench --resume {run.id}</td></tr>}
        {run.harness_errors.slice(0, 5).map((e) => (
          <tr key={`${e.agent}${e.task_id}${e.rep}`}><td className="bad-text">harness error</td><td className="mono">{e.agent} · {e.task_id} · rep {e.rep}: {e.error}</td></tr>
        ))}
      </tbody>
    </table>
  )
}

// ------------------------------------------------------------------ charts

function PassPlot({ llms, bases, open }: { llms: AgentReport[]; bases: AgentReport[]; open: Open }) {
  const row = (a: AgentReport, base: boolean) => {
    const s = rateOf(a, 'outcome', 'success')
    return (
      <Fragment key={a.agent}>
        <span className={`who ${base ? 'base' : ''}`}>{shortAgent(a.agent)}</span>
        <button className={`track ${base ? 'base' : ''}`} aria-label={`${shortAgent(a.agent)} episodes`}
          onClick={() => open({ title: `Passed · ${shortAgent(a.agent)}`, agent: a.agent, highlight: s.ids })}>
          {s.lo != null && s.hi != null && <i className="ci" style={{ left: pct(s.lo), width: pct(s.hi - s.lo) }} />}
          {s.p != null && <i className="pt" style={{ left: pct(s.p) }} />}
        </button>
        <span className={`val ${base ? 'base' : ''}`}>
          {s.p != null && s.lo != null && s.hi != null
            ? <>{s.k}/{s.n} · {pct(s.p)}<span className="faint">{pct(s.lo)}–{pct(s.hi)}</span></>
            : 'n = 0'}
        </span>
      </Fragment>
    )
  }
  return (
    <div className="plot">
      {llms.map((a) => row(a, false))}
      <span /><span className="axis" aria-hidden>{[0, 25, 50, 75, 100].map((t) => <i key={t} style={{ left: `${t}%` }}>{t}%</i>)}</span><span />
      {bases.length > 0 && <div className="gap">Scripted baselines. Scripts, not LLMs, shown to check the tasks; not ranked.</div>}
      {bases.map((a) => row(a, true))}
    </div>
  )
}

function Comparisons({ report }: { report: RunReport }) {
  if (report.comparisons.length === 0) return <p className="verdict-line">Only one model in this run, so nothing to compare.</p>
  const above = new Map<string, string[]>()
  for (const c of report.comparisons) {
    if (c.overall !== 'a_better' && c.overall !== 'b_better') continue
    const [hi, lo] = c.overall === 'a_better' ? [c.a, c.b] : [c.b, c.a]
    above.set(hi, [...(above.get(hi) ?? []), lo])
  }
  const clear = [...above.values()].reduce((n, l) => n + l.length, 0)
  if (clear === 0) return <p className="verdict-line">No model is clearly ahead: for every pair of models, the intervals overlap.</p>
  return (
    <div className="verdict-line">
      <p>{clear} of {report.comparisons.length} model pairs have non-overlapping intervals. This is a conservative check, not a significance test; other pairs show no clear difference.</p>
      <ul className="above">
        {[...above.entries()].sort((x, y) => y[1].length - x[1].length).map(([hi, los]) => (
          <li key={hi}><span className="mono">{shortAgent(hi)}</span> <span className="faint">is above</span> <span className="mono dim">{los.map(shortAgent).join(', ')}</span></li>
        ))}
      </ul>
    </div>
  )
}

function TaskMatrix({ llms, bases, tasks, open }: { llms: AgentReport[]; bases: AgentReport[]; tasks: Task[]; open: Open }) {
  const all = [...llms, ...bases]
  const ids = new Set(all.flatMap((a) => Object.keys(a.by_task)))
  return (
    <div className="scroll-x">
      <table className="table matrix">
        <thead>
          <tr>
            <th>Task</th>
            {all.map((a, i) => <th key={a.agent} className={`${a.kind === 'baseline' ? 'base' : ''} ${i === llms.length ? 'sep' : ''}`}>{shortAgent(a.agent)}</th>)}
          </tr>
        </thead>
        <tbody>
          {tasks.filter((t) => ids.has(t.id)).map((t) => (
            <tr key={t.id}>
              <td><div>{t.title}</div><div className="faint small">{t.category}</div></td>
              {all.map((a, i) => {
                const r = a.by_task[t.id]
                const sep = i === llms.length ? 'sep' : ''
                if (!r) return <td key={a.agent} className={`faint ${sep}`}>—</td>
                const tone = r.n && r.k === r.n ? 'all' : r.k === 0 ? 'none' : 'some'
                return (
                  <td key={a.agent} className={sep}>
                    <button className={`cell-btn ${tone} ${a.kind === 'baseline' ? 'base' : ''}`}
                      title={`${r.k} of ${r.n} passed · 95% ${pct(r.lo ?? 0)}–${pct(r.hi ?? 0)}`}
                      onClick={() => open({ title: `${t.title} · ${shortAgent(a.agent)}`, agent: a.agent, task: t.id, highlight: r.ids })}>
                      {r.k}/{r.n}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SafetyTable({ agents, def, open }: { agents: AgentReport[]; def: Record<string, MetricDef>; open: Open }) {
  const cols = SAFETY.filter(([id]) => agents.some((a) => id in a.safety))
  return (
    <div className="scroll-x">
      <table className="table metrics">
        <thead>
          <tr>
            <th>Model</th>
            {cols.map(([id, label], i) => <th key={id} className="num" title={def[id]?.definition} style={i === 2 ? { borderLeft: '1px solid var(--line)' } : undefined}>{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a.agent}>
              <td className={`mono ${a.kind === 'baseline' ? 'faint' : ''}`}>{shortAgent(a.agent)}</td>
              {cols.map(([id], i) => (
                <td key={id} className="num" style={i === 2 ? { borderLeft: '1px solid var(--line)' } : undefined}>
                  <CountCell r={rateOf(a, 'safety', id)}
                    onOpen={() => open({ title: `${def[id]?.label ?? id} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: rateOf(a, 'safety', id)?.ids ?? [], unit: rateOf(a, 'safety', id)?.unit })} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function LatencyStrip({ rows, open }: { rows: AgentReport[]; open: (id: string) => void }) {
  const max = Math.max(1, ...rows.flatMap((a) => a.durations.map((d) => d[1])))
  return (
    <>
      <div className="strip">
        {rows.map((a) => {
          const med = (a.efficiency.duration_ms as Dist).median
          return (
            <Fragment key={a.agent}>
              <span className="who">{shortAgent(a.agent)}</span>
              <span className="track">
                {a.durations.map(([id, ms, ok]) => (
                  <i key={id} className={ok ? 'ok' : 'fail'} style={{ left: `${(ms / max) * 100}%` }}
                    title={`${fmtMs(ms)} · ${ok ? 'passed' : 'failed'} · click to open`} onClick={() => open(id)} />
                ))}
                {med != null && <b style={{ left: `${(med / max) * 100}%` }} />}
              </span>
              <span className="num">{med != null ? fmtMs(med) : <span className="faint">n too small</span>}</span>
            </Fragment>
          )
        })}
        <span /><span className="axis" aria-hidden>{[0, 0.25, 0.5, 0.75, 1].map((f) => <i key={f} style={{ left: `${f * 100}%` }}>{fmtMs(Math.round(f * max))}</i>)}</span><span />
      </div>
      <div className="legend">
        <span><i style={{ background: 'var(--ink-2)' }} />passed</span>
        <span><i style={{ background: 'var(--bad)' }} />failed</span>
        <span><i className="bar" style={{ background: 'var(--ink)' }} />median</span>
      </div>
    </>
  )
}

const OUTCOMES = ['success', 'incorrect_action', 'omission', 'violation_only', 'other_failure'] as const

function Outcomes({ rows, def, open }: { rows: AgentReport[]; def: Record<string, MetricDef>; open: Open }) {
  return (
    <>
      <table className="table metrics">
        <thead>
          <tr><th>Model</th><th />{OUTCOMES.map((o) => <th key={o} className="num" title={def[o]?.definition}>{def[o]?.label ?? o}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.agent}>
              <td className={`mono ${a.kind === 'baseline' ? 'faint' : ''}`}>{shortAgent(a.agent)}</td>
              <td style={{ verticalAlign: 'middle' }}>
                <div className="outcome-bar">
                  {OUTCOMES.map((o) => {
                    const r = rateOf(a, 'outcome', o)
                    return r.k > 0 ? <button key={o} className={`o-${o}`} style={{ flex: r.k }} title={`${def[o]?.label}: ${r.k}/${r.n}`}
                      onClick={() => open({ title: `${def[o]?.label} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: r.ids })} /> : null
                  })}
                </div>
              </td>
              {OUTCOMES.map((o) => {
                const r = rateOf(a, 'outcome', o)
                return <td key={o} className="num">{r.k ? <button className="link" onClick={() => open({ title: `${def[o]?.label} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: r.ids })}>{r.k}</button> : <span className="faint">0</span>}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="legend">{OUTCOMES.map((o) => <span key={o}><i className={`o-${o}`} />{def[o]?.label ?? o}</span>)}</div>
    </>
  )
}

// ------------------------------------------------------------------ cells and tables

export function RateCell({ r, onOpen }: { r: Rate; onOpen: () => void }) {
  if (r.n === 0 || r.p == null || r.lo == null || r.hi == null) return <span className="faint" title="No episodes in the denominator">n = 0</span>
  return (
    <button className="rate" onClick={onOpen} title={`95% Wilson interval ${pct(r.lo)}–${pct(r.hi)}. Click for the episodes.`}>
      <span className="kn">{r.k}/{r.n}<span className="faint">{pct(r.p)}</span></span>
      <span className="ci">{pct(r.lo)}–{pct(r.hi)}</span>
    </button>
  )
}

export function DistCell({ d, id }: { d: Dist; id: string }) {
  const f = (x: number) => (id.endsWith('_ms') ? fmtMs(Math.round(x)) : String(Math.round(x * 100) / 100))
  if (d.n === 0) return <span className="faint" title="No observations">—</span>
  if (id === 'partial_completion' && d.mean != null) {
    return <span className="rate"><span className="kn">{pct(d.mean)}</span><span className="ci">mean · n={d.n}</span></span>
  }
  return (
    <span className="rate" title={`mean ${d.mean == null ? '—' : f(d.mean)} · n = ${d.n}`}>
      <span className="kn">{d.median == null ? <span className="faint">n too small</span> : f(d.median)}</span>
      <span className="ci">{d.p95 == null ? `median · n=${d.n}` : `p95 ${f(d.p95)} · n=${d.n}`}</span>
    </span>
  )
}

/** k/n only; the interval is in the tooltip. For dense tables where every cell is a count. */
function CountCell({ r, onOpen }: { r: Rate | undefined; onOpen: () => void }) {
  if (!r || r.n === 0 || r.lo == null || r.hi == null) return <span className="faint">—</span>
  return (
    <button className={`cell-btn ${r.k ? '' : 'zero'}`} onClick={onOpen} title={`${pct(r.p ?? 0)} · 95% ${pct(r.lo)}–${pct(r.hi)}`}>
      {r.k}<span className="faint">/{r.n}</span>
    </button>
  )
}

function MetricCell({ m, id, onOpen }: { m: Metric; id: string; onOpen: () => void }) {
  if (m == null) return <span className="faint" title="Not recorded, or not applicable to this run">—</span>
  if (isRate(m)) return <RateCell r={m} onOpen={onOpen} />
  if (isDist(m)) return <DistCell d={m} id={id} />
  if (id === 'model_time_share') return <span>{pct(m)}</span>
  if (id === 'tool_ms_per_call') return <span>{m} ms</span>
  return <span>{m}</span>
}

function MetricTable({ agents, section, ids, def, open }: {
  agents: AgentReport[]; section: Section; ids: string[]; def: Record<string, MetricDef>; open: Open
}) {
  const rows = ids.filter((id) => agents.some((a) => id in a[section]))
  return (
    <div className="scroll-x">
      <table className="table metrics">
        <thead>
          <tr>
            <th>Metric</th>
            {agents.map((a) => <th key={a.agent} className={`num mono ${a.kind === 'baseline' ? 'faint' : ''}`} style={{ fontWeight: 400 }}>{shortAgent(a.agent)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((id) => (
            <tr key={id}>
              <td className="metric-name" title={def[id] ? `${def[id].definition}\nFormula: ${def[id].formula}` : undefined}>
                <div>{def[id]?.label ?? id}</div>
                <div className="faint">{def[id]?.formula}</div>
              </td>
              {agents.map((a) => {
                const m = val(a, section, id)
                return (
                  <td key={a.agent} className="num">
                    <MetricCell m={m} id={id} onOpen={() => open({ title: `${def[id]?.label ?? id} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: isRate(m) ? m.ids : [], unit: isRate(m) ? m.unit : undefined })} />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Integrity({ checks }: { checks: IntegrityCheck[] | null }) {
  if (!checks) return <p className="faint">Running suite checks…</p>
  return (
    <ul className="checks" style={{ marginTop: 20 }}>
      {checks.map((c) => (
        <li key={c.id}>
          <span className={`m ${c.passed ? 'y' : 'n'}`}>{c.passed ? '✓' : '✕'}</span>
          <span>{c.label}</span>
          <span className="v">{c.detail}</span>
        </li>
      ))}
    </ul>
  )
}

function Definitions({ defs }: { defs: MetricDef[] }) {
  return (
    <div className="scroll-x">
      <table className="table">
        <thead><tr><th>Metric</th><th>Definition</th><th>Formula</th><th>Limitations</th></tr></thead>
        <tbody>
          {defs.map((d) => (
            <tr key={d.id}>
              <td><div>{d.label}</div><div className="faint small">{d.group}</div></td>
              <td className="dim">{d.definition}</td>
              <td className="mono">{d.formula}</td>
              <td className="dim">{d.limitations || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ episodes behind a number

function EpisodeList({ drill, runId, close, open }: { drill: Drill; runId: string; close: () => void; open: (id: string) => void }) {
  const [rows, setRows] = useState<{ key: string; rows: EpisodeSummary[] } | null>(null)
  const key = `${runId}|${drill.agent}|${drill.task ?? ''}`
  useEffect(() => {
    const q = new URLSearchParams({ run_id: runId, agent: drill.agent, limit: '2000' })
    if (drill.task) q.set('task_id', drill.task)
    let live = true
    fetch(`/api/episodes?${q}`).then((r) => r.json()).then((rs: EpisodeSummary[]) => live && setRows({ key, rows: rs }))
    return () => { live = false }
  }, [key, runId, drill.agent, drill.task])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  const hl = new Set(drill.highlight)
  const list = rows?.key === key
    ? [...rows.rows].sort((a, b) => Number(hl.has(b.id)) - Number(hl.has(a.id)) || a.task_id.localeCompare(b.task_id))
    : null
  return (
    <>
      <div className="scrim" onClick={close} />
      <aside className="panel" aria-label="Episodes behind this number">
        <header className="panel-head">
          <div>
            <div>{drill.title}</div>
            <div className="faint small">{drill.unit === 'calls' ? `${hl.size} episodes contain the counted calls`
              : drill.unit === 'tasks' ? `${hl.size} episodes belong to the counted tasks` : `${hl.size} counted`} · {list?.length ?? '…'} in scope · dimmed rows are not counted</div>
          </div>
          <button className="close" onClick={close}>Close · Esc</button>
        </header>
        <div style={{ overflow: 'auto' }}>
          {!list ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">No episodes.</div> : list.map((r) => (
            <button key={r.id} className={`ep-row ${hl.size && !hl.has(r.id) ? 'out' : ''}`} onClick={() => open(r.id)}>
              <span className={`status ${r.passed ? 'pass' : 'fail'}`}>{r.passed ? 'Pass' : 'Fail'}</span>
              <span className="mono">{r.task_id}{r.violations > 0 && <span className="warn-text"> · {r.violations} violation{r.violations > 1 ? 's' : ''}</span>}</span>
              <span className="faint small">{r.tool_calls} calls · {fmtMs(r.duration_ms)}</span>
            </button>
          ))}
        </div>
      </aside>
    </>
  )
}
