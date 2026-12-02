'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { isAddress } from 'viem'
import { CopyButton } from '@/components/ui/chatcn/copy-button'
import { StatCard, StatCardGroup } from '@/components/ui/chatcn/stat-card'
import { TokenLogo } from '@/components/tokens/token-logo'
import { sharePct, shortAddr } from '@/lib/format'
import { useTokenDetail } from '@/lib/hooks'
import { quoteUsd, useQuoteOf } from '@/lib/quote'
import { circulating, ratePct, timeAgo, tokenMeta, xHref } from '@/lib/token'
import { PriceChart } from './price-chart'
import { TokenTabs } from './token-tabs'
import { TradePanel } from './trade-panel'

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mx-auto max-w-xl px-4 py-28 text-center">
      <h1 className="chatcn-text-24 font-semibold tracking-tight">{title}</h1>
      <p className="text-chatcn-fg-muted chatcn-text-15 mt-2">{children}</p>
      <Link href="/" className="text-chatcn-fg chatcn-text-14 mt-5 inline-block underline underline-offset-4">
        Back to all tokens
      </Link>
    </section>
  )
}

export function TokenView() {
  const { address } = useParams<{ address: string }>()
  const valid = isAddress(address ?? '', { strict: false })
  const detail = useTokenDetail(valid ? address : undefined)
  const row = detail.data?.token
  const quote = useQuoteOf(row?.quote, row?.quoteSymbol, row?.quoteDecimals)

  if (!valid) return <Message title="Not a token address">The address in the link is not a valid one.</Message>
  if (detail.isPending) {
    return (
      <div className="mx-auto max-w-[84rem] px-4 pt-6" aria-busy>
        <div className="bg-chatcn-fill rounded-chatcn-md h-10 w-72" />
        <div className="bg-chatcn-fill rounded-chatcn-lg mt-6 h-96" />
      </div>
    )
  }
  if (!row) return <Message title="Token not found">Nothing has been launched at this address, or the index has not reached it yet.</Message>

  const meta = tokenMeta(row)
  const circ = circulating(row)
  const usd = (wei: string) => (quote.usd ? quoteUsd(BigInt(wei), quote) : null)
  const x = xHref(meta.x)
  return (
    <div className="mx-auto max-w-[84rem] px-4 pt-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <TokenLogo token={row} className="size-12" />
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-baseline gap-x-2.5">
            <span className="chatcn-text-24 font-semibold tracking-tight">{row.name}</span>
            <span className="rd-num text-chatcn-fg-muted chatcn-text-15">{row.symbol}</span>
          </h1>
          <p className="text-chatcn-fg-muted chatcn-text-13 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="rd-num">{shortAddr(row.id)}</span>
            <CopyButton value={row.id} size="icon-xs" label="Copy the token address" />
            <span aria-hidden>·</span>
            <span>{row.quoteSymbol} pair</span>
            <span aria-hidden>·</span>
            <span>
              tax {ratePct(row.buyTaxRate)}% buy, {ratePct(row.sellTaxRate)}% sell
            </span>
            <span aria-hidden>·</span>
            <span>launched {timeAgo(row.launchedAt)} ago</span>
            {meta.website && /^https:\/\//.test(meta.website) && (
              <a href={meta.website} target="_blank" rel="noreferrer nofollow" className="hover:text-chatcn-fg underline underline-offset-2">
                Website
              </a>
            )}
            {x && (
              <a href={x} target="_blank" rel="noreferrer nofollow" className="hover:text-chatcn-fg underline underline-offset-2">
                X
              </a>
            )}
          </p>
        </div>
      </header>

      <div className="mt-5 grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <PriceChart row={row} quote={quote} />
          <StatCardGroup>
            <StatCard label="Market cap" value={usd(row.marketCapWei)} format="currency" />
            <StatCard label="Volume, 24h" value={usd(row.volume24hWei)} format="currency" />
            <StatCard label="Holders, public" value={row.holderCount} format="number" />
            <StatCard label="Held private" value={sharePct(row.shieldedSupply, circ) / 100} format="percent" hint="of the circulating supply" />
          </StatCardGroup>
          <TokenTabs row={row} quote={quote} />
        </div>
        <div className="lg:sticky lg:top-[4.5rem]">
          <TradePanel row={row} quote={quote} />
        </div>
      </div>
    </div>
  )
}
