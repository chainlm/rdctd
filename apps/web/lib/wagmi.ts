import { createConfig, fallback, http } from 'wagmi'
import { baseAccount, injected, walletConnect } from 'wagmi/connectors'
import { CHAIN, RPC_FALLBACKS, RPC_URL, SITE_NAME, SITE_URL, WALLETCONNECT_PROJECT_ID } from './config'

// Wallets: Base Account (passkey smart wallet, batches calls), every injected wallet the browser announces
// (EIP-6963), and WalletConnect when a project id is set. No wallet kit: the connect dialog is our own.
// With fallbacks, the first endpoint is not retried: a visitor whose network cannot reach it (some block a provider's
// whole domain) moves on to the next at once instead of waiting through three attempts on every read.
const transport = RPC_FALLBACKS.length ? fallback([http(RPC_URL, { retryCount: 0 }), ...RPC_FALLBACKS.map((u) => http(u))]) : http(RPC_URL)

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  connectors: [
    baseAccount({ appName: SITE_NAME }),
    injected(),
    ...(WALLETCONNECT_PROJECT_ID
      ? [walletConnect({ projectId: WALLETCONNECT_PROJECT_ID, metadata: { name: SITE_NAME, description: 'Token launchpad on Base with redacted balances', url: SITE_URL, icons: [] } })]
      : []),
  ],
  transports: { [CHAIN.id]: transport },
  // how often wagmi itself asks the chain while something is pending (a transaction waiting for its receipt)
  pollingInterval: 1_000,
  ssr: true,
})

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig
  }
}
