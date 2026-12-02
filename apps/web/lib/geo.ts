// Countries the site is not offered in (ISO 3166-1 alpha-2). The request's country comes from the host
// (`x-vercel-ip-country` on Vercel); a request without one (local development, another host) is not blocked.
//
// The default is the short list of comprehensively sanctioned countries. It is a starting point, not a legal
// position: the operator sets the real list with BLOCKED_COUNTRIES (comma separated; "none" for an empty list).
export const DEFAULT_BLOCKED_COUNTRIES = ['CU', 'IR', 'KP', 'SY']

export function blockedCountries(raw: string | undefined = process.env.BLOCKED_COUNTRIES): Set<string> {
  const v = raw?.trim()
  if (!v) return new Set(DEFAULT_BLOCKED_COUNTRIES)
  if (v.toLowerCase() === 'none') return new Set()
  return new Set(
    v
      .split(',')
      .map((c) => c.trim().toUpperCase())
      .filter((c) => /^[A-Z]{2}$/.test(c)),
  )
}
