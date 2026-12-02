// Which on-chain events the monitor watches and how a raw log becomes a typed event. Every owner- or admin-level
// setter of the launchpad emits one of these (contracts/src/launchpad: LaunchFactory, LaunchFactoryCore,
// LaunchOperations' TaxPolicyUpdated, LaunchHook's Dojang patch, DojangGate, and the per-launch Dividend trackers the
// factory administers). FeeEscrow, SwapRouter and LaunchBuyAdapter have no owner and no admin setter.
import {
  dividendAbi,
  dojangGateAbi,
  launchFactoryAbi,
  launchHookAbi,
  type LaunchpadDeployment,
} from '@ballast/sdk'
import {
  decodeEventLog,
  getAddress,
  toEventSelector,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
} from 'viem'

export type ContractKind = 'factory' | 'hook' | 'dojangGate' | 'dividend'

/** Owner-level events by contract. `Launched` is read only as context (a launch's own dividend set-up is not an
 *  admin action); it never raises an alert. */
export const WATCHED = {
  factory: [
    'OwnershipTransferStarted',
    'OwnershipTransferred',
    'PriceUpdaterUpdated',
    'LaunchCreationEnabledUpdated',
    'QuoteRegistered',
    'QuoteStartTickUpdated',
    'QuoteUnregistered',
    'TaxPolicyUpdated',
    'NativeLaunchFeeUpdated',
    'BandTemplateUpdated',
    'LaunchSupplyUpdated',
    'TickSpacingUpdated',
    'AnnouncementRegistrySet',
    'LaunchBuyAdapterUpdated',
    'DefaultDividendExclusionUpdated',
    'CreatorAdminTransferStarted',
    'CreatorAdminTransferCancelled',
    'CreatorAdminTransferred',
    'CreatorAdminRevoked',
    'ConfigVersionUpdated',
    'Launched',
  ],
  hook: ['DojangGateUpdated', 'Wired'],
  dojangGate: ['DojangUpdated', 'SwapRouterUpdated', 'CreatorVerificationUpdated', 'DojangGasUpdated'],
  // emitted by each launch's own tracker (address not known up front): queried by topic, the emitter is checked
  // against hook.isDividendContract
  dividend: [
    'EmergencyWithdrawal',
    'DividendReceiverSet',
    'DividendAddressExcluded',
    'DividendAddressUnexcluded',
  ],
} as const satisfies Record<ContractKind, readonly string[]>

export type WatchedName = (typeof WATCHED)[ContractKind][number]

const ABIS: Record<ContractKind, Abi> = {
  factory: launchFactoryAbi as Abi,
  hook: launchHookAbi as Abi,
  dojangGate: dojangGateAbi as Abi,
  dividend: dividendAbi as Abi,
}

function eventsOf(kind: ContractKind): AbiEvent[] {
  return WATCHED[kind].map((name) => {
    const item = ABIS[kind].find((x): x is AbiEvent => x.type === 'event' && x.name === name)
    // a renamed or removed event would silently stop being watched: refuse to start instead
    if (!item) throw new Error(`monitor: ${kind} ABI has no event ${name} (regenerate the SDK ABIs?)`)
    return item
  })
}

export const EVENT_ABIS: Record<ContractKind, AbiEvent[]> = {
  factory: eventsOf('factory'),
  hook: eventsOf('hook'),
  dojangGate: eventsOf('dojangGate'),
  dividend: eventsOf('dividend'),
}

export const TOPICS: Record<ContractKind, Hex[]> = {
  factory: EVENT_ABIS.factory.map((e) => toEventSelector(e)),
  hook: EVENT_ABIS.hook.map((e) => toEventSelector(e)),
  dojangGate: EVENT_ABIS.dojangGate.map((e) => toEventSelector(e)),
  dividend: EVENT_ABIS.dividend.map((e) => toEventSelector(e)),
}

/** A log as eth_getLogs returns it (the fields the monitor uses). */
export interface RawLog {
  address: Address
  topics: Hex[]
  data: Hex
  blockNumber: bigint
  logIndex: number
  transactionHash: Hex
}

export interface ChainEvent {
  contract: ContractKind
  address: Address
  name: WatchedName
  args: Record<string, unknown>
  blockNumber: bigint
  logIndex: number
  txHash: Hex
}

/** The fixed contracts of a deployment, by lowercase address. */
export function contractMap(d: LaunchpadDeployment): Map<string, ContractKind> {
  const m = new Map<string, ContractKind>([
    [d.factory.toLowerCase(), 'factory'],
    [d.hook.toLowerCase(), 'hook'],
  ])
  if (BigInt(d.dojangGate) !== 0n) m.set(d.dojangGate.toLowerCase(), 'dojangGate')
  return m
}

/** Decodes a log of a known contract (or, with `asDividend`, of a dividend tracker). Undefined for anything else:
 *  an unknown emitter, a topic that is not watched there, or data that does not decode. */
export function decodeLog(
  log: RawLog,
  contracts: Map<string, ContractKind>,
  asDividend = false,
): ChainEvent | undefined {
  const kind = asDividend ? 'dividend' : contracts.get(log.address.toLowerCase())
  if (!kind || !log.topics[0] || !TOPICS[kind].includes(log.topics[0])) return undefined
  try {
    const d = decodeEventLog({
      abi: EVENT_ABIS[kind],
      topics: log.topics as [Hex, ...Hex[]],
      data: log.data,
      strict: true,
    })
    return {
      contract: kind,
      address: getAddress(log.address),
      name: d.eventName as WatchedName,
      args: (d.args ?? {}) as Record<string, unknown>,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      txHash: log.transactionHash,
    }
  } catch {
    return undefined
  }
}

/** Order on the chain: block, then log index. */
export const cmpPos = (
  a: { blockNumber: bigint; logIndex: number },
  b: { blockNumber: bigint; logIndex: number },
) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1)

export interface TxGroup {
  txHash: Hex
  blockNumber: bigint
  /** Position of the group's last log: the cursor moves past it once the group is handled. */
  lastLogIndex: number
  events: ChainEvent[]
}

/** Events grouped by transaction, in chain order: one alert per transaction (a batch of changes is one message). */
export function groupByTx(events: ChainEvent[]): TxGroup[] {
  const sorted = [...events].sort(cmpPos)
  const groups: TxGroup[] = []
  const byHash = new Map<string, TxGroup>()
  for (const e of sorted) {
    const k = e.txHash.toLowerCase()
    let g = byHash.get(k)
    if (!g) {
      g = { txHash: e.txHash, blockNumber: e.blockNumber, lastLogIndex: e.logIndex, events: [] }
      byHash.set(k, g)
      groups.push(g)
    }
    g.events.push(e)
    g.lastLogIndex = Math.max(g.lastLogIndex, e.logIndex)
  }
  return groups
}

/** Drops what is not an admin action: `Launched` (context only) and the exclusions a dividend tracker records for
 *  itself when a launch creates it (same transaction as a `Launched`). Groups left empty are dropped. */
export function adminOnly(groups: TxGroup[]): TxGroup[] {
  const out: TxGroup[] = []
  for (const g of groups) {
    const launch = g.events.some((e) => e.name === 'Launched')
    const events = g.events.filter(
      (e) =>
        e.name !== 'Launched' &&
        !(launch && e.contract === 'dividend' && e.name === 'DividendAddressExcluded'),
    )
    if (events.length) out.push({ ...g, events })
  }
  return out
}
