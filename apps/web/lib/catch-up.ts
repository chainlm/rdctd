import type { QueryClient } from '@tanstack/react-query'

/** The indexer trails the chain by a few seconds. After a transaction, refetch now (chain reads are exact at once)
 *  and a few more times so the indexer's lists follow without a reload. Not tied to any component: the button or
 *  dialog that sent the transaction has usually closed by the time the later rounds run. */
const AFTER_MS = [1_500, 4_000, 9_000, 20_000]

export function catchUp(qc: QueryClient) {
  qc.invalidateQueries()
  for (const ms of AFTER_MS) setTimeout(() => qc.invalidateQueries(), ms)
}
