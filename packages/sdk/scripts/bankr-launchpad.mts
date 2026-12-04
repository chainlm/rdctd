// Rdctd's launchpad on Bankr's contracts: registers it, applies src/bankr.ts, reads it back, and on a local fork
// launches a trial coin to check the result.
//
//   pnpm --filter @rdctd/sdk bankr <command>
//     register    a new launchpad (pays Bankr's 0.01 ETH bond), prints its id
//     configure   applies src/bankr.ts to BANKR_LAUNCHPAD_ID: knobs, switches, payee, quote tokens, the dc7d suffix
//     show        prints what the launchpad holds now
//     trial       fork only: one coin on the launchpad, a buy inside the anti-snipe window and one after it, a wrap
//                 into Inco, and what the platform is owed
//     fork-deploy fork only: our SwapRouter and ShieldRouter on the fork, and contracts/deployments/launchpad/8453.json
//                 describing them with BANKR_LAUNCHPAD_ID (for the indexer and the site; `bash scripts/bankr-fork.sh
//                 stop` removes the file again)
//
// Env: BANKR_RPC_URL (default http://127.0.0.1:8593, the fork of scripts/bankr-fork.sh); BANKR_OPERATOR, the
// launchpad's operator (default: the owner in the root .env, ADMIN_ADDRESS); BANKR_TREASURY, the payee (default: the
// operator); BANKR_LAUNCHPAD_ID for every command but register.
//
// Who signs. On a local fork (chain id 8453 with anvil's methods) the operator is impersonated: nothing needs its key.
// On Base itself this script signs nothing: it prints each transaction (to, value, data) for the owner to send from
// their own wallet, one at a time, each after the previous one has landed (a configure is built from the chain's
// current state).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  formatEther,
  formatUnits,
  http,
  maxUint256,
  parseAbi,
  zeroAddress,
  parseEther,
  type Address,
  type Hex,
} from 'viem'
import { base } from 'viem/chains'
import { createLaunchClient, pipsToPercent, type UnsignedTx } from '@bankr/launch-sdk'
import {
  RDCTD_LAUNCHPAD_METADATA,
  RDCTD_QUOTES,
  RDCTD_SWITCHES,
  RDCTD_VANITY,
  rdctdKnobs,
  rdctdPayees,
} from '../src/bankr.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const envFile = (() => {
  try {
    return Object.fromEntries(
      readFileSync(`${ROOT}.env`, 'utf8')
        .split('\n')
        .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => [m[1], m[2]]),
    )
  } catch {
    return {} as Record<string, string>
  }
})()
const env = (k: string) => process.env[k] || envFile[k] || ''

const RPC = env('BANKR_RPC_URL') || 'http://127.0.0.1:8593'
const operator = (env('BANKR_OPERATOR') || env('ADMIN_ADDRESS')) as Address
const treasury = (env('BANKR_TREASURY') || operator) as Address
if (!/^0x[0-9a-fA-F]{40}$/.test(operator)) throw new Error('set BANKR_OPERATOR (or ADMIN_ADDRESS in the root .env)')

const transport = http(RPC, { timeout: 120_000 })
const pub = createPublicClient({ chain: base, transport })
if ((await pub.getChainId()) !== base.id) throw new Error(`${RPC} is not Base (chain id ${base.id})`)
const isFork = await pub
  .request({ method: 'anvil_nodeInfo' as never })
  .then(() => true)
  .catch(() => false)
const test = createTestClient({ chain: base, transport, mode: 'anvil' })
if (isFork) {
  await test.impersonateAccount({ address: operator })
  await test.setBalance({ address: operator, value: parseEther('100') })
}
const wallet = createWalletClient({ chain: base, transport, account: operator })
const client = createLaunchClient({ chain: 'base', publicClient: pub, walletClient: isFork ? wallet : undefined })
const { settings, launchpads } = client.contracts()

/** Sends on a fork; on Base, prints the transaction for the owner and stops (the next one is built after it lands). */
async function send(label: string, tx: UnsignedTx) {
  if (!isFork) {
    console.log(`\n${label}: send from ${operator}\n  to    ${tx.to}\n  value ${tx.value ?? 0n} wei\n  data  ${tx.data}`)
    console.log('Run this command again once it has landed, for the next transaction.')
    process.exit(0)
  }
  const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value, gas: tx.gas })
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`${label} reverted: ${hash}`)
  await test.mine({ blocks: 3 })
  console.log(`${label}: ok`)
  return r
}

