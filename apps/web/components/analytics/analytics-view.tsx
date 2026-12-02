'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Segmented } from '@/components/segmented'
import { TokenLogo } from '@/components/tokens/token-logo'
import { useUsd } from '@/components/tokens/use-usd'
import { Chart, ProportionDonut } from '@/components/ui/chatcn/chart'
import { StatCard, StatCardGroup } from '@/components/ui/chatcn/stat-card'
import { DEPLOYED } from '@/lib/config'
import { sharePct, shortAddr, toNum } from '@/lib/format'
import { useLeaders, useSeries, useStats, useTokens } from '@/lib/hooks'
import { fmtCompact } from '@/lib/price'
import { circulating } from '@/lib/token'

const RANGES = [
  { value: '1', label: '24h' },
  { value: '7', label: '7d' },
  { value: '30', label: '30d' },
] as const
type Range = (typeof RANGES)[number]['value']

const card = 'bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg overflow-hidden'
const head = 'border-chatcn-border chatcn-text-14 flex h-11 items-center border-b px-4 font-medium'

/** The clock is read in the browser, after the page is on screen: the prerendered shell carries no moment of its own. */
export function AnalyticsView() {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => setNow(Math.floor(Date.now() / 1000)), [])
  if (now === null) return <div className="mx-auto max-w-[84rem] px-4 pt-8" aria-busy />
  return <Analytics now={now} />
}

