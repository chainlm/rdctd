// Config -> keeper settings, shared by the service (main.ts) and the read-only plan (plan.ts).
import { NATIVE_QUOTE } from '@ballast/sdk'
import { zeroAddress, type Address } from 'viem'
import type { Config, QuoteSelector } from './config.ts'
import type { KeeperSettings } from './keeper.ts'

/** ETH -> 0x0, WETH -> the deployment's WETH (none: dropped), an address as is (lowercase). */
export function resolveSelectors(sel: QuoteSelector[], weth: Address | undefined): Address[] {
  const out: Address[] = []
  for (const s of sel) {
    if (s === 'ETH') out.push(NATIVE_QUOTE as Address)
    else if (s === 'WETH') {
      if (weth && weth !== zeroAddress) out.push(weth.toLowerCase() as Address)
    } else out.push(s.toLowerCase() as Address)
  }
  return [...new Set(out)]
}

export function keeperSettings(cfg: Config, weth: Address | undefined): KeeperSettings {
  const base = [{ address: NATIVE_QUOTE as Address, name: 'ETH' }]
  if (weth && weth !== zeroAddress) base.push({ address: weth.toLowerCase() as Address, name: 'WETH' })
  return {
    base,
    only: cfg.quotes === 'all' ? undefined : resolveSelectors(cfg.quotes, weth),
    skip: resolveSelectors(cfg.skipQuotes, weth),
    overrides: cfg.overrides,
    policy: cfg.policy,
    dryRun: cfg.dryRun,
    minBalanceWei: cfg.minBalanceWei,
    alertCooldownMs: cfg.alertCooldownS * 1000,
    intervalMs: cfg.intervalS * 1000,
  }
}
