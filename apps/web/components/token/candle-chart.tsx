'use client'

import { useEffect, useRef } from 'react'
import { CandlestickSeries, ColorType, createChart, type CandlestickData, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts'
import { useIsDark } from '@/components/shell/theme-toggle'

export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
}

// The chart draws on a canvas, which cannot read CSS variables: these are the theme's own greys, green and red as
// plain colours, one set per theme.
const COLORS = {
  light: { text: '#737373', grid: 'rgba(0,0,0,0.06)', border: 'rgba(0,0,0,0.1)', up: '#1f9d55', down: '#d93a2b' },
  dark: { text: '#a3a3a3', grid: 'rgba(255,255,255,0.06)', border: 'rgba(255,255,255,0.12)', up: '#4ade80', down: '#f87171' },
}

/** Candles (open, high, low, close per interval) with the library's own pan, zoom and crosshair. `format` writes the
 *  price labels, so prices far below a cent stay readable. */
export function CandleChart({ candles, format, height = 300 }: { candles: Candle[]; format: (v: number) => string; height?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const chart = useRef<IChartApi | null>(null)
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const dark = useIsDark()
  const fmt = useRef(format)
  fmt.current = format

  useEffect(() => {
    if (!box.current) return
    const c = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, fontFamily: 'var(--font-geist-mono), ui-monospace, monospace', fontSize: 11 },
      rightPriceScale: { scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 2 },
      localization: { priceFormatter: (v: number) => fmt.current(v) },
      handleScale: { mouseWheel: false },
    })
    chart.current = c
    series.current = c.addSeries(CandlestickSeries, {
      // tiny prices: let the formatter decide the digits instead of rounding to cents
      priceFormat: { type: 'custom', minMove: 1e-12, formatter: (v: number) => fmt.current(v) },
      priceLineVisible: false,
    })
    return () => {
      c.remove()
      chart.current = null
      series.current = null
    }
  }, [])

  useEffect(() => {
    const k = dark ? COLORS.dark : COLORS.light
    chart.current?.applyOptions({
      layout: { textColor: k.text },
      grid: { vertLines: { color: 'transparent' }, horzLines: { color: k.grid } },
      rightPriceScale: { borderColor: k.border },
      timeScale: { borderColor: k.border },
    })
    series.current?.applyOptions({ upColor: k.up, downColor: k.down, borderUpColor: k.up, borderDownColor: k.down, wickUpColor: k.up, wickDownColor: k.down })
  }, [dark])

  useEffect(() => {
    series.current?.setData(candles.map((c): CandlestickData => ({ ...c, time: c.time as UTCTimestamp })))
    chart.current?.timeScale().fitContent()
  }, [candles])

  const last = candles.at(-1)
  return (
    <div
      ref={box}
      role="img"
      aria-label={last ? `Candlestick chart, ${candles.length} candles. Latest close ${format(last.close)}.` : 'Candlestick chart, no data yet.'}
      style={{ height }}
      className="w-full"
    />
  )
}
