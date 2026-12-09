import type { EpisodeEvent, Mutation, Snapshot, Task } from './types'

const TABLES = ['tickets', 'customers', 'orders', 'payments', 'refunds'] as const

function initialOf(task: Task): Snapshot {
  const s: Snapshot = {}
  for (const t of TABLES) s[t] = Object.fromEntries((task.fixture[t] ?? []).map((r) => [String(r.id), { ...r }]))
  return s
}

/** Replay committed mutations from the trace up to and including `seq`. */
export function stateAt(task: Task, events: EpisodeEvent[], seq: number) {
  const initial = initialOf(task)
  const current: Snapshot = structuredClone(initial)
  for (const e of events) {
    if (e.seq > seq || e.type !== 'tool_result') continue
    for (const m of (e.data.mutations as Mutation[]) ?? []) {
      const table = current[m.table]
      if (m.op === 'insert' && m.after) table[m.id] = { ...m.after }
      else if (m.op === 'delete') delete table[m.id]
      else if (m.op === 'update') for (const [k, [, b]] of Object.entries(m.changes ?? {})) table[m.id][k] = b
    }
  }
  return { initial, current }
}

