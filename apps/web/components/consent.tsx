'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Button } from '@/components/ui/chatcn/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/chatcn/dialog'
import { IS_TESTNET } from '@/lib/config'
import { LEGAL_VERSION } from '@/lib/legal'
import { getScoped, setScoped } from '@/lib/storage'

// kept per chain (lib/storage.ts): accepting the test network's texts is not accepting another network's
const KEY = 'rdctd.consent'
const LEGAL_PATHS = ['/terms', '/privacy', '/disclosures', '/docs']

const POINTS = [
  'Tokens here are made by anyone. Nobody reviews them, and most go to zero.',
  'Every trade pays the token’s tax. The contracts are not independently audited.',
  'A private balance hides how much you hold. It does not hide your address or your trades.',
]

/**
 * One-time acceptance of the Terms, Privacy Policy and Risk Disclosures. Shown on the first visit and again only
 * when LEGAL_VERSION changes. The legal pages and the docs stay readable without it, so the texts can be read before
 * they are accepted. It cannot be dismissed: the site is not usable until it is answered.
 */
export function Consent() {
  const path = usePathname()
  const [needed, setNeeded] = useState(false)
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    let saved: string | null = null
    try {
      saved = getScoped(KEY)
    } catch {}
    if (saved === LEGAL_VERSION) return
    // A modal hides the rest of the page from assistive technology the moment it opens. Parts of the page that
    // stream in are still being hydrated right after load, and would then no longer match what the server sent:
    // open once the page has settled.
    const t = setTimeout(() => setNeeded(true), 600)
    return () => clearTimeout(t)
  }, [])

  function accept() {
    try {
      setScoped(KEY, LEGAL_VERSION)
    } catch {}
    setNeeded(false)
  }

  const link = 'text-chatcn-fg underline underline-offset-2'
  return (
    <Dialog open={needed && !LEGAL_PATHS.includes(path)} onOpenChange={() => {}} disablePointerDismissal>
      <DialogContent size="sm" showClose={false}>
        <DialogHeader>
          <DialogTitle>Before you start</DialogTitle>
          <DialogDescription>
            {IS_TESTNET ? 'This is a test network. Tokens and ETH here have no value: never pay anyone for them.' : 'Tokens here have real value, and you can lose all of it.'}
          </DialogDescription>
        </DialogHeader>
        {/* the header brings its own padding; the body matches it */}
        <div className="px-5 pt-4 pb-5">
          <ul className="text-chatcn-fg-muted chatcn-text-13 flex flex-col gap-2.5">
            {POINTS.map((p) => (
              <li key={p} className="flex gap-2.5">
                <span aria-hidden className="bg-chatcn-fg-subtle mt-[0.5rem] h-1 w-2.5 shrink-0 rounded-[1px]" />
                <span>{p}</span>
              </li>
            ))}
          </ul>
          <label className="bg-chatcn-inset rounded-chatcn-md chatcn-text-13 mt-5 flex cursor-pointer items-start gap-2.5 p-3">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="accent-chatcn-fg mt-0.5 size-4 shrink-0" />
            <span>
              I have read and accept the{' '}
              <Link href="/terms" className={link}>
                Terms of Use
              </Link>
              , the{' '}
              <Link href="/privacy" className={link}>
                Privacy Policy
              </Link>{' '}
              and the{' '}
              <Link href="/disclosures" className={link}>
                Risk Disclosures
              </Link>
              , and using this site is lawful where I am.
            </span>
          </label>
          <Button variant="solid" size="lg" className="mt-4 w-full" disabled={!checked} onClick={accept}>
            Continue
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
