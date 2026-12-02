// Mirrors contracts/src/launchpad/LaunchConstants.sol plus the few constants the factory and hook declare inline.
import { zeroAddress, type Address } from 'viem'

export const BPS = 10_000n
/** Tax rates and allocation shares: 1e8 = 100%, 1e6 = 1%. */
export const PERCENTAGE_SCALE = 100_000_000n
/** Hook rates (`FeeMath.Rates`): a rate is PERCENTAGE_SCALE² times the percentage, i.e. 1e24 = 100%. */
export const RATE_SCALE = 10n ** 24n
/** Tax plus anti-snipe surcharge must stay at or below 99%. */
export const MAX_TOTAL_FEE_RATE = 99_000_000n
export const MAX_BATCH_SIZE = 64
export const MAX_BANDS = 10
export const MAX_FEE_SLOTS = 7
export const MAX_LAUNCH_BUY_ROUTE_DATA_LENGTH = 4_096
export const MIN_SUPPLY = 1_000_000n * 10n ** 18n
export const MAX_SUPPLY = 1_000_000_000_000n * 10n ** 18n
/** Burn allocation is credited to this sink in the escrow (never redeemed). */
export const BURN_SINK: Address = '0x000000000000000000000000000000000000dEaD'

/** Launch defaults at deploy time. Governance can change both (bumping `configVersion`): read
 *  `factory.launchSupply()` / `factory.tickSpacing()` when exactness matters. */
export const LAUNCH_SUPPLY = 1_000_000_000n * 10n ** 18n
export const TICK_SPACING = 200
/** Launch pools charge no LP fee; all economics are the hook's tax. */
export const LAUNCH_POOL_FEE = 0
/** Every launch token address ends in these 16 bits (`LaunchFactory.TOKEN_ADDRESS_SUFFIX`). */
export const TOKEN_ADDRESS_SUFFIX = 0xcccc
/** `Band.upperOffset` meaning "to the furthest usable tick" (type(int24).max). */
export const BAND_TAIL = 8_388_607
export const MIN_TICK = -887_272
export const MAX_TICK = 887_272
/** Native ETH as a quote / v4 currency. */
export const NATIVE_QUOTE: Address = zeroAddress

/** Rate helpers: `pct(1)` = 1% in PERCENTAGE_SCALE units. */
export const pct = (percent: number): number => Math.round(percent * 1_000_000)
