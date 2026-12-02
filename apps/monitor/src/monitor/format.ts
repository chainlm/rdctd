// Event -> alert text, and the snapshot of owner-level settings the alerts compare against (old -> new where the
// event itself carries only the new value). Pure: token names and senders are resolved before formatting.
import { fmtEth, fmtToken, LAUNCH_SUPPLY, openingMarketCap, type TaxPolicy } from '@ballast/sdk'
import { getAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem'
import type { ChainEvent, TxGroup } from './events.ts'

/** Owner-level settings as last seen (JSON-safe: wei and token amounts as decimal strings). */
export interface Snapshot {
  owner?: Address
  pendingOwner?: Address
  priceUpdater?: Address
  creatorAdmin?: Address
  pendingCreatorAdmin?: Address
  launchCreationEnabled?: boolean
  nativeLaunchFee?: string
  launchSupply?: string
  tickSpacing?: number
  configVersion?: string
  policy?: PolicyJson
  dojangGate?: Address
  dojang?: Address
  attesters?: Hex[]
  swapRouter?: Address
  dojangGas?: string
  creatorsMustBeVerified?: boolean
}

export type PolicyJson = Omit<TaxPolicy, 'minimumDividendHoldingRequirement'> & {
  minimumDividendHoldingRequirement: string
}

export function policyJson(p: TaxPolicy): PolicyJson {
  return {
    taxFeeBounds: { ...p.taxFeeBounds },
    protocolFeeConfiguration: {
      ...p.protocolFeeConfiguration,
      protocolFeeRecipient: getAddress(p.protocolFeeConfiguration.protocolFeeRecipient),
    },
    antiSnipeConfiguration: { ...p.antiSnipeConfiguration },
    minimumDividendHoldingRequirement: p.minimumDividendHoldingRequirement.toString(),
  }
}

export interface TokenInfo {
  symbol: string
  decimals: number
}

export interface FormatContext {
  network: string
  explorerUrl?: string
  weth: Address
  /** Symbols and decimals of the tokens the events name, by lowercase address (looked up before formatting). */
  tokens: Map<string, TokenInfo>
  expected: { owner: Address; updater?: Address; treasury?: Address; trusted: Address[]; deployer: Address }
}

export interface Sender {
  from: Address
  to: Address | null
}

export type Severity = 'critical' | 'warning' | 'info'

export interface Alert {
  key: string
  severity: Severity
  text: string
}

// ---------------------------------------------------------------------------------------------------------------
// Value formatting
// ---------------------------------------------------------------------------------------------------------------

const a = (x: unknown): Address => getAddress(String(x))
const isZero = (x: Address | undefined) => !x || BigInt(x) === 0n
export const addr = (x: Address | undefined) => (isZero(x) ? 'none (0x0)' : x!)

/** Policy rate (PERCENTAGE_SCALE: 1e8 = 100%) as a percent. */
export const rate = (r: number) => `${+(r / 1_000_000).toFixed(4)}%`

export function quoteName(q: Address, ctx: FormatContext): string {
  if (isZero(q)) return 'ETH'
  if (isAddressEqual(q, ctx.weth)) return `WETH (${q})`
  const t = ctx.tokens.get(q.toLowerCase())
  return t ? `${t.symbol} (${q})` : q
}

function tokenAmount(amount: bigint, asset: Address, ctx: FormatContext): string {
  if (isZero(asset)) return `${fmtEth(amount, 6)} ETH`
  const t = ctx.tokens.get(asset.toLowerCase())
  return t ? `${fmtToken(amount, 4, t.decimals)} ${t.symbol}` : `${amount} base units of ${asset}`
}

const shortHex = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h)

/** Opening price of every new launch on this quote moves by 1.0001^(new - old) (openingMarketCap: the price is
 *  1.0001^frame whichever side the token sorts on). */
export function tickMove(prev: number, next: number): string {
  const ratio = Math.exp((next - prev) * Math.log(1.0001))
  const pctChange = (ratio - 1) * 100
  return `opening price x${ratio.toFixed(4)} (${pctChange >= 0 ? '+' : ''}${pctChange.toFixed(2)}%)`
}

function openingMcap(frame: number, quote: Address, ctx: FormatContext, snap: Snapshot): string | undefined {
  // only for the quotes whose unit is ETH: the figure means something without a price feed
  if (!isZero(quote) && !isAddressEqual(quote, ctx.weth)) return undefined
  const m = openingMarketCap({
    startTickToken0Frame: frame,
    supply: snap.launchSupply ? BigInt(snap.launchSupply) : LAUNCH_SUPPLY,
    tickSpacing: snap.tickSpacing,
  })
  return `${m.marketCapInQuote.toLocaleString('en-US', { maximumSignificantDigits: 4 })} ETH`
}

