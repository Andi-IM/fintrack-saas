'use strict'

/**
 * LHCI puppeteerScript for authenticated production audits.
 *
 * Signs in through the Supabase Auth password API using the CI-only
 * LHCI_EMAIL / LHCI_PASSWORD secrets, produces the same official
 * `@supabase/ssr` base64url cookies the app writes on login, and installs them
 * in the shared Lighthouse browser before each authenticated URL. The /login
 * route is audited anonymously.
 *
 * The script is resolved relative to the LHCI cwd (frontend/e2e).
 */
const { createServerClient } = require('@supabase/ssr')

let sessionCookiesPromise = null
let verifiedOrigin = null

async function readSessionCookies() {
  const email = process.env.LHCI_EMAIL
  const password = process.env.LHCI_PASSWORD
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!email || !password) {
    throw new Error('LHCI_EMAIL and LHCI_PASSWORD are required for the authenticated Lighthouse run')
  }
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required for Lighthouse auth')
  }

  const jar = new Map()
  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (value) jar.set(name, value)
          else jar.delete(name)
        }
      },
    },
  })

  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) {
    throw new Error(`Lighthouse Supabase sign-in failed: ${error.message}`)
  }

  // @supabase/ssr persists the cookies from an async onAuthStateChange listener.
  const deadline = Date.now() + 5000
  const hasAuthCookie = () => Array.from(jar.keys()).some((name) => name.includes('-auth-token'))
  while (!hasAuthCookie() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  const cookies = Array.from(jar, ([name, value]) => ({ name, value })).filter(({ value }) => Boolean(value))
  if (cookies.length === 0) {
    throw new Error('Supabase sign-in did not produce an SSR session cookie')
  }
  return cookies
}

function getSessionCookies() {
  if (!sessionCookiesPromise) {
    sessionCookiesPromise = readSessionCookies().catch((error) => {
      sessionCookiesPromise = null
      throw error
    })
  }
  return sessionCookiesPromise
}

async function clearOriginCookies(browser, hostname) {
  const cookies = await browser.cookies()
  const stale = cookies.filter((cookie) => {
    const domain = cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain
    return domain === hostname || hostname.endsWith(`.${domain}`)
  })
  if (stale.length > 0) {
    await browser.deleteCookie(...stale)
  }
}

async function verifySessionIsAccepted(origin, cookies) {
  if (verifiedOrigin === origin) return
  const response = await fetch(`${origin}/`, {
    headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') },
    redirect: 'manual',
  })
  if (response.status >= 300 && response.status < 400) {
    throw new Error(
      `Authenticated Lighthouse session was redirected (${response.status} ${response.headers.get('location') ?? ''}); ` +
        'check that the fixture account is a vault member allowed by AUTHORIZED_EMAIL'
    )
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`Authenticated Lighthouse session was rejected with HTTP ${response.status}`)
  }
  verifiedOrigin = origin
}

module.exports = async function authenticate(browser, { url }) {
  const target = new URL(url)
  await clearOriginCookies(browser, target.hostname)

  if (target.pathname === '/login') return

  const cookies = await getSessionCookies()
  const secure = target.protocol === 'https:'
  await browser.setCookie(
    ...cookies.map(({ name, value }) => ({
      name,
      value,
      domain: target.hostname,
      path: '/',
      secure,
      httpOnly: false,
      sameSite: 'Lax',
    }))
  )

  await verifySessionIsAccepted(target.origin, cookies)
}
