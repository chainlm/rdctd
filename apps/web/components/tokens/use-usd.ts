'use client'

import { useEthUsd } from '@/lib/hooks'
import type { TokenRow } from '@/lib/api'
import { toNum } from '@/lib/format'
import { circulating } from '@/lib/token'

/** Dollar figures of a token row. The indexer keeps ETH equivalents for every quote asset, so one ETH/USD price
 *  turns them all into dollars. Zero while the price is unknown (callers show a dash). */
export function useUsd() {
  const ethUsd = useEthUsd()
  return {
    ethUsd,
    ofEth: (wei: string | bigint) => toNum(wei) * ethUsd,
    mcap: (t: Pick<TokenRow, 'marketCapEthWei'>) => toNum(t.marketCapEthWei) * ethUsd,
    price: (t: Pick<TokenRow, 'marketCapEthWei' | 'supply' | 'burned'>) => {
      const circ = toNum(circulating(t))
      return circ ? (toNum(t.marketCapEthWei) * ethUsd) / circ : 0
    },
  }
}
