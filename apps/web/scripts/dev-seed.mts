// Fills a local fork (scripts/dev-fork.sh) with a few launches and trades, so the site has something to show.
// Never run against a real network: it funds its wallets with anvil_setBalance, which only a local node accepts.
//   RPC_URL=http://127.0.0.1:8591 node --experimental-strip-types scripts/dev-seed.mts
import { createPublicClient, createTestClient, createWalletClient, erc20Abi, http, parseEther, zeroAddress, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import {
  buildLaunchParams,
  buyAndShieldCall,
  getLaunchpadDeployment,
  launchFactoryAbi,
  launchPoolKey,
  mineCreatorSalt,
  pct,
  shieldCall,
  swapRouterAbi,
} from '@rdctd/sdk'

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8591'
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error('dev-seed only runs against a local node')
const d = getLaunchpadDeployment(baseSepolia.id)
if (!d) throw new Error('no local deployment: run scripts/dev-fork.sh first')

const transport = http(RPC)
const pub = createPublicClient({ chain: baseSepolia, transport })
const test = createTestClient({ chain: baseSepolia, transport, mode: 'anvil' })
const wallet = () => {
  const account = privateKeyToAccount(generatePrivateKey())
  return createWalletClient({ chain: baseSepolia, transport, account })
}
const fund = (a: Address) => test.setBalance({ address: a, value: parseEther('50') })
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash })
const share = (percent: number) => percent * 1_000_000

const LAUNCHES = [
  { name: 'Black Marker', symbol: 'MARKER', buy: 1, sell: 1, creator: 100, burn: 0, dividend: 0, description: 'The pen that does the redacting.' },
  { name: 'Need To Know', symbol: 'NTK', buy: 3, sell: 5, creator: 50, burn: 0, dividend: 50, description: 'Half the tax goes to whoever holds in the open.' },
  { name: 'Paper Trail', symbol: 'TRAIL', buy: 2, sell: 2, creator: 40, burn: 60, dividend: 0, description: 'Mostly burned.' },
  { name: 'Classified', symbol: 'CLSFD', buy: 5, sell: 10, creator: 100, burn: 0, dividend: 0, description: 'High tax on the way out.' },
  { name: 'Dead Drop', symbol: 'DROP', buy: 1, sell: 2, creator: 0, burn: 0, dividend: 100, description: 'Everything to holders.' },
]

const fee = await pub.readContract({ address: d.factory, abi: launchFactoryAbi, functionName: 'nativeLaunchFee' })
const traders = [wallet(), wallet(), wallet(), wallet()]
for (const t of traders) await fund(t.account.address)

const tokens: Address[] = [d.genesis]
for (const l of LAUNCHES) {
  const creator = wallet()
  await fund(creator.account.address)
  const configVersion = await pub.readContract({ address: d.factory, abi: launchFactoryAbi, functionName: 'configVersion' })
  const base = {
    sender: creator.account.address,
    name: l.name,
    symbol: l.symbol,
    configVersion,
    deadline: (await pub.getBlock()).timestamp + 3600n,
    tax: {
      buyTaxRate: pct(l.buy),
      sellTaxRate: pct(l.sell),
      creatorAllocationShare: share(l.creator),
      burnAllocationShare: share(l.burn),
      dividendAllocationShare: share(l.dividend),
      integratorAllocationShare: 0,
      minimumDividendHolding: l.dividend ? 10n ** 22n : 0n,
    },
    metadata: { description: l.description },
    antiSnipeEnabled: false,
  }
  const draft = buildLaunchParams({ ...base, creatorSalt: `0x${'00'.repeat(32)}` })
  const initCodeHash = await pub.readContract({ address: d.factory, abi: launchFactoryAbi, functionName: 'launchTokenInitCodeHash', args: [draft] })
  const mined = mineCreatorSalt({ creator: creator.account.address, deployer: d.tokenDeployer, initCodeHash })
  if (!mined) throw new Error(`no salt for ${l.symbol}`)
  const params = buildLaunchParams({ ...base, creatorSalt: mined.creatorSalt })
  await wait(await creator.writeContract({ address: d.factory, abi: launchFactoryAbi, functionName: 'createLaunch', args: [params], value: fee }))
  tokens.push(mined.token)
  console.log(`launched ${l.symbol} ${mined.token}`)
}

// a few rounds of trades: buys, buys straight into a redacted balance, sells, and a wrap of a public balance
let n = 0
for (let round = 0; round < 3; round++) {
  for (const token of tokens) {
    const t = traders[n++ % traders.length]!
    const deadline = (await pub.getBlock()).timestamp + 3600n
    const amountIn = parseEther((0.01 + ((n * 7) % 9) / 100).toFixed(2))
    if (n % 3 === 0) {
      const call = buyAndShieldCall(d, { token, amountIn, amountOutMinimum: 1n, recipient: t.account.address, deadline })
      await wait(await t.writeContract(call))
      continue
    }
    const key = launchPoolKey(token, zeroAddress, d.hook)
    await wait(
      await t.writeContract({
        address: d.swapRouter,
        abi: swapRouterAbi,
        functionName: 'swapExactInputSingle',
        args: [{ poolKey: key, zeroForOne: true, amountIn, amountOutMinimum: 1n, recipient: t.account.address, deadline, hookData: '0x' }],
        value: amountIn,
      }),
    )
    const held = await pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [t.account.address] })
    if (n % 4 === 1 && held > 0n) {
      const part = held / 3n
      await wait(await t.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [d.swapRouter, part] }))
      await wait(
        await t.writeContract({
          address: d.swapRouter,
          abi: swapRouterAbi,
          functionName: 'swapExactInputSingle',
          args: [{ poolKey: key, zeroForOne: false, amountIn: part, amountOutMinimum: 1n, recipient: t.account.address, deadline, hookData: '0x' }],
        }),
      )
    } else if (n % 5 === 2 && held > 0n) {
      const part = held / 2n
      await wait(await t.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [d.shieldRouter, part] }))
      await wait(await t.writeContract(shieldCall(d, { token, amount: part, recipient: t.account.address })))
    }
  }
  await test.increaseTime({ seconds: 900 })
  await test.mine({ blocks: 1 })
}
console.log(`seeded ${tokens.length} tokens, ${n} rounds of trades`)
