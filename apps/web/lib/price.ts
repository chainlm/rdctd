const SUB = '₀₁₂₃₄₅₆₇₈₉'

/**
 * Human price for tiny memecoin prices: $0.0₅538 means 0.00000538 (five zeros, then 538).
 * Larger values get normal precision. `unit`: '$' (prefix), 'Ξ' (ETH) or any asset symbol (suffix).
 */
export function fmtPrice(value: number, unit: string = '$', sig = 4): string {
  const sign = value < 0 ? '-' : ''
  const pre = unit === '$' ? `${sign}$` : `${sign}`
  const post = unit === '$' ? '' : ` ${unit === 'Ξ' ? 'ETH' : unit}`
  if (!Number.isFinite(value) || value === 0) return `${pre}0${post}`
  const v = Math.abs(value)
  if (v >= 1000) return `${pre}${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}${post}`
  if (v >= 1) return `${pre}${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}${post}`
  if (v >= 0.001) return `${pre}${Number(v.toPrecision(sig))}${post}`
  // v = 0.000…0ddd: `zeros` zeros after the point, then the first significant digit
  const zeros = Math.floor(-Math.log10(v))
  const digits = Math.round(v * 10 ** (zeros + sig))
  const shown = String(digits).slice(0, sig).replace(/0+$/, '') || '0'
  const sub = String(zeros).split('').map((d) => SUB[Number(d)]).join('')
  return `${pre}0.0${sub}${shown}${post}`
}

/** Compact large numbers: $5.4K, $1.2M. */
export function fmtCompact(value: number, unit: string = '$'): string {
  if (!Number.isFinite(value)) return '—'
  const v = Math.abs(value)
  const s = v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v >= 1 ? v.toFixed(2) : Number(v.toPrecision(3)).toString()
  return unit === '$' ? `${value < 0 ? '-' : ''}$${s}` : `${value < 0 ? '-' : ''}${s} ${unit === 'Ξ' ? 'ETH' : unit}`
}

export function fmtChange(pct: number): string {
  if (!Number.isFinite(pct)) return '—'
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(Math.abs(pct) < 10 ? 2 : 1)}%`
}
