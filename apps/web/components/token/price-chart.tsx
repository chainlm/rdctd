'use client'

import { useMemo, useState } from 'react'
import { Segmented } from '@/components/segmented'
import { Chart } from '@/components/ui/chatcn/chart'
import type { TokenRow } from '@/lib/api'
import { toNum } from '@/lib/format'
import { useCandles } from '@/lib/hooks'
import { fmtChange, fmtPrice } from '@/lib/price'
import type { QuoteInfo } from '@/lib/quote'
import { changePct } from '@/lib/token'
import { cn } from '@/lib/utils'
import { CandleChart } from './candle-chart'

const RANGES = [
  { value: '300', label: '5m' },
  { value: '3600', label: '1h' },
  { value: '14400', label: '4h' },
  { value: '86400', label: '1d' },
] as const
type Range = (typeof RANGES)[number]['value']
const KINDS = [
  { value: 'line', label: 'Line' },
  { value: 'candles', label: 'Candles' },
] as const
type Kind = (typeof KINDS)[number]['value']

const HEIGHT = 300
const stamp = (ts: number, interval: number) =>
  new Date(ts * 1000).toLocaleString('en-US', interval >= 86_400 ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

/** The token's price over time as a line (one point per interval's close) or as candles, in dollars when the quote
 *  asset has a dollar price and in the quote asset otherwise. */
export function PriceChart({ row, quote }: { row: TokenRow; quote: QuoteInfo }) {
  const [range, setRange] = useState<Range>('300')
  const [kind, setKind] = useState<Kind>('line')
  const interval = Number(range)
  const candles = useCandles(row.id, interval)
  const unit = quote.usd ? '$' : quote.symbol
  const scale = quote.usd || 1
  const format = (v: number) => fmtPrice(v, unit)
  const ohlc = useMemo(() => {
    const price = (wei: string) => toNum(wei, quote.decimals) * scale
    return (candles.data ?? []).map((c) => ({ time: c.bucket, open: price(c.open), high: price(c.high), low: price(c.low), close: price(c.close) }))
  }, [candles.data, quote.decimals, scale])
  const line = ohlc.map((c) => ({ label: stamp(c.time, interval), price: c.close }))
  // a price never sits near zero: fit the axis to the range that was traded, with a little air
  const lo = Math.min(...ohlc.map((c) => c.close))
  const hi = Math.max(...ohlc.map((c) => c.close))
  const pad = (hi - lo || hi * 0.02) * 0.15
  const domain: [number, number] | undefined = ohlc.length ? [Math.max(0, lo - pad), hi + pad] : undefined
  const change = changePct(row.change24hBps)
  const state = candles.isPending ? 'Loading the price history…' : candles.isError ? 'The price history is not answering. It retries on its own.' : ohlc.length === 0 ? 'No trades yet.' : null

  return (
    <section aria-label="Price" className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="chatcn-text-13 text-chatcn-fg-muted">Price</div>
          <div className="mt-1 flex items-baseline gap-2.5">
            <span className="chatcn-text-32 font-semibold tracking-tight">{format(toNum(row.priceWei, quote.decimals) * scale)}</span>
            {row.trades24h > 0 && <span className={cn('rd-num chatcn-text-13', change >= 0 ? 'text-up' : 'text-down')}>{fmtChange(change)} 24h</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Segmented size="xs" label="Interval" value={range} onChange={setRange} items={RANGES} />
          <Segmented size="xs" label="Chart type" value={kind} onChange={setKind} items={KINDS} />
        </div>
      </div>
      <div className="mt-3">
        {state ? (
          <div className="text-chatcn-fg-muted chatcn-text-13 grid place-items-center" style={{ height: HEIGHT }} role={candles.isError ? 'alert' : undefined}>
            {state}
          </div>
        ) : kind === 'candles' ? (
          <CandleChart candles={ohlc} format={format} height={HEIGHT} />
        ) : (
          <Chart variant="plain" type="area" curve="linear" data={line} series={[{ key: 'price', label: 'Price' }]} format={format} domain={domain} height={HEIGHT} valueLabels="none" />
        )}
      </div>
    </section>
  )
}