const padId = () => {
  const v = env('BANKR_LAUNCHPAD_ID')
  if (!v) throw new Error('set BANKR_LAUNCHPAD_ID')
  return BigInt(v)
}

async function register() {
  const { paused, gated } = await client.status()
  if (paused || gated) throw new Error(`Bankr does not take launches on Base now (paused ${paused}, gated ${gated})`)
  // a new launchpad takes no decay split: the payee's anti-snipe share is set by `configure`
  const payees = rdctdPayees(treasury).map(({ address, shareBps }) => ({ address, shareBps }))
  const tx = await launchpads.register({ operator, payees, metadataUri: RDCTD_LAUNCHPAD_METADATA })
  console.log(`bond ${formatEther(tx.value ?? 0n)} ETH (paid to Bankr, not refunded)`)
  const r = await send('register', tx)
  console.log(`launchpad id ${launchpads.launchpadIdFromReceipt(r!)}: set BANKR_LAUNCHPAD_ID to it`)
}

async function configure() {
  const id = padId()
  const pad = await settings.pad(id)
  await send(
    'knobs, switches, payee, cap controller',
    await launchpads.configure(id, {
      knobs: rdctdKnobs() as never,
      switches: RDCTD_SWITCHES,
      capController: null,
      payees: rdctdPayees(treasury),
      decayAutoLpBps: 0,
    }),
  )
  for (const q of RDCTD_QUOTES.base) {
    await send(`quote ${q.symbol}`, await launchpads.setQuoteTerms(id, q.address, { allowed: true }))
  }
  const v = pad.vanity
  if (!v || v.suffix !== RDCTD_VANITY.suffix || v.nibbles !== RDCTD_VANITY.nibbles) {
    await send('address suffix', await launchpads.setVanity(id, RDCTD_VANITY))
  }
  await show()
}

