import { formatUnits } from 'viem'

/** Compact number with a sensible number of significant digits. */
export function compact(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs === 0) return '0'
  if (abs >= 1e9) return `${(value / 1e9).toFixed(digits)}B`
  if (abs >= 1e6) return `${(value / 1e6).toFixed(digits)}M`
  if (abs >= 1e3) return `${(value / 1e3).toFixed(digits)}K`
  if (abs >= 1) return value.toFixed(digits)
  return value.toPrecision(Math.max(1, digits + 1))
}

export function fmtEth(wei: bigint, digits = 4): string {
  const v = Number(formatUnits(wei, 18))
  if (v === 0) return '0'
  if (Math.abs(v) < 10 ** -digits) return `<${10 ** -digits}`
  return v.toLocaleString('en-US', { maximumFractionDigits: digits })
}

export function fmtToken(amount: bigint, digits = 2, decimals = 18): string {
  return compact(Number(formatUnits(amount, decimals)), digits)
}

export function fmtUsd(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1000) return `$${compact(value, 1)}`
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}

/** 8-decimal USD bigint to a number. */
export const usd8 = (v: bigint) => Number(v) / 1e8

export function fmtPct(fraction: number, digits = 1): string {
  if (!Number.isFinite(fraction)) return '—'
  return `${(fraction * 100).toFixed(digits)}%`
}

export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`
}
