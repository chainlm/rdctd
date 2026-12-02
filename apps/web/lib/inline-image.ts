// A token image small enough to live in the token's own on-chain metadata, as a data: URI. No storage service, no
// account, nothing that can go offline: the picture is part of the launch transaction. The price is size: the
// indexer keeps metadata values up to 8 KiB, so the picture is cut to a square, scaled to 128 px or less and
// compressed until it fits (logos are shown at 32 to 48 px, so 128 px is enough even on dense screens).

/** Room for the "data:image/webp;base64," prefix under the indexer's 8,192-byte cap. */
export const INLINE_IMAGE_MAX_CHARS = 7_800

const blobOf = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))

const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('The image could not be read'))
    r.readAsDataURL(blob)
  })

/** `file` as a centre-cropped square data: URI within `maxChars`. Throws when the browser cannot decode the file or
 *  nothing readable fits (which a real picture never hits: 64 px at low quality is well under a kilobyte). */
export async function inlineImage(file: Blob, maxChars = INLINE_IMAGE_MAX_CHARS): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This image could not be opened. Try a PNG or JPG.')
  })
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const sx = (bitmap.width - side) / 2
    const sy = (bitmap.height - side) / 2
    const canvas = document.createElement('canvas')
    for (const size of [128, 96, 64]) {
      canvas.width = canvas.height = Math.min(size, side)
      const ctx = canvas.getContext('2d')
      if (!ctx) break
      ctx.imageSmoothingQuality = 'high'
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, canvas.width, canvas.height)
      // WebP keeps transparency and is the smallest; a browser without a WebP encoder answers with PNG, which is
      // then tried as JPEG instead
      for (const type of ['image/webp', 'image/jpeg']) {
        for (const quality of [0.86, 0.72, 0.58, 0.44]) {
          const blob = await blobOf(canvas, type, quality)
          if (!blob || blob.type !== type) break
          const url = await dataUrlOf(blob)
          if (url.length <= maxChars) return url
        }
      }
    }
  } finally {
    bitmap.close()
  }
  throw new Error('This image could not be made small enough. Try a simpler one.')
}
