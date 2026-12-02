'use client'

import { useDeferredValue, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CommandPalette, CommandPaletteTrigger, type CommandPaletteItem } from '@/components/ui/chatcn/command-palette'
import { useTokens } from '@/lib/hooks'
import { NAV } from './header'

/** ⌘K: find a token by name, symbol or address (the indexer searches), or jump to a page. */
export function TokenSearch() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query.trim())
  const tokens = useTokens(q ? 'volume' : 'active', q, undefined, { limit: 8, offset: 0 })
  const go = (href: string) => () => router.push(href)
  const items: CommandPaletteItem[] = [
    ...(tokens.data ?? []).map((t) => ({
      id: t.id,
      label: t.name,
      group: 'tokens',
      hint: `$${t.symbol}`,
      keywords: `${t.symbol} ${t.id}`,
      onSelect: go(`/token/${t.id}`),
    })),
    ...NAV.map((n) => ({ id: `nav:${n.href}`, label: n.label, group: 'pages', onSelect: go(n.href) })),
  ]
  return (
    <>
      <CommandPaletteTrigger onClick={() => setOpen(true)} className="hidden sm:inline-flex">
        Search tokens
      </CommandPaletteTrigger>
      <CommandPalette
        items={items}
        groups={[
          { id: 'tokens', label: 'Tokens' },
          { id: 'pages', label: 'Pages' },
        ]}
        open={open}
        onOpenChange={setOpen}
        query={query}
        onQueryChange={setQuery}
        // tokens are already filtered by the indexer; pages are few enough to always list
        filter={false}
        loading={tokens.isFetching && !!q}
        placeholder="Search by name, symbol or address"
        label="Search tokens"
      />
    </>
  )
}
