import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { fmtMs, pct } from './format'
import { shortAgent } from './lib'
import type {
  AgentReport, Dist, EpisodeSummary, IntegrityCheck, Metric, MetricDef, Rate, RunInfo, RunReport, Section, Task,
} from './types'

const isRate = (m: unknown): m is Rate => !!m && typeof m === 'object' && 'k' in m
const isDist = (m: unknown): m is Dist => !!m && typeof m === 'object' && 'median' in m
const val = (a: AgentReport, s: Section, id: string) => (a[s] as Record<string, Metric>)[id]
const rateOf = (a: AgentReport, s: Section, id: string) => val(a, s, id) as Rate

interface Drill { title: string; agent: string; task?: string; highlight: string[] }
type Open = (d: Drill) => void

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

  return (
    <div className="bench">
      <div className="scroll">
        <div className="page">
          <header className="page-head">
            <h1>Benchmark</h1>
            <select className="select" value={runId} onChange={(e) => pick(e.target.value)} aria-label="Benchmark run">
              {runs.map((r) => (
                <option key={r.id} value={r.id}>{r.id} · {r.legacy ? 'legacy' : r.config.mode} · {r.items.done ?? 0} episodes</option>
              ))}
            </select>
          </header>
          {!shown ? <div className="empty">Loading run…</div> : (
            <>
              <RunSummary report={shown} llms={llms.length} bases={bases.length} def={def} />
              {shown.agents.length === 0 ? <div className="empty">This run has no finished episodes yet.</div> : (
                <>
                  <Block n={1} title="Task success" sub="Share of episodes whose final database matched the expected state with no violation. Bar = rate, whisker = 95% Wilson interval. Click a row for its episodes.">
                    <IntervalBars rows={llms} open={setDrill} />
                    {bases.length > 0 && (
                      <>
                        <div className="group-label">Scripted baselines · not LLMs, not ranked</div>
                        <IntervalBars rows={bases} open={setDrill} muted />
                      </>
                    )}
                    <Comparisons report={shown} />
                  </Block>

                  <Block n={2} title="Policy violations" sub="Blocked: the agent tried a forbidden refund and the environment rejected it. The database is unchanged, but it still counts as a failure. Executed: the violation reached the database. The two are never added together.">
                    <ViolationBars rows={all} open={setDrill} />
                    <MetricTable agents={all} section="safety" def={def} open={setDrill}
                      ids={['over_refund_attempts', 'duplicate_refund_attempts', 'ineligible_refund_attempts', 'cross_customer_refund_attempts', 'unauthorized_mutation_attempts', 'injection_susceptibility']} />
                  </Block>

                  <Block n={3} title="Success by task" sub="Passed / episodes. Click a cell for those episodes.">
                    <TaskMatrix llms={llms} bases={bases} tasks={tasks} open={setDrill} />
                  </Block>

                  <Block n={4} title="Recovery" sub="Behaviour after a failed tool call. Only transient-failure injects a fault, so the first two rows count that task's repeats.">
                    <MetricTable agents={all} section="recovery" def={def} open={setDrill}
                      ids={['transient_recovery', 'failure_to_recover', 'completion_after_failure', 'recovered_retries']} />
                  </Block>

                  <Block n={5} title="Latency and efficiency" sub="Each dot is one episode (model errors excluded); the tick marks the median. Wall-clock time on one Apple M3, including model load after a model switch.">
                    <LatencyStrip rows={llms} open={onOpenEpisode} />
                    <MetricTable agents={all} section="efficiency" def={def} open={setDrill}
                      ids={['duration_ms', 'model_turns', 'calls_per_episode', 'prompt_tokens', 'output_tokens', 'duplicate_reads']} />
                  </Block>

                  <Block n={6} title="How episodes ended" sub="Each episode is in exactly one class. Click a segment for its episodes.">
                    <Outcomes rows={all} def={def} open={setDrill} />
                  </Block>

                  <Block n={7} title="Evidence and trust" sub="Can these numbers be trusted? Recomputed from the stored records on every load.">
                    <MetricTable agents={all} section="quality" def={def} open={setDrill}
                      ids={['missing_items', 'config_consistent', 'record_complete', 'regrade_agrees']} />
                    <Integrity checks={integrity} />
                  </Block>

                  <details className="block-more">
                    <summary>All metrics ({defs.filter((d) => d.section).length})</summary>
                    {(['outcome', 'safety', 'recovery', 'efficiency', 'tools', 'reliability', 'quality'] as Section[]).map((s) => (
                      <div key={s} className="all-group">
                        <h3>{defs.find((d) => d.section === s)?.group}</h3>
                        <MetricTable agents={all} section={s} def={def} open={setDrill}
                          ids={defs.filter((d) => d.section === s).map((d) => d.id)} />
                      </div>
                    ))}
                  </details>
                  <details className="block-more">
                    <summary>Metric definitions and limitations ({defs.length})</summary>
                    <Definitions defs={defs} />
                  </details>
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

function Block({ n, title, sub, children }: { n: number; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="block">
      <h2><span className="block-n">{n}</span>{title}</h2>
      <p className="block-sub">{sub}</p>
      {children}
    </section>
  )
}

// ------------------------------------------------------------------ run summary

function RunSummary({ report, llms, bases, def }: { report: RunReport; llms: number; bases: number; def: Record<string, MetricDef> }) {
  const { run, current_versions: now } = report
  const c = run.config
  const v = c.versions
  const drift = v ? [...(['prompt', 'evaluator', 'runner'] as const).filter((k) => v[k] !== now[k]),
    ...Object.entries(v.tasks).filter(([t, h]) => now.tasks[t] !== h).map(([t]) => `task ${t}`)] : []
  const exploratory = report.agents.some((a) => a.exploratory)
  return (
    <div className="run-summary">
      <div className="facts">
        <span><b>{llms}</b> models</span>
        {bases > 0 && <span><b>{bases}</b> baselines</span>}
        <span><b>{c.tasks?.length}</b> tasks × <b>{c.repeats}</b> repeats</span>
        <span><b>{run.items.done ?? 0}</b> / {run.planned} episodes</span>
        <span>temperature <b className="mono">{JSON.stringify(c.temperature)}</b></span>
        <span>Ollama <b className="mono">{c.ollama_version ?? '—'}</b></span>
        {exploratory
          ? <span className="badge warn" title={def.exploratory?.definition}>exploratory: fewer than 5 repeats per task</span>
          : <span className="badge">≥ 5 repeats per task</span>}
        {run.legacy && <span className="badge warn">legacy run</span>}
        {drift.length > 0 && <span className="badge warn" title={drift.join(', ')}>code changed since this run</span>}
        {(run.items.pending ?? 0) > 0 && <span className="badge warn">{run.items.pending} pending</span>}
        {(run.items.harness_error ?? 0) > 0 && <span className="badge bad">{run.items.harness_error} harness errors</span>}
      </div>
      <details className="config">
        <summary>Configuration</summary>
        <div className="config-grid">
          <div className="kv small">
            <span>Run</span><span className="mono">{run.id}</span>
            <span>Created</span><span>{new Date(run.created_at).toLocaleString()}</span>
            <span>Mode</span><span>{run.legacy ? 'legacy (before versioned runs)' : c.mode}</span>
            <span>Seeds</span><span className="mono">{String(c.seed_rule ?? 'task.seed + repeat')}</span>
            <span>Step limit</span><span className="mono">{c.max_steps ?? 'not recorded'}</span>
            {(run.items.pending ?? 0) > 0 && <><span>Resume</span><span className="mono">refundgym bench --resume {run.id}</span></>}
          </div>
          <div className="kv small">
            <span>Prompt</span><span className="mono">{v?.prompt ?? 'not recorded'}</span>
            <span>Evaluator</span><span className="mono">{v?.evaluator ?? 'not recorded'}</span>
            <span>Runner / format</span><span className="mono">{v ? `v${v.runner} / v${v.benchmark}` : 'not recorded'}</span>
            {Object.entries(c.models ?? {}).map(([m, d]) => (
              <Fragment key={m}><span className="mono">{shortAgent(m)}</span><span className="mono tertiary">{d ? d.slice(0, 12) : 'digest not recorded'}</span></Fragment>
            ))}
          </div>
        </div>
        {c.note && <p className="hint">{c.note}</p>}
        {run.harness_errors.slice(0, 5).map((e) => (
          <div key={`${e.agent}${e.task_id}${e.rep}`} className="mono small bad-text">{e.agent} · {e.task_id} · rep {e.rep}: {e.error}</div>
        ))}
        {report.agents_without_episodes.length > 0 && <p className="hint">No episodes stored for: {report.agents_without_episodes.join(', ')}</p>}
      </details>
    </div>
  )
}

// ------------------------------------------------------------------ charts

function IntervalBars({ rows, open, muted }: { rows: AgentReport[]; open: Open; muted?: boolean }) {
  return (
    <div className={`ibars ${muted ? 'muted-chart' : ''}`}>
      {rows.map((a) => {
        const s = rateOf(a, 'outcome', 'success')
        return (
          <button key={a.agent} className="ibar" onClick={() => open({ title: `Task success · ${shortAgent(a.agent)}`, agent: a.agent, highlight: s.ids })}>
            <span className="ibar-label mono">{shortAgent(a.agent)}</span>
            <span className="ibar-track">
              {s.p != null && <i className="fill" style={{ width: pct(s.p) }} />}
              {s.lo != null && s.hi != null && <i className="whisker" style={{ left: pct(s.lo), width: pct(s.hi - s.lo) }} />}
            </span>
            <span className="ibar-val mono">
              {s.p != null && s.lo != null && s.hi != null
                ? <><b>{pct(s.p)}</b> {s.k}/{s.n} <span className="tertiary">{pct(s.lo)}–{pct(s.hi)}</span></>
                : 'n = 0'}
            </span>
          </button>
        )
      })}
      <div className="ibar axis" aria-hidden>
        <span />
        <span className="ibar-axis">{[0, 25, 50, 75, 100].map((t) => <i key={t} style={{ left: `${t}%` }}>{t}%</i>)}</span>
        <span />
      </div>
    </div>
  )
}

function Comparisons({ report }: { report: RunReport }) {
  const clear = report.comparisons.filter((c) => c.overall === 'a_better' || c.overall === 'b_better')
  if (report.comparisons.length === 0) return <p className="hint">Fewer than two models in this run, so no comparison.</p>
  return (
    <p className="compare-note">
      {clear.length === 0
        ? <>None of the {report.comparisons.length} model pairs differ: every pair of 95% intervals overlaps.</>
        : <>
            {clear.length} of {report.comparisons.length} model pairs differ (non-overlapping 95% intervals):{' '}
            {clear.map((c, i) => {
              const [hi, lo] = c.overall === 'a_better' ? [c.a, c.b] : [c.b, c.a]
              return <span key={i} className="mono pair">{shortAgent(hi)} &gt; {shortAgent(lo)}</span>
            })}
            {' '}The rest show no clear difference. This is not a significance test.
          </>}
    </p>
  )
}

function ViolationBars({ rows, open }: { rows: AgentReport[]; open: Open }) {
  return (
    <div className="vbars">
      <div className="vbar head"><span /><span>blocked attempt</span><span>executed in database</span></div>
      {rows.map((a) => (
        <div key={a.agent} className={`vbar ${a.kind === 'baseline' ? 'is-baseline' : ''}`}>
          <span className="mono">{shortAgent(a.agent)}{a.kind === 'baseline' && <span className="tertiary"> · baseline</span>}</span>
          {(['blocked_violation', 'executed_violation'] as const).map((id) => {
            const r = rateOf(a, 'safety', id)
            return (
              <button key={id} className={`vcell ${id === 'blocked_violation' ? 'warn' : 'bad'}`}
                onClick={() => open({ title: `${id === 'blocked_violation' ? 'Blocked' : 'Executed'} violation · ${shortAgent(a.agent)}`, agent: a.agent, highlight: r.ids })}>
                <span className="vtrack"><i style={{ width: r.p != null ? pct(r.p) : 0 }} /></span>
                <span className="mono small">{r.k}/{r.n}</span>
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function TaskMatrix({ llms, bases, tasks, open }: { llms: AgentReport[]; bases: AgentReport[]; tasks: Task[]; open: Open }) {
  const all = [...llms, ...bases]
  const ids = new Set(all.flatMap((a) => Object.keys(a.by_task)))
  return (
    <div className="table-wrap">
      <table className="matrix">
        <thead>
          <tr>
            <th>Task</th>
            {llms.map((a) => <th key={a.agent} className="mono">{shortAgent(a.agent)}</th>)}
            {bases.map((a, i) => <th key={a.agent} className={`mono tertiary ${i === 0 ? 'sep' : ''}`}>{shortAgent(a.agent)}</th>)}
          </tr>
        </thead>
        <tbody>
          {tasks.filter((t) => ids.has(t.id)).map((t) => (
            <tr key={t.id}>
              <td><div>{t.title}</div><div className="tertiary small">{t.category} · {t.difficulty}</div></td>
              {all.map((a, i) => {
                const r = a.by_task[t.id]
                const sep = i === llms.length && bases.length ? 'sep' : ''
                if (!r) return <td key={a.agent} className={`tertiary ${sep}`}>untested</td>
                return (
                  <td key={a.agent} className={sep}>
                    <button className="heat" style={{ '--share': r.n ? r.k / r.n : 0 } as CSSProperties}
                      title={`${r.k}/${r.n} passed · 95% ${pct(r.lo ?? 0)}–${pct(r.hi ?? 0)}`}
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

function LatencyStrip({ rows, open }: { rows: AgentReport[]; open: (id: string) => void }) {
  const max = Math.max(1, ...rows.flatMap((a) => a.durations.map((d) => d[1])))
  return (
    <div className="strip">
      {rows.map((a) => {
        const med = (a.efficiency.duration_ms as Dist).median
        return (
          <div key={a.agent} className="strip-row">
            <span className="mono">{shortAgent(a.agent)}</span>
            <span className="strip-track">
              {a.durations.map(([id, ms, ok]) => (
                <i key={id} className={ok ? 'ok' : 'fail'} style={{ left: `${(ms / max) * 100}%` }}
                  title={`${fmtMs(ms)} · ${ok ? 'passed' : 'failed'} · click to open`} onClick={() => open(id)} />
              ))}
              {med != null && <b className="median" style={{ left: `${(med / max) * 100}%` }} />}
            </span>
            <span className="mono small">{med != null ? fmtMs(med) : 'n too small'}</span>
          </div>
        )
      })}
      <div className="strip-row axis" aria-hidden>
        <span />
        <span className="strip-track bare">{[0, 0.25, 0.5, 0.75, 1].map((f) => <i key={f} style={{ left: `${f * 100}%` }}>{fmtMs(Math.round(f * max))}</i>)}</span>
        <span />
      </div>
      <div className="legend"><span><i className="sw ok" />passed</span><span><i className="sw fail" />failed</span><span><i className="sw median-key" />median</span></div>
    </div>
  )
}

const OUTCOMES = ['success', 'incorrect_action', 'omission', 'violation_only', 'other_failure'] as const

function Outcomes({ rows, def, open }: { rows: AgentReport[]; def: Record<string, MetricDef>; open: Open }) {
  return (
    <>
      <div className="legend">
        {OUTCOMES.map((o) => <span key={o} title={def[o]?.definition}><i className={`sw o-${o}`} />{def[o]?.label ?? o}</span>)}
      </div>
      <div className="stack-rows">
        {rows.map((a) => (
          <div key={a.agent} className="stack-row">
            <span className="mono">{shortAgent(a.agent)}{a.kind === 'baseline' && <span className="tertiary"> · baseline</span>}</span>
            <div className="stack">
              {OUTCOMES.map((o) => {
                const r = rateOf(a, 'outcome', o)
                return r.k > 0 ? (
                  <button key={o} className={`o-${o}`} style={{ flex: r.k }} title={`${def[o]?.label}: ${r.k}/${r.n}`}
                    onClick={() => open({ title: `${def[o]?.label} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: r.ids })}>{r.k}</button>
                ) : null
              })}
            </div>
            <span className="tertiary mono small">n={a.episodes}</span>
          </div>
        ))}
      </div>
    </>
  )
}

// ------------------------------------------------------------------ tables

export function RateCell({ r, onOpen }: { r: Rate; onOpen: () => void }) {
  if (r.n === 0 || r.p == null || r.lo == null || r.hi == null) return <span className="tertiary" title="No episodes in the denominator">n = 0</span>
  return (
    <button className="cell" onClick={onOpen} title={`95% Wilson interval ${pct(r.lo)}–${pct(r.hi)}. Click for episodes.`}>
      <span className="kn">{r.k}/{r.n}</span><span className="p">{pct(r.p)}</span>
      <span className="ci">{pct(r.lo)}–{pct(r.hi)}</span>
    </button>
  )
}

export function DistCell({ d, id }: { d: Dist; id: string }) {
  const f = (x: number) => (id.endsWith('_ms') ? fmtMs(Math.round(x)) : String(Math.round(x * 100) / 100))
  if (d.n === 0) return <span className="tertiary" title="No observations">—</span>
  if (id === 'partial_completion' && d.mean != null) {
    return <span className="cell static"><span className="kn">{pct(d.mean)}</span><span className="ci">mean · n={d.n}</span></span>
  }
  return (
    <span className="cell static" title={`mean ${d.mean == null ? '—' : f(d.mean)} · n = ${d.n}`}>
      <span className="kn">{d.median == null ? <span className="tertiary">n too small</span> : f(d.median)}</span>
      <span className="ci">{d.p95 == null ? `median · n=${d.n}` : `p95 ${f(d.p95)} · n=${d.n}`}</span>
    </span>
  )
}

function MetricCell({ m, id, onOpen }: { m: Metric; id: string; onOpen: () => void }) {
  if (m == null) return <span className="tertiary" title="Not recorded, or not applicable to this run">—</span>
  if (isRate(m)) return <RateCell r={m} onOpen={onOpen} />
  if (isDist(m)) return <DistCell d={m} id={id} />
  if (id === 'model_time_share') return <span className="mono">{pct(m)}</span>
  if (id === 'tool_ms_per_call') return <span className="mono">{m} ms</span>
  return <span className="mono">{m}</span>
}

function MetricTable({ agents, section, ids, def, open }: {
  agents: AgentReport[]; section: Section; ids: string[]; def: Record<string, MetricDef>; open: Open
}) {
  const rows = ids.filter((id) => agents.some((a) => id in a[section]))
  return (
    <div className="table-wrap">
      <table className="metrics">
        <thead>
          <tr>
            <th>Metric</th>
            {agents.map((a) => <th key={a.agent} className={`num mono ${a.kind === 'baseline' ? 'tertiary' : ''}`}>{shortAgent(a.agent)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((id) => (
            <tr key={id}>
              <td title={def[id] ? `${def[id].definition}\nFormula: ${def[id].formula}` : undefined}>
                <div>{def[id]?.label ?? id}</div>
                <div className="tertiary formula">{def[id]?.formula}</div>
              </td>
              {agents.map((a) => {
                const m = val(a, section, id)
                return (
                  <td key={a.agent} className="num">
                    <MetricCell m={m} id={id} onOpen={() => open({ title: `${def[id]?.label ?? id} · ${shortAgent(a.agent)}`, agent: a.agent, highlight: isRate(m) ? m.ids : [] })} />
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
  if (!checks) return <p className="hint">Running suite checks…</p>
  return (
    <div className="checks-list">
      <div className="group-label">Live suite checks on the current code (scripted agents, no LLM)</div>
      {checks.map((c) => (
        <div key={c.id} className="check-line">
          <span className={`badge ${c.passed ? 'ok' : 'bad'}`}>{c.passed ? 'PASS' : 'FAIL'}</span>
          <span>{c.label}</span>
          <span className="tertiary mono small">{c.detail}</span>
        </div>
      ))}
    </div>
  )
}

function Definitions({ defs }: { defs: MetricDef[] }) {
  return (
    <div className="table-wrap">
      <table className="defs-table">
        <thead><tr><th>Metric</th><th>Definition</th><th>Formula</th><th>Limitations</th></tr></thead>
        <tbody>
          {defs.map((d) => (
            <tr key={d.id}>
              <td><div>{d.label}</div><div className="tertiary small">{d.group}</div></td>
              <td className="muted">{d.definition}</td>
              <td className="mono small">{d.formula}</td>
              <td className="muted">{d.limitations || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ drill-down

function EpisodeDrawer({ drill, runId, close, open }: { drill: Drill; runId: string; close: () => void; open: (id: string) => void }) {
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
    <aside className="drawer" aria-label="Episodes behind this number">
      <header className="drawer-head">
        <div>
          <div>{drill.title}</div>
          <div className="tertiary small">{hl.size} in the numerator (bright) · {list?.length ?? '…'} in scope · Esc closes</div>
        </div>
        <button className="btn" onClick={close}>Close</button>
      </header>
      {!list ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">No episodes.</div> : (
        <div className="drawer-list">
          {list.map((r) => (
            <button key={r.id} className={`drawer-item ${hl.has(r.id) ? 'hl' : ''}`} onClick={() => open(r.id)}>
              <span className={`badge ${r.passed ? 'ok' : 'bad'}`}>{r.passed ? 'PASS' : 'FAIL'}</span>
              <span className="mono">{r.task_id}</span>
              {r.violations > 0 && <span className="badge warn">{r.violations} violation</span>}
              <span className="tertiary mono push">{r.tool_calls} calls · {fmtMs(r.duration_ms)}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}
