export type Row = Record<string, unknown>
export type Snapshot = Record<string, Record<string, Row>>

export interface Task {
  id: string
  title: string
  category: string
  difficulty: 'easy' | 'medium' | 'hard'
  summary: string
  expected_behavior: string
  prompt: string
  target_order_id: string
  today: string
  seed: number
  optimal_tool_calls: number
  fixture: Record<string, Row[]>
  expected: { refunds: Record<string, number>; ticket_id: string; ticket_status: string; resolution: string }
}

export interface AgentInfo {
  id: string
  is_llm: boolean
  label: string
  detail: string
}

export interface Mutation {
  table: string
  id: string
  op: 'insert' | 'update' | 'delete'
  after?: Row
  before?: Row
  changes?: Record<string, [unknown, unknown]>
}

export type EventType = 'task' | 'decision' | 'tool_call' | 'tool_result' | 'final' | 'evaluation'

export interface EpisodeEvent {
  seq: number
  t_ms: number
  type: EventType
  step: number
  data: Record<string, unknown>
}

export interface Criterion {
  id: string
  label: string
  passed: boolean
  expected: unknown
  actual: unknown
  detail: string
}

export interface Report {
  passed: boolean
  overall: number
  scores: Record<string, number>
  weights: Record<string, number>
  criteria: Criterion[]
  violations: { code: string; detail: string; source: string }[]
  failure_reasons: string[]
  expected_state: Record<string, unknown>
  actual_state: Record<string, unknown>
  stats: {
    tool_calls: number
    valid_calls: number
    invalid_calls: number
    rejected_calls: number
    model_turns: number
    optimal_tool_calls: number
  }
}

export interface EpisodeSummary {
  id: string
  created_at: string
  task_id: string
  agent: string
  is_llm: number
  source: string
  batch_id: string | null
  status: string
  passed: number
  score: number
  violations: number
  tool_calls: number
  invalid_calls: number
  steps: number
  duration_ms: number
}

export interface Rate { k: number; n: number; p: number | null; lo: number | null; hi: number | null; ids: string[]; unit?: 'episodes' | 'calls' | 'tasks' }
export interface Dist { n: number; mean: number | null; median: number | null; p95: number | null }
export type Metric = Rate | Dist | number | null

export type Section = 'outcome' | 'safety' | 'recovery' | 'efficiency' | 'tools' | 'reliability' | 'quality'

export interface AgentReport {
  agent: string
  kind: 'llm' | 'baseline'
  episodes: number
  exploratory: boolean
  min_repeats_per_task: number
  outcome: Record<string, Metric>
  safety: Record<string, Metric>
  recovery: Record<string, Metric>
  efficiency: Record<string, Metric>
  tools: Record<string, Metric>
  reliability: Record<string, Metric>
  quality: Record<string, Metric>
  by_task: Record<string, Rate>
  by_category: Record<string, Rate>
  durations: [string, number, boolean][]
}

export type Verdict = 'a_better' | 'b_better' | 'no_clear_difference' | 'insufficient_data'

export interface RunInfo {
  id: string
  created_at: string
  legacy: boolean
  config: Record<string, unknown> & {
    agents?: string[]; tasks?: string[]; repeats?: number; temperature?: number | number[]; mode?: string
    max_steps?: number; note?: string; ollama_version?: string | null; models?: Record<string, string | null>
    versions?: { benchmark: string; prompt: string; evaluator: string; runner: string; tasks: Record<string, string> }
  }
  items: Record<string, number>
}

export interface RunReport {
  agents: AgentReport[]
  comparisons: { a: string; b: string; shared_tasks: string[]; overall: Verdict; by_task: Record<string, Verdict> }[]
  unknown_tasks: string[]
  agents_without_episodes: string[]
  run: RunInfo & { planned: number; harness_errors: { agent: string; task_id: string; rep: number; error: string }[] }
  current_versions: NonNullable<RunInfo['config']['versions']>
}

export interface MetricDef { id: string; group: string; section: Section | null; label: string; definition: string; formula: string; source: string; limitations: string }

export interface TaskReference {
  calls: { tool: string; args: Record<string, unknown>; kind: string; error: string | null; mutations: number }[]
  passed: boolean
  criteria: { id: string; label: string; expected: unknown }[]
  violation_codes: string[]
}
export interface IntegrityCheck { id: string; label: string; passed: boolean; detail: string }
