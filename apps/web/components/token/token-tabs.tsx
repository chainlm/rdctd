'use client'

import { useState } from 'react'
import { Redacted } from '@/components/redacted'
import { Segmented } from '@/components/segmented'
import { DataTable, type DataTableColumn } from '@/components/ui/chatcn/data-table'
import { ProportionBar } from '@/components/ui/chatcn/chart'
import type { HolderRow, ShieldRow, TokenRow, TradeRow } from '@/lib/api'
import { DEPLOYMENT, EXPLORER } from '@/lib/config'
import { sharePct, shortAddr, toNum } from '@/lib/format'
import { useHolders, useNow, useTrades } from '@/lib/hooks'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { fmtCompact } from '@/lib/price'
import { fmtAmount, quoteUsd, type QuoteInfo } from '@/lib/quote'
import { circulating, liveTax, ratePct, timeAgo, tokenMeta } from '@/lib/token'
import { cn } from '@/lib/utils'

const TABS = [
  { value: 'trades', label: 'Trades' },
  { value: 'holders', label: 'Holders' },
  { value: 'private', label: 'Private activity' },
  { value: 'tax', label: 'Tax' },
  { value: 'about', label: 'About' },
] as const
type Tab = (typeof TABS)[number]['value']

const Addr = ({ a }: { a: string }) =>
  EXPLORER ? (
    <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer" className="rd-num hover:underline">
      {shortAddr(a)}
    </a>
  ) : (
    <span className="rd-num">{shortAddr(a)}</span>
  )

type Rec = Record<string, unknown>

function Trades({ row, quote }: { row: TokenRow; quote: QuoteInfo }) {
  const trades = useTrades(row.id)
  const columns: DataTableColumn<TradeRow & Rec>[] = [
    { id: 'timestamp', header: 'Age', width: 80, type: 'number', align: 'start', cell: (v) => <span className="text-chatcn-fg-muted rd-num">{timeAgo(v as number)}</span> },
    { id: 'isBuy', header: 'Side', width: 80, cell: (v) => <span className={v ? 'text-up' : 'text-down'}>{v ? 'Buy' : 'Sell'}</span> },
    { id: 'trader', header: 'Trader', width: 150, cell: (v) => <Addr a={v as string} /> },
    { id: 'tokenAmount', header: row.symbol, width: 130, type: 'number', accessor: (t) => toNum(t.tokenAmount), cell: (v) => <span className="rd-num">{fmtCompact(v as number, '')}</span> },
    {
      id: 'quoteAmount',
      header: quote.usd ? 'Value' : quote.symbol,
      width: 120,
      type: 'number',
      accessor: (t) => (quote.usd ? quoteUsd(BigInt(t.quoteAmount), quote) : toNum(t.quoteAmount, quote.decimals)),
      cell: (v) => <span className="rd-num">{quote.usd ? fmtCompact(v as number) : fmtCompact(v as number, '')}</span>,
    },
    { id: 'feeWei', header: 'Tax paid', width: 120, type: 'number', accessor: (t) => toNum(t.feeWei, quote.decimals), cell: (_, t) => <span className="rd-num text-chatcn-fg-muted">{fmtAmount(BigInt(t.feeWei), quote.decimals, 6)} {quote.symbol}</span> },
  ]
  return (
    <DataTable
      variant="plain"
      title={null}
      label="Trades"
      columns={columns}
      rows={(trades.data ?? []) as (TradeRow & Rec)[]}
      getRowId={(t) => t.id}
      loading={trades.isPending}
      error={trades.isError ? 'The index is not answering. It retries on its own.' : undefined}
      emptyText="No trades yet."
      densityToggle={false}
      maxHeight={520}
    />
  )
}

function Holders({ row }: { row: TokenRow }) {
  const holders = useHolders(row.id)
  const circ = circulating(row)
  const privatePct = sharePct(row.shieldedSupply, circ)
  const columns: DataTableColumn<HolderRow & Rec>[] = [
    { id: 'account', header: 'Wallet', width: 180, cell: (v) => <Addr a={v as string} /> },
    { id: 'balance', header: 'Public balance', width: 160, type: 'number', accessor: (h) => toNum(h.balance), cell: (v) => <span className="rd-num">{fmtCompact(v as number, '')}</span> },
    { id: 'share', header: 'Share', width: 100, type: 'number', accessor: (h) => sharePct(h.balance, circ), cell: (v) => <span className="rd-num text-chatcn-fg-muted">{(v as number).toFixed(2)}%</span> },
  ]
  return (
    <div>
      {/* the one row nobody can break down: everything held in private balances, as a single figure */}
      <div className="border-chatcn-border chatcn-text-13 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <span className="flex items-center gap-3">
          <Redacted ch={12} />
          <span className="text-chatcn-fg-muted">Held in private balances. Who holds how much is not readable.</span>
        </span>
        <span className="rd-num">
          {fmtCompact(toNum(row.shieldedSupply), '')} · {privatePct.toFixed(2)}%
        </span>
      </div>
      <DataTable
        variant="plain"
        title={null}
        label="Holders"
        columns={columns}
        rows={(holders.data ?? []) as (HolderRow & Rec)[]}
        getRowId={(h) => h.account}
        defaultSort={{ columnId: 'balance', direction: 'desc' }}
        loading={holders.isPending}
        error={holders.isError ? 'The index is not answering. It retries on its own.' : undefined}
        emptyText="Nobody holds this token in public yet."
        densityToggle={false}
        maxHeight={520}
      />
    </div>
  )
}

