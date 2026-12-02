// Shared fixtures: the default and the band-only policy, the deploy script's floored opening tick, and an in-memory chain.
import { LAUNCH_SUPPLY, NATIVE_QUOTE, TICK_SPACING } from '@ballast/sdk'
import type { Address, Hex } from 'viem'
import { ChainRevert, type KeeperChain, type Snapshot, type TickUpdate, type TxStatus } from '../src/chain.ts'
import { loadConfig, type Policy } from '../src/config.ts'
import type { QuoteState } from '../src/decide.ts'

/** The defaults, read through loadConfig so the tests follow them. */
export const DEFAULT_POLICY: Policy = loadConfig({}).policy

/** The band machinery alone: a 3% band, no ride-along (re-centre band = trigger band), no daily run. The tests of the
 *  band, the guards and the transaction handling use it; test/daily.test.ts covers the defaults (daily run, wide
 *  band, ride-along). */
export const POLICY: Policy = { ...DEFAULT_POLICY, deviationBps: 300, recenterBps: 300, dailyAtUtcMin: null }

/** `LaunchDeployLib._openingTick`: the tick of mcapUsd at ethUsd (whole USD), floored to the spacing. Float math
 *  instead of TickMath; it can only differ exactly on a tick boundary, which the chosen prices avoid. */
export function deployOpeningTick(
  mcapUsd: number,
  ethUsd: number,
  supply = LAUNCH_SUPPLY,
  spacing = TICK_SPACING,
) {
  const price = (mcapUsd * 1e18) / (ethUsd * Number(supply))
  const tick = Math.floor(Math.log(price) / Math.log(1.0001))
  return tick - (((tick % spacing) + spacing) % spacing)
}

export const ETH = NATIVE_QUOTE

export interface FakeChain extends KeeperChain {
  snap: Snapshot
  /** Every simulate() call: its updates. */
  simulated: TickUpdate[][]
  /** Every update sent, flattened (sentBatches: per transaction). */
  sentTx: TickUpdate[]
  sentBatches: TickUpdate[][]
  /** Thrown by simulate() while set (or returned by it per call, when a function). */
  simulateError?: Error | ((us: TickUpdate[]) => Error | undefined)
  readError?: Error
  /** What wait() answers for the next send. */
  waitStatus: TxStatus
  statusOf: Map<Hex, TxStatus>
  reads: number
}

export function quote(over: Partial<QuoteState & { address: Address }> = {}): QuoteState & { address: Address } {
  return { address: ETH, registered: true, decimals: 18, startTick: -196_600, revision: 3n, ...over }
}

export function fakeChain(over: Partial<Snapshot> = {}): FakeChain {
  const address: Address = '0x00000000000000000000000000000000000c0ffe'
  const c: FakeChain = {
    address,
    snap: {
      priceUpdater: address,
      supply: LAUNCH_SUPPLY,
      tickSpacing: TICK_SPACING,
      balance: 10n ** 17n,
      quotes: [quote()],
      ...over,
    },
    simulated: [],
    sentTx: [],
    sentBatches: [],
    waitStatus: 'success',
    statusOf: new Map(),
    reads: 0,
    async read(addresses) {
      c.reads++
      if (c.readError) throw c.readError
      // like the multicall: one entry per asked address; one the fake does not know is unregistered
      const known = new Map(c.snap.quotes.map((q) => [q.address.toLowerCase(), q]))
      return structuredClone({
        ...c.snap,
        quotes: addresses.map(
          (a) =>
            known.get(a.toLowerCase()) ?? { address: a, registered: false, decimals: 0, startTick: 0, revision: 0n },
        ),
      })
    },
    async simulate(us) {
      c.simulated.push(us)
      const e = typeof c.simulateError === 'function' ? c.simulateError(us) : c.simulateError
      if (e) throw e
    },
    async send(us) {
      c.sentTx.push(...us)
      c.sentBatches.push(us)
      const hash = `0x${String(c.sentBatches.length).padStart(64, '0')}` as Hex
      // a successful write moves the fake chain like the factory does
      if (c.waitStatus === 'success')
        for (const u of us) {
          const q = c.snap.quotes.find((x) => x.address.toLowerCase() === u.quote.toLowerCase())!
          q.startTick = u.tick
          q.revision++
        }
      c.statusOf.set(hash, c.waitStatus)
      return hash
    },
    async wait(hash) {
      return c.statusOf.get(hash) ?? 'pending'
    },
    async status(hash) {
      return c.statusOf.get(hash) ?? 'unknown'
    },
  }
  return c
}

export const revert = (name: string, quote?: Address) => new ChainRevert(name, `reverted: ${name}`, quote)
