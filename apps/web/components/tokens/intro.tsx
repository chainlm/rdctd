'use client'

import Link from 'next/link'
import DecryptedText from '@/components/reactbits/DecryptedText'
import LetterGlitch from '@/components/reactbits/LetterGlitch'
import { useIsDark } from '@/components/shell/theme-toggle'
import { buttonVariants } from '@/components/ui/chatcn/button'
import { StatCard, StatCardGroup } from '@/components/ui/chatcn/stat-card'
import { useStats } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { useUsd } from './use-usd'

/** The opening: what this is in one sentence, over a field of characters that never settles into anything readable,
 *  and the three figures that say whether anyone is here. */
export function Intro() {
  const stats = useStats()
  const usd = useUsd()
  const dark = useIsDark()
  const s = stats.data
  const loading = stats.isPending
  return (
    <section className="mx-auto max-w-[84rem] px-4 pt-4">
      <div className="shadow-chatcn-border bg-chatcn-card rounded-chatcn-xl relative isolate overflow-hidden">
        <div aria-hidden className="absolute inset-0 -z-10">
          <LetterGlitch
            key={dark ? 'dark' : 'light'}
            glitchColors={dark ? ['#4a4a4a', '#8c8c8c', '#f5f5f5'] : ['#b4b4b4', '#7a7a7a', '#0a0a0a']}
            baseColor={dark ? '#3a3a3a' : '#c4c4c4'}
            density={1}
            baseOpacity={0.55}
            characters="0123456789ABCDEFx$%#"
            fontSize={14}
            glitchAmount={0.8}
            speed={0.6}
            edgeFade={0.15}
            interactive
          />
        </div>
        {/* keeps the copy readable over the field */}
        <div aria-hidden className="from-chatcn-card via-chatcn-card/90 pointer-events-none absolute inset-0 -z-10 bg-gradient-to-r via-35% to-transparent to-75%" />
        <div className="max-w-2xl px-6 py-14 sm:px-10 sm:py-20">
          <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-[-0.04em] text-balance sm:text-[3.5rem]">
            Trade in public.
            <br />
            <span className="text-chatcn-fg-subtle">Hold in</span>{' '}
            <DecryptedText text="private." animateOn="view" sequential speed={55} maxIterations={18} characters="0123456789#$%&" encryptedClassName="text-chatcn-fg-faint" />
          </h1>
          <p className="text-chatcn-fg-muted chatcn-text-16 mt-5 max-w-lg">
            Launch and trade tokens in open, locked pools on Base. Then keep what you hold out of sight: your balance is encrypted, and only you can read it.
          </p>
          <div className="mt-7 flex flex-wrap gap-2">
            <Link href="/launch" className={cn(buttonVariants({ variant: 'solid', size: 'lg' }), 'px-4')}>
              Launch a token
            </Link>
            <Link href="/docs" className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'px-4')}>
              How privacy works
            </Link>
          </div>
        </div>
      </div>
      <StatCardGroup className="mt-4">
        <StatCard label="Tokens launched" value={s?.tokenCount ?? null} format="number" loading={loading} />
        <StatCard label="Volume, all time" value={s && usd.ethUsd ? usd.ofEth(s.volumeWei) : null} format="currency" loading={loading} />
        <StatCard label="Trades" value={s?.tradeCount ?? null} format="number" loading={loading} />
        <StatCard label="Traders" value={s?.traderCount ?? null} format="number" loading={loading} />
      </StatCardGroup>
    </section>
  )
}
