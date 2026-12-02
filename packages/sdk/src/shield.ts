// The confidential-token layer ("redact" a balance, "reveal" it again). Everything the rest of the code base knows
// about the confidential token lives in this file, so the layer can be replaced without touching its callers.
//
// What is on chain (the canonical wrapper factory on Base and Base Sepolia):
//   - one wrapper per ERC-20, created by anyone with `factory.createWrapper(token)`, at a predictable address;
//   - `wrapper.wrap(to, amount)` pulls `amount` of the token from the caller into the common vault and adds it to
//     `to`'s encrypted balance. The amount is public; the balance it lands in is not;
//   - `wrapper.unwrap(to, amount, ...)` burns `amount` from the caller's encrypted balance and sends the token to
//     `to`. It needs a signed attestation that the caller's balance checkpoint covers `amount`, which only the
//     confidential-compute network can produce (off chain, for the holder);
//   - transfers between encrypted balances carry an encrypted amount.
// The call builders here return plain `{ address, abi, functionName, args, value }` objects for viem / wagmi
// `writeContract`, or for a wallet batch (EIP-5792 `sendCalls`).
import { encodeAbiParameters, erc20Abi, parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import { shieldRouterAbi, swapRouterAbi } from './generated/abis.ts'
import { launchPoolKey, quoteIsCurrency0 } from './launchpad.ts'
import { NATIVE_QUOTE, TICK_SPACING } from './constants.ts'
import type { LaunchpadDeployment } from './deployments.ts'
import type { PoolKey } from './pool.ts'

/** The wrapper factory: one confidential wrapper per ERC-20. */
export const wrapperFactoryAbi = parseAbi([
  'function getWrapper(address erc20) view returns (address)',
  'function computeWrapperAddress(address erc20) view returns (address)',
  'function createWrapper(address erc20) returns (address)',
  'function commonVault() view returns (address)',
  'event WrapperCreated(address indexed erc20, address indexed ctoken)',
])

/** A confidential wrapper: the functions and events this project reads, calls or indexes. */
export const confidentialTokenAbi = parseAbi([
  'struct DecryptionAttestation { bytes32 handle; bytes32 value; }',
  'function underlying() view returns (address)',
  'function decimals() view returns (uint8)',
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  // the wrapped supply: public, because every wrap and unwrap amount is
  'function inferredTotalSupply() view returns (uint256)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function unwrap(address to, uint256 amount, uint256 periodCounter, uint256 transferCounter, DecryptionAttestation decryption, bytes[] signatures)',
  // what an unwrap attestation is asked about: the holder's latest balance checkpoint
  'function periodOfIncreasingBalanceCounter(address account) view returns (uint256)',
  'function lastIncomingTransferCounter(address account, uint256 periodCounter) view returns (uint256)',
  'function balanceCheckpoint(address account, uint256 periodCounter, uint256 incomingTransferCounter) view returns (bytes32)',
  'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)',
  'event Unwrapped(address indexed from, address indexed to, uint256 amount)',
])

/** Whether a deployment has the confidential layer (a local chain without a wrapper factory has not). */
export function hasShield(d: Pick<LaunchpadDeployment, 'shieldRouter' | 'incoWrapperFactory'>): boolean {
  return d.shieldRouter !== zeroAddress && d.incoWrapperFactory !== zeroAddress
}

type ShieldDeployment = Pick<LaunchpadDeployment, 'shieldRouter' | 'incoWrapperFactory' | 'hook' | 'swapRouter'>

// ---------------------------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------------------------

/** `factory.getWrapper(token)`: the wrapper, or the zero address while nobody has created it. */
export function wrapperOfCall(d: ShieldDeployment, token: Address) {
  return { address: d.incoWrapperFactory, abi: wrapperFactoryAbi, functionName: 'getWrapper', args: [token] } as const
}

/** `factory.computeWrapperAddress(token)`: where the wrapper is or will be (known before it exists). */
export function predictedWrapperCall(d: ShieldDeployment, token: Address) {
  return { address: d.incoWrapperFactory, abi: wrapperFactoryAbi, functionName: 'computeWrapperAddress', args: [token] } as const
}

/** The wrapped ("redacted") supply of a token, in token base units. */
export function shieldedSupplyCall(wrapper: Address) {
  return { address: wrapper, abi: confidentialTokenAbi, functionName: 'inferredTotalSupply' } as const
}

/** The opaque handle of `account`'s encrypted balance (zero: never held any). Only the holder can decrypt it. */
export function encryptedBalanceHandleCall(wrapper: Address, account: Address) {
  return { address: wrapper, abi: confidentialTokenAbi, functionName: 'confidentialBalanceOf', args: [account] } as const
}

// ---------------------------------------------------------------------------------------------------------------
// Writes: redact
// ---------------------------------------------------------------------------------------------------------------

export interface BuyAndShieldOptions {
  token: Address
  /** The pool's quote asset: `NATIVE_QUOTE` (ETH, the default) or an ERC-20 the caller has approved to the router. */
  quote?: Address
  /** Exact input, in quote base units. */
  amountIn: bigint
  /** Slippage floor, in token base units (after tax). */
  amountOutMinimum: bigint
  /** Whose encrypted balance receives the tokens. */
  recipient: Address
  /** Unix seconds. */
  deadline: bigint | number
  /** The pool to buy in. Default: our own launch pool of `token` and `quote`. A coin launched on Bankr passes
   *  `bankrPoolKey(token, quote)` (./bankr.ts). */
  poolKey?: PoolKey
  /** Handed to the pool's hook as is. Default: for our own hook, its comment layout (word 0 unused, word 1
   *  `comment`); for any other pool, empty (Bankr's hook reads its own format: `encodeHookData` of its SDK). */
  hookData?: Hex
  /** Optional 32-byte tag for our own hook's `Trade` event (ignored when `hookData` is given). */
  comment?: Hex
  /** A pool quoted in WETH: pay in native ETH (sent as value, wrapped by the router; the default) or in WETH the
   *  caller approved (false). */
  payWithEth?: boolean
  /** The chain's WETH, for `payWithEth` (Base: the OP Stack predeploy). */
  weth?: Address
  tickSpacing?: number
}

const ZERO_WORD: Hex = `0x${'00'.repeat(32)}`
const OP_STACK_WETH: Address = '0x4200000000000000000000000000000000000006'

/** Buy from a pool and wrap the whole output into `recipient`'s encrypted balance, in one transaction. The buyer
 *  never holds a public balance. The wrapper is created on the way if it does not exist. */
export function buyAndShieldCall(d: ShieldDeployment, o: BuyAndShieldOptions) {
  const quote = o.quote ?? NATIVE_QUOTE
  const poolKey = o.poolKey ?? launchPoolKey(o.token, quote, d.hook, o.tickSpacing ?? TICK_SPACING)
  const ownHook = poolKey.hooks.toLowerCase() === d.hook.toLowerCase()
  const hookData =
    o.hookData ??
    (ownHook ? encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [zeroAddress, o.comment ?? ZERO_WORD]) : '0x')
  const weth = o.weth ?? OP_STACK_WETH
  const paysEth = quote === NATIVE_QUOTE || (quote.toLowerCase() === weth.toLowerCase() && o.payWithEth !== false)
  return {
    address: d.shieldRouter,
    abi: shieldRouterAbi,
    functionName: 'buyAndShield',
    args: [
      {
        poolKey,
        token: o.token,
        amountIn: o.amountIn,
        amountOutMinimum: o.amountOutMinimum,
        recipient: o.recipient,
        deadline: BigInt(o.deadline),
        hookData,
      },
    ],
    value: paysEth ? o.amountIn : 0n,
  } as const
}

