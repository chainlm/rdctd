import { Suspense } from 'react'
import type { Metadata } from 'next'
import { TokenView } from '@/components/token/token-view'

export const metadata: Metadata = { title: 'Token' }

// The address is only known at request time, so the view (which reads it) streams in under the static shell.
export default function Page() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-[84rem] px-4 pt-6" aria-busy />}>
      <TokenView />
    </Suspense>
  )
}
