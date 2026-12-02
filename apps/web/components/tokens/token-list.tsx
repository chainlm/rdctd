'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/chatcn/button'
import { DataTable, type DataTableColumn } from '@/components/ui/chatcn/data-table'
import { Sparkline } from '@/components/ui/chatcn/stat-card'
import type { TokenRow } from '@/lib/api'
import { DEPLOYED, DEPLOYMENT } from '@/lib/config'
import { sharePct } from '@/lib/format'
import { useTokens } from '@/lib/hooks'
import { fmtChange, fmtCompact, fmtPrice } from '@/lib/price'
import { changePct, circulating, ratePct, timeAgo } from '@/lib/token'
import { cn } from '@/lib/utils'
import { NATIVE_QUOTE } from '@rdctd/sdk'
import { zeroAddress } from 'viem'
import { ShieldedMeter } from './shielded-meter'
import { TokenLogo } from './token-logo'
import { useUsd } from './use-usd'

const QUOTES: { value: string | undefined; label: string }[] = [
  { value: undefined, label: 'All' },
  { value: NATIVE_QUOTE, label: 'ETH' },
  ...(DEPLOYMENT.usdc !== zeroAddress ? [{ value: DEPLOYMENT.usdc as string, label: 'USDC' }] : []),
]

/** A token as the table sorts it: the indexer's row plus the figures the columns sort by. */
type Row = TokenRow & { price: number; change: number; mcap: number; volume: number; privatePct: number } & Record<string, unknown>

export function TokenList() {
  const [quote, setQuote] = useState<string | undefined>(undefined)
  const tokens = useTokens('active', '', quote, { limit: 100, offset: 0 })
  const usd = useUsd()
  const rows = useMemo<Row[]>(
    () =>
      (tokens.data ?? []).map((t) => ({
        ...t,
        price: usd.price(t),
        change: changePct(t.change24hBps) / 100,
        mcap: usd.mcap(t),
        volume: usd.ofEth(t.volume24hEthWei),
        privatePct: sharePct(t.shieldedSupply, circulating(t)),
      })),
    // usd's functions change only with the ETH price
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tokens.data, usd.ethUsd],
  )
  const money = (v: unknown) => (usd.ethUsd ? fmtCompact(v as number) : '—')
  const columns: DataTableColumn<Row>[] = [
    {
      id: 'name',
      header: 'Token',
      width: 240,
      cell: (_, t) => (
        <Link href={`/token/${t.id}`} className="chatcn-focus rounded-chatcn-sm -my-1 flex min-w-0 items-center gap-3 py-1">
          <TokenLogo token={t} />
          <span className="min-w-0">
            <span className="flex items-baseline gap-2">
              <span className="truncate font-medium">{t.name}</span>
              <span className="rd-num text-chatcn-fg-subtle chatcn-text-12 shrink-0">{t.symbol}</span>
            </span>
            <span className="text-chatcn-fg-subtle chatcn-text-12 block truncate">
              {t.quoteSymbol} · tax {ratePct(t.buyTaxRate)}/{ratePct(t.sellTaxRate)}% · {timeAgo(t.launchedAt)}
            </span>
          </span>
        </Link>
      ),
    },
    { id: 'price', header: 'Price', type: 'number', width: 110, cell: (v) => <span className="rd-num">{usd.ethUsd ? fmtPrice(v as number) : '—'}</span> },
    {
      id: 'change',
      header: '24h',
      type: 'number',
      width: 90,
      cell: (v, t) => (t.trades24h ? <span className={cn('rd-num', (v as number) >= 0 ? 'text-up' : 'text-down')}>{fmtChange((v as number) * 100)}</span> : <span className="text-chatcn-fg-subtle">—</span>),
    },
    { id: 'mcap', header: 'Market cap', type: 'number', width: 110, cell: (v) => <span className="rd-num">{money(v)}</span> },
    { id: 'volume', header: 'Volume 24h', type: 'number', width: 110, cell: (v) => <span className="rd-num">{(v as number) ? money(v) : '—'}</span> },
    {
      id: 'privatePct',
      header: 'Held private',
      type: 'number',
      align: 'start',
      width: 130,
      cell: (_, t) => <ShieldedMeter shielded={t.shieldedSupply} circulating={circulating(t)} />,
    },
    {
      id: 'spark',
      header: 'Trend',
      sortable: false,
      resizable: false,
      width: 110,
      cell: (_, t) => (
        <Sparkline values={(t.spark ?? []).map(Number)} area={false} color={t.change >= 0 ? 'var(--chatcn-green)' : 'var(--chatcn-red)'} className="h-6 w-24" />
      ),
    },
  ]
  return (
    <DataTable<Row>
      columns={columns}
      rows={rows}
      getRowId={(t) => t.id}
      title="Markets"
      label="Tokens"
      actions={
        <div role="group" aria-label="Pair" className="flex items-center gap-0.5">
          {QUOTES.map((it) => (
            <Button key={it.label} size="sm" variant={it.value === quote ? 'subtle' : 'ghost'} aria-pressed={it.value === quote} onClick={() => setQuote(it.value)}>
              {it.label}
            </Button>
          ))}
        </div>
      }
      defaultSort={{ columnId: 'volume', direction: 'desc' }}
      defaultDensity="comfortable"
      densityToggle={false}
      loading={DEPLOYED && tokens.isPending}
      error={tokens.isError ? 'The index is not answering. It retries on its own.' : undefined}
      onRetry={() => tokens.refetch()}
      emptyText={
        !DEPLOYED ? (
          'The launchpad is not deployed on this network yet.'
        ) : (
          <>
            No token has been launched here yet.{' '}
            <Link href="/launch" className="text-chatcn-fg underline underline-offset-4">
              Launch the first one
            </Link>
            .
          </>
        )
      }
      maxHeight="none"
    />
  )
}
