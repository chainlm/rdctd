import type { Metadata } from 'next'
import Link from 'next/link'
import { Wordmark } from '@/components/shell/wordmark'

export const metadata: Metadata = {
  title: 'Rdctd',
  description: 'Launch tokens on Base. Keep what you hold private. Coming soon.',
}

/** What every page shows while the site is closed (COMING_SOON in lib/config.ts). */
export default function Page() {
  return (
    <section className="mx-auto flex min-h-[100svh] max-w-xl flex-col items-center justify-center px-4 text-center">
      <Wordmark className="chatcn-text-20" />
      <h1 className="chatcn-text-32 mt-10 font-semibold tracking-tight">Coming soon</h1>
      <p className="text-chatcn-fg-muted chatcn-text-15 mt-3 text-balance">
        Launch tokens on Base, trade them in the open, and keep what you hold private. The test network is
        closed while we get ready for the real one.
      </p>
      <nav className="text-chatcn-fg-muted chatcn-text-13 mt-12 flex gap-5">
        <Link href="/terms" className="hover:text-chatcn-fg">
          Terms
        </Link>
        <Link href="/privacy" className="hover:text-chatcn-fg">
          Privacy
        </Link>
        <Link href="/disclosures" className="hover:text-chatcn-fg">
          Disclosures
        </Link>
      </nav>
    </section>
  )
}
