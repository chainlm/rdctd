// Rdctd's launchpad on Bankr's contracts (docs/DECISIONS.md, "Bankr'a geçiş"): every setting we choose, as data.
// packages/sdk/scripts/bankr-launchpad.mts applies it (register, configure) and reads it back; nothing else here
// talks to a chain. Types only from the Bankr SDK, so importing this file costs the site nothing.
//
// How each locked decision maps (Bankr's own terms in brackets):
//   tax 1–10% per side, chosen at launch, frozen       [steadyPips 1–10%; buy and sell set apart with `fees`]
//   anti-snipe on by default, 99% → tax over 20 s      [startPips up to 99%, decaySecs 0–20, both default on]
//   the surplus of the anti-snipe fee to the platform  [payee decayShareBps 100%, decayAutoLpBps 0]
//   platform share                                     [one payee, 30% of what is left after Bankr's 10% cut]
//   no holder share (it would leak into Inco's vault)  [holdersBps max 0]
//   no team allocation, no vesting                     [vestBps, vestToHoldersBps, vestedTotalBps max 0; allocations off]
//   one billion tokens                                 [supply fixed]
//   opening market cap $5,000                          [startFdvUsd default 5,000 inside 2,500–10,000]
//   no wallet cap (Inco's vault holds every private balance) [capSecs max 0]
//   ETH and USDC as quote tokens, more added by the owner [setQuoteTerms per token; unlisted quotes off]
//   every token address ends in dc7d                   [setVanity 0xdc7d, 4 nibbles]
//   the creator may split their side into auto-LP and buy-back-and-burn [autoLpBps, buybackBps 0–100%, default 0]
// Off, as out of scope: referrers, extensions, scheduled starts, takeover. The launchpad is open (no signer).
import { parseAbi, type Address } from 'viem'
import type { Vanity } from '@bankr/launch-sdk'
import type { PoolKey } from './pool.ts'

type KnobChange = { min?: number | bigint; max?: number | bigint; default?: number | bigint }

/** Fee rates are in pips (10,000 = 1%), shares in bps (100 = 1%). */
export const PIPS_PER_PERCENT = 10_000

export const RDCTD_VANITY: Vanity = { suffix: 0xdc7d, nibbles: 4 }

/** The platform's part of every fee after Bankr's cut, and of the anti-snipe surplus. */
export const PLATFORM_SHARE_BPS = 3_000
export const PLATFORM_DECAY_SHARE_BPS = 10_000

export const LAUNCH_SUPPLY_TOKENS = 1_000_000_000
/** The opening market cap a launch gets. Bankr turns the range into the window of start prices it accepts, so it
 *  cannot be a single value (min = max leaves no window and every launch is refused); the site always sends the
 *  default. */
export const OPENING_FDV_USD = { min: 2_500, max: 10_000, default: 5_000 }

/** Anti-snipe: the fee a coin opens at and how long it takes to fall to its trading fee. */
export const SNIPE_START_PIPS = 990_000
export const SNIPE_DECAY_SECS = 20

/** The launchpad's knobs: `{ min, max, default }` each. A launch picks inside the range or gets the default. */
export function rdctdKnobs(): Record<string, KnobChange> {
  return {
    steadyPips: { min: 1 * PIPS_PER_PERCENT, max: 10 * PIPS_PER_PERCENT, default: 1 * PIPS_PER_PERCENT },
    startPips: { min: 0, max: SNIPE_START_PIPS, default: SNIPE_START_PIPS },
    decaySecs: { min: 0, max: SNIPE_DECAY_SECS, default: SNIPE_DECAY_SECS },
    referrerBps: { min: 0, max: 0, default: 0 },
    holdersBps: { min: 0, max: 0, default: 0 },
    autoLpBps: { min: 0, max: 10_000, default: 0 },
    buybackBps: { min: 0, max: 10_000, default: 0 },
    vestBps: { min: 0, max: 0, default: 0 },
    vestToHoldersBps: { min: 0, max: 0, default: 0 },
    vestedTotalBps: { min: 0, max: 0 },
    supply: { min: LAUNCH_SUPPLY_TOKENS, max: LAUNCH_SUPPLY_TOKENS, default: LAUNCH_SUPPLY_TOKENS },
    startFdvUsd: OPENING_FDV_USD,
    capSecs: { min: 0, max: 0, default: 0 },
    startDelaySecs: { min: 0, max: 0 },
    // a first buy inside the launch, to the creator's public balance, of any size (as before the move)
    devBuyMaxBps: { min: 0, max: 10_000 },
  }
}

/** Features on or off. Anything not named keeps the launchpad's current value. */
export const RDCTD_SWITCHES = {
  devBuy: true,
  allocations: false,
  capExclusions: true,
  metadataAdmin: true,
  takeover: false,
  unlistedQuotes: false,
  extPresets: false,
  extQuoteOnly: false,
  extCallsOut: false,
  extOwnerSwitch: false,
  launchCompoundAmounts: false,
} as const

/** The one payee: the platform's revenue address (the owner EOA, as before the move). */
export function rdctdPayees(treasury: Address) {
  return [{ address: treasury, shareBps: PLATFORM_SHARE_BPS, decayShareBps: PLATFORM_DECAY_SHARE_BPS }]
}

/** Base mainnet quote tokens the launchpad lists (a launchpad that lists some takes no others). */
export const RDCTD_QUOTES: Record<'base', { symbol: string; address: Address }[]> = {
  base: [
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006' },
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  ],
}

/** The launchpad's branding link (name and logo for Bankr's index). */
export const RDCTD_LAUNCHPAD_METADATA = 'https://rdctd.fun/launchpad.json'

/** Bankr's Uniswap v4 hook on Base: every coin launched on any Bankr launchpad trades in a pool with it. */
export const BANKR_HOOK: Address = '0xf8Df392d399aF9c1235B02e5df8c56fEdb7978Cc'
/** Bankr's pools set their fee in the hook on every swap (Uniswap v4's dynamic-fee flag) and space ticks by 200. */
export const BANKR_POOL_FEE = 0x800000
export const BANKR_TICK_SPACING = 200
export const BASE_WETH: Address = '0x4200000000000000000000000000000000000006'

/** The pool of a coin launched on Bankr: the coin and its quote token (WETH unless the launch named another),
 *  sorted by address. */
export function bankrPoolKey(coin: Address, quote: Address = BASE_WETH): PoolKey {
  const [currency0, currency1] = BigInt(quote) < BigInt(coin) ? [quote, coin] : [coin, quote]
  return { currency0, currency1, fee: BANKR_POOL_FEE, tickSpacing: BANKR_TICK_SPACING, hooks: BANKR_HOOK }
}

/** The Bankr events the indexer follows: every coin's launch on Bankr's factory (any launchpad: the indexer keeps
 *  ours), its token's transfers and metadata link, and the fee ledger's record of every swap's fee. */
export const bankrFactoryEventsAbi = parseAbi([
  'event TokenLaunched(address indexed token, address indexed launcher, address indexed quote, bytes32 poolId, int24 startTick, string metadataUri, uint64 launchpadId)',
  'event LaunchResolved(address indexed token, uint256 curveId, address distributor, address vestingEscrow, address vestingRecipient, uint256 devBuyOut)',
])
export const bankrTokenEventsAbi = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event MetadataUriSet(address indexed by, string newUri)',
])
export const bankrLedgerEventsAbi = parseAbi([
  'event SwapFee(bytes32 indexed poolId, address indexed sender, uint24 feePips, uint256 fee, uint256 bankr, uint256 holders, address indexed referrer, uint256 referral, uint256 remainder)',
])
