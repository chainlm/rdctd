// The launchpad's chain. Reads are one multicall per cycle; the only writes are `setQuoteStartTick` (one quote) and
// `batchSetQuoteStartTicks` (several, sorted by address), simulated first, sent with a fixed gas limit per quote and a
// capped fee. The key signs nothing else: there is no generic send here. Without a key the chain is read-only
// (src/plan.ts): it simulates as a given address and refuses to send.
import { launchFactoryAbi } from '@rdctd/sdk'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  multicall3Abi,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Chain,
  type ContractFunctionParameters,
  type Hex,
  type PublicClient,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { QuoteState } from './decide.ts'

/** Gas limit of a single `setQuoteStartTick`. */
export const GAS_LIMIT = 120_000n
/** `batchSetQuoteStartTicks`: a base plus this much per quote (one entry costs about 15,000 gas on chain). */
export const BATCH_GAS_BASE = 80_000n
export const BATCH_GAS_PER_QUOTE = 40_000n
/** `LaunchFactory.MAX_QUOTE_BATCH_SIZE`. */
export const MAX_BATCH = 64

export const gasLimitFor = (n: number): bigint =>
  n <= 1 ? GAS_LIMIT : BATCH_GAS_BASE + BATCH_GAS_PER_QUOTE * BigInt(n)

/** Ascending as uint160: the order `batchSetQuoteStartTicks` requires. */
export const byAddress = <T extends { quote: Address }>(us: readonly T[]): T[] =>
  [...us].sort((a, b) => (BigInt(a.quote) < BigInt(b.quote) ? -1 : BigInt(a.quote) > BigInt(b.quote) ? 1 : 0))
export const RECEIPT_TIMEOUT_MS = 60_000

export interface Snapshot {
  priceUpdater: Address
  supply: bigint
  tickSpacing: number
  /** The keeper's own ETH balance. */
  balance: bigint
  quotes: (QuoteState & { address: Address })[]
}

export interface TickUpdate {
  quote: Address
  tick: number
  expectedRevision: bigint
}

export type TxStatus = 'success' | 'reverted' | 'pending' | 'unknown'

/** A revert the factory explained (`errorName` is the custom error, e.g. `StaleQuoteRevision`; `quote` is the quote
 *  the error names, when it names one). */
export class ChainRevert extends Error {
  readonly errorName: string
  readonly quote?: Address
  constructor(errorName: string, message: string, quote?: Address) {
    super(message)
    this.name = 'ChainRevert'
    this.errorName = errorName
    this.quote = quote
  }
}

export class FeeTooHigh extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeeTooHigh'
  }
}

export interface KeeperChain {
  readonly address: Address
  read(quotes: Address[]): Promise<Snapshot>
  /** eth_call of the updates (sorted by address; one = setQuoteStartTick, more = batchSetQuoteStartTicks) from the
   *  keeper; throws ChainRevert with the decoded error. */
  simulate(us: TickUpdate[]): Promise<void>
  /** Sends the updates (fee cap checked first: FeeTooHigh); resolves with the hash once the node accepted it. */
  send(us: TickUpdate[]): Promise<Hex>
  /** Waits for the receipt; 'pending' when it did not come within `timeoutMs`. */
  wait(hash: Hex, timeoutMs: number): Promise<TxStatus>
  /** Receipt status now; 'unknown' when the node knows neither a receipt nor the transaction (dropped). */
  status(hash: Hex): Promise<TxStatus>
}

/** The custom error inside a viem error, if the node returned decodable revert data: its name, and the quote address
 *  when its first argument is one (StaleQuoteRevision). */
export function revertOf(e: unknown): { name: string; quote?: Address } | undefined {
  if (!(e instanceof BaseError)) return undefined
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError)
  if (!(r instanceof ContractFunctionRevertedError) || !r.data?.errorName) return undefined
  const first = r.data.args?.[0]
  const quote = typeof first === 'string' && /^0x[0-9a-fA-F]{40}$/.test(first) ? (first as Address) : undefined
  return { name: r.data.errorName, quote }
}

export const revertName = (e: unknown): string | undefined => revertOf(e)?.name

