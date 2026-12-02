// Every string the handlers write into a text column comes from a contract anyone can call (token name, symbol and
// URI, extra metadata, announcements) or from an arbitrary ERC-20 (a quote asset's symbol). The contracts only check
// that a string is non-empty, so it can hold a NUL byte, which Postgres refuses in UTF-8 text
// (`invalid byte sequence for encoding "UTF8": 0x00`). Ponder retries a failed flush forever, so one such event would
// stop indexing for everybody. These strings are also unbounded: a cap keeps one creator from writing megabytes into
// rows that every page reads. Run each of them through `clean.*` before it reaches the database.

const encoder = new TextEncoder()
// ignoreBOM keeps a leading U+FEFF that the source string really had (the default decoder would drop it)
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

/**
 * `s` made safe for a Postgres text column: NUL removed, lone surrogates replaced by U+FFFD (TextEncoder does that),
 * at most `maxBytes` bytes of UTF-8, cut before the first character that does not fit (never inside one).
 * Anything that is not a string becomes ''.
 */
export function cleanText(s: unknown, maxBytes: number): string {
  if (typeof s !== 'string' || s.length === 0) return ''
  const utf8 = encoder.encode(s.replaceAll('\u0000', ''))
  let end = Math.min(utf8.length, Math.max(0, maxBytes))
  // back off over continuation bytes (10xxxxxx) so the cut lands on the first byte of a character
  if (end < utf8.length) while (end > 0 && (utf8[end] & 0xc0) === 0x80) end--
  return decoder.decode(utf8.subarray(0, end))
}

/**
 * Byte caps per field, generous for real use and far below anything that would bloat a row:
 * - name 256: wallets and explorers show a few dozen characters; 256 bytes is ~85 Korean or ~64 emoji characters.
 * - symbol 64: tickers are a handful of characters; 64 leaves room for multi-byte scripts. Also the quote symbol.
 * - uri 2048: the common practical URL limit (browsers, CDNs); ipfs:// and https:// links are far shorter, and a
 *   data: URI this long is not one the site would render anyway. contractURI and an announcement's URI.
 * - metadataKey 128: keys are short identifiers (website, twitter, telegram, description…).
 * - metadataValue 8192: values can be a description paragraph or a link; 8 KiB is a long paragraph.
 * - description 8192: an announcement body, same reasoning as a metadata value.
 */
export const TEXT_CAPS = { name: 256, symbol: 64, uri: 2048, metadataKey: 128, metadataValue: 8192, description: 8192 } as const

export const clean = {
  name: (s: unknown) => cleanText(s, TEXT_CAPS.name),
  symbol: (s: unknown) => cleanText(s, TEXT_CAPS.symbol),
  uri: (s: unknown) => cleanText(s, TEXT_CAPS.uri),
  metadataKey: (s: unknown) => cleanText(s, TEXT_CAPS.metadataKey),
  metadataValue: (s: unknown) => cleanText(s, TEXT_CAPS.metadataValue),
  description: (s: unknown) => cleanText(s, TEXT_CAPS.description),
}

// ---------------------------------------------------------------------------
// token.metadata: the JSON copy of a token's extra metadata that every token list row carries
// ---------------------------------------------------------------------------

/** The keys the site reads (apps/web/lib/token.ts META_KEYS; the X bot writes image, description and x). */
export const META_KEYS = ['image', 'description', 'website', 'x', 'telegram'] as const
const KNOWN = new Set<string>(META_KEYS)

/**
 * Caps for token.metadata, in UTF-8 bytes. token_metadata keeps every key (each value up to TEXT_CAPS.metadataValue);
 * token.metadata goes out in each row of the public lists (20–60 rows per page, polled by every visitor), so it is
 * bounded however many keys a creator writes:
 * - total 16 KiB of JSON: a 60-row page stays under 1 MB even when every token is at the cap.
 * - image 6 KiB: ipfs:// URIs are ~70 bytes; this also fits a small inline data: image. Being below the 8 KiB storage
 *   cap, a value that storage had to cut is always over it, and a longer one is left out, never cut (a cut URI is
 *   garbage).
 * - link 512 (website, x, telegram): any real profile or site link; longer ones are left out, not cut.
 * - description 4 KiB, cut (never dropped) to that and to what is left of the total: a normal 1,000-byte description
 *   plus the four links at their caps is under 9 KiB of JSON, so it always fits whole.
 * - extras: at most 8 other keys (first by key order, key at most 64 bytes, value cut to 256), and only while the
 *   total allows; the site does not show them.
 */
export const METADATA_JSON_CAPS = {
  total: 16_384,
  image: 6_144,
  link: 512,
  description: 4_096,
  extraKeys: 8,
  extraKey: 64,
  extraValue: 256,
} as const

const utf8Bytes = (s: string) => encoder.encode(s).length

/** token.metadata from a token's metadata rows (any number, any order): the known keys first, then a few others,
 *  never over METADATA_JSON_CAPS.total bytes. */
export function tokenMetadataJson(rows: Iterable<{ key: string; value: string }>): string {
  const C = METADATA_JSON_CAPS
  const all = new Map<string, string>()
  for (const r of rows) all.set(cleanText(r.key, TEXT_CAPS.metadataKey), cleanText(r.value, TEXT_CAPS.metadataValue))
  // null prototype: a "__proto__" key is a plain property here, as with JSON.parse
  const out: Record<string, string> = Object.create(null)
  let size = 2 // {}
  let count = 0
  const cost = (k: string, v: string) => utf8Bytes(JSON.stringify(k)) + 1 + utf8Bytes(JSON.stringify(v)) + (count ? 1 : 0)
  const add = (k: string, v: string) => {
    const c = cost(k, v)
    if (size + c > C.total) return false
    out[k] = v
    size += c
    count++
    return true
  }

  const image = all.get('image')
  if (image !== undefined && utf8Bytes(image) <= C.image) add('image', image)
  for (const k of ['website', 'x', 'telegram']) {
    const v = all.get(k)
    if (v !== undefined && utf8Bytes(v) <= C.link) add(k, v)
  }
  const description = all.get('description')
  if (description !== undefined) {
    const v = cleanText(description, C.description)
    if (!add('description', v)) {
      // JSON escaping can make it up to 6x its bytes: keep the longest prefix that fits what is left (binary search)
      const room = C.total - size
      let lo = 0
      let hi = utf8Bytes(v)
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (cost('description', cleanText(v, mid)) <= room) lo = mid
        else hi = mid - 1
      }
      add('description', cleanText(v, lo)) // left out only if not even "" fits
    }
  }

  const extras = [...all.keys()].filter((k) => !KNOWN.has(k) && utf8Bytes(k) <= C.extraKey).sort()
  let added = 0
  for (const k of extras) {
    if (added >= C.extraKeys) break
    if (add(k, cleanText(all.get(k), C.extraValue))) added++
  }
  return JSON.stringify(out)
}