async function show() {
  const p = await settings.pad(padId())
  const k = p.atLaunch.knobs as unknown as Record<string, { min: bigint; max: bigint; default: bigint }>
  const r = (n: string, f = (x: bigint) => String(x)) =>
    k[n] ? `${f(k[n].min)} to ${f(k[n].max)}, default ${f(k[n].default)}` : '-'
  const pct = (x: bigint) => `${pipsToPercent(x)}%`
  const bps = (x: bigint) => `${Number(x) / 100}%`
  console.log(`launchpad ${p.id}: operator ${p.operator}, ${p.signer ? `signer ${p.signer}` : 'open'}, paused ${p.paused}`)
  console.log(`  suffix        ${p.vanity ? `${p.vanity.suffix.toString(16)} (${p.vanity.nibbles} digits)` : 'none'}`)
  console.log(`  trading fee   ${r('steadyPips', pct)}`)
  console.log(`  opening fee   ${r('startPips', pct)}, falling over ${r('decaySecs')} s`)
  console.log(`  holder share  ${r('holdersBps', bps)}   auto-LP ${r('autoLpBps', bps)}   buyback ${r('buybackBps', bps)}`)
  console.log(`  vesting       ${r('vestBps', bps)}   supply ${r('supply')}   start FDV $${r('startFdvUsd')}`)
  console.log(`  wallet cap    ${r('capSecs')} s   first buy up to ${r('devBuyMaxBps', bps)}`)
  console.log(`  switches      ${JSON.stringify(p.atLaunch.switches)}`)
  console.log(`  payees        ${JSON.stringify((p as unknown as { payees: unknown }).payees, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
  console.log(`  decay split   ${JSON.stringify((p as unknown as { decay: unknown }).decay, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
}

async function trial() {
  if (!isFork) throw new Error('trial runs on a local fork only')
  const id = padId()
  const INCO_FACTORY: Address = '0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8'
  const INCO_VAULT: Address = '0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55'
  const PM: Address = '0x498581fF718922c3f8e6A244956aF099B2652b2b'
  const WETH: Address = '0x4200000000000000000000000000000000000006'
  const erc20 = parseAbi([
    'function approve(address,uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)',
    'function deposit() payable',
  ])
  const inco = parseAbi([
    'function getWrapper(address) view returns (address)',
    'function createWrapper(address) returns (address)',
    'function wrap(address to, uint256 amount) returns (bytes32)',
  ])

  // the creator: anvil's first test account, buying in the launch itself
  const creatorKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex
  const { privateKeyToAccount } = await import('viem/accounts')
  const creator = createWalletClient({ chain: base, transport, account: privateKeyToAccount(creatorKey) })
  const trader = createWalletClient({ chain: base, transport, account: privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d') })
  for (const w of [creator, trader]) await test.setBalance({ address: w.account.address, value: parseEther('100') })
  const creatorClient = createLaunchClient({ chain: 'base', publicClient: pub, walletClient: creator })

  const input = {
    name: 'Trial',
    symbol: 'TRIAL',
    metadataUri: 'ipfs://trial',
    launcher: creator.account.address,
    launchpadId: id,
    fees: {
      buy: { startPips: 990_000, steadyPips: 30_000, decaySecs: 20 },
      sell: { startPips: 990_000, steadyPips: 50_000, decaySecs: 20 },
    },
    devBuy: { amount: parseEther('0.01') },
  }
  const plan = await creatorClient.plan(input as never)
  const split = (plan as unknown as { volumeSplit: Record<string, unknown> }).volumeSplit
  console.log('fee split of a trade at the trading rate (pips of volume):', JSON.stringify(split, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))
  const launched = await creatorClient.launch(input as never)
  const coin = launched.token as Address
  console.log(`launched ${coin} (ends in dc7d: ${coin.toLowerCase().endsWith('dc7d')}), first buy ${formatUnits(launched.devBuyOut ?? 0n, 18)}`)

  // the pool, from the launch receipt
  const rc = await pub.getTransactionReceipt({ hash: launched.txHash as Hex })
  const initialize = parseAbi(['event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)'])
  const { decodeEventLog } = await import('viem')
  let key: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address } | undefined
  for (const l of rc.logs) {
    if (l.address.toLowerCase() !== PM.toLowerCase()) continue
    try {
      const e = decodeEventLog({ abi: initialize, data: l.data, topics: l.topics })
      key = { currency0: e.args.currency0, currency1: e.args.currency1, fee: e.args.fee, tickSpacing: e.args.tickSpacing, hooks: e.args.hooks }
    } catch {}
  }
  if (!key) throw new Error('no Initialize in the launch receipt')

  // our generic v4 router (contracts/out, `forge build` first) for the trades
  const art = JSON.parse(readFileSync(`${ROOT}contracts/out/SwapRouter.sol/SwapRouter.json`, 'utf8'))
  const dh = await trader.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [PM], gas: 8_000_000n })
  const router = (await pub.waitForTransactionReceipt({ hash: dh })).contractAddress!
  const tx = async (w: typeof trader, req: Record<string, unknown>) => {
    const h = await w.writeContract({ gas: 6_000_000n, ...req } as never)
    const r = await pub.waitForTransactionReceipt({ hash: h })
    if (r.status !== 'success') throw new Error(`reverted: ${String(req.functionName)}`)
    return r
  }
  await tx(trader, { address: WETH, abi: erc20, functionName: 'deposit', value: parseEther('1') })
  await tx(trader, { address: WETH, abi: erc20, functionName: 'approve', args: [router, maxUint256] })
  const bal = (a: Address) => pub.readContract({ address: coin, abi: erc20, functionName: 'balanceOf', args: [a] })
  const buy = async (eth: string) => {
    const before = await bal(trader.account.address)
    const deadline = (await pub.getBlock()).timestamp + 600n
    await tx(trader, {
      address: router,
      abi: art.abi,
      functionName: 'swapExactInputSingle',
      args: [{ poolKey: key, zeroForOne: key!.currency0.toLowerCase() === WETH.toLowerCase(), amountIn: parseEther(eth), amountOutMinimum: 1n, recipient: trader.account.address, deadline, hookData: '0x' }],
    })
    return (await bal(trader.account.address)) - before
  }
  const early = await buy('0.01')
  await test.increaseTime({ seconds: 30 })
  await test.mine({ blocks: 1 })
  const late = await buy('0.01')
  console.log(`0.01 ETH inside the anti-snipe window: ${formatUnits(early, 18)}; after it: ${formatUnits(late, 18)} (${(Number(late) / Number(early)).toFixed(1)}x)`)

  // a private balance: straight into Inco, as today
  let wrapper = await pub.readContract({ address: INCO_FACTORY, abi: inco, functionName: 'getWrapper', args: [coin] })
  if (BigInt(wrapper) === 0n) {
    await tx(trader, { address: INCO_FACTORY, abi: inco, functionName: 'createWrapper', args: [coin] })
    wrapper = await pub.readContract({ address: INCO_FACTORY, abi: inco, functionName: 'getWrapper', args: [coin] })
  }
  const amount = await bal(trader.account.address)
  await tx(trader, { address: coin, abi: erc20, functionName: 'approve', args: [wrapper, amount] })
  await tx(trader, { address: wrapper, abi: inco, functionName: 'wrap', args: [trader.account.address, amount] })
  console.log(`wrapped ${formatUnits(amount, 18)} into Inco; its vault holds ${formatUnits(await bal(INCO_VAULT), 18)}`)

  // what the platform (the payee) and the creator are owed in the quote token
  const owed = async (a: Address) => (await client.fees.get(coin, a)) as unknown as { claimableQuote: bigint }
  console.log(`owed in WETH: platform ${formatEther((await owed(treasury)).claimableQuote)}, creator ${formatEther((await owed(creator.account.address)).claimableQuote)}`)
}

async function forkDeploy() {
  if (!isFork) throw new Error('fork-deploy runs on a local fork only: on Base the routers come from the deploy script')
  const id = padId()
  const { privateKeyToAccount } = await import('viem/accounts')
  // anvil's first test key deploys: the routers have no owner, so who deploys them does not matter
  const deployer = createWalletClient({ chain: base, transport, account: privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80') })
  await test.setBalance({ address: deployer.account.address, value: parseEther('10') })
  const PM: Address = '0x498581fF718922c3f8e6A244956aF099B2652b2b'
  const WETH: Address = '0x4200000000000000000000000000000000000006'
  const INCO_FACTORY: Address = '0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8'
  const art = (c: string) => JSON.parse(readFileSync(`${ROOT}contracts/out/${c}.sol/${c}.json`, 'utf8'))
  const deploy = async (c: string, args: unknown[]) => {
    const a = art(c)
    const hash = await deployer.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args, gas: 8_000_000n })
    const r = await pub.waitForTransactionReceipt({ hash })
    if (r.status !== 'success' || !r.contractAddress) throw new Error(`${c} deploy failed`)
    console.log(`${c} ${r.contractAddress}`)
    return r.contractAddress
  }
  // no tagged hook: hook data goes to Bankr's hook untouched; no sanctions list on a fork
  const swapRouter = await deploy('SwapRouter', [PM, zeroAddress, WETH])
  const shieldRouter = await deploy('ShieldRouter', [PM, INCO_FACTORY, zeroAddress, WETH])
  const addresses = client.provider.addresses as unknown as Record<string, Address>
  const zero = zeroAddress
  const json = {
    chainId: base.id,
    startBlock: Number(await pub.getBlockNumber()),
    // ours on Bankr: every key of our own launchpad is zero
    factory: zero, escrow: zero, tokenDeployer: zero, dividendImpl: zero, dividendDeployer: zero, claimHelper: zero,
    operationsLib: zero, announcements: zero, launchBuyAdapter: zero, genesis: zero,
    genesisPoolId: `0x${'00'.repeat(32)}`, priceUpdater: zero,
    hook: addresses.hook,
    swapRouter,
    shieldRouter,
    incoWrapperFactory: INCO_FACTORY,
    incoCommonVault: '0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55',
    sanctionsOracle: zero,
    poolManager: PM,
    stateView: '0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71',
    quoter: '0x0d5e0F971ED27FBfF6c2837bf31316121532048D',
    weth: WETH,
    usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    admin: operator, treasury, deployer: deployer.account.address,
    bankrLaunchpadId: Number(id),
    bankrFactory: addresses.factory,
    bankrLedger: addresses.ledger,
    note: 'LOCAL FORK ONLY (packages/sdk/scripts/bankr-launchpad.mts fork-deploy); removed by scripts/bankr-fork.sh stop',
  }
  const { writeFileSync } = await import('node:fs')
  const file = `${ROOT}contracts/deployments/launchpad/8453.json`
  writeFileSync(file, JSON.stringify(json, null, 2) + '\n')
  const { execFileSync } = await import('node:child_process')
  execFileSync('node', [`${ROOT}packages/sdk/scripts/gen.mjs`], { stdio: 'inherit' })
  console.log(`wrote ${file} (fork only) and regenerated the SDK's deployments`)
}

const cmd = process.argv[2]
const commands: Record<string, () => Promise<void>> = { register, configure, show, trial, 'fork-deploy': forkDeploy }
if (!commands[cmd!]) {
  console.log('usage: bankr-launchpad.mts register | configure | show | trial | fork-deploy')
  process.exit(1)
}
console.log(`${isFork ? 'local fork' : 'Base'} at ${RPC}, operator ${operator}, payee ${treasury}`)
await commands[cmd!]!()
