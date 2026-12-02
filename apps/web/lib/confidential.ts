'use client'

import { useMemo } from 'react'
import { usePublicClient, useWalletClient } from 'wagmi'
import type { Address } from 'viem'
import type { ConfidentialBackend } from '@rdctd/sdk'
import { DEPLOYMENT, IS_TESTNET, SHIELD_READY } from './config'

/**
 * The connected wallet's side of the confidential layer (decrypt its own balance, send privately, unwrap), on the
 * vendor's client. This is the only file that imports that client, and it is loaded on first use, not with the page.
 * Undefined without a wallet or on a deployment without the layer.
 *
 * Reading a balance asks the wallet for one signature that opens a session with the confidential-compute network;
 * later reads in the session need none.
 */
export function useConfidential(): ConfidentialBackend | undefined {
  const publicClient = usePublicClient()
  const { data: walletClient } = useWalletClient()
  return useMemo(() => {
    if (!SHIELD_READY || !publicClient || !walletClient) return undefined
    let client: Promise<import('@inco/ctoken').CTokenClient> | undefined
    const get = () =>
      (client ??= import('@inco/ctoken').then(
        ({ CTokenClient }) =>
          new CTokenClient({
            network: IS_TESTNET ? 'baseSepolia' : 'base',
            publicClient: publicClient as never,
            walletClient: walletClient as never,
            contracts: { wrapperFactory: DEPLOYMENT.incoWrapperFactory, vault: DEPLOYMENT.incoCommonVault },
          }),
      ))
    return {
      balance: async (token: Address) => (await (await get()).balanceExact({ token })).raw,
      send: async ({ token, to, amount }) => (await (await get()).confidentialSend({ token, to, amount })).hash,
      unwrap: async ({ token, amount }) => (await (await get()).withdraw({ token, amount })).hash,
    }
  }, [publicClient, walletClient])
}
