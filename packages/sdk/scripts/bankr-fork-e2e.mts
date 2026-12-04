// End to end on the local Base fork (scripts/bankr-fork.sh) after `bankr-launchpad.mts register | configure |
// fork-deploy`: one coin launched on our Bankr launchpad, then every kind of trade the site makes through the SDK's own
// call builders and our routers, then the indexer's records compared with the chain.
//
//   INDEXER_URL=http://localhost:42071 node --experimental-strip-types scripts/bankr-fork-e2e.mts
//
// Trades: the creator's first buy in the launch, a buy inside the anti-snipe window, a public buy paid in ETH, a
// private buy paid in ETH (straight into Inco), and a sale of half the public balance for ETH. Checks: what each wallet
// paid and got against the indexer's trades, holders against balanceOf, the private supply against Inco's vault, and
// the platform's fees against what Bankr's ledger says it is owed.
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  formatEther,
  http,
  maxUint256,
  parseEther,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { base } from 'viem/chains'
import { createLaunchClient } from '@bankr/launch-sdk'
import { bankrPoolKey, buyAndShieldCall, buyCall, getLaunchpadDeployment, sellCall } from '../src/index.ts'

const RPC = process.env.BANKR_RPC_URL || 'http://127.0.0.1:8593'
const INDEXER = (process.env.INDEXER_URL || 'http://localhost:42071').replace(/\/$/, '')
const d = getLaunchpadDeployment(base.id)
if (!d?.bankrLaunchpadId) throw new Error('no Bankr deployment for chain 8453: run `bankr-launchpad.mts fork-deploy` first')
const transport = http(RPC, { timeout: 120_000 })
const pub = createPublicClient({ chain: base, transport })
const test = createTestClient({ chain: base, transport, mode: 'anvil' })
await pub.request({ method: 'anvil_nodeInfo' as never }).catch(() => {
  throw new Error(`${RPC} is not a local fork: this script only runs on one`)
})

// anvil's test keys; fresh addresses would do as well
const KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804e8ab365a',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
] as const
const [creator, sniper, alice, bob] = KEYS.map((k) => createWalletClient({ chain: base, transport, account: privateKeyToAccount(k) }))
// receives Alice's sale, so the ETH it gets is exact (no gas mixed in)
const payee: Address = '0x00000000000000000000000000000000000beef1'
for (const w of [creator, sniper, alice, bob]) await test.setBalance({ address: w.account.address, value: parseEther('10') })

const results: [string, string][] = []
async function check(name: string, f: () => Promise<string>) {
  try {
    results.push([name, `ok    ${await f()}`])
  } catch (e) {
    results.push([name, `FAIL  ${(e as Error).message.split('\n')[0]!.slice(0, 260)}`])
  }
  console.log(`${name}: ${results.at(-1)![1]}`)
}
const wait = async (hash: Hex) => {
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`reverted ${hash}`)
  return r
}
const now = async () => (await pub.getBlock()).timestamp
const bal = (token: Address, a: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [a] })

// 1. the launch, with a first buy
const launchClient = createLaunchClient({ chain: 'base', publicClient: pub, walletClient: creator })
const launched = await launchClient.launch({
  name: 'Fork E2E',
  symbol: 'FE2E',
  metadataUri: 'ipfs://fork-e2e',
  launcher: creator.account.address,
  launchpadId: BigInt(d.bankrLaunchpadId),
  fees: { buy: { startPips: 990_000, steadyPips: 30_000, decaySecs: 20 }, sell: { startPips: 990_000, steadyPips: 50_000, decaySecs: 20 } },
  devBuy: { amount: parseEther('0.01') },
} as never)
const coin = launched.token as Address
const WETH = d.weth
const key = bankrPoolKey(coin, WETH)
console.log(`launched ${coin}`)

// 2. a buy inside the anti-snipe window, 3. after it a public buy and 4. a private one, all paid in ETH
const trade = { token: coin, quote: WETH, amountOutMinimum: 1n, poolKey: key }
const send = async (w: typeof alice, call: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[]; value?: bigint }) =>
  wait(await w.writeContract({ ...call, gas: 3_000_000n } as never))
await send(sniper, buyCall(d, { ...trade, amountIn: parseEther('0.001'), recipient: sniper.account.address, deadline: (await now()) + 600n }))
await test.increaseTime({ seconds: 30 })
await test.mine({ blocks: 1 })
const aliceBuy = parseEther('0.01')
await send(alice, buyCall(d, { ...trade, amountIn: aliceBuy, recipient: alice.account.address, deadline: (await now()) + 600n }))
const vaultBefore = await bal(coin, d.incoCommonVault)
await send(bob, buyAndShieldCall(d, { ...trade, amountIn: parseEther('0.01'), recipient: bob.account.address, deadline: (await now()) + 600n, payWithEth: true, weth: WETH }))
const wrapped = (await bal(coin, d.incoCommonVault)) - vaultBefore

// 5. Alice sells half for ETH, paid to a fresh address
const half = (await bal(coin, alice.account.address)) / 2n
await send(alice, { address: coin, abi: erc20Abi, functionName: 'approve', args: [d.swapRouter, maxUint256] })
const payeeBefore = await pub.getBalance({ address: payee })
await send(alice, sellCall(d, { ...trade, amountIn: half, recipient: payee, deadline: (await now()) + 600n }))
const saleEth = (await pub.getBalance({ address: payee })) - payeeBefore
console.log(`trades sent: wrapped ${formatEther(wrapped)} for bob, sale paid ${formatEther(saleEth)} ETH`)