/** Wrap `amount` of a public balance into `recipient`'s encrypted balance. The caller approves the router for
 *  `amount` first (`approveCall`). */
export function shieldCall(d: ShieldDeployment, o: { token: Address; amount: bigint; recipient: Address }) {
  return {
    address: d.shieldRouter,
    abi: shieldRouterAbi,
    functionName: 'shield',
    args: [o.token, o.amount, o.recipient],
  } as const
}

/** Create the wrapper of `token` if it does not exist (anyone may). */
export function ensureWrapperCall(d: ShieldDeployment, token: Address) {
  return { address: d.shieldRouter, abi: shieldRouterAbi, functionName: 'ensureWrapper', args: [token] } as const
}

/** ERC-20 `approve(spender, amount)`. */
export function approveCall(token: Address, spender: Address, amount: bigint) {
  return { address: token, abi: erc20Abi, functionName: 'approve', args: [spender, amount] } as const
}

// ---------------------------------------------------------------------------------------------------------------
// Writes: reveal
// ---------------------------------------------------------------------------------------------------------------

/** The proof an unwrap carries: which balance checkpoint it is about, and the signed statement that the checkpoint
 *  covers the amount. Produced off chain for the holder (see `ConfidentialBackend.unwrapProof`). */
export interface UnwrapProof {
  periodCounter: bigint
  transferCounter: bigint
  attestation: { handle: Hex; value: Hex }
  signatures: readonly Hex[]
}

