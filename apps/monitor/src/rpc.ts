// RPC_URL as an ordered list (paid endpoint first, the public one behind it): parsing and the viem transport. Shared
// by the bot (src/launcher.ts) and the monitor (src/monitor/chain.ts).
import { fallback, http, type Transport } from 'viem'

export const DEFAULT_RPC_URL = 'https://sepolia-rpc.giwa.io'

/** A comma-separated, ordered list of http(s) URLs; unset or empty = `fallbackUrl`. */
export function parseRpcUrls(
  raw: string | undefined,
  key = 'RPC_URL',
  fallbackUrl = DEFAULT_RPC_URL,
): string[] {
  const urls = (raw?.trim() || fallbackUrl)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!urls.length || !urls.every((u) => /^https?:\/\/\S+$/.test(u)))
    throw new Error(`${key} must be http(s) URLs, comma-separated`)
  return urls
}

/** One URL: a plain http transport, exactly as before. Several: viem's fallback in the given order (no ranking), each
 *  with the same timeout and retries; the next one is used only while the previous one fails. */
export function rpcTransport(
  urls: string | readonly string[],
  o: { timeout: number; retryCount: number },
): Transport {
  const list = typeof urls === 'string' ? [urls] : [...urls]
  if (!list.length) throw new Error('no RPC URL')
  const each = list.map((u) => http(u, { timeout: o.timeout, retryCount: o.retryCount }))
  return each.length === 1 ? each[0]! : fallback(each, { rank: false })
}