// the indexer, caught up past the last block
const head = await pub.getBlockNumber()
const get = async (path: string) => {
  const r = await fetch(`${INDEXER}${path}`, { signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
  return r.json()
}
await check('indexer catches up', async () => {
  for (let i = 0; i < 120; i++) {
    const lag = (await get('/lag').catch(() => null)) as { indexed?: { number: number } } | null
    if (lag?.indexed && BigInt(lag.indexed.number) >= head) return `indexed block ${lag.indexed.number}`
    await new Promise((r) => setTimeout(r, 2_000))
  }
  throw new Error(`not past block ${head} after 4 minutes`)
})

type Row = { token: Record<string, string | number | boolean | null> }
type TradeRow = { trader: Address; isBuy: boolean; quoteAmount: string; tokenAmount: string; feeWei: string }
const lc = (a: string) => a.toLowerCase()
await check('token row', async () => {
  const { token: t } = (await get(`/tokens/${coin}`)) as Row
  const want = { symbol: 'FE2E', quote: lc(WETH), buyTaxRate: 3_000_000, sellTaxRate: 5_000_000, antiSnipeEnabled: true, antiSnipeStartRate: 99_000_000, antiSnipeWindow: 20 }
  const wrong = Object.entries(want).filter(([k, v]) => (typeof v === 'string' ? lc(String(t[k])) !== lc(v) : t[k] !== v))
  if (wrong.length) throw new Error(wrong.map(([k, v]) => `${k} ${t[k]} (want ${v})`).join('; '))
  return `FE2E, WETH quote, tax 3% / 5%, anti-snipe 99% over 20 s`
})
await check('trades', async () => {
  const trades = (await get(`/tokens/${coin}/trades`)) as TradeRow[]
  const of = (a: string, isBuy: boolean) => trades.filter((x) => lc(x.trader) === lc(a) && x.isBuy === isBuy)
  const problems: string[] = []
  if (trades.length !== 5) problems.push(`${trades.length} trades, want 5 (first buy, sniper, alice, bob, alice's sale)`)
  const ab = of(alice.account.address, true)[0]
  if (!ab || BigInt(ab.quoteAmount) !== aliceBuy) problems.push(`alice's buy: ${ab?.quoteAmount} paid, want ${aliceBuy}`)
  const bb = of(bob.account.address, true)[0]
  if (!bb || BigInt(bb.tokenAmount) !== wrapped) problems.push(`bob's private buy: ${bb?.tokenAmount} tokens, want ${wrapped} (booked to bob, not the router)`)
  const as = of(alice.account.address, false)[0]
  if (!as || BigInt(as.quoteAmount) !== saleEth) problems.push(`alice's sale: ${as?.quoteAmount} received, want ${saleEth}`)
  if (!of(creator.account.address, true).length) problems.push(`the first buy is not booked to the creator`)
  if (problems.length) throw new Error(problems.join('; '))
  return `5 trades; alice paid exactly 0.01 ETH, bob's buy booked to bob, the sale's ETH matches the payee's balance`
})
await check('holders', async () => {
  const holders = (await get(`/tokens/${coin}/holders`)) as { account: Address; balance: string }[]
  const problems: string[] = []
  for (const h of holders) {
    const real = await bal(coin, h.account)
    if (real !== BigInt(h.balance)) problems.push(`${h.account}: ${h.balance} indexed, ${real} on chain`)
  }
  const accounts = holders.map((h) => lc(h.account))
  for (const w of [creator, sniper, alice]) if (!accounts.includes(lc(w.account.address))) problems.push(`${w.account.address} missing`)
  if (accounts.includes(lc(d.incoCommonVault))) problems.push(`Inco's vault listed as a holder`)
  if (problems.length) throw new Error(problems.join('; '))
  return `${holders.length} holders, every balance equal to the chain, the vault not among them`
})
await check('private supply', async () => {
  const { token: t } = (await get(`/tokens/${coin}`)) as Row
  const vault = await bal(coin, d.incoCommonVault)
  if (BigInt(String(t.shieldedSupply)) !== vault) throw new Error(`${t.shieldedSupply} indexed, the vault holds ${vault}`)
  const events = (await get(`/tokens/${coin}/shield`)) as { kind: string; account: string; bought: boolean }[]
  const w = events.find((e) => e.kind === 'wrap')
  if (!w || lc(w.account) !== lc(bob.account.address) || !w.bought) throw new Error(`wrap event ${JSON.stringify(w)}`)
  return `${formatEther(vault)} tokens, equal to the vault; the wrap is bob's, marked as a buy`
})
await check('platform fees', async () => {
  const { token: t } = (await get(`/tokens/${coin}`)) as Row
  const indexed = BigInt(String(t.protocolFeesWei)) + BigInt(String(t.antiSnipeFeesWei))
  const owed = ((await launchClient.fees.get(coin, d.treasury)) as unknown as { claimableQuote: bigint }).claimableQuote
  const diff = indexed > owed ? indexed - owed : owed - indexed
  // the ledger rounds per swap; a few wei per trade is rounding, more is a wrong split
  if (diff > 10n) throw new Error(`indexed ${indexed}, Bankr's ledger owes ${owed}`)
  return `${formatEther(indexed)} WETH indexed for the platform, the ledger owes ${formatEther(owed)}`
})

console.log('\n== summary')
for (const [n, r] of results) console.log(`${n.padEnd(20)} ${r}`)
process.exit(results.some(([, r]) => r.startsWith('FAIL')) ? 1 : 0)