function Analytics({ now }: { now: number }) {
  const [range, setRange] = useState<Range>('7')
  const days = Number(range)
  const hourly = days === 1
  // rounded to the bucket, so the query key is stable while the page is open
  const step = hourly ? 3_600 : 86_400
  const since = Math.floor(now / step) * step - days * 86_400
  const stats = useStats()
  const series = useSeries(hourly ? 3600 : 86400, since)
  const leaders = useLeaders(since)
  const tokens = useTokens('mcap', '', undefined, { limit: 100, offset: 0 })
  const usd = useUsd()
  const s = stats.data
  const money = (wei: string | undefined) => (wei !== undefined && usd.ethUsd ? usd.ofEth(wei) : null)
  const label = (ts: number) => new Date(ts * 1000).toLocaleString('en-US', hourly ? { hour: '2-digit', minute: '2-digit', hour12: false } : { month: 'short', day: 'numeric' })
  const rows = series.data ?? []
  const volume = rows.map((r) => ({ label: label(r.bucket), buys: usd.ofEth(r.buyVolumeWei), sells: usd.ofEth(r.sellVolumeWei) }))
  const activity = rows.map((r) => ({ label: label(r.bucket), trades: r.trades, traders: r.traders }))

  // where the tax went, all time, in dollars
  const tax = s
    ? [
        { label: 'Creators', value: usd.ofEth(s.creatorFeesWei) },
        { label: 'Holders', value: usd.ofEth(s.dividendFeesWei) },
        { label: 'Protocol', value: usd.ofEth(s.protocolFeesWei) },
        { label: 'Opening surcharge', value: usd.ofEth(s.antiSnipeFeesWei) },
      ].filter((x) => x.value > 0)
    : []

  // how much of what circulates is held privately, across every token, weighted by market value
  const priv = useMemo(() => {
    let total = 0
    let hidden = 0
    for (const t of tokens.data ?? []) {
      const cap = toNum(t.marketCapEthWei)
      total += cap
      hidden += (cap * sharePct(t.shieldedSupply, circulating(t))) / 100
    }
    return { total, hidden, pct: total ? (hidden / total) * 100 : 0 }
  }, [tokens.data])
  const mostPrivate = [...(tokens.data ?? [])]
    .map((t) => ({ t, pct: sharePct(t.shieldedSupply, circulating(t)) }))
    .filter((x) => x.pct > 0)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 6)

  if (!DEPLOYED) {
    return (
      <section className="mx-auto max-w-xl px-4 py-28 text-center">
        <h1 className="chatcn-text-24 font-semibold tracking-tight">Analytics</h1>
        <p className="text-chatcn-fg-muted chatcn-text-15 mt-2">The launchpad is not deployed on this network yet.</p>
      </section>
    )
  }
  return (
    <div className="mx-auto flex max-w-[84rem] flex-col gap-4 px-4 pt-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="chatcn-text-32 font-semibold tracking-tight">Analytics</h1>
          <p className="text-chatcn-fg-muted chatcn-text-15 mt-1.5">Everything here is read from the chain. Private balances appear only as totals.</p>
        </div>
        <Segmented size="md" label="Range" value={range} onChange={setRange} items={RANGES} />
      </header>

      <StatCardGroup>
        <StatCard label="Volume, all time" value={money(s?.volumeWei)} format="currency" loading={stats.isPending} />
        <StatCard label="Tax collected" value={money(s?.feesWei)} format="currency" loading={stats.isPending} />
        <StatCard label="Tokens" value={s?.tokenCount ?? null} format="number" loading={stats.isPending} />
        <StatCard label="Traders" value={s?.traderCount ?? null} format="number" loading={stats.isPending} />
        <StatCard label="Held private" value={tokens.data ? priv.pct / 100 : null} format="percent" hint="of market value, all tokens" loading={tokens.isPending} />
      </StatCardGroup>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Chart
          type="bar"
          stacked
          title="Volume"
          description={hourly ? 'Per hour' : 'Per day'}
          data={volume}
          series={[
            { key: 'buys', label: 'Buys' },
            { key: 'sells', label: 'Sells' },
          ]}
          valueFormat="currency"
          format={(v) => fmtCompact(v)}
          height={260}
          loading={series.isPending}
          error={series.isError ? 'The index is not answering. It retries on its own.' : undefined}
          empty="No trades in this range."
          valueLabels="none"
        />
        <Chart
          type="line"
          title="Trades and traders"
          description={hourly ? 'Per hour' : 'Per day'}
          data={activity}
          series={[
            { key: 'trades', label: 'Trades' },
            { key: 'traders', label: 'Traders' },
          ]}
          height={260}
          loading={series.isPending}
          error={series.isError ? 'The index is not answering. It retries on its own.' : undefined}
          empty="No trades in this range."
          valueLabels="none"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className={card} aria-labelledby="tax-title">
          <h2 id="tax-title" className={head}>
            Where the tax went
          </h2>
          <div className="p-4">
            {tax.length ? (
              <ProportionDonut items={tax} format={(v) => fmtCompact(v)} totalLabel="collected" />
            ) : (
              <p className="text-chatcn-fg-muted chatcn-text-13 py-8 text-center">{stats.isPending || !usd.ethUsd ? 'Loading…' : 'No tax collected yet.'}</p>
            )}
          </div>
        </section>

        <section className={card} aria-labelledby="private-title">
          <h2 id="private-title" className={head}>
            Most held in private
          </h2>
          {mostPrivate.length ? (
            <ul className="divide-chatcn-border divide-y">
              {mostPrivate.map(({ t, pct }) => (
                <li key={t.id}>
                  <Link href={`/token/${t.id}`} className="hover:bg-chatcn-fill chatcn-text-13 flex items-center gap-3 px-4 py-2.5 transition-colors">
                    <TokenLogo token={t} className="size-6" />
                    <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                    <span aria-hidden className="bg-chatcn-fill relative h-1.5 w-20 overflow-hidden rounded-full">
                      <span className="bg-chatcn-fg absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, pct)}%` }} />
                    </span>
                    <span className="rd-num text-chatcn-fg-muted w-12 text-right">{pct.toFixed(1)}%</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">{tokens.isPending ? 'Loading…' : 'Nothing is held privately yet.'}</p>
          )}
        </section>

        <section className={card} aria-labelledby="top-title">
          <h2 id="top-title" className={head}>
            Most traded
          </h2>
          {leaders.data?.tokens.length ? (
            <ul className="divide-chatcn-border divide-y">
              {leaders.data.tokens.slice(0, 6).map((t) => (
                <li key={t.id}>
                  <Link href={`/token/${t.id}`} className="hover:bg-chatcn-fill chatcn-text-13 flex items-center gap-3 px-4 py-2.5 transition-colors">
                    <TokenLogo token={t} className="size-6" />
                    <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                    <span className="rd-num text-chatcn-fg-muted">{t.trades.toLocaleString('en-US')} trades</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">{leaders.isPending ? 'Loading…' : 'No trades in this range.'}</p>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className={card} aria-labelledby="traders-title">
          <h2 id="traders-title" className={head}>
            Top traders
          </h2>
          {leaders.data?.traders.length ? (
            <ol className="divide-chatcn-border divide-y">
              {leaders.data.traders.slice(0, 8).map((t, i) => (
                <li key={t.account} className="chatcn-text-13 flex items-center gap-3 px-4 py-2.5">
                  <span className="rd-num text-chatcn-fg-subtle w-5">{i + 1}</span>
                  <span className="rd-num min-w-0 flex-1 truncate">{shortAddr(t.account)}</span>
                  <span className="rd-num text-chatcn-fg-muted">{t.trades} trades</span>
                  <span className="rd-num w-20 text-right">{usd.ethUsd ? fmtCompact(usd.ofEth(t.volumeWei)) : '—'}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">{leaders.isPending ? 'Loading…' : 'No trades in this range.'}</p>
          )}
        </section>
        <section className={card} aria-labelledby="creators-title">
          <h2 id="creators-title" className={head}>
            Top creators by fees earned
          </h2>
          {leaders.data?.creators.length ? (
            <ol className="divide-chatcn-border divide-y">
              {leaders.data.creators.slice(0, 8).map((c, i) => (
                <li key={c.account} className="chatcn-text-13 flex items-center gap-3 px-4 py-2.5">
                  <span className="rd-num text-chatcn-fg-subtle w-5">{i + 1}</span>
                  <span className="rd-num min-w-0 flex-1 truncate">{shortAddr(c.account)}</span>
                  <span className="rd-num text-chatcn-fg-muted">{c.tokens} {c.tokens === 1 ? 'token' : 'tokens'}</span>
                  <span className="rd-num w-20 text-right">{usd.ethUsd ? fmtCompact(usd.ofEth(c.earnedEthWei)) : '—'}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">{leaders.isPending ? 'Loading…' : 'No fees earned in this range.'}</p>
          )}
        </section>
      </div>
    </div>
  )
}
