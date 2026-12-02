import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = { title: 'Not available', robots: { index: false } }

export default function Page() {
  return (
    <section className="mx-auto max-w-xl px-4 py-28 text-center">
      <h1 className="chatcn-text-24 font-semibold tracking-tight">Not available in your country</h1>
      <p className="text-chatcn-fg-muted chatcn-text-15 mt-2">
        This site is not offered where you appear to be. The contracts are public and do not depend on it. The{' '}
        <Link href="/terms" className="text-chatcn-fg underline underline-offset-4">
          Terms of Use
        </Link>{' '}
        say who may use the site.
      </p>
    </section>
  )
}
