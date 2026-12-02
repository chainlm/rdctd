// The end-to-end run on the live test network, with the project's two wallets (the owner as creator, the keeper
// wallet as a second trader): two launches (one with a first buy, dividends and anti-snipe; one plain), a buy inside
// the anti-snipe window and one after it, a buy straight into a private balance, reading it, a private send and the
// recipient reading it, an unwrap, a sell, the holders' share (and that the confidential vault earns none), the
// creator's reward and an announcement. Then the indexer's records of all of it are compared with the chain.
//   node --env-file=../../.env --experimental-strip-types scripts/live-e2e.mts
// Each step prints what happened; a step that fails says so and the run goes on. Spends about 0.004 test ETH.
// Refuses any network but Base Sepolia. INDEXER_URL (default http://localhost:42069) is skipped when unreachable.
import { concatHex, createPublicClient, createWalletClient, erc20Abi, formatEther, http, keccak256, pad, parseEther, toHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import {
  announcementRegistryAbi,
  buildLaunchParams,
  buyAndShieldCall,
  dividendAbi,
  dividendClaimHelperAbi,
  feeEscrowAbi,
  fmtToken,
  getLaunchpadDeployment,
  launchFactoryAbi,
  launchPoolKey,
  launchTokenAbi,
  mineCreatorSalt,
  pct,
  swapRouterAbi,
} from '@rdctd/sdk'

const keyA = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
const keyB = process.env.KEEPER_PRIVATE_KEY as Hex | undefined
if (!keyA || !keyB) throw new Error('DEPLOYER_PRIVATE_KEY and KEEPER_PRIVATE_KEY are needed (run with --env-file=../../.env)')
const d = getLaunchpadDeployment(baseSepolia.id)
if (!d) throw new Error('no Base Sepolia deployment')
const INDEXER = (process.env.INDEXER_URL || 'http://localhost:42069').replace(/\/$/, '')

const transport = http(process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org')
const pub = createPublicClient({ chain: baseSepolia, transport })
if ((await pub.getChainId()) !== baseSepolia.id) throw new Error('not Base Sepolia')
const A = createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(keyA) })
const B = createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(keyB) })
const a = A.account.address
const b = B.account.address
type W = typeof A

const now = async () => (await pub.getBlock()).timestamp
const wait = async (hash: Hex) => {
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`reverted: ${hash}`)
  return r
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const results: [string, string][] = []
async function step(name: string, f: () => Promise<string>) {
  try {
    results.push([name, `ok    ${await f()}`])
  } catch (e) {
    results.push([name, `FAIL  ${((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).split('\n')[0]!.slice(0, 240)}`])
  }
  console.log(`${name}: ${results.at(-1)![1]}`)
}
const skip = (name: string, why: string) => {
  results.push([name, `skip  ${why}`])
  console.log(`${name}: skip  ${why}`)
}
const bal = (token: Address, who: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [who] })
const share = (percent: number) => percent * 1_000_000
const tag = Date.now().toString(36).slice(-4).toUpperCase()

const fee = await pub.readContract({ address: d.factory, abi: launchFactoryAbi, functionName: 'nativeLaunchFee' })
console.log(`creator ${a} ${formatEther(await pub.getBalance({ address: a }))} ETH; trader ${b} ${formatEther(await pub.getBalance({ address: b }))} ETH`)

