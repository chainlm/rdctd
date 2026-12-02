// The monitor's persisted position: the next block to scan, the last transaction already alerted inside a
// half-done range (so a restart neither misses nor repeats an alert), and the settings snapshot old -> new values are
// read from. One JSON value in rdctd_app.monitor_state under `monitor:<chainId>`.
import type pg from 'pg'
import type { Snapshot } from './format.ts'

export interface MonitorState {
  /** First block not scanned yet. */
  next: bigint
  /** Inside the range starting at `next`: the last alerted transaction's last log. Cleared when the range is done. */
  done?: { block: bigint; logIndex: number }
  /** Failed deliveries of the transaction right after `done` (it is skipped after a few, see scanner.ts). */
  failures?: number
  snapshot: Snapshot
}

export interface StateStore {
  load(): Promise<MonitorState | undefined>
  save(s: MonitorState): Promise<void>
}

export function encodeState(s: MonitorState): string {
  return JSON.stringify({
    v: 1,
    next: s.next.toString(),
    done: s.done ? { block: s.done.block.toString(), logIndex: s.done.logIndex } : undefined,
    failures: s.failures || undefined,
    snapshot: s.snapshot,
  })
}

/** Undefined for a missing, unreadable or foreign value (the monitor then starts fresh at the head). */
export function decodeState(raw: string | undefined): MonitorState | undefined {
  if (!raw) return undefined
  try {
    const j = JSON.parse(raw) as {
      v?: number
      next?: string
      done?: { block?: string; logIndex?: number }
      failures?: number
      snapshot?: Snapshot
    }
    if (j.v !== 1 || typeof j.next !== 'string' || !/^\d+$/.test(j.next)) return undefined
    const done =
      j.done &&
      typeof j.done.block === 'string' &&
      /^\d+$/.test(j.done.block) &&
      Number.isInteger(j.done.logIndex)
        ? { block: BigInt(j.done.block), logIndex: j.done.logIndex! }
        : undefined
    return { next: BigInt(j.next), done, failures: j.failures || undefined, snapshot: j.snapshot ?? {} }
  } catch {
    return undefined
  }
}

export const stateKey = (chainId: number) => `monitor:${chainId}`

/** In rdctd_app.monitor_state, created on first use. */
export function pgStateStore(pool: pg.Pool, chainId: number): StateStore {
  const key = stateKey(chainId)
  let ready: Promise<unknown> | undefined
  const table = () =>
    (ready ??= pool
      .query(
        `create schema if not exists rdctd_app;
         create table if not exists rdctd_app.monitor_state (
           key text primary key,
           value text not null,
           updated_at timestamptz not null default now())`,
      )
      .catch((e) => {
        ready = undefined
        throw e
      }))
  return {
    async load() {
      await table()
      const r = await pool.query<{ value: string }>(`select value from rdctd_app.monitor_state where key = $1`, [key])
      return decodeState(r.rows[0]?.value)
    },
    async save(s) {
      await table()
      await pool.query(
        `insert into rdctd_app.monitor_state (key, value) values ($1, $2)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, encodeState(s)],
      )
    },
  }
}

/** For tests and local runs without a database. Stores the encoded form, so it round-trips like Postgres. */
export function memoryStateStore(initial?: MonitorState): StateStore & { raw(): string | undefined } {
  let raw = initial ? encodeState(initial) : undefined
  return {
    async load() {
      return decodeState(raw)
    },
    async save(s) {
      raw = encodeState(s)
    },
    raw: () => raw,
  }
}
