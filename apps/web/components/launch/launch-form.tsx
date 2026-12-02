'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { useConnection, usePublicClient, useSwitchChain, useWaitForTransactionReceipt, useWriteContract } from 'wagmi'
import { concatHex, erc20Abi, maxUint256, pad, parseUnits, zeroAddress, zeroHash, type Address, type BaseError, type Hex } from 'viem'
import {
  buildLaunchParams,
  FeeMathError,
  fmtToken,
  LAUNCH_SUPPLY,
  launchFactoryAbi,
  mineCreatorSaltAsync,
  openingMarketCap,
  pct,
  previewTax,
  quoteIsCurrency0,
  REFERENCE_TAX_POLICY,
  TICK_SPACING,
  type LaunchParams,
  type MinedSalt,
  type TaxConfiguration,
} from '@rdctd/sdk'
import { Segmented } from '@/components/segmented'
import { TxButton } from '@/components/tx-button'
import { Button } from '@/components/ui/chatcn/button'
import { ProportionBar } from '@/components/ui/chatcn/chart'
import { Spinner } from '@/components/ui/chatcn/spinner'
import { catchUp } from '@/lib/catch-up'
import { CHAIN, DEPLOYED, DEPLOYMENT } from '@/lib/config'
import { connectDialog } from '@/lib/connect-store'
import { useFactoryState, useQuoteBalance } from '@/lib/hooks'
import { readImageSize } from '@/lib/imageSize'
import { inlineImage } from '@/lib/inline-image'
import { fmtCompact } from '@/lib/price'
import { fmtAmount, useQuotes, type QuoteInfo } from '@/lib/quote'
import { cn } from '@/lib/utils'

const STEPS = [
  { value: '0', label: '1 · Token' },
  { value: '1', label: '2 · Tax' },
  { value: '2', label: '3 · Review' },
] as const
type Step = (typeof STEPS)[number]['value']

/** Where the tax goes, as whole percents of it. Each preset is a common shape; the fields stay editable. */
const PRESETS = [
  { label: 'All to creator', creator: 100, holders: 0, burn: 0 },
  { label: 'Share with holders', creator: 50, holders: 50, burn: 0 },
  { label: 'Burn half', creator: 50, holders: 0, burn: 50 },
  { label: 'All to holders', creator: 0, holders: 100, burn: 0 },
] as const

const FEE_ERRORS: Record<string, string> = {
  InvalidTaxConfiguration: 'These tax settings are outside what the launchpad allows.',
  InvalidMinimumDividendHoldingRequirement: 'The minimum holding for the holders’ share is outside what the launchpad allows.',
  InvalidFeeSchedule: 'These tax settings are outside what the launchpad allows.',
  InvalidTaxBounds: 'These tax settings are outside what the launchpad allows.',
}

const bytes = (s: string) => new TextEncoder().encode(s).length
const num = (v: string) => (v.trim() === '' ? NaN : Number(v))
function parseSafe(v: string, decimals: number): bigint {
  try {
    return v.trim() ? parseUnits(v.trim(), decimals) : 0n
  } catch {
    return -1n
  }
}
const errText = (e: unknown) => (e instanceof FeeMathError ? (FEE_ERRORS[e.error] ?? e.message) : ((e as BaseError).shortMessage ?? (e as Error).message.split('\n')[0]!))

function Field({ label, hint, error, children, className }: { label: string; hint?: React.ReactNode; error?: string | null; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="chatcn-text-13 mb-1.5 block font-medium">{label}</span>
      {children}
      {error ? (
        <span role="alert" className="text-chatcn-red chatcn-text-12 mt-1.5 block">
          {error}
        </span>
      ) : (
        hint && <span className="text-chatcn-fg-subtle chatcn-text-12 mt-1.5 block">{hint}</span>
      )}
    </label>
  )
}

