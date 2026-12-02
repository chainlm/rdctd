'use client'

import { useState } from 'react'
import type { TokenMetaRow } from '@/lib/api'
import { gatewayUrl } from '@/lib/metadata'
import { tokenMeta } from '@/lib/token'
import { cn } from '@/lib/utils'

/** The token's picture. Without one (or when it fails to load) the first letters of the symbol on a quiet fill. */
export function TokenLogo({ token, className }: { token: Pick<TokenMetaRow, 'metadata' | 'symbol'>; className?: string }) {
  const [failed, setFailed] = useState(false)
  const image = tokenMeta(token).image
  const src = image && !failed ? gatewayUrl(image) : null
  return (
    <span className={cn('bg-chatcn-fill text-chatcn-fg-muted relative inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full', className)}>
      {src ? (
        // creator-supplied image from the IPFS gateway: sizes vary, so a plain img with object-cover
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
      ) : (
        <span aria-hidden className="text-[0.625rem] font-semibold tracking-wide">{token.symbol.slice(0, 2).toUpperCase()}</span>
      )}
    </span>
  )
}
