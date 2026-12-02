import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { COMING_SOON } from '@/lib/config'
import { blockedCountries } from '@/lib/geo'

const BLOCKED = blockedCountries()
// readable from anywhere: the page that says why, and the texts that explain the terms
const OPEN = ['/unavailable', '/terms', '/privacy', '/disclosures']

/** The country block (lib/geo.ts). A visitor from a blocked country gets the "not available" page with status 451
 *  for every page and API route; nothing else of the site is served to them. */
export function proxy(request: NextRequest) {
  const { pathname: path } = request.nextUrl
  // closed while the launchpad moves (lib/config.ts): every page is /soon, the legal texts stay readable
  if (COMING_SOON && path !== '/soon' && !OPEN.includes(path)) {
    if (path.startsWith('/api/')) return NextResponse.json({ error: 'Closed for now' }, { status: 503 })
    return NextResponse.rewrite(new URL('/soon', request.url))
  }
  const country = request.headers.get('x-vercel-ip-country')?.toUpperCase()
  if (!country || !BLOCKED.has(country)) return NextResponse.next()
  const { pathname } = request.nextUrl
  if (OPEN.includes(pathname)) return NextResponse.next()
  if (pathname.startsWith('/api/'))
    return NextResponse.json({ error: 'Not available in your country' }, { status: 451 })
  return NextResponse.rewrite(new URL('/unavailable', request.url), { status: 451 })
}

export const config = {
  // everything except the framework's own files and static assets
  matcher: ['/((?!_next/static|_next/image|icon.svg|favicon.ico).*)'],
}
