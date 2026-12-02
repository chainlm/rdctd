// Who sent a request, for the per-client limits of the site and the indexer API.
//
// Visitors reach the server through Cloudflare, which writes the visitor's address into `cf-connecting-ip`. But the
// server's ports are open to the whole internet (the firewall is shared with another project and stays as it is), so
// anyone can connect to its IP directly and write any `cf-connecting-ip` they like. What cannot be forged is the
// address that opened the connection to the server's reverse proxy: the proxy appends it as the last entry of
// `x-forwarded-for` (whatever the client sent before it). So `cf-connecting-ip` is believed only when that last entry
// is one of Cloudflare's own addresses; otherwise the connecting address itself is the client.
//
// Cloudflare's ranges: https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6 (checked 2026-11-26;
// they change rarely, a yearly look is enough). A missing range only means visitors behind it share one limit.

export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
] as const

/** An address as a number and its width (32 or 128 bits), or null when it is not an IP address. */
function parseIp(s: string): { n: bigint; bits: 32 | 128 } | null {
  const ip = s.trim().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.').map(Number)
    if (parts.some((p) => p > 255)) return null
    return { n: parts.reduce((a, p) => (a << 8n) | BigInt(p), 0n), bits: 32 }
  }
  if (!/^[0-9a-f:]+$/i.test(ip) || ip.split('::').length > 2) return null
  const [head = '', tail] = ip.split('::')
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  const fill = tail === undefined ? 0 : 8 - h.length - t.length
  if (fill < 0 || (tail === undefined && h.length !== 8)) return null
  const groups = [...h, ...Array(fill).fill('0'), ...t]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
  return { n: groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n), bits: 128 }
}

const RANGES = CLOUDFLARE_RANGES.map((r) => {
  const [base, len] = r.split('/') as [string, string]
  const ip = parseIp(base)!
  const shift = BigInt(ip.bits - Number(len))
  return { bits: ip.bits, shift, prefix: ip.n >> shift }
})

/** Whether `addr` belongs to one of Cloudflare's ranges. */
export function isCloudflare(addr: string): boolean {
  const ip = parseIp(addr)
  if (!ip) return false
  return RANGES.some((r) => r.bits === ip.bits && ip.n >> r.shift === r.prefix)
}

/**
 * The address a request is counted for. `header` reads a request header (null/undefined when absent).
 * - Through the reverse proxy from Cloudflare: Cloudflare's `cf-connecting-ip`.
 * - Through the reverse proxy from anywhere else: the address that connected (a direct visitor cannot forge it).
 * - Not through the proxy at all (a local run, a call between the server's own containers): 'local'.
 */
export function clientAddress(header: (name: string) => string | null | undefined): string {
  const peer = (header('x-forwarded-for') ?? '').split(',').pop()?.trim()
  if (!peer) return 'local'
  if (isCloudflare(peer)) return header('cf-connecting-ip')?.trim() || peer
  return peer
}