interface LaunchSpec {
  name: string
  symbol: string
  buy: number
  sell: number
  creator: number
  dividend: number
  antiSnipe: boolean
  firstBuy: bigint
}
async function launch(l: LaunchSpec): Promise<{ token: Address; block: bigint; time: bigint }> {
  const configVersion = await pub.readContract({ address: d!.factory, abi: launchFactoryAbi, functionName: 'configVersion' })
  const base = {
    sender: a,
    name: l.name,
    symbol: l.symbol,
    configVersion,
    tax: {
      buyTaxRate: pct(l.buy),
      sellTaxRate: pct(l.sell),
      creatorAllocationShare: share(l.creator),
      burnAllocationShare: 0,
      dividendAllocationShare: share(l.dividend),
      integratorAllocationShare: 0,
      minimumDividendHolding: l.dividend ? 10_000n * 10n ** 18n : 0n,
    },
    metadata: { description: 'End-to-end test launch.' },
    antiSnipeEnabled: l.antiSnipe,
  }
  const draft = buildLaunchParams({ ...base, creatorSalt: zeroHash, deadline: (await now()) + 3600n })
  const initCodeHash = await pub.readContract({ address: d!.factory, abi: launchFactoryAbi, functionName: 'launchTokenInitCodeHash', args: [draft] })
  const mined = mineCreatorSalt({ creator: a, deployer: d!.tokenDeployer, initCodeHash })
  if (!mined) throw new Error('no salt found')
  const params = buildLaunchParams({ ...base, creatorSalt: mined.creatorSalt, deadline: (await now()) + 600n })
  const hash = l.firstBuy
    ? await A.writeContract({
        address: d!.factory,
        abi: launchFactoryAbi,
        functionName: 'createLaunchAndBuy',
        args: [params, { fundingToken: zeroAddress, amountIn: l.firstBuy, minAmountOut: 1n, routeData: concatHex([pad(a, { size: 32 }), pad('0x', { size: 32 })]) }],
        value: fee + l.firstBuy,
      })
    : await A.writeContract({ address: d!.factory, abi: launchFactoryAbi, functionName: 'createLaunch', args: [params], value: fee })
  const r = await wait(hash)
  if (!mined.token.toLowerCase().endsWith('dc7d')) throw new Error(`address ${mined.token} does not end in dc7d`)
  if ((await pub.getCode({ address: mined.token })) === undefined) throw new Error('no code at the predicted address')
  const block = await pub.getBlock({ blockNumber: r.blockNumber })
  return { token: mined.token, block: r.blockNumber, time: block.timestamp }
}
async function buy(w: W, token: Address, eth: string): Promise<{ got: bigint; hash: Hex }> {
  const amountIn = parseEther(eth)
  const before = await bal(token, w.account.address)
  const r = await wait(
    await w.writeContract({
      address: d!.swapRouter,
      abi: swapRouterAbi,
      functionName: 'swapExactInputSingle',
      args: [{ poolKey: launchPoolKey(token, zeroAddress, d!.hook), zeroForOne: true, amountIn, amountOutMinimum: 1n, recipient: w.account.address, deadline: (await now()) + 600n, hookData: '0x' }],
      value: amountIn,
    }),
  )
  return { got: (await bal(token, w.account.address)) - before, hash: r.transactionHash }
}
async function sell(w: W, token: Address, amountIn: bigint): Promise<bigint> {
  await wait(await w.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [d!.swapRouter, amountIn] }))
  const before = await pub.getBalance({ address: w.account.address })
  await wait(
    await w.writeContract({
      address: d!.swapRouter,
      abi: swapRouterAbi,
      functionName: 'swapExactInputSingle',
      args: [{ poolKey: launchPoolKey(token, zeroAddress, d!.hook), zeroForOne: false, amountIn, amountOutMinimum: 1n, recipient: w.account.address, deadline: (await now()) + 600n, hookData: '0x' }],
    }),
  )
  return (await pub.getBalance({ address: w.account.address })) - before
}

// ---------------------------------------------------------------------------------------------------------------
// 1. launches
// ---------------------------------------------------------------------------------------------------------------
let t1: Address | undefined
let t1Time = 0n
let t2: Address | undefined
const FIRST_BUY = parseEther('0.0003')

