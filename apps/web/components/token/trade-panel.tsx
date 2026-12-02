'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { useConnection, usePublicClient } from 'wagmi'
import { erc20Abi, formatUnits, maxUint256, pad, parseUnits, zeroAddress, concatHex, type Address, type Hex } from 'viem'
import { buyAndShieldCall, fmtToken, launchPoolKey, swapRouterAbi, v4QuoterAbi } from '@rdctd/sdk'
import { Segmented } from '@/components/segmented'
import { TxButton } from '@/components/tx-button'
import type { TokenBase } from '@/lib/api'
import { DEPLOYMENT, SHIELD_READY, SWAP_READY } from '@/lib/config'
import { useDeadline, useNow, useQuoteBalance, useTokenBalance } from '@/lib/hooks'
import { fmtQ, type QuoteInfo } from '@/lib/quote'
import { liveTax } from '@/lib/token'
import { cn } from '@/lib/utils'

const SLIPPAGES = [
  { value: '100', label: '1%' },
  { value: '300', label: '3%' },
  { value: '1000', label: '10%' },
] as const
const MAX_UINT128 = 2n ** 128n - 1n

/** hookData for the launch hook: word 0 is the payer (our routers write it themselves; the quoter passes it through
 *  as given), word 1 a 32-byte comment the hook emits with `Trade` (unused here: zero). */
const hookDataFor = (account: Address | undefined): Hex => concatHex([pad(account ?? zeroAddress, { size: 32 }), pad('0x', { size: 32 })])

function Line({ label, children, tone }: { label: string; children: React.ReactNode; tone?: 'warn' }) {
  return (
    <div className="chatcn-text-13 flex items-center justify-between gap-3 py-1">
      <span className="text-chatcn-fg-muted">{label}</span>
      <span className={cn('rd-num text-right', tone === 'warn' && 'text-chatcn-amber')}>{children}</span>
    </div>
  )
}

/**
 * Buy and sell in the launch's own pool. A buy either lands in the wallet like any token ("Public") or goes straight
 * into the buyer's encrypted balance ("Private": one transaction through the shield router, the wallet never shows
 * the tokens). Sells are of the public balance; a private balance is made public first. Exact input only. Quotes
 * come from the V4Quoter, which runs the hook, so the tax and any opening surcharge are already in the figure.
 */
