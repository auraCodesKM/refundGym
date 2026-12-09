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

export interface BenchAgent {
  agent: string
  is_llm: boolean
  episodes: number
  batches: string[]
  passed: number
  mean_score: number
  episodes_with_violations: number
  invalid_call_rate: number | null
  mean_tool_calls: number
  mean_duration_s: number
  runtime_failures: Record<string, number>
  per_task: Record<string, { passed: number; n: number }>
}
