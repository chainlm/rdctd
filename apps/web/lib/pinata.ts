import 'server-only'
import { clientAddress } from '@rdctd/sdk'

// Pinata credentials never reach the browser: uploads go through /api/upload.
const UPLOAD_URL = 'https://uploads.pinata.cloud/v3/files'

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** Largest side of an uploaded image, in pixels (mirrored in the launch form). */
export const MAX_IMAGE_SIDE = 4096
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export function pinataConfigured() {
  return !!process.env.PINATA_JWT
}

/** Pins a file on public IPFS and returns its CID. */
export async function pinFile(file: Blob, name: string): Promise<string> {
  const form = new FormData()
  form.append('file', file, name)
  form.append('network', 'public')
  form.append('name', name)
  const res = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.PINATA_JWT}` },
    body: form,
  })
  if (!res.ok) throw new Error(`Pinata upload failed (${res.status})`)
  const json = (await res.json()) as { data?: { cid?: string } }
  if (!json.data?.cid) throw new Error('Pinata returned no CID')
  return json.data.cid
}

// Minimal per-client limiter so the shared key cannot be drained by one client.
const hits = new Map<string, number[]>()
const HITS_MAX = 20_000
export function rateLimited(ip: string, limit = 20, windowMs = 10 * 60_000) {
  const now = Date.now()
  // forget clients that have gone quiet, so the map cannot grow without bound
  if (hits.size >= HITS_MAX) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1]! > windowMs) hits.delete(k)
  if (hits.size >= HITS_MAX) hits.clear()
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs)
  recent.push(now)
  hits.set(ip, recent)
  return recent.length > limit
}

/** The client a limit is counted for: its IPv4 address, or the /64 of its IPv6 address (one subscriber holds a
 *  whole /64, so counting single v6 addresses would be no limit at all). */
export function clientIp(req: Request) {
  // Cloudflare's header when the request really came from Cloudflare, else the connecting address (@rdctd/sdk)
  const header = clientAddress((h) => req.headers.get(h))
  // an IPv4 client written as IPv4-mapped IPv6 (::ffff:a.b.c.d) is counted as that IPv4 address, not as one shared /64
  const raw = header.replace(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i, '$1')
  if (!raw.includes(':')) return raw
  // expand "::" enough to take the first four groups
  const [head = '', tail = ''] = raw.toLowerCase().split('::')
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  return `${groups.slice(0, 4).join(':')}::/64`
}

/** Uploads are only accepted from this site's own pages (blocks other sites from spending our Pinata quota). */
export function sameOrigin(req: Request) {
  const origin = req.headers.get('origin')
  if (!origin) return false
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** Checks the file's first bytes, not the client-declared type: only real PNG, JPEG, GIF or WebP images are pinned. */
export async function isImage(file: Blob) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x)
  return (
    at(0, 0x89, 0x50, 0x4e, 0x47) || // PNG
    at(0, 0xff, 0xd8, 0xff) || // JPEG
    at(0, 0x47, 0x49, 0x46, 0x38) || // GIF
    (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) // RIFF....WEBP
  )
}
