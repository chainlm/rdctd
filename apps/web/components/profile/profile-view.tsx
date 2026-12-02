'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useConnection, useReadContracts } from 'wagmi'
import { zeroAddress, zeroHash, type Address } from 'viem'
import { confidentialTokenAbi, dividendAbi, dividendClaimHelperAbi, feeEscrowAbi, fmtToken } from '@rdctd/sdk'
import { Redacted } from '@/components/redacted'
import { TokenLogo } from '@/components/tokens/token-logo'
import { TxButton } from '@/components/tx-button'
import { Button } from '@/components/ui/chatcn/button'
import { CopyButton } from '@/components/ui/chatcn/copy-button'
import { Spinner } from '@/components/ui/chatcn/spinner'
import { StatCard, StatCardGroup } from '@/components/ui/chatcn/stat-card'
import type { TokenBase } from '@/lib/api'
import { useConfidential } from '@/lib/confidential'
import { DEPLOYMENT, SHIELD_READY } from '@/lib/config'
import { connectDialog } from '@/lib/connect-store'
import { shortAddr, toNum } from '@/lib/format'
import { useAccountData, useEscrowOwed, useTokens } from '@/lib/hooks'
import { fmtQ, quoteUsd, useQuotes, type QuoteInfo } from '@/lib/quote'
import { PrivateDialog, type PrivateAction, type PrivateTarget } from './private-dialog'

const card = 'bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg overflow-hidden'
const head = 'border-chatcn-border flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-4 py-2'

function quoteOf(address: string, list: QuoteInfo[], fallback?: { symbol: string; decimals: number }): QuoteInfo {
  return (
    list.find((q) => q.address.toLowerCase() === address.toLowerCase()) ?? {
      address: address as Address,
      symbol: fallback?.symbol ?? (address === zeroAddress ? 'ETH' : '…'),
      decimals: fallback?.decimals ?? 18,
      usd: 0,
      isEth: address === zeroAddress,
      registered: false,
      startTickToken0Frame: 0,
    }
  )
}

/** Which tokens the wallet has an encrypted balance entry for. That an entry exists is public (the wrapper stores a
 *  handle per account); what it holds is not. One multicall over the wrapped tokens. */
function usePrivateEntries(account: Address | undefined, tokens: TokenBase[]) {
  const wrapped = tokens.filter((t) => t.wrapper)
  const q = useReadContracts({
    contracts: wrapped.map((t) => ({ address: t.wrapper as Address, abi: confidentialTokenAbi, functionName: 'confidentialBalanceOf' as const, args: [account ?? zeroAddress] as const })),
    query: { enabled: SHIELD_READY && !!account && wrapped.length > 0, refetchInterval: 15_000 },
  })
  return new Set(wrapped.filter((_, i) => q.data?.[i]?.result && q.data[i]!.result !== zeroHash).map((t) => t.id.toLowerCase()))
}

