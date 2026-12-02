'use client'

import { useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain, type Connector } from 'wagmi'
import { Button } from '@/components/ui/chatcn/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/chatcn/dialog'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/chatcn/menu'
import { CHAIN } from '@/lib/config'
import { connectDialog } from '@/lib/connect-store'
import { shortAddr } from '@/lib/format'

const NOTES: Record<string, string> = {
  baseAccount: 'Passkey wallet. No extension, no seed phrase.',
  walletConnect: 'Scan with a phone wallet.',
  injected: 'The wallet in this browser.',
}

/** One row per way in: Base Account first, then each wallet the browser announced, then WalletConnect. The generic
 *  "injected" entry is dropped when a named browser wallet is already listed (it would be the same wallet twice). */
function useChoices(): Connector[] {
  const all = useConnectors()
  const named = all.filter((c) => c.type === 'injected' && c.id !== 'injected')
  const order = (c: Connector) => (c.id === 'baseAccount' ? 0 : c.type === 'injected' ? 1 : 2)
  return all.filter((c) => !(c.id === 'injected' && named.length)).toSorted((a, b) => order(a) - order(b))
}

function ConnectDialog() {
  const open = useSyncExternalStore(connectDialog.subscribe, connectDialog.get, () => false)
  const setOpen = connectDialog.set
  const choices = useChoices()
  const { connect, isPending, variables, error, reset } = useConnect()
  const busy = (c: Connector) => isPending && (variables?.connector as Connector | undefined)?.uid === c.uid
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) reset()
      }}
    >
      <DialogTrigger render={<Button variant="solid" size="md" />}>Connect wallet</DialogTrigger>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription>Your address is public on every transaction. Your private balances are not.</DialogDescription>
        </DialogHeader>
        <div className="px-2.5 pt-3 pb-3">
          <ul className="flex flex-col gap-1">
            {choices.map((c) => (
              <li key={c.uid}>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => connect({ connector: c, chainId: CHAIN.id }, { onSuccess: () => setOpen(false) })}
                  className="chatcn-focus hover:bg-chatcn-fill-hover rounded-chatcn-md flex w-full items-center gap-3 px-2.5 py-2.5 text-left transition-colors disabled:opacity-50"
                >
                  {c.icon ? (
                    // a wallet's own icon, announced by the wallet (a data: URI)
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.icon} alt="" className="rounded-chatcn-sm size-8 shrink-0" />
                  ) : (
                    <span aria-hidden className="bg-chatcn-fill text-chatcn-fg-muted rounded-chatcn-sm grid size-8 shrink-0 place-items-center"><span className="bg-chatcn-fg h-1.5 w-3.5 rounded-[1.5px]" /></span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="chatcn-text-14 block font-medium">{c.id === 'baseAccount' ? 'Base Account' : c.id === 'injected' ? 'Browser wallet' : c.name}</span>
                    <span className="text-chatcn-fg-muted chatcn-text-12 block">{NOTES[c.id] ?? NOTES[c.type] ?? ''}</span>
                  </span>
                  {busy(c) && <span className="text-chatcn-fg-subtle chatcn-text-12">Waiting…</span>}
                </button>
              </li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="text-chatcn-red chatcn-text-12 mt-3 px-2.5">
              {'shortMessage' in error && typeof error.shortMessage === 'string' ? error.shortMessage : error.message.split('\n')[0]}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function Connect() {
  const { address, chainId, isConnected } = useConnection()
  const { disconnect } = useDisconnect()
  const { switchChain, isPending: switching } = useSwitchChain()
  if (!isConnected || !address) return <ConnectDialog />
  if (chainId !== CHAIN.id) {
    return (
      <Button variant="solid" size="md" disabled={switching} onClick={() => switchChain({ chainId: CHAIN.id })}>
        Switch to {CHAIN.name}
      </Button>
    )
  }
  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" size="md" />}>
        <span aria-hidden className="bg-chatcn-green size-1.5 rounded-full" />
        <span className="rd-num text-[0.8125rem]">{shortAddr(address)}</span>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuLabel>Connected</MenuLabel>
        <MenuItem render={<Link href="/profile" />}>Profile</MenuItem>
        <MenuItem onClick={() => navigator.clipboard?.writeText(address)}>Copy address</MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => disconnect()}>Disconnect</MenuItem>
      </MenuContent>
    </Menu>
  )
}
