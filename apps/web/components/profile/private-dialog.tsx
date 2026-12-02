'use client'

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useConnection } from 'wagmi'
import { erc20Abi, formatUnits, isAddress, maxUint256, parseUnits, type Address } from 'viem'
import { fmtToken, shieldCall } from '@rdctd/sdk'
import { TxButton } from '@/components/tx-button'
import { Button } from '@/components/ui/chatcn/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/chatcn/dialog'
import { Spinner } from '@/components/ui/chatcn/spinner'
import { catchUp } from '@/lib/catch-up'
import { useConfidential } from '@/lib/confidential'
import { DEPLOYMENT } from '@/lib/config'
import { useQuoteBalance } from '@/lib/hooks'

export type PrivateAction = 'hide' | 'show' | 'send'
export interface PrivateTarget {
  action: PrivateAction
  token: Address
  symbol: string
  /** The wallet's public balance (for `hide`). */
  publicBalance: bigint
  /** Its private balance when it has been read; undefined: not read yet. */
  privateBalance: bigint | undefined
}

const COPY: Record<PrivateAction, { title: (s: string) => string; text: string; verb: string }> = {
  hide: {
    title: (s) => `Make ${s} private`,
    text: 'The tokens move from your wallet into your encrypted balance. The move and its amount are public; what you hold afterwards is not. Tokens held privately do not earn the holders’ share of the tax.',
    verb: 'Make private',
  },
  show: {
    title: (s) => `Make ${s} public`,
    text: 'The tokens move from your encrypted balance back to your wallet, where they can be sold. The move and its amount are public. Your wallet signs a request to prove the balance covers it, then sends the transaction.',
    verb: 'Make public',
  },
  send: {
    title: (s) => `Send ${s} privately`,
    text: 'From your encrypted balance to another wallet’s. Both addresses are public; the amount is not. If your balance does not cover the amount, nothing moves and the transaction still succeeds, so check the amount.',
    verb: 'Send privately',
  },
}

const input = 'bg-chatcn-inset rounded-chatcn-md focus-within:shadow-chatcn-input-focus chatcn-text-14 flex h-11 w-full items-center gap-2 px-3'

/** One dialog for the three things done with a private balance. Moving in is an ordinary transaction through the
 *  shield router; moving out and sending go through the confidential-compute client, which signs and sends itself. */
export function PrivateDialog({ target, onClose, onDone }: { target: PrivateTarget | null; onClose: () => void; onDone: (token: Address) => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm">{target && <Body key={`${target.action}-${target.token}`} t={target} onClose={onClose} onDone={onDone} />}</DialogContent>
    </Dialog>
  )
}

function Body({ t, onClose, onDone }: { t: PrivateTarget; onClose: () => void; onDone: (token: Address) => void }) {
  const copy = COPY[t.action]
  const qc = useQueryClient()
  const backend = useConfidential()
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const own = useOwnAllowance(t.token)

  let parsed = 0n
  try {
    parsed = amount.trim() ? parseUnits(amount.trim(), 18) : 0n
  } catch {
    parsed = -1n
  }
  const max = t.action === 'hide' ? t.publicBalance : t.privateBalance
  const tooMuch = max !== undefined && parsed > max
  const toOk = t.action !== 'send' || isAddress(to.trim(), { strict: false })
  const valid = parsed > 0n && !tooMuch && toOk
  const finish = () => {
    catchUp(qc)
    onDone(t.token)
    onClose()
  }

  async function run() {
    if (!backend) return
    setBusy(true)
    setError(null)
    try {
      if (t.action === 'show') await backend.unwrap({ token: t.token, amount: parsed })
      else await backend.send({ token: t.token, to: to.trim() as Address, amount: parsed })
      finish()
    } catch (e) {
      const m = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split('\n')[0]!
      if (!/reject|denied|cancel/i.test(m)) setError(m)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{copy.title(t.symbol)}</DialogTitle>
        <DialogDescription>{copy.text}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3 px-5 pt-4">
        {t.action === 'send' && (
          <label className="block">
            <span className="chatcn-text-12 text-chatcn-fg-muted mb-1.5 block">To</span>
            <span className={input}>
              <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" autoComplete="off" spellCheck={false} aria-invalid={!!to && !toOk} className="rd-num placeholder:text-chatcn-fg-faint min-w-0 flex-1 bg-transparent outline-none" />
            </span>
          </label>
        )}
        <label className="block">
          <span className="chatcn-text-12 text-chatcn-fg-muted mb-1.5 flex items-center justify-between">
            <span>Amount</span>
            {max !== undefined ? (
              <button type="button" className="rd-num hover:text-chatcn-fg underline underline-offset-2" onClick={() => setAmount(formatUnits(max, 18))}>
                {t.action === 'hide' ? 'In wallet' : 'Private'}: {fmtToken(max)}
              </button>
            ) : (
              <span>Private balance not read yet</span>
            )}
          </span>
          <span className={input}>
            <input
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.0"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''))}
              aria-invalid={parsed < 0n || tooMuch}
              className="rd-num placeholder:text-chatcn-fg-faint min-w-0 flex-1 bg-transparent text-base outline-none"
            />
            <span className="text-chatcn-fg-muted chatcn-text-13 shrink-0">{t.symbol}</span>
          </span>
        </label>
        {tooMuch && <p className="text-chatcn-red chatcn-text-12">More than the balance.</p>}
        {error && (
          <p role="alert" className="text-chatcn-red chatcn-text-12 break-words">
            {error}
          </p>
        )}
      </div>
      <div className="px-5 pt-5 pb-5">
        {t.action === 'hide' ? (
          own.allowance < parsed && parsed > 0n ? (
            <TxButton label={`Approve ${t.symbol}`} onSuccess={() => own.refetch()} request={() => ({ address: t.token, abi: erc20Abi, functionName: 'approve', args: [DEPLOYMENT.shieldRouter, maxUint256] })} />
          ) : (
            <TxButton label={copy.verb} disabled={!valid || !own.account} onSuccess={finish} request={() => (own.account ? shieldCall(DEPLOYMENT, { token: t.token, amount: parsed, recipient: own.account }) : null)} />
          )
        ) : (
          <Button variant="solid" size="lg" className="w-full" disabled={!valid || busy || !backend} onClick={run}>
            {busy && <Spinner />}
            {busy ? 'Confirm in your wallet' : copy.verb}
          </Button>
        )}
      </div>
    </>
  )
}

/** The connected wallet and what it lets the shield router pull of `token`. */
function useOwnAllowance(token: Address) {
  const { address } = useConnection()
  const q = useQuoteBalance(token, address, DEPLOYMENT.shieldRouter)
  return { account: address, allowance: q.allowance, refetch: q.refetch }
}
