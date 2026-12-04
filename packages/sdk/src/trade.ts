// Public trades in a launch pool: the price quote, a buy, a sell. One set of builders for both kinds of pool the site
// may trade in: our own launch pools (native ETH or an ERC-20 quote, our hook) and Bankr's (quoted in WETH or USDC,
// Bankr's hook). Which kind a deployment trades in is told by its hook. The call builders return plain
// `{ address, abi, functionName, args, value }` objects for viem / wagmi.
import { zeroAddress, type Address, type Hex } from 'viem'
import { swapRouterAbi, v4QuoterAbi } from './generated/abis.ts'
import { BANKR_HOOK, bankrPoolKey } from './bankr.ts'
import { NATIVE_QUOTE, TICK_SPACING } from './constants.ts'
import { launchPoolKey, quoteIsCurrency0 } from './launchpad.ts'
import type { PoolKey } from './pool.ts'

export interface TradeDeployment {
  hook: Address
  swapRouter: Address
  quoter: Address
  /** The chain's WETH; zero where there is none. */
  weth: Address
}

/** Gas a swap through one Bankr pool needs on top of a plain v4 swap (Bankr SDK: `swapGasHeadroom` of a pool with no
 *  extension). A wallet's own estimate covers it; this is for callers that set a gas limit themselves. */
export const BANKR_SWAP_GAS_HEADROOM = 960_000n

/** Whether `d` trades in Bankr's pools. */
export const isBankr = (d: Pick<TradeDeployment, 'hook'>) => d.hook.toLowerCase() === BANKR_HOOK.toLowerCase()

/** The pool of `token` against `quote`. */
export function poolKeyOf(d: Pick<TradeDeployment, 'hook'>, token: Address, quote: Address, tickSpacing = TICK_SPACING): PoolKey {
  return isBankr(d) ? bankrPoolKey(token, quote) : launchPoolKey(token, quote, d.hook, tickSpacing)
}

/** Whether the quote side is paid and received as native ETH: a native quote, or WETH (wrapped and unwrapped by the
 *  routers). */
export function paysInEth(d: Pick<TradeDeployment, 'weth'>, quote: Address): boolean {
  return quote === NATIVE_QUOTE || (d.weth !== zeroAddress && quote.toLowerCase() === d.weth.toLowerCase())
}

export interface TradeOptions {
  token: Address
  quote: Address
  /** Exact input: quote base units for a buy, token base units for a sell. */
  amountIn: bigint
  tickSpacing?: number
  /** Handed to the pool's hook (empty by default; our router writes our own hook's payer word itself). */
  hookData?: Hex
}

const direction = (quote: Address, token: Address, isBuy: boolean) => {
  const quoteIs0 = quoteIsCurrency0(quote, token)
  return isBuy ? quoteIs0 : !quoteIs0
}

/** The V4Quoter call that prices a trade, hook and tax included; `simulateContract` it and read `result[0]`. */
export function quoteCall(d: TradeDeployment, o: TradeOptions & { isBuy: boolean }) {
  return {
    address: d.quoter,
    abi: v4QuoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        poolKey: poolKeyOf(d, o.token, o.quote, o.tickSpacing),
        zeroForOne: direction(o.quote, o.token, o.isBuy),
        exactAmount: o.amountIn,
        hookData: o.hookData ?? '0x',
      },
    ],
  } as const
}

export interface SwapOptions extends TradeOptions {
  amountOutMinimum: bigint
  recipient: Address
  /** Unix seconds. */
  deadline: bigint | number
}

/** A public buy: exact quote in, tokens to `recipient`'s wallet. ETH (or WETH paid in ETH) is sent as value; any other
 *  quote is pulled from the caller, who has approved the swap router. */
export function buyCall(d: TradeDeployment, o: SwapOptions) {
  return {
    address: d.swapRouter,
    abi: swapRouterAbi,
    functionName: 'swapExactInputSingle',
    args: [
      {
        poolKey: poolKeyOf(d, o.token, o.quote, o.tickSpacing),
        zeroForOne: direction(o.quote, o.token, true),
        amountIn: o.amountIn,
        amountOutMinimum: o.amountOutMinimum,
        recipient: o.recipient,
        deadline: BigInt(o.deadline),
        hookData: o.hookData ?? '0x',
      },
    ],
    value: paysInEth(d, o.quote) ? o.amountIn : 0n,
  } as const
}

/** A public sell: exact tokens in (approved to the swap router), the quote to `recipient`; a WETH quote arrives as
 *  ETH (`sellForEth`). */
export function sellCall(d: TradeDeployment, o: SwapOptions) {
  const toEth = o.quote !== NATIVE_QUOTE && paysInEth(d, o.quote)
  return {
    address: d.swapRouter,
    abi: swapRouterAbi,
    functionName: toEth ? 'sellForEth' : 'swapExactInputSingle',
    args: [
      {
        poolKey: poolKeyOf(d, o.token, o.quote, o.tickSpacing),
        zeroForOne: direction(o.quote, o.token, false),
        amountIn: o.amountIn,
        amountOutMinimum: o.amountOutMinimum,
        recipient: o.recipient,
        deadline: BigInt(o.deadline),
        hookData: o.hookData ?? '0x',
      },
    ],
    value: 0n,
  } as const
}