const inputCls =
  'bg-chatcn-inset rounded-chatcn-md focus-within:shadow-chatcn-input-focus placeholder:text-chatcn-fg-faint chatcn-text-14 h-10 w-full px-3 outline-none aria-[invalid=true]:shadow-[0_0_0_1px_var(--chatcn-red)]'

function Text({ suffix, className, ...props }: React.ComponentProps<'input'> & { suffix?: string }) {
  if (!suffix) return <input {...props} className={cn(inputCls, className)} />
  return (
    <span className={cn(inputCls, 'flex items-center gap-2', className)}>
      <input {...props} className="placeholder:text-chatcn-fg-faint min-w-0 flex-1 bg-transparent outline-none" />
      <span className="text-chatcn-fg-muted chatcn-text-13 shrink-0">{suffix}</span>
    </span>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="chatcn-text-13 flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-chatcn-fg-muted">{label}</span>
      <span className="rd-num min-w-0 truncate text-right">{children}</span>
    </div>
  )
}

/** A quote asset outside ETH and dollar stablecoins: its issuer may be able to pause or freeze it, which would stop
 *  every pool paired with it. */
const needsWarning = (q: QuoteInfo) => !q.isEth && q.priceKind !== 'usd' && q.priceKind !== 'eth'

export function LaunchForm() {
  const router = useRouter()
  const client = usePublicClient()
  const queryClient = useQueryClient()
  const { address, isConnected, chainId } = useConnection()
  const { switchChain, isPending: switching } = useSwitchChain()
  const wrongChain = isConnected && chainId !== CHAIN.id
  const [step, setStep] = useState<Step>('0')

  // token
  const [preview, setPreview] = useState<string | null>(null)
  const [imageUri, setImageUri] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [stored, setStored] = useState<'ipfs' | 'chain' | null>(null)
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')
  const [description, setDescription] = useState('')
  const [website, setWebsite] = useState('')
  const [x, setX] = useState('')

  // pair
  const quotes = useQuotes()
  const [quoteAddr, setQuoteAddr] = useState<Address>(zeroAddress)
  const quote: QuoteInfo = quotes.registered.find((q) => q.address.toLowerCase() === quoteAddr.toLowerCase()) ??
    quotes.registered[0] ?? { address: zeroAddress, symbol: 'ETH', decimals: 18, usd: 0, isEth: true, registered: false, startTickToken0Frame: 0 }

  // tax
  const [buyTax, setBuyTax] = useState('1')
  const [sellTax, setSellTax] = useState('1')
  const [shares, setShares] = useState({ creator: '100', holders: '0', burn: '0' })
  const [antiSnipe, setAntiSnipe] = useState(true)
  const [firstBuy, setFirstBuy] = useState('')

  const factory = useFactoryState()
  const policy = factory.taxPolicy ?? REFERENCE_TAX_POLICY
  const supply = factory.launchSupply ?? LAUNCH_SUPPLY
  const tickSpacing = factory.tickSpacing ?? TICK_SPACING
  const launchFee = factory.nativeLaunchFee ?? 0n
  const bounds = policy.taxFeeBounds
  const holdersOn = num(shares.holders) > 0

  const tax: TaxConfiguration | null = useMemo(() => {
    const vals = [buyTax, sellTax, shares.creator, shares.burn, shares.holders].map(num)
    if (vals.some((v) => !Number.isFinite(v) || v < 0)) return null
    return {
      buyTaxRate: pct(vals[0]!),
      sellTaxRate: pct(vals[1]!),
      creatorAllocationShare: pct(vals[2]!),
      burnAllocationShare: pct(vals[3]!),
      dividendAllocationShare: pct(vals[4]!),
      integratorAllocationShare: 0,
      // the smallest holding the launchpad allows: the widest set of holders earns
      minimumDividendHolding: vals[4]! > 0 ? policy.minimumDividendHoldingRequirement : 0n,
    }
  }, [buyTax, sellTax, shares, policy.minimumDividendHoldingRequirement])
  const sharesSum = [shares.creator, shares.holders, shares.burn].reduce((s, v) => s + (num(v) || 0), 0)
  const taxCheck = useMemo(() => {
    if (!tax) return { error: 'Enter a number in every field.' }
    try {
      return { preview: previewTax(tax, policy, { supply }) }
    } catch (e) {
      return { error: errText(e) }
    }
  }, [tax, policy, supply])

  // first buy: in the launch transaction itself, through the factory's adapter; the tokens go to the sender's wallet
  const adapter = factory.launchBuyAdapter !== zeroAddress ? factory.launchBuyAdapter : undefined
  const buyWei = adapter ? parseSafe(firstBuy, quote.decimals) : 0n
  const extra = buyWei > 0n ? buyWei : 0n
  const qb = useQuoteBalance(quote.address, address, adapter)
  const needsApproval = !quote.isEth && extra > 0n && qb.allowance < extra
  const tooMuch = quote.isEth ? !!address && qb.loaded && extra + launchFee > qb.balance : extra > 0n && extra > qb.balance

  const metadata = useMemo(
    () =>
      (
        [
          ['image', imageUri ?? ''],
          ['description', description.trim()],
          ['website', website.trim()],
          ['x', x.trim()],
        ] as const
      ).filter(([, v]) => v !== ''),
    [imageUri, description, website, x],
  )
  const nameOk = name.trim().length > 0 && bytes(name.trim()) <= 64
  const symbolOk = /^[A-Za-z0-9]{1,16}$/.test(symbol.trim())
  const websiteOk = website.trim() === '' || (/^https:\/\/\S+$/.test(website.trim()) && bytes(website.trim()) <= 200)
  const textOk = websiteOk && bytes(x.trim()) <= 200 && bytes(description) <= 1000
  const step1Ok = nameOk && symbolOk && textOk && !uploading
  const step2Ok = !!taxCheck.preview && Math.abs(sharesSum - 100) < 1e-9
  const ready = DEPLOYED && factory.loaded && factory.launchCreationEnabled

  // the address: mined in the browser so it ends in dc7d (salts are scoped to the sending wallet)
  const [mined, setMined] = useState<(MinedSalt & { key: string }) | null>(null)
  const [mining, setMining] = useState<number | null>(null)
  const [stage, setStage] = useState<'idle' | 'reading' | 'mining' | 'signing'>('idle')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  /** LaunchParams from the form, checked against the chain's settings as they are right now. */
  async function buildParams(sender: Address, salt: Hex): Promise<{ params: LaunchParams; fee: bigint }> {
    if (!client || !tax) throw new Error('Enter a number in every tax field.')
    const f = { address: DEPLOYMENT.factory, abi: launchFactoryAbi } as const
    const [configVersion, livePolicy, fee, enabled, liveSupply, liveQuote, block] = await Promise.all([
      client.readContract({ ...f, functionName: 'configVersion' }),
      client.readContract({ ...f, functionName: 'taxPolicy' }),
      client.readContract({ ...f, functionName: 'nativeLaunchFee' }),
      client.readContract({ ...f, functionName: 'launchCreationEnabled' }),
      client.readContract({ ...f, functionName: 'launchSupply' }),
      client.readContract({ ...f, functionName: 'quoteConfig', args: [quote.address] }),
      client.getBlock(),
    ])
    if (!enabled) throw new Error('Launching is paused right now.')
    // the opening price can be moved without a new config version: a launch must open at the price this form showed
    const [registered, , liveTick] = liveQuote
    if (!registered || Number(liveTick) !== quote.startTickToken0Frame) {
      queryClient.invalidateQueries({ queryKey: ['quotes'] })
      throw new Error('The opening price was just updated. Check the preview and launch again.')
    }
    // the same checks the factory runs, so a settings change surfaces here and not as a revert
    previewTax(tax, livePolicy, { supply: liveSupply })
    const params = buildLaunchParams({
      sender,
      name: name.trim(),
      symbol: symbol.trim(),
      creatorSalt: salt,
      quoteToken: quote.address,
      configVersion,
      // on the chain's clock, not this device's
      deadline: block.timestamp + 1_200n,
      tax,
      metadata,
      antiSnipeEnabled: antiSnipe && livePolicy.antiSnipeConfiguration.windowSeconds > 0,
    })
    return { params, fee }
  }

  async function mineFor(sender: Address, params: LaunchParams): Promise<MinedSalt> {
    const [initCodeHash, deployer] = await Promise.all([
      client!.readContract({ address: DEPLOYMENT.factory, abi: launchFactoryAbi, functionName: 'launchTokenInitCodeHash', args: [params] }),
      client!.readContract({ address: DEPLOYMENT.factory, abi: launchFactoryAbi, functionName: 'tokenDeployer' }),
    ])
    const key = `${sender}:${deployer}:${initCodeHash}`.toLowerCase()
    if (mined?.key === key) return mined
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setMining(0)
    try {
      const found = await mineCreatorSaltAsync({ creator: sender, deployer, initCodeHash, signal: ac.signal, batch: 2_048, maxIterations: 4_000_000, onProgress: setMining })
      if (!found) throw new Error('No address ending in dc7d was found. Try again.')
      setMined({ ...found, key })
      return found
    } finally {
      setMining(null)
    }
  }

  const { writeContract, data: hash, isPending, error: writeError, reset } = useWriteContract()
  const receipt = useWaitForTransactionReceipt({ hash, pollingInterval: 750 })
  const target = useRef<Address | null>(null)
  const launched = receipt.isSuccess && receipt.data?.status === 'success'
  useEffect(() => {
    if (!launched || !target.current) return
    catchUp(queryClient)
    router.push(`/token/${target.current}`)
  }, [launched, queryClient, router])

  const [submitError, setSubmitError] = useState<string | null>(null)
  async function launch() {
    if (!isConnected || !address) return connectDialog.set(true)
    if (wrongChain) return switchChain({ chainId: CHAIN.id })
    setSubmitError(null)
    reset()
    try {
      setStage('reading')
      const draft = await buildParams(address, zeroHash)
      setStage('mining')
      const salt = await mineFor(address, draft.params)
      // rebuilt with the salt and a fresh deadline (the token's init code covers neither)
      const { params, fee } = await buildParams(address, salt.creatorSalt)
      target.current = salt.token
      setStage('signing')
      const done = { onSettled: () => setStage('idle') }
      if (extra > 0n) {
        writeContract(
          {
            address: DEPLOYMENT.factory,
            abi: launchFactoryAbi,
            functionName: 'createLaunchAndBuy',
            // the buy runs in the same transaction as the launch, so nothing can trade in between: any minimum works
            args: [params, { fundingToken: quote.address, amountIn: extra, minAmountOut: 1n, routeData: concatHex([pad(address, { size: 32 }), pad('0x', { size: 32 })]) }],
            value: fee + (quote.isEth ? extra : 0n),
            chainId: CHAIN.id,
          },
          done,
        )
      } else {
        writeContract({ address: DEPLOYMENT.factory, abi: launchFactoryAbi, functionName: 'createLaunch', args: [params], value: fee, chainId: CHAIN.id }, done)
      }
    } catch (e) {
      setStage('idle')
      if ((e as Error).name !== 'AbortError') setSubmitError(errText(e))
    }
  }

  async function onFile(f: File | undefined) {
    if (!f) return
    setUploadError(null)
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(f.type)) return setUploadError('Use a PNG, JPG, GIF or WebP image.')
    if (f.size > 4 * 1024 * 1024) return setUploadError('The image must be 4 MB or smaller.')
    const dims = readImageSize(new Uint8Array(await f.slice(0, 256 * 1024).arrayBuffer()))
    if (dims && (dims.width > 4096 || dims.height > 4096)) return setUploadError('The image must be 4096×4096 px or smaller.')
    setPreview(URL.createObjectURL(f))
    setImageUri(null)
    setStored(null)
    setUploading(true)
    try {
      // IPFS when the site has a pinning key; otherwise the picture goes into the token's own metadata
      const form = new FormData()
      form.append('file', f)
      const res = await fetch('/api/upload', { method: 'POST', body: form })
      if (res.status === 503) {
        setImageUri(await inlineImage(f))
        setStored('chain')
        return
      }
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Upload failed')
      setImageUri(json.uri)
      setStored('ipfs')
    } catch (e) {
      setPreview(null)
      setUploadError((e as Error).message)
    } finally {
      setUploading(false)
    }
  }

  const tokenIs0 = mined && !quote.isEth ? !quoteIsCurrency0(quote.address, mined.token) : false
  const opening = openingMarketCap({ startTickToken0Frame: quote.startTickToken0Frame, tokenIsCurrency0: tokenIs0, supply, quoteDecimals: quote.decimals, quoteUsd: quote.usd || undefined, tickSpacing })
  const buy = taxCheck.preview?.buy.percent
  const sell = taxCheck.preview?.sell.percent
  const busy = stage !== 'idle' || isPending || receipt.isLoading
  const reverted = receipt.isError || (receipt.isSuccess && receipt.data?.status !== 'success')
  const failure = submitError ?? (writeError && !/reject|denied|cancel/i.test(errText(writeError)) ? errText(writeError) : null) ?? (reverted ? 'The launch reverted. Nothing was spent except gas.' : null)
  const pctText = (v: number) => `${Number(v.toFixed(2))}%`
  const split = (s: NonNullable<typeof buy>) =>
    [
      { label: 'Creator', value: s.creator },
      { label: 'Holders', value: s.dividend },
      { label: 'Burned', value: s.burn },
      { label: 'Protocol', value: s.protocol },
    ].filter((p) => p.value > 0)

  const launchLabel = !isConnected
    ? 'Connect wallet'
    : wrongChain
      ? `Switch to ${CHAIN.name.replace(' Preconf', '')}`
      : stage === 'reading'
        ? 'Checking settings…'
        : stage === 'mining'
          ? `Finding an address${mining ? ` · ${mining.toLocaleString('en-US')} tried` : '…'}`
          : isPending || stage === 'signing'
            ? 'Confirm in your wallet'
            : receipt.isLoading
              ? 'Launching…'
              : launched
                ? 'Launched'
                : tooMuch
                  ? `Not enough ${quote.symbol}`
                  : `Launch ${symbol.trim() || 'token'}`

  return (
    <div className="mx-auto grid max-w-[72rem] grid-cols-1 items-start gap-6 px-4 pt-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0">
        <h1 className="chatcn-text-32 font-semibold tracking-tight">Launch a token</h1>
        <p className="text-chatcn-fg-muted chatcn-text-15 mt-1.5 max-w-xl">
          The whole supply goes into a locked pool in one transaction. No presale, no allocation, and nobody can pull the liquidity, you included.
        </p>
        <Segmented className="mt-6 w-max" size="md" label="Step" value={step} onChange={setStep} items={STEPS.map((s) => ({ ...s, disabled: (s.value !== '0' && !step1Ok) || (s.value === '2' && !step2Ok) }))} />

        <div className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg mt-4 p-5">
          {step === '0' && (
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="flex items-center gap-4 sm:col-span-2">
                <span className="bg-chatcn-fill relative grid size-20 shrink-0 place-items-center overflow-hidden rounded-full">
                  {preview ? (
                    // the user's own file, shown from memory before it is pinned
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} alt="" className="size-full object-cover" />
                  ) : (
                    <span className="text-chatcn-fg-subtle chatcn-text-12">Image</span>
                  )}
                  {uploading && (
                    <span className="bg-chatcn-bg/70 absolute inset-0 grid place-items-center">
                      <Spinner />
                    </span>
                  )}
                </span>
                <div className="min-w-0">
                  <label className="inline-block">
                    <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="peer sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
                    <span className="bg-chatcn-card shadow-chatcn-xs hover:bg-chatcn-fill-hover rounded-chatcn-md chatcn-text-13 peer-focus-visible:shadow-chatcn-input-focus inline-flex h-8 cursor-pointer items-center px-3 font-medium">
                      {preview ? 'Replace image' : 'Upload image'}
                    </span>
                  </label>
                  <p className={cn('chatcn-text-12 mt-1.5', uploadError ? 'text-chatcn-red' : 'text-chatcn-fg-subtle')} role={uploadError ? 'alert' : undefined}>
                    {uploadError ??
                      (stored === 'ipfs'
                        ? 'Stored on IPFS.'
                        : stored === 'chain'
                          ? 'Stored in the token itself, as a 128 px picture. It needs no hosting and cannot go offline.'
                          : 'Optional. PNG, JPG, GIF or WebP, up to 4 MB.')}
                  </p>
                </div>
              </div>
              <Field label="Name" error={name && !nameOk ? 'Up to 64 bytes.' : null}>
                <Text value={name} onChange={(e) => setName(e.target.value)} placeholder="Dead Drop" aria-invalid={!!name && !nameOk} autoComplete="off" />
              </Field>
              <Field label="Symbol" error={symbol && !symbolOk ? 'Letters and digits only, up to 16.' : null}>
                <Text value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="DROP" aria-invalid={!!symbol && !symbolOk} autoComplete="off" />
              </Field>
              <Field label="Description" hint="Optional." className="sm:col-span-2" error={bytes(description) > 1000 ? 'Up to 1,000 bytes.' : null}>
                <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className={cn(inputCls, 'h-auto resize-y py-2.5')} />
              </Field>
              <Field label="Website" hint="Optional." error={!websiteOk ? 'An https:// address, up to 200 bytes.' : null}>
                <Text value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" aria-invalid={!websiteOk} inputMode="url" autoComplete="off" />
              </Field>
              <Field label="X" hint="Optional. A handle or a link.">
                <Text value={x} onChange={(e) => setX(e.target.value)} placeholder="@handle" autoComplete="off" />
              </Field>
              <div className="sm:col-span-2">
                <span className="chatcn-text-13 mb-1.5 block font-medium">Paired with</span>
                <Segmented className="w-max" label="Quote asset" value={quote.address} onChange={(v) => setQuoteAddr(v as Address)} items={(quotes.registered.length ? quotes.registered : [quote]).map((q) => ({ value: q.address, label: q.symbol }))} />
                <p className="text-chatcn-fg-subtle chatcn-text-12 mt-1.5">Buyers pay in this asset, and the tax is collected in it.</p>
                {needsWarning(quote) && (
                  <p role="note" className="bg-chatcn-amber-bg text-chatcn-amber rounded-chatcn-md chatcn-text-12 mt-3 px-3 py-2">
                    {quote.symbol} is issued by a third party that may be able to pause it or freeze balances. If that happens, a pool paired with it stops trading, and neither you nor this site can undo it.
                  </p>
                )}
              </div>
            </div>
          )}

          {step === '1' && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Buy tax" hint={`Between ${pctText(bounds.minimumBuyTaxRate / 1e6)} and ${pctText(bounds.maximumBuyTaxRate / 1e6)}.`}>
                <Text value={buyTax} onChange={(e) => setBuyTax(e.target.value.replace(',', '.'))} inputMode="decimal" suffix="%" />
              </Field>
              <Field label="Sell tax" hint={`Between ${pctText(bounds.minimumSellTaxRate / 1e6)} and ${pctText(bounds.maximumSellTaxRate / 1e6)}.`}>
                <Text value={sellTax} onChange={(e) => setSellTax(e.target.value.replace(',', '.'))} inputMode="decimal" suffix="%" />
              </Field>
              <div className="sm:col-span-2">
                <span className="chatcn-text-13 mb-1.5 block font-medium">Where the tax goes</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map((p) => (
                    <Button key={p.label} size="sm" variant="subtle" onClick={() => setShares({ creator: String(p.creator), holders: String(p.holders), burn: String(p.burn) })}>
                      {p.label}
                    </Button>
                  ))}
                </div>
                <div className="mt-3 grid grid-cols-3 gap-3">
                  {(['creator', 'holders', 'burn'] as const).map((k) => (
                    <Field key={k} label={k === 'creator' ? 'Creator' : k === 'holders' ? 'Holders' : 'Burned'}>
                      <Text value={shares[k]} onChange={(e) => setShares((s) => ({ ...s, [k]: e.target.value.replace(',', '.') }))} inputMode="decimal" suffix="%" />
                    </Field>
                  ))}
                </div>
                <p className={cn('chatcn-text-12 mt-2', taxCheck.error || Math.abs(sharesSum - 100) >= 1e-9 ? 'text-chatcn-red' : 'text-chatcn-fg-subtle')} role={taxCheck.error ? 'alert' : undefined}>
                  {Math.abs(sharesSum - 100) >= 1e-9
                    ? `The three shares add up to ${Number(sharesSum.toFixed(2))}%. They must add up to 100%.`
                    : (taxCheck.error ?? 'The protocol takes its part first (a tenth of the tax, at least 0.5% and at most 1% of the trade). These shares split the rest.')}
                </p>
                {holdersOn && (
                  <p className="text-chatcn-fg-muted chatcn-text-12 mt-2">
                    The holders’ share is paid to wallets holding at least {fmtToken(policy.minimumDividendHoldingRequirement, 0)} tokens in public. Tokens kept in a private balance do not earn it.
                  </p>
                )}
              </div>
              <label className="flex items-start gap-3 sm:col-span-2">
                <input type="checkbox" checked={antiSnipe} onChange={(e) => setAntiSnipe(e.target.checked)} className="accent-chatcn-fg mt-0.5 size-4" />
                <span>
                  <span className="chatcn-text-13 block font-medium">Opening protection</span>
                  <span className="text-chatcn-fg-subtle chatcn-text-12 block">
                    For the first {policy.antiSnipeConfiguration.windowSeconds} seconds, buys pay a fee that starts at {pctText(policy.antiSnipeConfiguration.startTotalFeeRate / 1e6)} and falls to your normal tax. It makes sniping the launch expensive. The extra goes to the protocol.
                  </span>
                </span>
              </label>
              {adapter && (
                <Field
                  label="Your first buy"
                  className="sm:col-span-2"
                  hint="Optional. Bought in the same transaction as the launch, before anyone else can trade, at the normal tax. The tokens go to your wallet."
                  error={buyWei < 0n ? 'Enter a valid amount.' : null}
                >
                  <Text value={firstBuy} onChange={(e) => setFirstBuy(e.target.value.replace(',', '.'))} inputMode="decimal" placeholder="0.0" suffix={quote.symbol} />
                </Field>
              )}
            </div>
          )}

          {step === '2' && (
            <div>
              <Row label="Name">{name.trim()}</Row>
              <Row label="Symbol">{symbol.trim()}</Row>
              <Row label="Paired with">{quote.symbol}</Row>
              <Row label="Supply">{fmtToken(supply, 0)}, all in the pool</Row>
              <Row label="Tax">
                {buy ? pctText(buy.total) : '—'} buy · {sell ? pctText(sell.total) : '—'} sell
              </Row>
              <Row label="Opening protection">{antiSnipe ? `On, ${policy.antiSnipeConfiguration.windowSeconds}s` : 'Off'}</Row>
              <Row label="Launch fee">{fmtAmount(launchFee, 18, 6)} ETH</Row>
              {extra > 0n && <Row label="Your first buy">{fmtAmount(extra, quote.decimals, 6)} {quote.symbol}</Row>}
              <Row label="Token address">{mined ? mined.token : 'Found when you launch; it will end in dc7d'}</Row>
              <p className="text-chatcn-fg-muted chatcn-text-13 border-chatcn-border mt-3 border-t pt-3">
                The name, symbol, supply and tax are permanent once the token is launched. The liquidity stays in the pool for good.
              </p>
              {!ready && DEPLOYED && factory.loaded && <p role="alert" className="text-chatcn-amber chatcn-text-13 mt-3">Launching is paused right now.</p>}
              {!DEPLOYED && <p role="alert" className="text-chatcn-amber chatcn-text-13 mt-3">The launchpad is not deployed on this network yet.</p>}
              {failure && (
                <p role="alert" className="text-chatcn-red chatcn-text-13 mt-3 break-words">
                  {failure}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <Button variant="ghost" size="lg" disabled={step === '0' || busy} onClick={() => setStep(String(Number(step) - 1) as Step)}>
            Back
          </Button>
          {step !== '2' ? (
            <Button variant="solid" size="lg" className="px-5" disabled={step === '0' ? !step1Ok : !step2Ok} onClick={() => setStep(String(Number(step) + 1) as Step)}>
              Continue
            </Button>
          ) : needsApproval && isConnected && !wrongChain ? (
            <TxButton className="w-56" label={`Approve ${quote.symbol}`} onSuccess={() => qb.refetch()} request={() => ({ address: quote.address, abi: erc20Abi, functionName: 'approve', args: [adapter!, maxUint256] })} />
          ) : (
            <Button variant="solid" size="lg" className="min-w-56 px-5" disabled={(isConnected && !wrongChain && (!ready || !step1Ok || !step2Ok || tooMuch || buyWei < 0n)) || busy || switching || launched} onClick={launch}>
              {busy && <Spinner />}
              {launchLabel}
            </Button>
          )}
        </div>
      </div>

      {/* what the form adds up to, live */}
      <aside aria-label="Preview" className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg p-5 lg:sticky lg:top-[4.5rem]">
        <div className="flex items-center gap-3">
          <span className="bg-chatcn-fill text-chatcn-fg-muted grid size-11 shrink-0 place-items-center overflow-hidden rounded-full text-[0.6875rem] font-semibold">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="" className="size-full object-cover" />
            ) : (
              (symbol.trim() || '?').slice(0, 2)
            )}
          </span>
          <div className="min-w-0">
            <div className="chatcn-text-16 truncate font-medium">{name.trim() || 'Your token'}</div>
            <div className="rd-num text-chatcn-fg-muted chatcn-text-13">{symbol.trim() || 'SYMBOL'} · {quote.symbol} pair</div>
          </div>
        </div>
        <div className="border-chatcn-border mt-4 border-t pt-3">
          <Row label="Opens at a market cap of">{opening.marketCapUsd ? fmtCompact(opening.marketCapUsd) : `${fmtCompact(opening.marketCapInQuote, '')} ${quote.symbol}`}</Row>
          <Row label="Supply in the pool">100%</Row>
          <Row label="Address ends in">dc7d</Row>
        </div>
        {buy && sell && (
          <div className="border-chatcn-border mt-3 border-t pt-4">
            <div className="chatcn-text-13 mb-2 flex items-baseline justify-between">
              <span className="font-medium">Of every 1 {quote.symbol} bought</span>
              <span className="rd-num">{Number((buy.total / 100).toPrecision(4))} {quote.symbol} tax</span>
            </div>
            <ProportionBar items={split(buy)} format={(v) => pctText(v)} />
            <div className="chatcn-text-13 mt-5 mb-2 flex items-baseline justify-between">
              <span className="font-medium">Of every 1 {quote.symbol} sold</span>
              <span className="rd-num">{Number((sell.total / 100).toPrecision(4))} {quote.symbol} tax</span>
            </div>
            <ProportionBar items={split(sell)} format={(v) => pctText(v)} />
          </div>
        )}
      </aside>
    </div>
  )
}
