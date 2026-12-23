const LOOPBACK_HOSTNAMES: Record<string, true> = {
  localhost: true,
  '127.0.0.1': true,
  '[::1]': true,
}

/**
 * Local password sign-in is enabled only when explicitly opted in, in
 * development mode, and the Supabase URL points at a loopback host.
 * Missing or invalid configuration fails closed.
 */
export function isLocalCredentialLoginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== 'development') return false
  if (env.FINTRACK_LOCAL_PASSWORD_LOGIN !== 'true') return false

  const rawUrl = env.NEXT_PUBLIC_SUPABASE_URL
  if (!rawUrl) return false

  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return LOOPBACK_HOSTNAMES[url.hostname] === true
  } catch {
    return false
  }
}
