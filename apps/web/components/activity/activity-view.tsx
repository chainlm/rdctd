'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Segmented } from '@/components/segmented'
import { TokenLogo } from '@/components/tokens/token-logo'
import { useUsd } from '@/components/tokens/use-usd'
import { RunStatus } from '@/components/ui/chatcn/run-status'
import type { RecentShield, RecentTrade, TokenRow } from '@/lib/api'
import { DEPLOYED, EXPLORER } from '@/lib/config'
import { shortAddr, toNum } from '@/lib/format'
import { useRecentShield, useRecentTrades, useTokens } from '@/lib/hooks'
import { useLiveConnected } from '@/lib/live'
import { fmtCompact } from '@/lib/price'
import { ratePct, timeAgo } from '@/lib/token'
import { cn } from '@/lib/utils'

const KINDS = [
  { value: 'all', label: 'Everything' },
  { value: 'trade', label: 'Trades' },
  { value: 'launch', label: 'Launches' },
  { value: 'private', label: 'Private moves' },
] as const
type Kind = (typeof KINDS)[number]['value']

type Entry =
  | { kind: 'trade'; at: number; key: string; row: RecentTrade }
  | { kind: 'private'; at: number; key: string; row: RecentShield }
  | { kind: 'launch'; at: number; key: string; row: TokenRow }

const Addr = ({ a }: { a: string }) =>
  EXPLORER ? (
    <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer" className="rd-num hover:text-chatcn-fg hover:underline">
      {shortAddr(a)}
    </a>
  ) : (
    <span className="rd-num">{shortAddr(a)}</span>
  )

function Tx({ hash }: { hash: string }) {
  if (!EXPLORER) return null
  return (
    <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer" className="text-chatcn-fg-subtle hover:text-chatcn-fg chatcn-text-12 shrink-0 underline underline-offset-2">
      tx
    </a>
  )
}

function Item({ e }: { e: Entry }) {
  const usd = useUsd()
  const t = e.kind === 'launch' ? e.row : e.row
  const token = (
    <Link href={`/token/${t.id}`} className="text-chatcn-fg inline-flex items-center gap-1.5 font-medium hover:underline">
      <TokenLogo token={t} className="size-5" />
      {t.symbol}
    </Link>
  )
  let mark: React.ReactNode
  let text: React.ReactNode
  let value: React.ReactNode = null
  let hash: string | null = null
  if (e.kind === 'trade') {
    const tr = e.row.trade
    mark = <span aria-hidden className={cn('size-1.5 rounded-full', tr.isBuy ? 'bg-chatcn-green' : 'bg-chatcn-red')} />
    text = (
      <>
        <Addr a={tr.trader} /> {tr.isBuy ? 'bought' : 'sold'} <span className="rd-num">{fmtCompact(toNum(tr.tokenAmount), '')}</span> {token}
      </>
    )
    value = usd.ethUsd ? fmtCompact(usd.ofEth(tr.ethValue)) : `${fmtCompact(toNum(tr.quoteAmount, e.row.quoteDecimals), '')} ${e.row.quoteSymbol}`
    hash = tr.tx
  } else if (e.kind === 'private') {
    const ev = e.row.event
    mark = <span aria-hidden className="bg-chatcn-fg h-1 w-2.5 rounded-[1px]" />
    text = (
      <>
        <Addr a={ev.account} /> made <span className="rd-num">{fmtCompact(toNum(ev.amount), '')}</span> {token} {ev.kind === 'wrap' ? 'private' : 'public'}
      </>
    )
    hash = ev.tx
  } else {
    mark = <span aria-hidden className="border-chatcn-fg size-1.5 rounded-full border" />
    text = (
      <>
        <Addr a={e.row.creator} /> launched {token}
        <span className="text-chatcn-fg-subtle">
          {' '}
          · {e.row.quoteSymbol} pair · tax {ratePct(e.row.buyTaxRate)}/{ratePct(e.row.sellTaxRate)}%
        </span>
      </>
    )
    hash = e.row.launchedTx
  }
  return (
    <li className="chatcn-text-13 flex items-center gap-3 px-4 py-3">
      <span className="grid w-3 shrink-0 place-items-center">{mark}</span>
      <span className="text-chatcn-fg-muted min-w-0 flex-1 truncate">{text}</span>
      {value && <span className="rd-num shrink-0">{value}</span>}
      <span className="rd-num text-chatcn-fg-subtle w-9 shrink-0 text-right">{timeAgo(e.at)}</span>
      {hash && <Tx hash={hash} />}
    </li>
  )
}

/** Everything the chain shows, newest first: trades, launches, and tokens moving into or out of private balances.
 *  Transfers between private balances are not here, because nobody can see them. */
export function ActivityView() {
  const [kind, setKind] = useState<Kind>('all')
  const trades = useRecentTrades()
  const shield = useRecentShield()
  const launches = useTokens('new', '', undefined, { limit: 30, offset: 0 })
  const live = useLiveConnected()
  const entries: Entry[] = [
    ...(trades.data ?? []).map((row): Entry => ({ kind: 'trade', at: row.trade.timestamp, key: `t-${row.trade.id}`, row })),
    // a buy straight into a private balance is already listed as its buy
    ...(shield.data ?? []).filter((r) => !r.event.bought).map((row): Entry => ({ kind: 'private', at: row.event.timestamp, key: `s-${row.event.id}`, row })),
    ...(launches.data ?? []).map((row): Entry => ({ kind: 'launch', at: row.launchedAt, key: `l-${row.id}`, row })),
  ]
    .filter((e) => kind === 'all' || e.kind === kind)
    .sort((a, b) => b.at - a.at)
  const pending = trades.isPending || shield.isPending || launches.isPending
  const failed = trades.isError && shield.isError && launches.isError
  return (
    <div className="mx-auto max-w-[60rem] px-4 pt-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="chatcn-text-32 font-semibold tracking-tight">Activity</h1>
          <p className="text-chatcn-fg-muted chatcn-text-15 mt-1.5">What is happening across every token, as it happens.</p>
        </div>
        <RunStatus status={live ? 'running' : 'idle'} label={live ? 'Live' : 'Polling'} showElapsed={false} />
      </header>
      <div className="mt-5 overflow-x-auto [scrollbar-width:none]">
        <Segmented className="w-max" size="md" label="Show" value={kind} onChange={setKind} items={KINDS} />
      </div>
      <section aria-label="Activity" className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg mt-4 overflow-hidden">
        {!DEPLOYED ? (
          <p className="text-chatcn-fg-muted chatcn-text-14 px-4 py-14 text-center">The launchpad is not deployed on this network yet.</p>
        ) : failed ? (
          <p role="alert" className="text-chatcn-fg-muted chatcn-text-14 px-4 py-14 text-center">The index is not answering. It retries on its own.</p>
        ) : pending && entries.length === 0 ? (
          <p className="text-chatcn-fg-muted chatcn-text-14 px-4 py-14 text-center">Listening…</p>
        ) : entries.length === 0 ? (
          <p className="text-chatcn-fg-muted chatcn-text-14 px-4 py-14 text-center">Nothing here yet.</p>
        ) : (
          <ul className="divide-chatcn-border divide-y">
            {entries.map((e) => (
              <Item key={e.key} e={e} />
            ))}
          </ul>
        )}
      </section>
      <p className="text-chatcn-fg-subtle chatcn-text-12 mt-3">The latest 30 of each kind. Transfers between private balances are not visible to anyone and are not listed.</p>
    </div>
  )
}
