'use client'

import { useEffect, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WagmiProvider } from 'wagmi'
import { TooltipProvider } from '@/components/ui/chatcn/tooltip'
import { startLive } from '@/lib/live'
import { wagmiConfig } from '@/lib/wagmi'

let browserQueryClient: QueryClient | undefined

function getQueryClient() {
  // a new client per server render, one for the life of the tab
  const make = () => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: false } } })
  if (typeof window === 'undefined') return make()
  browserQueryClient ??= make()
  return browserQueryClient
}

/** One live stream per tab (lib/live.ts): the indexer says which rows moved, the matching queries refetch. */
function Live({ client }: { client: QueryClient }) {
  useEffect(() => startLive(client), [client])
  return null
}

export function Providers({ children }: { children: ReactNode }) {
  const client = getQueryClient()
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={client}>
        <Live client={client} />
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