function policyLines(
  prev: PolicyJson | undefined,
  next: PolicyJson,
  ctx: FormatContext,
): { lines: string[]; recipientChanged: boolean } {
  const b = (p: PolicyJson, side: 'Buy' | 'Sell') =>
    `${rate(p.taxFeeBounds[`minimum${side}TaxRate`])}–${rate(p.taxFeeBounds[`maximum${side}TaxRate`])}`
  const share = (p: PolicyJson) => rate(p.protocolFeeConfiguration.protocolTaxShare)
  const fee = (p: PolicyJson) =>
    `${rate(p.protocolFeeConfiguration.minimumProtocolFeeRate)}–${rate(p.protocolFeeConfiguration.maximumProtocolFeeRate)}`
  const snipe = (p: PolicyJson) =>
    `${rate(p.antiSnipeConfiguration.startTotalFeeRate)} over ${p.antiSnipeConfiguration.windowSeconds} s`
  const hold = (p: PolicyJson) => `${fmtToken(BigInt(p.minimumDividendHoldingRequirement), 2)} tokens`
  const rcpt = (p: PolicyJson) => getAddress(p.protocolFeeConfiguration.protocolFeeRecipient)
  const fields: [string, (p: PolicyJson) => string][] = [
    ['buy tax bounds', (p) => b(p, 'Buy')],
    ['sell tax bounds', (p) => b(p, 'Sell')],
    ['protocol share of the tax', share],
    ['protocol fee rate bounds', fee],
    ['anti-snipe', snipe],
    ['min dividend holding', hold],
    ['protocol fee recipient (treasury)', rcpt],
  ]
  const lines: string[] = []
  if (!prev) {
    lines.push('tax policy set (previous policy not known):')
    for (const [label, f] of fields) lines.push(`  ${label}: ${f(next)}`)
  } else {
    for (const [label, f] of fields) if (f(prev) !== f(next)) lines.push(`${label}: ${f(prev)} → ${f(next)}`)
    if (!lines.length) lines.push('tax policy re-set (no field changed)')
  }
  const recipientChanged = !prev || !isAddressEqual(rcpt(prev), rcpt(next))
  if (recipientChanged && ctx.expected.treasury && !isAddressEqual(rcpt(next), ctx.expected.treasury))
    lines.push(`!! the protocol fee recipient is not the expected treasury ${ctx.expected.treasury}`)
  return { lines, recipientChanged: !!prev && recipientChanged }
}

// ---------------------------------------------------------------------------------------------------------------
// One event
// ---------------------------------------------------------------------------------------------------------------

/** Who may send it: role names resolved against the expected addresses and the snapshot. */
type Role = 'owner' | 'updater' | 'creatorAdmin' | 'deployer' | Address

export interface EventText {
  lines: string[]
  critical: boolean
  roles: Role[]
}

