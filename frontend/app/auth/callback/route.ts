import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isAuthorizedEmail } from '@/lib/auth/authorized-email'

function resolveBaseUrl(requestUrl: URL): URL {
  const configured = process.env.APP_URL?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return new URL(parsed.origin)
      }
    } catch {
      // invalid APP_URL: fall through to the request origin
    }
  }
  return new URL(requestUrl.origin)
}

function resolveNextUrl(next: string | null, baseUrl: URL): URL {
  const candidate = next ?? '/'
  if (
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.startsWith('/\\') ||
    // Control characters are rejected on purpose.
    // eslint-disable-next-line no-control-regex
    /[\\\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return new URL('/', baseUrl)
  }
  try {
    const resolved = new URL(candidate, baseUrl)
    if (resolved.origin !== baseUrl.origin) {
      return new URL('/', baseUrl)
    }
    return resolved
  } catch {
    return new URL('/', baseUrl)
  }
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url)
  const baseUrl = resolveBaseUrl(requestUrl)
  const code = requestUrl.searchParams.get('code')
  const next = requestUrl.searchParams.get('next')

  if (code) {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error && data) {
      const user = data.user
      const userEmail = user?.email
      const verifiedEmail = Boolean(user?.email_confirmed_at || user?.confirmed_at)

      if (!userEmail || !verifiedEmail || !isAuthorizedEmail(userEmail)) {
        await supabase.auth.signOut()
        return NextResponse.redirect(new URL('/login?message=Unauthorized%20user%20email', baseUrl))
      }

      const { data: member, error: memberError } = await supabase.rpc('is_fintrack_vault_member')
      if (memberError || member !== true) {
        await supabase.auth.signOut()
        return NextResponse.redirect(new URL('/login?message=Unauthorized%20vault%20access', baseUrl))
      }

      return NextResponse.redirect(resolveNextUrl(next, baseUrl))
    } else {
      console.error('Auth callback error exchanging code for session')
    }
  }

  // return the user to an error page with instructions
  return NextResponse.redirect(new URL('/login?message=Could not authenticate user', baseUrl))
}