/** `wrapper.unwrap`: burn `amount` from the caller's encrypted balance and send the token to `to`. */
export function unwrapCall(wrapper: Address, o: { to: Address; amount: bigint; proof: UnwrapProof }) {
  return {
    address: wrapper,
    abi: confidentialTokenAbi,
    functionName: 'unwrap',
    args: [o.to, o.amount, o.proof.periodCounter, o.proof.transferCounter, o.proof.attestation, o.proof.signatures],
  } as const
}

export interface RevealAndSellOptions {
  token: Address
  wrapper: Address
  quote?: Address
  /** Token base units to unwrap and sell. */
  amount: bigint
  /** Slippage floor, in quote base units (after tax). */
  amountOutMinimum: bigint
  /** The seller: unwraps to itself, then sells. */
  account: Address
  /** Who receives the quote asset (default: the seller). */
  recipient?: Address
  deadline: bigint | number
  proof: UnwrapProof
  tickSpacing?: number
}

/** Unwrap and sell as one wallet batch (EIP-5792 `sendCalls`, atomic on a smart account): unwrap to the seller,
 *  approve the swap router, sell exact input. An EOA without batching sends the same three calls one by one.
 *  The proof is about the balance checkpoint at the moment it was made: an incoming transfer in between moves the
 *  checkpoint and the unwrap reverts, so make the proof right before sending. */
export function revealAndSellCalls(d: ShieldDeployment, o: RevealAndSellOptions) {
  const quote = o.quote ?? NATIVE_QUOTE
  return [
    unwrapCall(o.wrapper, { to: o.account, amount: o.amount, proof: o.proof }),
    approveCall(o.token, d.swapRouter, o.amount),
    {
      address: d.swapRouter,
      abi: swapRouterAbi,
      functionName: 'swapExactInputSingle',
      args: [
        {
          poolKey: launchPoolKey(o.token, quote, d.hook, o.tickSpacing ?? TICK_SPACING),
          // selling the token: token -> quote
          zeroForOne: !quoteIsCurrency0(quote, o.token),
          amountIn: o.amount,
          amountOutMinimum: o.amountOutMinimum,
          recipient: o.recipient ?? o.account,
          deadline: BigInt(o.deadline),
          hookData: '0x',
        },
      ],
    },
  ] as const
}

// ---------------------------------------------------------------------------------------------------------------
// The off-chain half
// ---------------------------------------------------------------------------------------------------------------

/**
 * What the app needs from the confidential-compute side, for the connected wallet. The site implements it once on
 * top of the vendor's client; nothing else imports that client. Amounts are token base units.
 */
export interface ConfidentialBackend {
  /** The holder's own encrypted balance, decrypted for them (asks for a session signature the first time). */
  balance(token: Address): Promise<bigint>
  /** Send `amount` from the holder's encrypted balance to `to`'s. The amount is encrypted; both addresses are
   *  public. A balance that does not cover the amount moves nothing and does not revert. */
  send(o: { token: Address; to: Address; amount: bigint }): Promise<Hex>
  /** Unwrap `amount` to the holder's own wallet: gets the proof and sends the unwrap in one step (the vendor's client
   *  does not hand the proof out, so an unwrap cannot yet be batched with a sell; `revealAndSellCalls` is for when it
   *  can). Resolves with the transaction hash once it is confirmed. */
  unwrap(o: { token: Address; amount: bigint }): Promise<Hex>
}