/** Text of one event against the snapshot taken before it. */
export function describeEvent(e: ChainEvent, snap: Snapshot, ctx: FormatContext): EventText {
  const x = e.args
  const owner: Role[] = ['owner']
  const t = (lines: string | string[], critical = false, roles: Role[] = owner): EventText => ({
    lines: Array.isArray(lines) ? lines : [lines],
    critical,
    roles,
  })
  switch (e.name) {
    case 'OwnershipTransferStarted': {
      const next = a(x.newOwner)
      const lines = [
        `factory ownership transfer STARTED: ${a(x.previousOwner)} → ${next} (pending until accepted)`,
      ]
      if (!isAddressEqual(next, ctx.expected.owner))
        lines.push(`!! ${next} is not the expected owner ${ctx.expected.owner}`)
      return t(lines, true)
    }
    case 'OwnershipTransferred': {
      const prev = a(x.previousOwner)
      const next = a(x.newOwner)
      if (isZero(prev)) return t(`factory deployed with owner ${next}`, false, ['deployer', next])
      const lines = isZero(next)
        ? [`factory ownership RENOUNCED by ${prev}`]
        : [`factory ownership TRANSFERRED: ${prev} → ${next}`]
      if (!isZero(next) && !isAddressEqual(next, ctx.expected.owner))
        lines.push(`!! ${next} is not the expected owner ${ctx.expected.owner}`)
      return t(lines, true, ['owner', next])
    }
    case 'PriceUpdaterUpdated': {
      const next = a(x.newPriceUpdater)
      const lines = [`price updater: ${addr(a(x.previousPriceUpdater))} → ${addr(next)}`]
      if (ctx.expected.updater && !isAddressEqual(next, ctx.expected.updater))
        lines.push(`!! ${addr(next)} is not the expected price updater ${ctx.expected.updater}`)
      return t(lines, true)
    }
    case 'LaunchCreationEnabledUpdated':
      return t(
        `launch creation ${x.creationEnabled ? 'ENABLED' : 'DISABLED'} (was ${x.creationEnabled ? 'off' : 'on'})`,
      )
    case 'QuoteRegistered': {
      const q = a(x.quoteToken)
      const frame = Number(x.startTickToken0Frame)
      const mcap = openingMcap(frame, q, ctx, snap)
      return t(
        `quote registered: ${quoteName(q, ctx)}, ${x.quoteDecimals} decimals, start tick ${frame}` +
          `${mcap ? ` (opening market cap ${mcap})` : ''}, revision ${x.revision}`,
      )
    }
    case 'QuoteStartTickUpdated': {
      const q = a(x.quoteToken)
      const prev = Number(x.previousStartTickToken0Frame)
      const next = Number(x.newStartTickToken0Frame)
      const m0 = openingMcap(prev, q, ctx, snap)
      const m1 = openingMcap(next, q, ctx, snap)
      return t(
        `start tick of ${quoteName(q, ctx)}: ${prev} → ${next}, ${tickMove(prev, next)}` +
          `${m0 && m1 ? `, opening market cap ${m0} → ${m1}` : ''}, revision ${x.revision}`,
        false,
        ['owner', 'updater'],
      )
    }
    case 'QuoteUnregistered':
      return t(`quote UNREGISTERED: ${quoteName(a(x.quoteToken), ctx)}, revision ${x.revision}`)
    case 'TaxPolicyUpdated': {
      const next = policyJson(x.policy as TaxPolicy)
      const { lines, recipientChanged } = policyLines(snap.policy, next, ctx)
      return t(
        [`tax policy (config version ${x.configVersion}):`, ...lines.map((l) => `  ${l}`)],
        recipientChanged,
      )
    }
    case 'NativeLaunchFeeUpdated':
      return t(
        `launch fee: ${fmtEth(x.previousNativeLaunchFee as bigint, 6)} ETH → ${fmtEth(x.newNativeLaunchFee as bigint, 6)} ETH`,
      )
    case 'BandTemplateUpdated':
      return t(`seed band template replaced (${x.bandCount} bands)`)
    case 'LaunchSupplyUpdated':
      return t(
        `launch supply: ${fmtToken(x.previousLaunchSupply as bigint, 2)} → ${fmtToken(x.newLaunchSupply as bigint, 2)} tokens`,
      )
    case 'TickSpacingUpdated':
      return t(`tick spacing: ${x.previousTickSpacing} → ${x.newTickSpacing}`)
    case 'AnnouncementRegistrySet':
      return t(`announcement registry set: ${a(x.announcementRegistry)}`)
    case 'LaunchBuyAdapterUpdated':
      return t(
        `launch buy adapter: ${addr(a(x.previousLaunchBuyAdapter))} → ${addr(a(x.newLaunchBuyAdapter))}`,
        true,
      )
    case 'DefaultDividendExclusionUpdated':
      return t(`default dividend exclusion ${x.excluded ? 'ADDED' : 'removed'}: ${a(x.account)}`)
    case 'CreatorAdminTransferStarted':
      return t(
        `creator admin transfer STARTED: ${addr(a(x.currentCreatorAdmin))} → ${a(x.pendingCreatorAdmin)}`,
        true,
      )
    case 'CreatorAdminTransferCancelled':
      return t(`creator admin transfer cancelled (pending was ${a(x.cancelledPendingCreatorAdmin)})`)
    case 'CreatorAdminTransferred':
      return t(
        `creator admin TRANSFERRED: ${addr(a(x.previousCreatorAdmin))} → ${a(x.newCreatorAdmin)}`,
        true,
        [a(x.newCreatorAdmin)],
      )
    case 'CreatorAdminRevoked':
      return t(`creator admin revoked: ${a(x.previousCreatorAdmin)}`)
    case 'ConfigVersionUpdated':
      return t(`config version → ${x.newConfigVersion}`)
    case 'DojangGateUpdated':
      return t(`hook's Dojang gate: ${addr(snap.dojangGate)} → ${addr(a(x.gate))}`, true)
    case 'Wired':
      return t(`hook wired: factory ${a(x.factory)}, fee escrow ${a(x.feeEscrow)}`, true, ['deployer'])
    case 'DojangUpdated': {
      const att = (list: readonly string[] | undefined) =>
        list === undefined ? '?' : list.length ? `[${list.map(shortHex).join(', ')}]` : '[] (feature off)'
      return t([
        `Dojang contract: ${addr(snap.dojang)} → ${addr(a(x.dojang))}`,
        `Dojang attesters: ${att(snap.attesters)} → ${att(x.attesters as readonly Hex[])}`,
      ])
    }
    case 'SwapRouterUpdated':
      return t(`Dojang gate's trusted swap router: ${addr(snap.swapRouter)} → ${addr(a(x.swapRouter))}`)
    case 'CreatorVerificationUpdated':
      return t(
        `verified creators only: ${snap.creatorsMustBeVerified === undefined ? '?' : snap.creatorsMustBeVerified ? 'on' : 'off'} → ${x.required ? 'on' : 'off'}`,
      )
    case 'DojangGasUpdated':
      return t(`Dojang gas cap: ${snap.dojangGas ?? '?'} → ${x.gas}`)
    case 'EmergencyWithdrawal':
      return t(
        `EMERGENCY WITHDRAWAL from dividend tracker ${e.address}: ${tokenAmount(x.amount as bigint, a(x.asset), ctx)} to ${a(x.recipient)}`,
        true,
        ['owner', 'creatorAdmin'],
      )
    case 'DividendReceiverSet':
      return t(
        `dividend receiver of ${a(x.holder)} on ${quoteName(a(x.taxToken), ctx)}: ${addr(a(x.previousReceiver))} → ${addr(a(x.receiver))}`,
        false,
        ['owner', 'creatorAdmin'],
      )
    case 'DividendAddressExcluded':
      return t(`dividend exclusion ADDED on ${quoteName(a(x.taxToken), ctx)}: ${a(x.holder)}`, false, [
        'owner',
        'creatorAdmin',
      ])
    case 'DividendAddressUnexcluded':
      return t(`dividend exclusion removed on ${quoteName(a(x.taxToken), ctx)}: ${a(x.holder)}`, false, [
        'owner',
        'creatorAdmin',
      ])
    case 'Launched':
      return t(`launch ${a(x.token)}`, false, [])
  }
}

