export const fmtMs = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

export function fmtArgs(args: unknown): string {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return Object.entries(args as Record<string, unknown>)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(', ')
  }
  return JSON.stringify(args)
}

export const pct = (x: number) => `${Math.round(x * 100)}%`

export function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return v.length > 140 ? v.slice(0, 140) + '…' : v
  return JSON.stringify(v)
}
