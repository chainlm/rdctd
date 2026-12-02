'use client'

import { useState } from 'react'
import { useConnection, useReadContracts } from 'wagmi'
import { formatEther, isAddress, parseEther, zeroAddress, type Address } from 'viem'
import { launchFactoryAbi, openingMarketCap, startTickForMarketCap } from '@rdctd/sdk'
import { TxButton } from '@/components/tx-button'
import { Button } from '@/components/ui/chatcn/button'
import { DEPLOYED, DEPLOYMENT, EXPLORER } from '@/lib/config'
import { connectDialog } from '@/lib/connect-store'
import { shortAddr } from '@/lib/format'
import { useFactoryState } from '@/lib/hooks'
import { fmtCompact } from '@/lib/price'
import { useQuotes, type QuoteInfo } from '@/lib/quote'
import { useQuoteRows } from '@/lib/hooks'
import { cn } from '@/lib/utils'

const fac = { address: DEPLOYMENT.factory, abi: launchFactoryAbi } as const
const card = 'bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg'
const input = 'bg-chatcn-inset rounded-chatcn-md focus:shadow-chatcn-input-focus placeholder:text-chatcn-fg-faint rd-num chatcn-text-13 h-9 w-full min-w-0 px-3 outline-none'

function Card({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className={card}>
      <div className="border-chatcn-border border-b px-4 py-3">
        <h2 className="chatcn-text-14 font-medium">{title}</h2>
        {note && <p className="text-chatcn-fg-subtle chatcn-text-12 mt-0.5">{note}</p>}
      </div>
      <div className="p-4">{children}</div>
    </section>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="chatcn-text-13 flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-chatcn-fg-muted">{label}</span>
      <span className="rd-num min-w-0 truncate text-right">{children}</span>
    </div>
  )
}

const Addr = ({ a }: { a: string | undefined }) =>
  !a ? (
    <>—</>
  ) : a === zeroAddress ? (
    <span className="text-chatcn-fg-subtle">none</span>
  ) : EXPLORER ? (
    <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer" className="hover:underline" title={a}>
      {shortAddr(a, 8, 6)}
    </a>
  ) : (
    <span title={a}>{shortAddr(a, 8, 6)}</span>
  )

/** A setting with one field and one button. `parse` returns the contract arguments, or null while the field does
 *  not hold a valid value (the button stays disabled). */
function Setter({ label, placeholder, suffix, action, parse, fn, disabled }: { label: string; placeholder: string; suffix?: string; action: string; parse: (v: string) => readonly unknown[] | null; fn: string; disabled?: boolean }) {
  const [v, setV] = useState('')
  const args = v.trim() ? parse(v.trim()) : null
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1">
        <span className="chatcn-text-12 text-chatcn-fg-muted mb-1 block">{label}</span>
        <span className="relative block">
          <input value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} aria-invalid={!!v.trim() && !args} className={cn(input, suffix && 'pr-12')} />
          {suffix && <span className="text-chatcn-fg-subtle chatcn-text-12 pointer-events-none absolute inset-y-0 right-3 grid place-items-center">{suffix}</span>}
        </span>
      </label>
      <TxButton size="md" variant="subtle" className="w-36" label={action} disabled={disabled || !args} onSuccess={() => setV('')} request={() => (args ? { ...fac, functionName: fn, args } : null)} />
    </div>
  )
}

function QuoteRow({ q, supply, tickSpacing, revision, own }: { q: QuoteInfo; supply: bigint | undefined; tickSpacing: number | undefined; revision: bigint; own: boolean }) {
  const [target, setTarget] = useState('')
  const opening = openingMarketCap({ startTickToken0Frame: q.startTickToken0Frame, supply, quoteDecimals: q.decimals, quoteUsd: q.usd || undefined, tickSpacing })
  const t = Number(target)
  let tick: number | null = null
  try {
    tick = q.usd && t > 0 ? startTickForMarketCap({ marketCapUsd: t, quoteUsd: q.usd, supply, quoteDecimals: q.decimals, tickSpacing }) : null
  } catch {}
  return (
    <li className="border-chatcn-border border-b py-3 last:border-b-0">
      <div className="chatcn-text-13 flex flex-wrap items-baseline justify-between gap-2">
        <span>
          <span className="font-medium">{q.symbol}</span> <span className="rd-num text-chatcn-fg-subtle">{q.isEth ? 'native' : shortAddr(q.address)}</span>
          {!q.registered && <span className="text-chatcn-amber ml-2">not registered</span>}
        </span>
        <span className="rd-num text-chatcn-fg-muted">
          tick {q.startTickToken0Frame} · opens at {opening.marketCapUsd ? fmtCompact(opening.marketCapUsd) : `${fmtCompact(opening.marketCapInQuote, '')} ${q.symbol}`}
        </span>
      </div>
      {own && q.registered && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className="chatcn-text-12 text-chatcn-fg-muted mb-1 block">New opening market cap{q.usd ? '' : ' (this asset has no dollar price: not available)'}</span>
            <span className="relative block">
              <input value={target} onChange={(e) => setTarget(e.target.value.replace(',', '.'))} placeholder="5000" inputMode="decimal" disabled={!q.usd} className={cn(input, 'pr-12')} />
              <span className="text-chatcn-fg-subtle chatcn-text-12 pointer-events-none absolute inset-y-0 right-3 grid place-items-center">USD</span>
            </span>
          </label>
          <TxButton size="md" variant="subtle" className="w-40" label={tick === null ? 'Set opening price' : `Set tick ${tick}`} disabled={tick === null || tick === q.startTickToken0Frame} onSuccess={() => setTarget('')} request={() => (tick === null ? null : { ...fac, functionName: 'setQuoteStartTick', args: [q.address, tick, revision] })} />
          <TxButton size="md" variant="ghost" className="w-28" label="Unregister" request={() => ({ ...fac, functionName: 'unregisterQuote', args: [q.address] })} />
        </div>
      )}
    </li>
  )
}

