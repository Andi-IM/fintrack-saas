/**
 * Telemetry sanitizers. Both `beforeSend` hooks rebuild the event from an
 * allowlist so nothing sensitive can ride along, whatever the vendor SDK adds
 * to the payload: query strings, hashes, referrers, unknown paths and custom
 * events are dropped.
 */

/** Known app routes. Dynamic ids are collapsed to `:id` before lookup. */
const KNOWN_ROUTES: Record<string, true> = {
  '/': true,
  '/login': true,
  '/auth/callback': true,
  '/add': true,
  '/accounts': true,
  '/cash-wallets': true,
  '/receipts': true,
  '/statements': true,
  '/transactions': true,
  '/investments': true,
  '/investments/accounts': true,
  '/investments/accounts/:id': true,
  '/investments/accounts/new': true,
  '/investments/holdings': true,
  '/investments/transactions': true,
  '/investments/settings': true,
}

const ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^\d+$|^[A-Za-z0-9_-]{16,}$/i

/** Normalize a pathname to a known route template, or null when unknown. */
export function sanitizePathname(pathname: string): string | null {
  if (!pathname || !pathname.startsWith('/')) return null
  const segments = pathname.replace(/\/+$/, '').split('/').filter(Boolean)
  const normalized = '/' + segments.map((s) => (ID_SEGMENT.test(s) ? ':id' : s)).join('/')
  return KNOWN_ROUTES[normalized] ? normalized : null
}

/** Origin + known route only; search, hash and foreign origins are dropped. */
export function sanitizeUrl(rawUrl: string | undefined, origin: string): string | null {
  if (!rawUrl) return null
  let url: URL
  try {
    url = new URL(rawUrl, origin)
  } catch {
    return null
  }
  if (url.origin !== origin) return null
  const route = sanitizePathname(url.pathname)
  return route ? `${url.origin}${route}` : null
}

/** Shape the Vercel Web Analytics beforeSend hook receives. */
export type AnalyticsBeforeSendEvent = { type: 'pageview' | 'event'; url: string }

/**
 * Vercel Web Analytics: pageviews only, url reduced to origin + route.
 * Custom events always carry app-defined properties, so they are dropped.
 */
export function sanitizeAnalyticsEvent(
  event: AnalyticsBeforeSendEvent
): { type: 'pageview'; url: string } | null {
  if (!event || event.type !== 'pageview') return null
  const url = sanitizeUrl(event.url, window.location.origin)
  if (!url) return null
  return { type: 'pageview', url }
}

/** Shape the Vercel Speed Insights beforeSend hook receives. */
export type SpeedInsightBeforeSendEvent = { type: 'vital'; url: string; route?: string }

/** Fields that describe a Web Vital and nothing else. */
const VITAL_FIELDS = ['name', 'value', 'rating', 'delta', 'id', 'navigationType'] as const

/**
 * Vercel Speed Insights: keeps only vital metric fields and a sanitized url.
 * Unknown route or foreign url drops the whole event.
 */
export function sanitizeSpeedInsightEvent(
  event: SpeedInsightBeforeSendEvent
): SpeedInsightBeforeSendEvent | null {
  if (!event || event.type !== 'vital') return null
  const url = sanitizeUrl(event.url, window.location.origin)
  if (!url) return null

  const raw = event as unknown as Record<string, unknown>
  const safe: Record<string, unknown> = { type: 'vital', url }
  for (const key of VITAL_FIELDS) {
    const value = raw[key]
    if (typeof value === 'string' || typeof value === 'number') {
      safe[key] = value
    }
  }
  const route = event.route ? sanitizePathname(event.route) : sanitizePathname(new URL(url).pathname)
  if (route) safe.route = route
  return safe as unknown as SpeedInsightBeforeSendEvent
}