function Balances({ account }: { account: Address }) {
  const data = useAccountData(account)
  const all = useTokens('active', '', undefined, { limit: 100, offset: 0 })
  const backend = useConfidential()
  const tokens = useMemo(() => all.data ?? [], [all.data])
  const entries = usePrivateEntries(account, tokens)
  // decrypted in this browser, on request; never sent anywhere
  const [revealed, setRevealed] = useState<Record<string, bigint>>({})
  const [reading, setReading] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [target, setTarget] = useState<PrivateTarget | null>(null)

  const publicBy = new Map((data.data?.holdings ?? []).map((h) => [h.token.id.toLowerCase(), BigInt(h.holder.balance)]))
  const rows = tokens.filter((t) => publicBy.has(t.id.toLowerCase()) || entries.has(t.id.toLowerCase()))

  async function read(token: Address) {
    if (!backend) return
    setReading(token)
    setReadError(null)
    try {
      const v = await backend.balance(token)
      setRevealed((r) => ({ ...r, [token.toLowerCase()]: v }))
    } catch (e) {
      const m = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split('\n')[0]!
      if (!/reject|denied|cancel/i.test(m)) setReadError(`Could not read the private balance: ${m}`)
    } finally {
      setReading(null)
    }
  }
  const open = (action: PrivateAction, t: TokenBase) =>
    setTarget({ action, token: t.id, symbol: t.symbol, publicBalance: publicBy.get(t.id.toLowerCase()) ?? 0n, privateBalance: revealed[t.id.toLowerCase()] })

  return (
    <section className={card} aria-labelledby="balances-title">
      <div className={head}>
        <h2 id="balances-title" className="chatcn-text-14 font-medium">
          Balances
        </h2>
        <span className="text-chatcn-fg-subtle chatcn-text-12">Private balances are decrypted in this browser, only when you ask.</span>
      </div>
      {readError && (
        <p role="alert" className="text-chatcn-red chatcn-text-12 border-chatcn-border border-b px-4 py-2">
          {readError}
        </p>
      )}
      {data.isPending || all.isPending ? (
        <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-chatcn-fg-muted chatcn-text-13 px-4 py-10 text-center">
          You hold no tokens launched here yet.{' '}
          <Link href="/" className="text-chatcn-fg underline underline-offset-4">
            Browse tokens
          </Link>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="chatcn-text-13 w-full min-w-[44rem] border-collapse">
            <thead>
              <tr className="text-chatcn-fg-subtle border-chatcn-border chatcn-text-12 border-b text-left">
                <th scope="col" className="px-4 py-2 font-normal">Token</th>
                <th scope="col" className="px-4 py-2 text-right font-normal">In wallet</th>
                <th scope="col" className="px-4 py-2 text-right font-normal">Private</th>
                <th scope="col" className="px-4 py-2 text-right font-normal">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const id = t.id.toLowerCase()
                const pub = publicBy.get(id) ?? 0n
                const priv = revealed[id]
                const has = entries.has(id)
                return (
                  <tr key={t.id} className="border-chatcn-border border-b last:border-b-0">
                    <td className="px-4 py-2.5">
                      <Link href={`/token/${t.id}`} className="chatcn-focus rounded-chatcn-sm flex items-center gap-2.5">
                        <TokenLogo token={t} className="size-7" />
                        <span className="font-medium">{t.name}</span>
                        <span className="rd-num text-chatcn-fg-subtle chatcn-text-12">{t.symbol}</span>
                      </Link>
                    </td>
                    <td className="rd-num px-4 py-2.5 text-right">{pub ? fmtToken(pub) : <span className="text-chatcn-fg-subtle">0</span>}</td>
                    <td className="px-4 py-2.5 text-right">
                      {!has ? (
                        <span className="text-chatcn-fg-subtle rd-num">0</span>
                      ) : priv !== undefined ? (
                        <span className="rd-num">{fmtToken(priv)}</span>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <Redacted ch={8} />
                          <Button size="xs" variant="subtle" disabled={!backend || reading === t.id} onClick={() => read(t.id)}>
                            {reading === t.id && <Spinner />}
                            Reveal
                          </Button>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {SHIELD_READY && (
                        <span className="flex justify-end gap-1">
                          <Button size="xs" variant="ghost" disabled={pub === 0n} onClick={() => open('hide', t)}>
                            Make private
                          </Button>
                          <Button size="xs" variant="ghost" disabled={!has} onClick={() => open('show', t)}>
                            Make public
                          </Button>
                          <Button size="xs" variant="ghost" disabled={!has} onClick={() => open('send', t)}>
                            Send
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <PrivateDialog
        target={target}
        onClose={() => setTarget(null)}
        // a balance that just changed is no longer the one that was read: cover it again
        onDone={(token) => setRevealed((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== token.toLowerCase())))}
      />
    </section>
  )
}

function Earnings({ account }: { account: Address }) {
  const data = useAccountData(account)
  const quotes = useQuotes()
  const escrow = data.data?.escrow ?? []
  const live = useEscrowOwed(account, escrow.map((r) => r.currency))
  const fees = escrow
    .map((r, i) => ({ r, q: quoteOf(r.currency, quotes.list), owed: live.loaded ? (live.owed[i]?.amount ?? 0n) : BigInt(r.owedWei) }))
    .filter((x) => x.owed > 0n || BigInt(x.r.claimedWei) > 0n)
  const dividends = (data.data?.dividends ?? []).filter((d) => !d.excluded)
  const claimable = dividends.filter((d) => BigInt(d.claimableWei) > 0n)
  if (!fees.length && !dividends.length) return null
  return (
    <section className={card} aria-labelledby="earnings-title">
      <div className={head}>
        <h2 id="earnings-title" className="chatcn-text-14 font-medium">
          Earnings
        </h2>
        {claimable.length > 1 && (
          <TxButton
            size="sm"
            variant="subtle"
            className="w-40"
            label="Claim all holder shares"
            request={() => ({
              address: DEPLOYMENT.claimHelper,
              abi: dividendClaimHelperAbi,
              functionName: 'claimDividends',
              // ETH-quoted trackers pay wrapped ETH unless asked to unwrap it
              args: [claimable.map((d) => ({ token: d.token.id, unwrapWrappedNative: d.token.quote === zeroAddress }))],
            })}
          />
        )}
      </div>
      <ul className="divide-chatcn-border divide-y">
        {fees.map(({ r, q, owed }) => (
          <li key={`fee-${r.currency}`} className="chatcn-text-13 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0">
              <span className="block font-medium">Creator fees in {q.symbol}</span>
              <span className="text-chatcn-fg-subtle chatcn-text-12 block truncate">
                From {r.tokens.map((c) => c.symbol).join(', ') || 'your launches'} · {fmtQ(BigInt(r.claimedWei), q, 6)} claimed so far
              </span>
            </span>
            <span className="flex items-center gap-3">
              <span className="rd-num">{fmtQ(owed, q, 6)}</span>
              <TxButton size="sm" variant="subtle" className="w-24" label="Claim" disabled={owed === 0n} onSuccess={() => live.refetch()} request={() => ({ address: DEPLOYMENT.escrow, abi: feeEscrowAbi, functionName: 'claimFor', args: [account, r.currency] })} />
            </span>
          </li>
        ))}
        {dividends.map((d) => {
          const q = quoteOf(d.token.quote, quotes.list, { symbol: d.token.quoteSymbol, decimals: d.token.quoteDecimals })
          const amount = BigInt(d.claimableWei)
          const total = BigInt(d.totalShares)
          return (
            <li key={`div-${d.dividend}`} className="chatcn-text-13 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <Link href={`/token/${d.token.id}`} className="block font-medium hover:underline">
                  Holder share of {d.token.symbol}
                </Link>
                <span className="text-chatcn-fg-subtle chatcn-text-12 block">
                  {total > 0n ? ((Number(d.share) / Number(total)) * 100).toFixed(2) : '0'}% of the public holders · {fmtQ(BigInt(d.withdrawnWei), q, 6)} claimed so far
                </span>
              </span>
              <span className="flex items-center gap-3">
                <span className="rd-num">{fmtQ(amount, q, 6)}</span>
                <TxButton size="sm" variant="subtle" className="w-24" label="Claim" disabled={amount === 0n} request={() => ({ address: d.dividend, abi: dividendAbi, functionName: 'withdrawDividends' })} />
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Launches({ account }: { account: Address }) {
  const data = useAccountData(account)
  const launches = data.data?.launches ?? []
  if (!launches.length) return null
  return (
    <section className={card} aria-labelledby="launches-title">
      <div className={head}>
        <h2 id="launches-title" className="chatcn-text-14 font-medium">
          Your launches
        </h2>
      </div>
      <ul className="divide-chatcn-border divide-y">
        {launches.map((t) => (
          <li key={t.id}>
            <Link href={`/token/${t.id}`} className="hover:bg-chatcn-fill chatcn-text-13 flex items-center justify-between gap-3 px-4 py-2.5 transition-colors">
              <span className="flex items-center gap-2.5">
                <TokenLogo token={t} className="size-7" />
                <span className="font-medium">{t.name}</span>
                <span className="rd-num text-chatcn-fg-subtle chatcn-text-12">{t.symbol}</span>
              </span>
              <span className="rd-num text-chatcn-fg-muted">{t.tradeCount.toLocaleString('en-US')} trades</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Summary({ account }: { account: Address }) {
  const data = useAccountData(account)
  const quotes = useQuotes()
  const d = data.data
  const eth = quoteOf(zeroAddress, quotes.list)
  const publicValue = (d?.holdings ?? []).reduce((s, h) => {
    const q = quoteOf(h.token.quote, quotes.list, { symbol: h.token.quoteSymbol, decimals: h.token.quoteDecimals })
    return s + toNum(h.holder.balance) * toNum(h.token.priceWei, q.decimals) * q.usd
  }, 0)
  return (
    <StatCardGroup>
      <StatCard label="In wallet, value" value={eth.usd ? publicValue : null} format="currency" loading={data.isPending} hint="Private balances are not counted" />
      <StatCard label="Trades" value={d?.trader?.trades ?? 0} format="number" loading={data.isPending} />
      <StatCard label="Volume traded" value={d?.trader && eth.usd ? quoteUsd(BigInt(d.trader.volumeWei), eth) : d?.trader ? null : 0} format="currency" loading={data.isPending} />
      <StatCard label="Tokens launched" value={d?.launches.length ?? 0} format="number" loading={data.isPending} />
    </StatCardGroup>
  )
}

export function ProfileView() {
  const { address, isConnected } = useConnection()
  if (!isConnected || !address) {
    return (
      <section className="mx-auto max-w-xl px-4 py-28 text-center">
        <h1 className="chatcn-text-24 font-semibold tracking-tight">Your profile</h1>
        <p className="text-chatcn-fg-muted chatcn-text-15 mt-2">Connect a wallet to see what you hold, in the open and in private, and to claim what your tokens have earned.</p>
        <Button variant="solid" size="lg" className="mt-6 px-5" onClick={() => connectDialog.set(true)}>
          Connect wallet
        </Button>
      </section>
    )
  }
  return (
    <div className="mx-auto flex max-w-[72rem] flex-col gap-4 px-4 pt-8">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="chatcn-text-24 font-semibold tracking-tight">Profile</h1>
        <span className="rd-num text-chatcn-fg-muted chatcn-text-14 ml-1">{shortAddr(address)}</span>
        <CopyButton value={address} size="icon-xs" label="Copy your address" />
      </header>
      <Summary account={address} />
      <Balances account={address} />
      <Earnings account={address} />
      <Launches account={address} />
      <p className="text-chatcn-fg-subtle chatcn-text-12">Anyone can see that a wallet has a private balance of a token. Nobody but its owner can see how much.</p>
    </div>
  )
}