function RegisterQuote({ supply, tickSpacing }: { supply: bigint | undefined; tickSpacing: number | undefined }) {
  const [addr, setAddr] = useState('')
  const [price, setPrice] = useState('')
  const [cap, setCap] = useState('5000')
  const [decimals, setDecimals] = useState('18')
  const ok = isAddress(addr.trim(), { strict: false })
  let tick: number | null = null
  try {
    tick = ok && Number(price) > 0 && Number(cap) > 0 ? startTickForMarketCap({ marketCapUsd: Number(cap), quoteUsd: Number(price), supply, quoteDecimals: Number(decimals), tickSpacing }) : null
  } catch {}
  return (
    <div className="border-chatcn-border mt-3 border-t pt-4">
      <p className="chatcn-text-13 font-medium">Register a pair asset</p>
      <p className="text-chatcn-fg-subtle chatcn-text-12 mt-0.5">
        New launches may then pair with it. An asset whose issuer can pause or freeze it puts every pool paired with it at that issuer’s mercy; the launch form warns creators about any asset that is not ETH or a dollar stablecoin. Give the indexer a price source for it (QUOTE_PRICES) before its first launch.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
        <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Token address 0x…" spellCheck={false} aria-invalid={!!addr.trim() && !ok} className={input} />
        <input value={decimals} onChange={(e) => setDecimals(e.target.value.replace(/\D/g, ''))} placeholder="Decimals" inputMode="numeric" aria-label="Decimals" className={input} />
        <input value={price} onChange={(e) => setPrice(e.target.value.replace(',', '.'))} placeholder="Price, USD" inputMode="decimal" aria-label="Price in USD" className={input} />
        <input value={cap} onChange={(e) => setCap(e.target.value.replace(',', '.'))} placeholder="Opening cap, USD" inputMode="decimal" aria-label="Opening market cap in USD" className={input} />
      </div>
      <TxButton size="md" variant="subtle" className="mt-2 w-56" label={tick === null ? 'Register' : `Register at tick ${tick}`} disabled={tick === null} request={() => (tick === null ? null : { ...fac, functionName: 'registerQuote', args: [addr.trim() as Address, tick] })} />
    </div>
  )
}

/**
 * The owner's controls. Everyone may look (every figure here is public on the chain); only the factory's owner gets
 * the buttons, and the contract checks the sender again whatever this page shows. Changes that are rare and easy to
 * get wrong (the tax policy, the protocol's fee share, the anti-snipe curve, the supply) are left to a script.
 */
