'use client'

import Link from 'next/link'
import { RunStatus } from '@/components/ui/chatcn/run-status'
import type { RecentShield, RecentTrade } from '@/lib/api'
import { shortAddr, toNum } from '@/lib/format'
import { useRecentShield, useRecentTrades } from '@/lib/hooks'
import { useLiveConnected } from '@/lib/live'
import { fmtCompact } from '@/lib/price'
import { timeAgo } from '@/lib/token'
import { cn } from '@/lib/utils'
import { useUsd } from './use-usd'

type Entry =
  | { kind: 'trade'; at: number; key: string; row: RecentTrade }
  | { kind: 'shield'; at: number; key: string; row: RecentShield }

const line = 'flex items-center gap-2.5 px-4 py-2.5 chatcn-text-13'

function Line({ e }: { e: Entry }) {
  const usd = useUsd()
  const t = e.row
  const token = (
    <Link href={`/token/${t.id}`} className="text-chatcn-fg hover:underline">
      {t.symbol}
    </Link>
  )
  if (e.kind === 'trade') {
    const tr = e.row.trade
    const value = usd.ethUsd ? fmtCompact(usd.ofEth(tr.ethValue)) : `${fmtCompact(toNum(tr.quoteAmount, t.quoteDecimals), '')} ${t.quoteSymbol}`
    return (
      <li className={line}>
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tr.isBuy ? 'bg-chatcn-green' : 'bg-chatcn-red')} />
        <span className="text-chatcn-fg-muted min-w-0 flex-1 truncate">
          <span className="rd-num">{shortAddr(tr.trader, 4, 4)}</span> {tr.isBuy ? 'bought' : 'sold'} {token}
        </span>
        <span className="rd-num shrink-0">{value}</span>
        <span className="rd-num text-chatcn-fg-subtle w-7 shrink-0 text-right">{timeAgo(tr.timestamp)}</span>
      </li>
    )
  }
  const ev = e.row.event
  return (
    <li className={line}>
      <span aria-hidden className="bg-chatcn-fg h-1 w-2.5 shrink-0 rounded-[1px]" />
      <span className="text-chatcn-fg-muted min-w-0 flex-1 truncate">
        <span className="rd-num">{shortAddr(ev.account, 4, 4)}</span> {ev.kind === 'wrap' ? 'made private' : 'made public'} {token}
      </span>
      <span className="rd-num shrink-0">{fmtCompact(toNum(ev.amount), '')}</span>
      <span className="rd-num text-chatcn-fg-subtle w-7 shrink-0 text-right">{timeAgo(ev.timestamp)}</span>
    </li>
  )
}

/** Everything the chain shows as it happens: trades, and tokens moving into and out of private balances. What
 *  happens between private balances is not here, because nobody can see it. */
export function LiveFeed({ className }: { className?: string }) {
  const trades = useRecentTrades()
  const shield = useRecentShield()
  const live = useLiveConnected()
  const entries: Entry[] = [
    ...(trades.data ?? []).map((row): Entry => ({ kind: 'trade', at: row.trade.timestamp, key: `t-${row.trade.id}`, row })),
    // a buy straight into a private balance is already listed as its buy
    ...(shield.data ?? []).filter((row) => !row.event.bought).map((row): Entry => ({ kind: 'shield', at: row.event.timestamp, key: `s-${row.event.id}`, row })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 14)
  return (
    <aside aria-labelledby="feed-title" className={cn('bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg overflow-hidden', className)}>
      <div className="border-chatcn-border flex h-11 items-center justify-between border-b px-4">
        <h2 id="feed-title" className="chatcn-text-14 font-medium">
          Activity
        </h2>
        <RunStatus status={live ? 'running' : 'idle'} label={live ? 'Live' : 'Polling'} showElapsed={false} variant="plain" />
      </div>
      {entries.length === 0 ? (
        <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">{trades.isPending ? 'Listening…' : 'Nothing has moved yet.'}</p>
      ) : (
        <ul className="divide-chatcn-border divide-y">
          {entries.map((e) => (
            <Line key={e.key} e={e} />
          ))}
        </ul>
      )}
      <p className="border-chatcn-border text-chatcn-fg-subtle chatcn-text-12 border-t px-4 py-2.5">Transfers between private balances are not visible to anyone.</p>
    </aside>
  )
}
