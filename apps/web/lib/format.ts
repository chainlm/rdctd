import { formatUnits } from 'viem'

export const shortAddr = (a: string | undefined | null, lead = 6, tail = 4) =>
  a ? `${a.slice(0, lead)}…${a.slice(-tail)}` : ''

/** Base units to a JS number (display only: figures on screen never feed a transaction). */
export const toNum = (v: bigint | string | null | undefined, decimals = 18) =>
  v === null || v === undefined ? 0 : Number(formatUnits(BigInt(v), decimals))

/** A share of a whole as a percentage with one decimal; 0 when the whole is 0. */
export function sharePct(part: bigint | string, whole: bigint | string): number {
  const w = BigInt(whole)
  return w === 0n ? 0 : Number((BigInt(part) * 100_000n) / w) / 1000
}