export function AdminView() {
  const { address, isConnected } = useConnection()
  const f = useFactoryState()
  const extra = useReadContracts({
    contracts: [
      { ...fac, functionName: 'pendingOwner' },
      { ...fac, functionName: 'priceUpdater' },
      { ...fac, functionName: 'defaultDividendExclusions' },
    ],
    query: { enabled: DEPLOYED, refetchInterval: 30_000 },
  })
  const quotes = useQuotes()
  const rows = useQuoteRows()
  const pendingOwner = extra.data?.[0]?.result as Address | undefined
  const priceUpdater = extra.data?.[1]?.result as Address | undefined
  const exclusions = (extra.data?.[2]?.result as readonly Address[] | undefined) ?? []
  const own = !!address && !!f.owner && address.toLowerCase() === f.owner.toLowerCase()
  const isPending = !!address && !!pendingOwner && address.toLowerCase() === pendingOwner.toLowerCase()
  const revisionOf = (a: string) => BigInt(rows.data?.find((r) => r.id.toLowerCase() === a.toLowerCase())?.revision ?? 0)
  const addressArg = (v: string) => (isAddress(v, { strict: false }) ? ([v as Address] as const) : null)

  if (!DEPLOYED) {
    return (
      <section className="mx-auto max-w-xl px-4 py-28 text-center">
        <h1 className="chatcn-text-24 font-semibold tracking-tight">Admin</h1>
        <p className="text-chatcn-fg-muted chatcn-text-15 mt-2">The launchpad is not deployed on this network yet.</p>
      </section>
    )
  }
  return (
    <div className="mx-auto flex max-w-[60rem] flex-col gap-4 px-4 pt-8">
      <header>
        <h1 className="chatcn-text-32 font-semibold tracking-tight">Admin</h1>
        <p className={cn('chatcn-text-14 mt-1.5', own ? 'text-chatcn-green' : 'text-chatcn-fg-muted')}>
          {own ? 'You are connected as the owner.' : isConnected ? 'Read only: the connected wallet is not the owner.' : 'Read only. Connect the owner wallet to change anything.'}
        </p>
        {!isConnected && (
          <Button variant="solid" size="md" className="mt-3" onClick={() => connectDialog.set(true)}>
            Connect wallet
          </Button>
        )}
      </header>

      <Card title="Status">
        <Fact label="Factory"><Addr a={DEPLOYMENT.factory} /></Fact>
        <Fact label="Owner"><Addr a={f.owner} /></Fact>
        <Fact label="Pending owner"><Addr a={pendingOwner} /></Fact>
        <Fact label="Protocol fee recipient"><Addr a={f.taxPolicy?.protocolFeeConfiguration.protocolFeeRecipient} /></Fact>
        <Fact label="Price updater"><Addr a={priceUpdater} /></Fact>
        <Fact label="Launching">{!f.loaded ? '—' : f.launchCreationEnabled ? 'Open' : 'Paused'}</Fact>
        <Fact label="Launch fee">{f.nativeLaunchFee === undefined ? '—' : `${formatEther(f.nativeLaunchFee)} ETH`}</Fact>
        <Fact label="Config version">{f.configVersion?.toString() ?? '—'}</Fact>
        <Fact label="Excluded from holder payouts">
          {exclusions.length ? exclusions.map((a) => <span key={a} className="ml-2"><Addr a={a} /></span>) : <span className="text-chatcn-fg-subtle">none</span>}
        </Fact>
      </Card>

      {isPending && (
        <Card title="Ownership offered to you" note="Accepting makes this wallet the owner.">
          <TxButton size="md" className="w-48" label="Accept ownership" request={() => ({ ...fac, functionName: 'acceptOwnership' })} />
        </Card>
      )}

      <Card title="Launching" note="Pausing stops new launches. Tokens that exist keep trading.">
        <div className="flex flex-col gap-4">
          <TxButton size="md" variant="subtle" className="w-48" disabled={!own || !f.loaded} label={f.launchCreationEnabled ? 'Pause launching' : 'Open launching'} request={() => ({ ...fac, functionName: 'setLaunchCreationEnabled', args: [!f.launchCreationEnabled] })} />
          <Setter label="Launch fee" placeholder="0.0005" suffix="ETH" action="Set fee" fn="setNativeLaunchFee" disabled={!own} parse={(v) => { try { return [parseEther(v)] as const } catch { return null } }} />
        </div>
      </Card>

      <Card title="Pair assets" note="The opening price of a launch is one tick per pair asset. The keeper keeps it at the target market cap; this is the manual override.">
        {quotes.isLoading ? (
          <p className="text-chatcn-fg-muted chatcn-text-13">Loading…</p>
        ) : quotes.list.length === 0 ? (
          <p className="text-chatcn-fg-muted chatcn-text-13">The index lists no pair assets yet.</p>
        ) : (
          <ul>
            {quotes.list.map((q) => (
              <QuoteRow key={q.address} q={q} supply={f.launchSupply} tickSpacing={f.tickSpacing} revision={revisionOf(q.address)} own={own} />
            ))}
          </ul>
        )}
        {own && <RegisterQuote supply={f.launchSupply} tickSpacing={f.tickSpacing} />}
      </Card>

      <Card title="Keys" note="The price updater may only move opening ticks. Ownership moves in two steps: the new owner must accept.">
        <div className="flex flex-col gap-4">
          <Setter label="Price updater (the keeper's address; zero address for none)" placeholder="0x…" action="Set updater" fn="setPriceUpdater" disabled={!own} parse={addressArg} />
          <Setter label="Transfer ownership to" placeholder="0x…" action="Offer ownership" fn="transferOwnership" disabled={!own} parse={(v) => (v.toLowerCase() === zeroAddress ? null : addressArg(v))} />
        </div>
      </Card>
    </div>
  )
}
