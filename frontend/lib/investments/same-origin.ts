/**
 * Guards destructive investment mutations (import, delete all) against cross-site
 * requests. Only the first-party session may call them: a bearer token (extension
 * sync) is refused, and a browser request whose Origin is not the app origin is
 * refused. Requests without an Origin header come from non-browser clients and
 * cannot ride a cross-site cookie, so they stay allowed.
 */
export function isTrustedSessionMutation(request: Request): boolean {
  if (request.headers.has('authorization')) return false
  const origin = request.headers.get('origin')
  if (origin === null) return true
  return origin === expectedAppOrigin(request)
}

function expectedAppOrigin(request: Request): string {
  const configured = process.env.APP_URL?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin
    } catch {
      // invalid APP_URL: fall back to the request origin
    }
  }
  return new URL(request.url).origin
}