export function TradePanel({ row, quote }: { row: TokenBase; quote: QuoteInfo }) {
  const now = useNow()
  const client = usePublicClient()
  const { address } = useConnection()
  const deadlineIn = useDeadline()
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [dest, setDest] = useState<'private' | 'public'>(SHIELD_READY ? 'private' : 'public')
  const [amount, setAmount] = useState('')
  const [slippage, setSlippage] = useState<(typeof SLIPPAGES)[number]['value']>('300')
  const tax = liveTax(row, now)
  const isBuy = side === 'buy'
  const toPrivate = isBuy && dest === 'private' && SHIELD_READY

  const token = row.id
  const key = launchPoolKey(token, row.quote, DEPLOYMENT.hook, row.tickSpacing)
  const quoteIs0 = !row.tokenIsCurrency0
  const zeroForOne = isBuy ? quoteIs0 : !quoteIs0
  const inputAsset = isBuy ? row.quote : token
  const inputDecimals = isBuy ? quote.decimals : 18
  const inputSymbol = isBuy ? quote.symbol : row.symbol
  const inputIsEth = isBuy && quote.isEth
  // who pulls the input: the shield router for a private buy, the swap router otherwise
  const spender = toPrivate ? DEPLOYMENT.shieldRouter : DEPLOYMENT.swapRouter

  const qb = useQuoteBalance(row.quote, address, spender)
  const tb = useTokenBalance(token, address)
  const tokenAllowance = useQuoteBalance(token, address, DEPLOYMENT.swapRouter)
  const balance = isBuy ? qb.balance : tb.balance
  const allowance = isBuy ? qb.allowance : tokenAllowance.allowance

  let parsed = 0n
  try {
    parsed = amount.trim() ? parseUnits(amount.trim(), inputDecimals) : 0n
  } catch {
    parsed = -1n
  }
  const hookData = hookDataFor(address)
  const q = useQuery({
    queryKey: ['v4quote', key.currency0, key.currency1, zeroForOne, parsed.toString()],
    enabled: SWAP_READY && !!client && parsed > 0n && parsed <= MAX_UINT128,
    refetchInterval: 4_000,
    retry: false,
    queryFn: async () => {
      const { result } = await client!.simulateContract({
        address: DEPLOYMENT.quoter,
        abi: v4QuoterAbi,
        functionName: 'quoteExactInputSingle',
        args: [{ poolKey: key, zeroForOne, exactAmount: parsed, hookData }],
      })
      return (result as readonly [bigint, bigint])[0]
    },
  })
  const quoted = q.data
  const minOut = quoted !== undefined ? (quoted * (10_000n - BigInt(slippage))) / 10_000n : undefined
  const tooMuch = !!address && parsed > balance
  const needsApproval = !inputIsEth && parsed > 0n && allowance < parsed
  const fmtIn = (v: bigint) => (isBuy ? fmtQ(v, quote, 6) : `${fmtToken(v)} ${row.symbol}`)
  const fmtOut = (v: bigint) => (isBuy ? `${fmtToken(v)} ${row.symbol}` : fmtQ(v, quote, 6))
  const sideTax = isBuy ? tax.buy : tax.sell
  const quick = isBuy && quote.isEth ? ['0.01', '0.05', '0.1', '0.5'] : ['25', '50', '75', '100']
  const quickIsPct = !(isBuy && quote.isEth)

  if (!SWAP_READY) {
    return (
      <div className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg p-4">
        <p className="text-chatcn-fg-muted chatcn-text-14">Trading opens once the launchpad is deployed on this network.</p>
      </div>
    )
  }

  const action = isBuy ? (toPrivate ? `Buy ${row.symbol} privately` : `Buy ${row.symbol}`) : `Sell ${row.symbol}`
  return (
    <div className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg p-4">
      <Segmented
        grow
        size="md"
        label="Side"
        value={side}
        onChange={(v) => {
          setSide(v)
          setAmount('')
        }}
        items={[
          { value: 'buy', label: 'Buy' },
          { value: 'sell', label: 'Sell' },
        ]}
      />

      {isBuy && SHIELD_READY && (
        <div className="mt-4">
          <div className="chatcn-text-12 text-chatcn-fg-muted mb-1.5">Receive in</div>
          <Segmented
            grow
            label="Where the tokens go"
            value={dest}
            onChange={setDest}
            items={[
              { value: 'private', label: 'Private balance' },
              { value: 'public', label: 'Wallet' },
            ]}
          />
          <p className="text-chatcn-fg-subtle chatcn-text-12 mt-2">
            {dest === 'private'
              ? 'The tokens go straight to your encrypted balance. Others see that you bought, and for how much, but not what you hold afterwards.'
              : 'The tokens land in your wallet, visible to anyone, like any other token.'}
          </p>
        </div>
      )}

      <label className="mt-4 block">
        <span className="chatcn-text-12 text-chatcn-fg-muted mb-1.5 flex items-center justify-between">
          <span>{isBuy ? 'You pay' : 'You sell'}</span>
          {address && <span className="rd-num">Balance {fmtIn(balance)}</span>}
        </span>
        <span className="bg-chatcn-inset rounded-chatcn-md focus-within:shadow-chatcn-input-focus flex h-12 items-center gap-2 px-3">
          <input
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.0"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''))}
            aria-invalid={parsed < 0n || tooMuch}
            className="rd-num placeholder:text-chatcn-fg-faint min-w-0 flex-1 bg-transparent text-lg outline-none"
          />
          <span className="chatcn-text-13 text-chatcn-fg-muted shrink-0">{inputSymbol}</span>
        </span>
      </label>
      <div className="mt-2 flex gap-1">
        {quick.map((v) => (
          <button
            key={v}
            type="button"
            disabled={quickIsPct && balance === 0n}
            onClick={() => setAmount(quickIsPct ? formatUnits((balance * BigInt(v)) / 100n, inputDecimals) : v)}
            className="chatcn-focus bg-chatcn-fill hover:bg-chatcn-fill-hover text-chatcn-fg-muted hover:text-chatcn-fg rd-num rounded-chatcn-sm chatcn-text-12 h-6 flex-1 transition-colors disabled:opacity-40"
          >
            {quickIsPct ? `${v}%` : v}
          </button>
        ))}
      </div>

      <div className="border-chatcn-border mt-4 border-t pt-3">
        <Line label="You receive">
          {q.isFetching && quoted === undefined ? '…' : quoted !== undefined ? fmtOut(quoted) : parsed > 0n && q.isError ? 'No quote' : '—'}
        </Line>
        <Line label="At least">{minOut !== undefined ? fmtOut(minOut) : '—'}</Line>
        <Line label={tax.antiSnipeActive ? 'Tax, with opening surcharge' : 'Tax'} tone={tax.antiSnipeActive ? 'warn' : undefined}>
          {sideTax ? `${Number(sideTax.total.toFixed(2))}%` : '—'}
        </Line>
        <div className="chatcn-text-13 flex items-center justify-between gap-3 py-1">
          <span className="text-chatcn-fg-muted">Slippage</span>
          <Segmented size="xs" label="Slippage" value={slippage} onChange={setSlippage} items={SLIPPAGES} />
        </div>
      </div>

      {tax.antiSnipeActive && isBuy && (
        <p className="text-chatcn-amber chatcn-text-12 mt-2">
          This token opened {row.antiSnipeWindow - tax.antiSnipeLeft}s ago. Buys pay a surcharge for another {tax.antiSnipeLeft}s.
        </p>
      )}

      {needsApproval ? (
        <TxButton
          className="mt-4"
          label={`Approve ${inputSymbol}`}
          onSuccess={() => (isBuy ? qb.refetch() : tokenAllowance.refetch())}
          request={() => ({ address: inputAsset, abi: erc20Abi, functionName: 'approve', args: [spender, maxUint256] })}
        />
      ) : (
        <TxButton
          className="mt-4"
          label={parsed < 0n ? 'Enter a valid amount' : tooMuch ? `Not enough ${inputSymbol}` : action}
          disabled={parsed <= 0n || quoted === undefined || quoted === 0n || tooMuch}
          onSuccess={() => setAmount('')}
          request={() => {
            if (!address || minOut === undefined) return null
            const deadline = deadlineIn()
            if (toPrivate) {
              return buyAndShieldCall(DEPLOYMENT, { token, quote: row.quote, amountIn: parsed, amountOutMinimum: minOut, recipient: address, deadline, tickSpacing: row.tickSpacing })
            }
            return {
              address: DEPLOYMENT.swapRouter,
              abi: swapRouterAbi,
              functionName: 'swapExactInputSingle',
              args: [{ poolKey: key, zeroForOne, amountIn: parsed, amountOutMinimum: minOut, recipient: address, deadline, hookData }],
              value: inputIsEth ? parsed : 0n,
            }
          }}
        />
      )}

      {!isBuy && SHIELD_READY && (
        <p className="text-chatcn-fg-subtle chatcn-text-12 mt-3">
          Only your wallet balance can be sold here. To sell from your private balance, make it public first on your{' '}
          <Link href="/profile" className="text-chatcn-fg-muted hover:text-chatcn-fg underline underline-offset-2">
            profile
          </Link>
          .
        </p>
      )}
    </div>
  )
}