/** The snapshot after an event (pure; the input is not changed). */
export function applyEvent(s: Snapshot, e: ChainEvent): Snapshot {
  const x = e.args
  switch (e.name) {
    case 'OwnershipTransferStarted':
      return { ...s, pendingOwner: a(x.newOwner) }
    case 'OwnershipTransferred':
      return { ...s, owner: a(x.newOwner), pendingOwner: zeroAddress }
    case 'PriceUpdaterUpdated':
      return { ...s, priceUpdater: a(x.newPriceUpdater) }
    case 'LaunchCreationEnabledUpdated':
      return { ...s, launchCreationEnabled: !!x.creationEnabled }
    case 'TaxPolicyUpdated':
      return { ...s, policy: policyJson(x.policy as TaxPolicy), configVersion: String(x.configVersion) }
    case 'NativeLaunchFeeUpdated':
      return { ...s, nativeLaunchFee: String(x.newNativeLaunchFee) }
    case 'LaunchSupplyUpdated':
      return { ...s, launchSupply: String(x.newLaunchSupply) }
    case 'TickSpacingUpdated':
      return { ...s, tickSpacing: Number(x.newTickSpacing) }
    case 'ConfigVersionUpdated':
      return { ...s, configVersion: String(x.newConfigVersion) }
    case 'CreatorAdminTransferStarted':
      return { ...s, pendingCreatorAdmin: a(x.pendingCreatorAdmin) }
    case 'CreatorAdminTransferCancelled':
      return { ...s, pendingCreatorAdmin: zeroAddress }
    case 'CreatorAdminTransferred':
      return { ...s, creatorAdmin: a(x.newCreatorAdmin), pendingCreatorAdmin: zeroAddress }
    case 'CreatorAdminRevoked':
      return { ...s, creatorAdmin: zeroAddress, pendingCreatorAdmin: zeroAddress }
    case 'DojangGateUpdated':
      return { ...s, dojangGate: a(x.gate) }
    case 'DojangUpdated':
      return { ...s, dojang: a(x.dojang), attesters: [...(x.attesters as Hex[])] }
    case 'SwapRouterUpdated':
      return { ...s, swapRouter: a(x.swapRouter) }
    case 'CreatorVerificationUpdated':
      return { ...s, creatorsMustBeVerified: !!x.required }
    case 'DojangGasUpdated':
      return { ...s, dojangGas: String(x.gas) }
    default:
      return s
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One transaction
// ---------------------------------------------------------------------------------------------------------------

export const txLink = (hash: Hex, ctx: FormatContext) =>
  ctx.explorerUrl ? `${ctx.explorerUrl}/tx/${hash}` : hash

/** Addresses a role stands for at this point. */
function roleAddresses(r: Role, snap: Snapshot, ctx: FormatContext): Address[] {
  switch (r) {
    case 'owner':
      return [ctx.expected.owner]
    case 'updater':
      return [ctx.expected.updater ?? snap.priceUpdater].filter((v): v is Address => !isZero(v))
    case 'creatorAdmin':
      return [snap.creatorAdmin].filter((v): v is Address => !isZero(v))
    case 'deployer':
      return [ctx.expected.deployer]
    default:
      return [r]
  }
}

const ROLE_NAME: Record<string, string> = {
  owner: 'expected owner',
  updater: 'price updater',
  creatorAdmin: 'creator admin',
  deployer: 'deployer',
}

/** The alert of one transaction's admin events, and the snapshot after them. */
export function formatTx(
  g: TxGroup,
  snap: Snapshot,
  sender: Sender | undefined,
  ctx: FormatContext,
): { alert: Alert; snapshot: Snapshot } {
  let s = snap
  const lines: string[] = []
  let critical = false
  const allowed = new Map<string, string>() // lowercase address -> why it is expected
  for (const t of ctx.expected.trusted) allowed.set(t.toLowerCase(), 'trusted sender')
  const contracts = new Set<string>()
  let onlyTicks = true
  let version: string | undefined
  for (const e of g.events) {
    const d = describeEvent(e, s, ctx)
    for (const r of d.roles)
      for (const ad of roleAddresses(r, s, ctx))
        if (!allowed.has(ad.toLowerCase()))
          allowed.set(ad.toLowerCase(), ROLE_NAME[r] ?? 'party to the change')
    if (e.name === 'ConfigVersionUpdated') version = String(e.args.newConfigVersion)
    else {
      lines.push(...d.lines.map((l, i) => (i === 0 ? `• ${l}` : `  ${l}`)))
      contracts.add(
        e.contract === 'dividend'
          ? 'dividend tracker'
          : e.contract === 'dojangGate'
            ? 'Dojang gate'
            : e.contract,
      )
      if (e.name !== 'QuoteStartTickUpdated') onlyTicks = false
    }
    critical ||= d.critical
    s = applyEvent(s, e)
  }
  if (!lines.length && version) lines.push(`• config version → ${version}`)
  else if (version) lines.push(`  (config version → ${version})`)

  let senderLine: string
  if (!sender) {
    senderLine = 'sender: unknown (the transaction could not be read)'
  } else {
    const why =
      allowed.get(sender.from.toLowerCase()) ?? (sender.to ? allowed.get(sender.to.toLowerCase()) : undefined)
    if (why) senderLine = `sender: ${sender.from} (${why})`
    else {
      critical = true
      senderLine = `!! UNEXPECTED SENDER ${sender.from}${sender.to ? ` (to ${sender.to})` : ''}; expected owner ${ctx.expected.owner}`
    }
  }
  const kind = onlyTicks ? 'start tick update' : 'owner action'
  const where = [...contracts].join(', ') || 'factory'
  const head = `${ctx.network}${critical ? ' CRITICAL' : ''}: ${kind} on ${where}`
  const text = [head, ...lines, senderLine, `tx: ${txLink(g.txHash, ctx)}`].join('\n')
  return {
    alert: {
      key: `tx:${g.txHash.toLowerCase()}`,
      severity: critical ? 'critical' : onlyTicks ? 'info' : 'warning',
      text,
    },
    snapshot: s,
  }
}

/** Token addresses the events name, for one lookup each before formatting (ETH and WETH need none). */
export function tokensNamed(g: TxGroup, weth: Address): Address[] {
  const out = new Set<string>()
  for (const e of g.events) {
    for (const k of ['quoteToken', 'asset', 'taxToken'] as const) {
      const v = e.args[k]
      if (typeof v === 'string' && BigInt(v) !== 0n && !isAddressEqual(v as Address, weth))
        out.add(getAddress(v))
    }
  }
  return [...out] as Address[]
}
