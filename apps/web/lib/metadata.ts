import { PINATA_GATEWAY } from './config'
import { imageWithin } from './imageSize'

/** Largest side, in pixels, of an inline (data:) image the site shows. */
export const DATA_IMAGE_MAX_SIDE = 2048
/** Longest inline (data:) image URI the site shows, in characters (~150 KB of image). */
export const DATA_IMAGE_MAX_CHARS = 200_000

// A CID and an optional path inside it: letters and digits, then path segments without "." or "..".
const IPFS_PATH = /^[A-Za-z0-9]{10,128}(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/

/** The `cid[/path]` of an ipfs:// URI, or null when it is not a plain one. */
export function ipfsPath(uri: string): string | null {
  if (!uri.startsWith('ipfs://')) return null
  const path = uri.slice(7).replace(/^ipfs\//, '')
  return IPFS_PATH.test(path) && !path.split('/').includes('..') ? path : null
}

function base64Bytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** The bytes of an inline PNG, JPEG, GIF or WebP data URI within the size caps, or null. */
export function dataImageBytes(uri: string, maxSide = DATA_IMAGE_MAX_SIDE): Uint8Array | null {
  if (uri.length > DATA_IMAGE_MAX_CHARS) return null
  const m = DATA_IMAGE.exec(uri)
  const bytes = m ? base64Bytes(m[1]!) : null
  return bytes && imageWithin(bytes, maxSide) ? bytes : null
}

/**
 * A browser URL for a token image URI kept onchain, or null to show the placeholder. Only two kinds are shown: an
 * ipfs:// URI, through this site's own gateway, and a small inline PNG, JPEG, GIF or WebP (data:). Anything else a
 * creator may write (an https:// URL on any host, SVG, other schemes) is not loaded.
 */
export function gatewayUrl(uri: string): string | null {
  if (!uri) return null
  const path = ipfsPath(uri)
  if (path) return `https://${PINATA_GATEWAY}/ipfs/${path}`
  if (uri.startsWith('data:image/')) return dataImageOk(uri) ? uri : null
  return null
}

// lists render the same few images over and over: remember the verdict instead of decoding each time
const checked = new Map<string, boolean>()
function dataImageOk(uri: string): boolean {
  let ok = checked.get(uri)
  if (ok === undefined) {
    ok = !!dataImageBytes(uri)
    if (checked.size >= 32) checked.clear()
    checked.set(uri, ok)
  }
  return ok
}