await step('launch with first buy', async () => {
  const l = await launch({ name: `Field Test ${tag}`, symbol: `FT${tag}`, buy: 3, sell: 5, creator: 50, dividend: 50, antiSnipe: true, firstBuy: FIRST_BUY })
  t1 = l.token
  t1Time = l.time
  const held = await bal(l.token, a)
  if (held === 0n) throw new Error('the creator holds nothing after the first buy')
  return `${l.token} (ends in dc7d), creator holds ${fmtToken(held)} in the open, block ${l.block}`
})

let sniped = 0n
if (t1) {
  await step('buy inside the anti-snipe window', async () => {
    const r = await buy(B, t1!, '0.0002')
    const at = (await pub.getBlock({ blockNumber: (await pub.getTransactionReceipt({ hash: r.hash })).blockNumber })).timestamp
    sniped = r.got
    if (at - t1Time >= 20n) throw new Error(`landed ${at - t1Time} s after the launch, outside the 20 s window; got ${fmtToken(r.got)}`)
    return `${at - t1Time} s after launch: 0.0002 ETH bought ${fmtToken(r.got)}`
  })
  await step('buy after the window', async () => {
    while ((await now()) - t1Time < 25n) await sleep(2_000)
    const r = await buy(B, t1!, '0.0002')
    if (sniped && r.got < sniped * 2n) throw new Error(`0.0002 ETH bought ${fmtToken(r.got)}, not clearly more than the ${fmtToken(sniped)} inside the window`)
    return `0.0002 ETH bought ${fmtToken(r.got)}${sniped ? ` (${(Number(r.got) / Number(sniped)).toFixed(1)}x the in-window buy)` : ''}`
  })
}

await step('launch without first buy', async () => {
  const l = await launch({ name: `Plain Test ${tag}`, symbol: `PT${tag}`, buy: 1, sell: 1, creator: 100, dividend: 0, antiSnipe: false, firstBuy: 0n })
  t2 = l.token
  const held = await bal(l.token, a)
  if (held !== 0n) throw new Error(`the creator holds ${fmtToken(held)}`)
  const r = await buy(B, l.token, '0.0001')
  return `${l.token}, creator holds nothing; a 0.0001 ETH buy right away got ${fmtToken(r.got)} (no anti-snipe)`
})

