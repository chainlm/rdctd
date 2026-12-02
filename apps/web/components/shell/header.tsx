'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { buttonVariants } from '@/components/ui/chatcn/button'
import { CHAIN, IS_TESTNET } from '@/lib/config'
import { cn } from '@/lib/utils'
import { Connect } from './connect'
import { TokenSearch } from './token-search'
import { ThemeToggle } from './theme-toggle'
import { Wordmark } from './wordmark'

export const NAV = [
  { href: '/', label: 'Tokens' },
  { href: '/launch', label: 'Launch' },
  { href: '/activity', label: 'Activity' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/docs', label: 'Docs' },
  { href: '/profile', label: 'Profile' },
] as const

const isActive = (path: string, href: string) => (href === '/' ? path === '/' || path.startsWith('/token/') : path === href || path.startsWith(`${href}/`))

function NavList({ className, path }: { className?: string; path: string | null }) {
  return (
    <nav aria-label="Main" className={className}>
      <ul className="flex items-center gap-0.5">
        {NAV.map((n) => {
          const on = path !== null && isActive(path, n.href)
          return (
            <li key={n.href}>
              <Link
                href={n.href}
                aria-current={on ? 'page' : undefined}
                className={cn(buttonVariants({ variant: 'ghost', size: 'md' }), 'whitespace-nowrap', on && 'bg-chatcn-fill text-chatcn-fg')}
              >
                {n.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

function NavOnPath({ className }: { className?: string }) {
  return <NavList className={className} path={usePathname()} />
}

/** The links are part of every page's static shell; which one is marked comes from the address, which a page with a
 *  dynamic segment only knows at request time. So the mark streams in and the links never wait for it. */
function Nav({ className }: { className?: string }) {
  return (
    <Suspense fallback={<NavList className={className} path={null} />}>
      <NavOnPath className={className} />
    </Suspense>
  )
}

export function Header() {
  return (
    <header className="border-chatcn-border bg-chatcn-bg/85 sticky top-0 z-40 border-b backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[84rem] items-center gap-3 px-4">
        <Link href="/" className="chatcn-focus rounded-chatcn-sm mr-2 flex items-center" aria-label="Rdctd, home">
          <Wordmark />
        </Link>
        <Nav className="hidden md:block" />
        <div className="ml-auto flex items-center gap-1.5">
          <span className="border-chatcn-border text-chatcn-fg-muted chatcn-text-12 hidden h-7 items-center gap-1.5 rounded-full border px-2.5 whitespace-nowrap lg:inline-flex" title={IS_TESTNET ? 'Test network: tokens here have no value' : undefined}>
            <span aria-hidden className={cn('size-1.5 rounded-full', IS_TESTNET ? 'bg-chatcn-amber' : 'bg-chatcn-blue')} />
            {CHAIN.name.replace(' Preconf', '')}
          </span>
          <TokenSearch />
          <ThemeToggle />
          <Connect />
        </div>
      </div>
      <div className="border-chatcn-border overflow-x-auto border-t px-2 py-1 [scrollbar-width:none] md:hidden">
        <Nav />
      </div>
    </header>
  )
}
