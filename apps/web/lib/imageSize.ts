// Reads an image's type and pixel size from its header, without decoding it. A small file can declare a huge canvas
// (a "decompression bomb": a few hundred KB of PNG that decodes to gigabytes), so the size is checked before anything
// decodes the image. Only the raster types the site accepts are recognised; everything else is null.

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

export interface ImageSize {
  type: ImageType
  width: number
  height: number
}

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!)
const at = (b: Uint8Array, i: number, ...v: number[]) => i + v.length <= b.length && v.every((x, j) => b[i + j] === x)
const ascii = (b: Uint8Array, i: number, s: string) => at(b, i, ...[...s].map((c) => c.charCodeAt(0)))

function png(b: Uint8Array): ImageSize | null {
  // signature, then the IHDR chunk first: length 13, "IHDR", width, height
  if (b.length < 24 || !ascii(b, 12, 'IHDR')) return null
  return { type: 'image/png', width: u32be(b, 16), height: u32be(b, 20) }
}

function jpeg(b: Uint8Array): ImageSize | null {
  let i = 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]!
    if (m === 0xff) {
      i++ // fill byte
      continue
    }
    // markers without a length
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      i += 2
      continue
    }
    // end of image or start of scan before any frame header: no size
    if (m === 0xd9 || m === 0xda) return null
    const len = u16be(b, i + 2)
    if (len < 2) return null
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return null
      return { type: 'image/jpeg', height: u16be(b, i + 5), width: u16be(b, i + 7) }
    }
    i += 2 + len
  }
  return null
}

/** GIF: the logical screen and every frame (a frame may declare a larger area than the screen). */
function gif(b: Uint8Array): ImageSize | null {
  if (b.length < 13) return null
  let width = u16le(b, 6)
  let height = u16le(b, 8)
  let i = 13
  if (b[10]! & 0x80) i += 3 * (1 << ((b[10]! & 0x07) + 1))
  const skipSubBlocks = () => {
    while (i < b.length) {
      const n = b[i]!
      i += 1 + n
      if (n === 0) return true
    }
    return false
  }
  while (i < b.length) {
    const block = b[i]!
    if (block === 0x3b) break // trailer
    if (block === 0x21) {
      i += 2 // introducer, label
      if (!skipSubBlocks()) return null
    } else if (block === 0x2c) {
      if (i + 10 > b.length) return null
      width = Math.max(width, u16le(b, i + 1) + u16le(b, i + 5))
      height = Math.max(height, u16le(b, i + 3) + u16le(b, i + 7))
      const flags = b[i + 9]!
      i += 10
      if (flags & 0x80) i += 3 * (1 << ((flags & 0x07) + 1))
      i += 1 // LZW minimum code size
      if (!skipSubBlocks()) return null
    } else {
      return null
    }
  }
  return { type: 'image/gif', width, height }
}

function webp(b: Uint8Array): ImageSize | null {
  if (b.length < 30) return null
  if (ascii(b, 12, 'VP8 ')) {
    // lossy: frame tag (3 bytes), start code 9d 01 2a, then 14-bit width and height
    if (!at(b, 23, 0x9d, 0x01, 0x2a)) return null
    return { type: 'image/webp', width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff }
  }
  if (ascii(b, 12, 'VP8L')) {
    // lossless: signature 0x2f, then 14 bits width - 1 and 14 bits height - 1
    if (b[20] !== 0x2f) return null
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)
    return { type: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (ascii(b, 12, 'VP8X')) {
    // extended: 24-bit canvas width - 1 and height - 1 (frames of an animation must fit the canvas)
    return { type: 'image/webp', width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 }
  }
  return null
}

/** The type and size an image declares, or null when it is not a PNG, JPEG, GIF or WebP or its header is cut off. */
export function readImageSize(b: Uint8Array): ImageSize | null {
  const size = at(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    ? png(b)
    : at(b, 0, 0xff, 0xd8, 0xff)
      ? jpeg(b)
      : ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')
        ? gif(b)
        : ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')
          ? webp(b)
          : null
  return size && size.width > 0 && size.height > 0 ? size : null
}

/** The image's type and size when it is one of the accepted types and at most `maxSide` pixels a side, else null. */
export function imageWithin(b: Uint8Array, maxSide: number): ImageSize | null {
  const s = readImageSize(b)
  return s && s.width <= maxSide && s.height <= maxSide ? s : null
}