// ---------------------------------------------------------------------------------------------------------------
// 2. the private side, on the first token
// ---------------------------------------------------------------------------------------------------------------
if (t1) {
  const token = t1
  const { CTokenClient } = await import('@inco/ctoken')
  const client = (w: W) => new CTokenClient({ network: 'baseSepolia', publicClient: pub as never, walletClient: w as never, contracts: { wrapperFactory: d.incoWrapperFactory, vault: d.incoCommonVault } })
  const incoA = client(A)
  const incoB = client(B)
  let privB = 0n
  let wrapped = 0n

  await step('private buy', async () => {
    const vaultBefore = await bal(token, d.incoCommonVault)
    const publicBefore = await bal(token, b)
    const r = await wait(await B.writeContract(buyAndShieldCall(d, { token, amountIn: parseEther('0.0003'), amountOutMinimum: 1n, recipient: b, deadline: (await now()) + 600n })))
    wrapped = (await bal(token, d.incoCommonVault)) - vaultBefore
    if (wrapped === 0n) throw new Error('nothing reached the vault')
    if ((await bal(token, b)) !== publicBefore) throw new Error('the public balance changed')
    return `${fmtToken(wrapped)} to the vault (wrapper created on the way), public balance untouched, tx ${r.transactionHash}`
  })
  await step('read private balance', async () => {
    privB = (await incoB.balanceExact({ token })).raw
    if (privB !== wrapped) throw new Error(`decrypted ${fmtToken(privB)}, the vault received ${fmtToken(wrapped)}`)
    return `${fmtToken(privB)}, equal to what the vault received`
  })
  let sent = 0n
  await step('private send', async () => {
    sent = privB / 4n
    const { hash } = await incoB.confidentialSend({ token, to: a, amount: sent })
    const after = (await incoB.balanceExact({ token })).raw
    if (privB - after !== sent) throw new Error(`sender's balance moved by ${fmtToken(privB - after)}, expected ${fmtToken(sent)}`)
    privB = after
    return `${fmtToken(sent)} to ${a}, sender now ${fmtToken(after)}, tx ${hash}`
  })
  await step('recipient reads it', async () => {
    const got = (await incoA.balanceExact({ token })).raw
    if (got !== sent) throw new Error(`recipient decrypted ${fmtToken(got)}, expected ${fmtToken(sent)}`)
    return `${fmtToken(got)} in the recipient's private balance`
  })
  await step('make public (unwrap)', async () => {
    const amount = privB / 2n
    const before = await bal(token, b)
    const vaultBefore = await bal(token, d.incoCommonVault)
    const { hash } = await incoB.withdraw({ token, amount })
    const got = (await bal(token, b)) - before
    if (got !== amount) throw new Error(`wallet received ${fmtToken(got)}, expected ${fmtToken(amount)}`)
    if (vaultBefore - (await bal(token, d.incoCommonVault)) !== amount) throw new Error('the vault did not shrink by the same amount')
    return `${fmtToken(amount)} back in the wallet, tx ${hash}`
  })
  await step('sell', async () => {
    const amount = (await bal(token, b)) / 2n
    const eth = await sell(B, token, amount)
    return `${fmtToken(amount)} sold, wallet ETH ${formatEther(eth)} after gas`
  })

  // -------------------------------------------------------------------------------------------------------------
  // 3. who earns what
  // -------------------------------------------------------------------------------------------------------------
  await step('holders’ share', async () => {
    const tracker = await pub.readContract({ address: token, abi: launchTokenAbi, functionName: 'dividend' })
    if (tracker === zeroAddress) throw new Error('the token has no dividend contract')
    const read = (fn: 'withdrawableDividendOf' | 'excludedFromDividends', who: Address) => pub.readContract({ address: tracker, abi: dividendAbi, functionName: fn, args: [who] })
    if (!(await read('excludedFromDividends', d.incoCommonVault))) throw new Error('the confidential vault is not excluded')
    const vaultOwed = (await read('withdrawableDividendOf', d.incoCommonVault)) as bigint
    if (vaultOwed !== 0n) throw new Error(`the vault is owed ${vaultOwed}`)
    const r = await wait(await A.writeContract({ address: d.claimHelper, abi: dividendClaimHelperAbi, functionName: 'claimDividends', args: [[{ token, unwrapWrappedNative: true }]] }))
    const left = (await read('withdrawableDividendOf', a)) as bigint
    const paid = r.logs.length
    if (left !== 0n) throw new Error(`still owed ${left} after the claim`)
    return `vault excluded and owed nothing; the creator (an open holder) claimed, ${paid} logs, nothing left owing, tx ${r.transactionHash}`
  })
  await step('creator reward', async () => {
    const owed = await pub.readContract({ address: d.escrow, abi: feeEscrowAbi, functionName: 'owed', args: [a, zeroAddress] })
    if (owed === 0n) throw new Error('nothing owed to the creator')
    await wait(await A.writeContract({ address: d.escrow, abi: feeEscrowAbi, functionName: 'claimFor', args: [a, zeroAddress] }))
    const after = await pub.readContract({ address: d.escrow, abi: feeEscrowAbi, functionName: 'owed', args: [a, zeroAddress] })
    if (after !== 0n) throw new Error(`still owed ${after}`)
    return `${formatEther(owed)} ETH claimed (creator and protocol shares of this wallet), nothing left owing`
  })
  await step('announcement', async () => {
    const id = keccak256(toHex(`e2e-${tag}`))
    const r = await wait(await A.writeContract({ address: d.announcements, abi: announcementRegistryAbi, functionName: 'postAnnouncement', args: [token, id, `End-to-end test ${tag}`, ''] }))
    return `posted, tx ${r.transactionHash}`
  })
}
skip('sanctioned address', 'no sanctions oracle on Base Sepolia; the router’s check is off there (covered by the contract tests)')

