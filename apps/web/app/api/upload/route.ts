import { NextResponse } from 'next/server'
import { imageWithin } from '@/lib/imageSize'
import { clientIp, isImage, sameOrigin, IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, pinataConfigured, pinFile, rateLimited } from '@/lib/pinata'

/** Pins a token image to IPFS. Body: multipart form with `file`. The Pinata key stays on the server. Without a key
 *  (503) the launch form keeps the picture in the token's own metadata instead (lib/inline-image.ts). */
export async function POST(req: Request) {
  if (!pinataConfigured()) return NextResponse.json({ error: 'Image upload is not set up on this site yet' }, { status: 503 })
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (rateLimited(clientIp(req))) return NextResponse.json({ error: 'Too many uploads, try again later' }, { status: 429 })

  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof Blob)) return NextResponse.json({ error: 'No file' }, { status: 400 })
  if (!IMAGE_TYPES.includes(file.type)) return NextResponse.json({ error: 'Use PNG, JPG, GIF or WebP' }, { status: 415 })
  if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: 'The image must be 4 MB or smaller' }, { status: 413 })
  if (!(await isImage(file))) return NextResponse.json({ error: 'Not a valid image' }, { status: 415 })
  // the size the header declares, before anything decodes it: a small file can carry a huge canvas
  if (!imageWithin(new Uint8Array(await file.arrayBuffer()), MAX_IMAGE_SIDE))
    return NextResponse.json({ error: `The image must be ${MAX_IMAGE_SIDE}×${MAX_IMAGE_SIDE} px or smaller` }, { status: 413 })

  try {
    const cid = await pinFile(file, `rdctd-image-${Date.now()}.${file.type.split('/')[1]}`)
    return NextResponse.json({ cid, uri: `ipfs://${cid}` })
  } catch (e) {
    // the provider's own error stays in the server log
    console.error('upload:', (e as Error).message)
    return NextResponse.json({ error: 'Upload failed, try again later' }, { status: 502 })
  }
}
