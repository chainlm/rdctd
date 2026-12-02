// A small end-to-end run on the live test network with the project's own wallet: a public buy, a buy straight into
// a private balance, reading that balance, a private send, an unwrap and a sell. Each step prints what happened;
// a step that fails says so and the run goes on, so one broken path does not hide the others.
//   node --env-file=../../.env --experimental-strip-types scripts/live-smoke.mts
// Spends about 0.001 test ETH. Refuses any network but Base Sepolia.
import { createPublicClient, createWalletClient, erc20Abi, formatEther, http, parseEther, zeroAddress, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import { buyAndShieldCall, confidentialTokenAbi, fmtToken, getLaunchpadDeployment, launchPoolKey, swapRouterAbi, wrapperFactoryAbi } from '@rdctd/sdk'

const key = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!key) throw new Error('DEPLOYER_PRIVATE_KEY is not set (run with --env-file=../../.env)')
const d = getLaunchpadDeployment(baseSepolia.id)
if (!d) throw new Error('no Base Sepolia deployment')
const other = process.env.PRICE_UPDATER_ADDRESS as Address | undefined

const transport = http(process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org')
const account = privateKeyToAccount(key)
const pub = createPublicClient({ chain: baseSepolia, transport })
const wallet = createWalletClient({ chain: baseSepolia, transport, account })
const token = d.genesis
const poolKey = launchPoolKey(token, zeroAddress, d.hook)
const deadline = async () => (await pub.getBlock()).timestamp + 600n
const wait = async (hash: Hex) => {
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`reverted: ${hash}`)
  return r
}
const results: [string, string][] = []
async function step(name: string, f: () => Promise<string>) {
  try {
    const out = await f()
    results.push([name, `ok    ${out}`])
  } catch (e) {
    results.push([name, `FAIL  ${((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).split('\n')[0]!.slice(0, 220)}`])
  }
  console.log(`${name}: ${results.at(-1)![1]}`)
}
const balanceOf = (a: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [a] })

console.log(`wallet ${account.address}, ${formatEther(await pub.getBalance({ address: account.address }))} ETH`)

await step('public buy', async () => {
  const amountIn = parseEther('0.0003')
  const before = await balanceOf(account.address)
  const r = await wait(
    await wallet.writeContract({
      address: d.swapRouter,
      abi: swapRouterAbi,
      functionName: 'swapExactInputSingle',
      args: [{ poolKey, zeroForOne: true, amountIn, amountOutMinimum: 1n, recipient: account.address, deadline: await deadline(), hookData: '0x' }],
      value: amountIn,
    }),
  )
  return `+${fmtToken((await balanceOf(account.address)) - before)} GENESIS in the wallet, tx ${r.transactionHash}`
})

await step('private buy', async () => {
  const vaultBefore = await balanceOf(d.incoCommonVault)
  const publicBefore = await balanceOf(account.address)
  const r = await wait(await wallet.writeContract(buyAndShieldCall(d, { token, amountIn: parseEther('0.0003'), amountOutMinimum: 1n, recipient: account.address, deadline: await deadline() })))
  const moved = (await balanceOf(d.incoCommonVault)) - vaultBefore
  if ((await balanceOf(account.address)) !== publicBefore) throw new Error('the public balance changed')
  return `${fmtToken(moved)} GENESIS went to the vault, public balance untouched, tx ${r.transactionHash}`
})

const wrapper = await pub.readContract({ address: d.incoWrapperFactory, abi: wrapperFactoryAbi, functionName: 'getWrapper', args: [token] })
console.log(`wrapper ${wrapper}`)
const handle = wrapper === zeroAddress ? null : await pub.readContract({ address: wrapper, abi: confidentialTokenAbi, functionName: 'confidentialBalanceOf', args: [account.address] })
console.log(`encrypted balance handle ${handle}`)

// the confidential-compute side, through the vendor's client exactly as the site uses it (apps/web/lib/confidential.ts)
const { CTokenClient } = await import('@inco/ctoken')
const inco = new CTokenClient({ network: 'baseSepolia', publicClient: pub as never, walletClient: wallet as never, contracts: { wrapperFactory: d.incoWrapperFactory, vault: d.incoCommonVault } })
let priv = 0n

await step('read private balance', async () => {
  priv = (await inco.balanceExact({ token })).raw
  if (priv === 0n) throw new Error('decrypted to 0')
  return `${fmtToken(priv)} GENESIS`
})

if (other) {
  await step('private send', async () => {
    const amount = priv / 10n
    const { hash } = await inco.confidentialSend({ token, to: other, amount })
    const after = (await inco.balanceExact({ token })).raw
    if (priv - after !== amount) throw new Error(`balance moved by ${fmtToken(priv - after)}, expected ${fmtToken(amount)}`)
    priv = after
    return `${fmtToken(amount)} GENESIS to ${other}, sender's balance now ${fmtToken(after)}, tx ${hash}`
  })
}

await step('make public (unwrap)', async () => {
  const amount = priv / 2n
  const before = await balanceOf(account.address)
  const { hash } = await inco.withdraw({ token, amount })
  const got = (await balanceOf(account.address)) - before
  if (got !== amount) throw new Error(`wallet received ${fmtToken(got)}, expected ${fmtToken(amount)}`)
  return `${fmtToken(amount)} GENESIS back in the wallet, tx ${hash}`
})

await step('sell', async () => {
  const amountIn = (await balanceOf(account.address)) / 2n
  await wait(await wallet.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [d.swapRouter, amountIn] }))
  const ethBefore = await pub.getBalance({ address: account.address })
  const r = await wait(
    await wallet.writeContract({
      address: d.swapRouter,
      abi: swapRouterAbi,
      functionName: 'swapExactInputSingle',
      args: [{ poolKey, zeroForOne: false, amountIn, amountOutMinimum: 1n, recipient: account.address, deadline: await deadline(), hookData: '0x' }],
    }),
  )
  return `${fmtToken(amountIn)} GENESIS sold, wallet ETH ${formatEther((await pub.getBalance({ address: account.address })) - ethBefore)} after gas, tx ${r.transactionHash}`
})

console.log('\n== summary')
for (const [name, out] of results) console.log(`${name.padEnd(22)} ${out}`)
console.log(`wallet now ${formatEther(await pub.getBalance({ address: account.address }))} ETH`)
process.exit(results.some(([, o]) => o.startsWith('FAIL')) ? 1 : 0)