// ---------------------------------------------------------------------------------------------------------------
// 4. the indexer against the chain
// ---------------------------------------------------------------------------------------------------------------
const get = async (path: string) => {
  const r = await fetch(`${INDEXER}${path}`, { signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
  return r.json()
}
let indexerUp = true
try {
  await get('/lag')
} catch {
  indexerUp = false
  skip('indexer', `${INDEXER} is not reachable`)
}
if (indexerUp) {
  const head = await pub.getBlockNumber()
  await step('indexer catches up', async () => {
    for (let i = 0; i < 90; i++) {
      const lag = (await get('/lag')) as { indexed: { number: number }; lagSeconds: number }
      if (BigInt(lag.indexed.number) >= head) return `indexed past block ${head}, ${lag.lagSeconds} s behind the head`
      await sleep(2_000)
    }
    const lag = (await get('/lag')) as { indexed: { number: number }; lagSeconds: number; lagBlocks: number }
    throw new Error(`still at ${lag.indexed.number} after 3 minutes (needs ${head}; ${lag.lagBlocks} blocks, ${lag.lagSeconds} s behind)`)
  })
  for (const [label, token, trades] of [
    ['first token', t1, 5],
    ['second token', t2, 1],
  ] as const) {
    if (!token) continue
    await step(`indexer: ${label}`, async () => {
      const { token: t } = (await get(`/tokens/${token}`)) as { token: { symbol: string; tradeCount: number; shieldedSupply: string; holderCount: number } }
      const vault = await bal(token, d.incoCommonVault)
      const problems: string[] = []
      if (t.tradeCount !== trades) problems.push(`${t.tradeCount} trades, expected ${trades}`)
      if (BigInt(t.shieldedSupply ?? 0) !== vault) problems.push(`private supply ${t.shieldedSupply}, the vault holds ${vault}`)
      const holders = (await get(`/tokens/${token}/holders`)) as { account: Address; balance: string }[]
      for (const h of holders.slice(0, 6)) {
        const real = await bal(token, h.account)
        if (real !== BigInt(h.balance)) problems.push(`holder ${h.account}: ${h.balance} indexed, ${real} on chain`)
      }
      const traders = ((await get(`/tokens/${token}/trades`)) as { trader: string }[]).map((x) => x.trader.toLowerCase())
      const strangers = traders.filter((x) => x !== a.toLowerCase() && x !== b.toLowerCase())
      if (strangers.length) problems.push(`trades booked to ${[...new Set(strangers)].join(', ')}, not to the two wallets that traded`)
      if (label === 'first token') {
        const shield = (await get(`/tokens/${token}/shield`)) as { kind: string }[]
        const kinds = shield.map((s) => s.kind).sort().join(',')
        if (kinds !== 'unwrap,wrap') problems.push(`private moves: ${kinds || 'none'}, expected one wrap and one unwrap`)
        const ann = (await get(`/tokens/${token}/announcements`)) as unknown[]
        if (ann.length !== 1) problems.push(`${ann.length} announcements, expected 1`)
      }
      if (problems.length) throw new Error(problems.join('; '))
      return `${t.symbol}: ${t.tradeCount} trades, private supply ${fmtToken(vault)}, ${holders.length} holders, all equal to the chain`
    })
  }
}

console.log('\n== summary')
for (const [name, out] of results) console.log(`${name.padEnd(34)} ${out}`)
console.log(`creator ${formatEther(await pub.getBalance({ address: a }))} ETH; trader ${formatEther(await pub.getBalance({ address: b }))} ETH`)
console.log(`tokens: ${t1 ?? '-'} ${t2 ?? '-'}`)
process.exit(results.some(([, o]) => o.startsWith('FAIL')) ? 1 : 0)