export function createKeeperChain(opts: {
  rpcUrl: string
  chain: Chain
  /** The price-updater key. Without one the chain is read-only and simulates as `simulateAs`. */
  privateKey?: Hex
  simulateAs?: Address
  factory: Address
  maxFeeWei: bigint
}): KeeperChain {
  const account = opts.privateKey ? privateKeyToAccount(opts.privateKey) : undefined
  const from = account?.address ?? opts.simulateAs
  if (!from) throw new Error('createKeeperChain needs a private key or a simulateAs address')
  const transport = http(opts.rpcUrl, { timeout: 20_000, retryCount: 2 })
  const pub = createPublicClient({ chain: opts.chain, transport }) as PublicClient
  const wallet = account ? createWalletClient({ chain: opts.chain, transport, account }) : undefined
  const factory = { address: opts.factory, abi: launchFactoryAbi } as const
  const multicall3 = opts.chain.contracts?.multicall3?.address
  if (!multicall3) throw new Error(`chain ${opts.chain.id} has no multicall3 address`)

  const call = (us: TickUpdate[]) => {
    if (us.length === 0 || us.length > MAX_BATCH) throw new Error(`${us.length} updates (1..${MAX_BATCH})`)
    if (us.length === 1) {
      const u = us[0]!
      return { ...factory, functionName: 'setQuoteStartTick', args: [u.quote, u.tick, u.expectedRevision] } as const
    }
    const sorted = byAddress(us)
    for (let i = 1; i < sorted.length; i++)
      if (BigInt(sorted[i]!.quote) === BigInt(sorted[i - 1]!.quote)) throw new Error(`duplicate quote ${sorted[i]!.quote}`)
    return {
      ...factory,
      functionName: 'batchSetQuoteStartTicks',
      args: [
        sorted.map((u) => ({ quoteToken: u.quote, newStartTickToken0Frame: u.tick, expectedRevision: u.expectedRevision })),
      ],
    } as const
  }
  const fnName = (us: TickUpdate[]) => (us.length === 1 ? 'setQuoteStartTick' : 'batchSetQuoteStartTicks')

  return {
    address: from,

    async read(quotes) {
      const fixed = [
        { ...factory, functionName: 'priceUpdater' },
        { ...factory, functionName: 'launchSupply' },
        { ...factory, functionName: 'tickSpacing' },
        { address: multicall3, abi: multicall3Abi, functionName: 'getEthBalance', args: [from] },
      ] as const
      const perQuote = quotes.flatMap(
        (q) =>
          [
            { ...factory, functionName: 'quoteConfig', args: [q] },
            { ...factory, functionName: 'quoteRevision', args: [q] },
          ] as const,
      )
      // one heterogeneous call list: typed per entry above, read back positionally below
      const contracts = [...fixed, ...perQuote] as unknown as ContractFunctionParameters[]
      const out = (await pub.multicall({ contracts, allowFailure: false })) as unknown[]
      return {
        priceUpdater: out[0] as Address,
        supply: out[1] as bigint,
        tickSpacing: Number(out[2]),
        balance: out[3] as bigint,
        quotes: quotes.map((address, i) => {
          const [registered, decimals, startTick] = out[4 + i * 2] as readonly [boolean, number, number]
          return { address, registered, decimals, startTick, revision: out[5 + i * 2] as bigint }
        }),
      }
    },

    async simulate(us) {
      try {
        await pub.simulateContract({ ...call(us), account: account ?? from } as Parameters<PublicClient['simulateContract']>[0])
      } catch (e) {
        const r = revertOf(e)
        if (r) throw new ChainRevert(r.name, `${fnName(us)} reverted: ${r.name}`, r.quote)
        throw e
      }
    },

    async send(us) {
      if (!wallet || !account) throw new Error('read-only keeper chain: no key, nothing is sent')
      const fees = await pub.estimateFeesPerGas()
      if (fees.maxFeePerGas > opts.maxFeeWei)
        throw new FeeTooHigh(`maxFeePerGas ${fees.maxFeePerGas} wei above the cap ${opts.maxFeeWei}`)
      // headroom over the estimate for a base fee bump, never above the cap (only base + tip is paid)
      const maxFeePerGas = fees.maxFeePerGas * 2n < opts.maxFeeWei ? fees.maxFeePerGas * 2n : opts.maxFeeWei
      const tip = fees.maxPriorityFeePerGas < maxFeePerGas ? fees.maxPriorityFeePerGas : maxFeePerGas
      return wallet.writeContract({
        ...call(us),
        account,
        chain: opts.chain,
        gas: gasLimitFor(us.length),
        maxFeePerGas,
        maxPriorityFeePerGas: tip,
      } as Parameters<typeof wallet.writeContract>[0])
    },

    async wait(hash, timeoutMs) {
      try {
        const r = await pub.waitForTransactionReceipt({ hash, timeout: timeoutMs, pollingInterval: 1_000 })
        return r.status === 'success' ? 'success' : 'reverted'
      } catch (e) {
        if (e instanceof WaitForTransactionReceiptTimeoutError) return 'pending'
        throw e
      }
    },

    async status(hash) {
      // only "not found" means not found; any other RPC error propagates (the caller skips the cycle)
      const r = await pub.getTransactionReceipt({ hash }).catch((e) => {
        if (e instanceof TransactionReceiptNotFoundError) return undefined
        throw e
      })
      if (r) return r.status === 'success' ? 'success' : 'reverted'
      const tx = await pub.getTransaction({ hash }).catch((e) => {
        if (e instanceof TransactionNotFoundError) return undefined
        throw e
      })
      return tx ? 'pending' : 'unknown'
    },
  }
}