function PrivateActivity({ row }: { row: TokenRow }) {
  const events = useQuery({ queryKey: ['shield', row.id], queryFn: () => api.shield(row.id), refetchInterval: 10_000 })
  const columns: DataTableColumn<ShieldRow & Rec>[] = [
    { id: 'timestamp', header: 'Age', width: 80, type: 'number', align: 'start', cell: (v) => <span className="text-chatcn-fg-muted rd-num">{timeAgo(v as number)}</span> },
    { id: 'kind', header: 'Move', width: 170, cell: (v, e) => (v === 'wrap' ? (e.bought ? 'Bought into private' : 'Made private') : 'Made public') },
    { id: 'account', header: 'Wallet', width: 150, cell: (v) => <Addr a={v as string} /> },
    { id: 'amount', header: row.symbol, width: 140, type: 'number', accessor: (e) => toNum(e.amount), cell: (v) => <span className="rd-num">{fmtCompact(v as number, '')}</span> },
  ]
  return (
    <div>
      <p className="border-chatcn-border text-chatcn-fg-muted chatcn-text-13 border-b px-4 py-3">
        Moving tokens into or out of a private balance is public, amount included. Transfers between private balances are not, and are not listed.
      </p>
      <DataTable
        variant="plain"
        title={null}
        label="Private activity"
        columns={columns}
        rows={(events.data ?? []) as (ShieldRow & Rec)[]}
        getRowId={(e) => e.id}
        loading={events.isPending}
        error={events.isError ? 'The index is not answering. It retries on its own.' : undefined}
        emptyText="Nothing has been moved into a private balance yet."
        densityToggle={false}
        maxHeight={520}
      />
    </div>
  )
}

function Tax({ row }: { row: TokenRow }) {
  const now = useNow(5_000)
  const tax = liveTax(row, now)
  const side = (label: string, s: typeof tax.buy) =>
    s && (
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="chatcn-text-14 font-medium">{label}</span>
          <span className="rd-num chatcn-text-14">{Number(s.total.toFixed(2))}%</span>
        </div>
        <ProportionBar
          items={[
            { label: 'Creator', value: s.creator },
            { label: 'Holders', value: s.dividend },
            { label: 'Burned', value: s.burn },
            { label: 'Protocol', value: s.protocol + s.surcharge },
            { label: 'Integrator', value: s.integrator },
          ].filter((x) => x.value > 0)}
          format={(v) => `${Number(v.toFixed(2))}%`}
        />
      </div>
    )
  return (
    <div className="p-4">
      <div className="flex flex-col gap-8 md:flex-row">
        {side('On a buy', tax.buy)}
        {side('On a sell', tax.sell)}
      </div>
      <ul className="text-chatcn-fg-muted chatcn-text-13 mt-6 flex flex-col gap-1.5">
        <li>The rates were set at launch ({ratePct(row.buyTaxRate)}% buy, {ratePct(row.sellTaxRate)}% sell) and cannot be changed.</li>
        {row.dividendShare > 0 && <li>The holders' share is paid only to public balances. Tokens held privately do not earn it.</li>}
        {row.antiSnipeEnabled && <li>For the first {row.antiSnipeWindow} seconds after launch, buys paid a surcharge that fell to the normal rate.</li>}
      </ul>
    </div>
  )
}

function About({ row }: { row: TokenRow }) {
  const meta = tokenMeta(row)
  const rows: [string, string][] = [
    ['Token', row.id],
    ['Pool', row.poolId],
    ['Creator', row.creator],
    ...(row.wrapper ? ([['Private wrapper', row.wrapper]] as [string, string][]) : []),
    ['Hook', DEPLOYMENT.hook],
  ]
  return (
    <div className="p-4">
      {meta.description && <p className="chatcn-text-14 max-w-2xl whitespace-pre-line">{meta.description}</p>}
      <dl className={cn('chatcn-text-13 grid gap-x-6 gap-y-2 sm:grid-cols-[8rem_1fr]', meta.description && 'mt-5')}>
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-chatcn-fg-muted">{k}</dt>
            <dd className="rd-num min-w-0 truncate" title={v}>
              {EXPLORER && v.length === 42 ? (
                <a href={`${EXPLORER}/address/${v}`} target="_blank" rel="noreferrer" className="hover:underline">
                  {v}
                </a>
              ) : (
                v
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export function TokenTabs({ row, quote }: { row: TokenRow; quote: QuoteInfo }) {
  const [tab, setTab] = useState<Tab>('trades')
  return (
    <section className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg overflow-hidden">
      <div className="border-chatcn-border overflow-x-auto border-b p-2 [scrollbar-width:none]">
        <Segmented className="w-max bg-transparent p-0" size="md" label="Section" value={tab} onChange={setTab} items={TABS} />
      </div>
      {tab === 'trades' && <Trades row={row} quote={quote} />}
      {tab === 'holders' && <Holders row={row} />}
      {tab === 'private' && <PrivateActivity row={row} />}
      {tab === 'tax' && <Tax row={row} />}
      {tab === 'about' && <About row={row} />}
    </section>
  )
}
