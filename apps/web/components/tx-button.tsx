'use client'

import { useEffect, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useConnection, useSwitchChain, useWaitForTransactionReceipt, useWriteContract } from 'wagmi'
import type { Abi, Address, BaseError } from 'viem'
import { Button, type ButtonProps } from '@/components/ui/chatcn/button'
import { Spinner } from '@/components/ui/chatcn/spinner'
import { catchUp } from '@/lib/catch-up'
import { CHAIN, EXPLORER } from '@/lib/config'
import { connectDialog } from '@/lib/connect-store'
import { cn } from '@/lib/utils'

/** Loosely typed on purpose: call sites pass generated ABIs whose exact types vary per function. */
export interface TxRequest {
  address: Address
  abi: Abi | readonly unknown[]
  functionName: string
  args?: readonly unknown[]
  value?: bigint
}

export interface TxButtonProps {
  label: ReactNode
  /** Built lazily so values are read at click time; return null to block. */
  request: () => TxRequest | null
  variant?: ButtonProps['variant']
  size?: ButtonProps['size']
  disabled?: boolean
  className?: string
  onSuccess?: () => void
}

const rejected = (m: string) => /reject|denied|cancel/i.test(m)
const short = (e: unknown) => (e as BaseError).shortMessage ?? (e as Error).message.split('\n')[0]!

/**
 * One on-chain action. Without a wallet the same button connects one; on the wrong chain it switches; then it sends.
 * The label tells where things stand (confirm in the wallet, confirming, done), and a failure is said in the wallet's
 * or the contract's own words under the button. A signature the user declined is not an error and leaves no message.
 */
export function TxButton({ label, request, variant = 'solid', size = 'lg', disabled, className, onSuccess }: TxButtonProps) {
  const { isConnected, chainId } = useConnection()
  const { switchChain, isPending: switching, error: switchError } = useSwitchChain()
  const qc = useQueryClient()
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract()
  const receipt = useWaitForTransactionReceipt({ hash, pollingInterval: 750 })
  const ok = receipt.isSuccess && receipt.data?.status === 'success'
  const reverted = receipt.isError || (receipt.isSuccess && receipt.data?.status !== 'success')

  useEffect(() => {
    if (!ok) return
    catchUp(qc)
    onSuccess?.()
    const t = setTimeout(reset, 4_000)
    return () => clearTimeout(t)
  }, [ok]) // eslint-disable-line react-hooks/exhaustive-deps

  const full = cn('w-full', className)
  if (!isConnected) {
    return (
      <Button variant={variant} size={size} className={full} onClick={() => connectDialog.set(true)}>
        Connect wallet
      </Button>
    )
  }
  if (chainId !== CHAIN.id) {
    const m = switchError ? short(switchError) : null
    return (
      <div className={className}>
        <Button variant={variant} size={size} className="w-full" disabled={switching} onClick={() => switchChain({ chainId: CHAIN.id })}>
          {switching ? 'Confirm in your wallet' : `Switch to ${CHAIN.name.replace(' Preconf', '')}`}
        </Button>
        {m && !rejected(m) && <p role="alert" className="text-chatcn-red chatcn-text-12 mt-2 break-words">{m}</p>}
      </div>
    )
  }
  const busy = isPending || receipt.isLoading
  const m = error ? short(error) : reverted ? 'The transaction reverted. Nothing was spent except gas.' : null
  return (
    <div className={className}>
      <Button
        variant={variant}
        size={size}
        className="w-full"
        disabled={disabled || busy}
        onClick={() => {
          const r = request()
          if (r) writeContract({ ...r, chainId: CHAIN.id } as never)
        }}
      >
        {busy && <Spinner />}
        {isPending ? 'Confirm in your wallet' : receipt.isLoading ? 'Confirming…' : ok ? 'Done' : label}
      </Button>
      {m && !rejected(m) && <p role="alert" className="text-chatcn-red chatcn-text-12 mt-2 break-words">{m}</p>}
      {hash && EXPLORER && (
        <a className="text-chatcn-fg-muted hover:text-chatcn-fg chatcn-text-12 mt-2 block underline underline-offset-2" href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
          View transaction
        </a>
      )}
    </div>
  )
}
