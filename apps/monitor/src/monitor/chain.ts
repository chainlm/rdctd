// Read-only chain access for the monitor: the head, logs over a block range, a transaction's sender, the settings
// snapshot (one multicall) and token names. No wallet, no key, no write method.
import {
  dojangGateAbi,
  launchFactoryAbi,
  launchHookAbi,
  type LaunchpadDeployment,
  type TaxPolicy,
} from '@ballast/sdk'
import {
  createPublicClient,
  erc20Abi,
  getAddress,
  numberToHex,
  type Address,
  type Chain,
  type Hex,
} from 'viem'
import { rpcTransport } from '../rpc.ts'
import type { RawLog } from './events.ts'
import { policyJson, type Snapshot, type TokenInfo } from './format.ts'

export interface ChainReader {
  head(): Promise<bigint>
  /** `addresses` unset: every emitter (the dividend trackers). `topics`: any of these as topic 0. */
  logs(q: { from: bigint; to: bigint; addresses?: Address[]; topics: Hex[] }): Promise<RawLog[]>
  sender(txHash: Hex): Promise<{ from: Address; to: Address | null }>
  /** The owner-level settings at `block` (latest when unset); fields that cannot be read are left out. */
  snapshot(block?: bigint): Promise<Snapshot>
  isDividend(address: Address): Promise<boolean>
  token(address: Address): Promise<TokenInfo | undefined>
}

export function createChainReader(o: {
  rpcUrls: string[]
  chain: Chain
  deployment: LaunchpadDeployment
}): ChainReader {
  const client = createPublicClient({
    chain: o.chain,
    transport: rpcTransport(o.rpcUrls, { timeout: 20_000, retryCount: 1 }),
  })
  const d = o.deployment
  const gate = BigInt(d.dojangGate) !== 0n ? d.dojangGate : undefined
  const dividends = new Map<string, boolean>()
  const tokens = new Map<string, TokenInfo>()

  return {
    head: () => client.getBlockNumber({ cacheTime: 0 }),

    async logs(q) {
      const raw = (await client.request({
        method: 'eth_getLogs',
        params: [
          {
            fromBlock: numberToHex(q.from),
            toBlock: numberToHex(q.to),
            ...(q.addresses ? { address: q.addresses } : {}),
            topics: [q.topics],
          },
        ],
      })) as {
        address: Hex
        topics: Hex[]
        data: Hex
        blockNumber: Hex
        logIndex: Hex
        transactionHash: Hex
        removed?: boolean
      }[]
      return raw
        .filter((l) => !l.removed)
        .map((l) => ({
          address: getAddress(l.address),
          topics: l.topics,
          data: l.data,
          blockNumber: BigInt(l.blockNumber),
          logIndex: Number(BigInt(l.logIndex)),
          transactionHash: l.transactionHash,
        }))
    },

    async sender(hash) {
      const tx = await client.getTransaction({ hash })
      return { from: getAddress(tx.from), to: tx.to ? getAddress(tx.to) : null }
    },

    async snapshot(block) {
      const at = block === undefined ? {} : { blockNumber: block }
      const f = { address: d.factory, abi: launchFactoryAbi } as const
      const g = gate ? ({ address: gate, abi: dojangGateAbi } as const) : undefined
      const calls = [
        { ...f, functionName: 'owner' },
        { ...f, functionName: 'pendingOwner' },
        { ...f, functionName: 'priceUpdater' },
        { ...f, functionName: 'creatorAdmin' },
        { ...f, functionName: 'pendingCreatorAdmin' },
        { ...f, functionName: 'launchCreationEnabled' },
        { ...f, functionName: 'nativeLaunchFee' },
        { ...f, functionName: 'launchSupply' },
        { ...f, functionName: 'tickSpacing' },
        { ...f, functionName: 'configVersion' },
        { ...f, functionName: 'taxPolicy' },
        { address: d.hook, abi: launchHookAbi, functionName: 'dojangGate' },
        ...(g
          ? [
              { ...g, functionName: 'dojang' },
              { ...g, functionName: 'attesters' },
              { ...g, functionName: 'swapRouter' },
              { ...g, functionName: 'dojangGas' },
              { ...g, functionName: 'creatorsMustBeVerified' },
            ]
          : []),
      ] as const
      const r = (await client.multicall({ contracts: calls as never, allowFailure: true, ...at })) as {
        status: 'success' | 'failure'
        result?: unknown
      }[]
      const v = (i: number) => (r[i]?.status === 'success' ? (r[i]!.result as unknown) : undefined)
      const ad = (i: number) => (v(i) === undefined ? undefined : getAddress(String(v(i))))
      const s: Snapshot = {
        owner: ad(0),
        pendingOwner: ad(1),
        priceUpdater: ad(2),
        creatorAdmin: ad(3),
        pendingCreatorAdmin: ad(4),
        launchCreationEnabled: v(5) === undefined ? undefined : Boolean(v(5)),
        nativeLaunchFee: v(6) === undefined ? undefined : String(v(6)),
        launchSupply: v(7) === undefined ? undefined : String(v(7)),
        tickSpacing: v(8) === undefined ? undefined : Number(v(8)),
        configVersion: v(9) === undefined ? undefined : String(v(9)),
        policy: v(10) === undefined ? undefined : policyJson(v(10) as TaxPolicy),
        dojangGate: ad(11),
      }
      if (g) {
        s.dojang = ad(12)
        s.attesters = v(13) === undefined ? undefined : [...(v(13) as Hex[])]
        s.swapRouter = ad(14)
        s.dojangGas = v(15) === undefined ? undefined : String(v(15))
        s.creatorsMustBeVerified = v(16) === undefined ? undefined : Boolean(v(16))
      }
      for (const k of Object.keys(s) as (keyof Snapshot)[]) if (s[k] === undefined) delete s[k]
      return s
    },

    async isDividend(address) {
      const k = address.toLowerCase()
      const hit = dividends.get(k)
      if (hit !== undefined) return hit
      const yes = await client.readContract({
        address: d.hook,
        abi: launchHookAbi,
        functionName: 'isDividendContract',
        args: [address],
      })
      // a tracker is registered in the transaction that creates it, so a "no" for an address that already emitted
      // stays a no; bounded, since foreign emitters of the same signatures are unlimited
      if (dividends.size > 5_000) dividends.clear()
      dividends.set(k, yes)
      return yes
    },

    async token(address) {
      const k = address.toLowerCase()
      const hit = tokens.get(k)
      if (hit) return hit
      try {
        const [symbol, decimals] = await Promise.all([
          client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
          client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
        ])
        const info = { symbol: String(symbol).slice(0, 24), decimals: Number(decimals) }
        tokens.set(k, info)
        return info
      } catch {
        return undefined
      }
    },
  }
}
