import Link from 'next/link'
import { Wordmark } from './wordmark'

export function Footer() {
  return (
    <footer className="border-chatcn-border mt-20 border-t">
      <div className="text-chatcn-fg-subtle chatcn-text-13 mx-auto flex max-w-[84rem] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-6">
        <div className="flex items-center gap-4">
          <Wordmark className="text-chatcn-fg text-[0.9375rem]" />
          <span>Balances you keep private are encrypted. Addresses and trades are public.</span>
        </div>
        <nav aria-label="Legal" className="flex gap-4">
          <Link href="/docs" className="hover:text-chatcn-fg">What is private</Link>
          <Link href="/terms" className="hover:text-chatcn-fg">Terms</Link>
          <Link href="/privacy" className="hover:text-chatcn-fg">Privacy</Link>
          <Link href="/disclosures" className="hover:text-chatcn-fg">Disclosures</Link>
        </nav>
      </div>
    </footer>
  )
}
