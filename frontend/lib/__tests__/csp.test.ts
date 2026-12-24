import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCsp, cspResponseHeaderName } from '../csp'

function directive(csp: string, name: string): string {
  const found = csp.split('; ').find((d) => d.startsWith(`${name} `))
  if (!found) throw new Error(`missing ${name} directive`)
  return found
}

describe('buildCsp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('allows scripts only with the request nonce and never eval', () => {
    const csp = buildCsp('abc123')
    const scripts = directive(csp, 'script-src')

    expect(scripts).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'")
    expect(csp).not.toContain('unsafe-eval')
  })

  it('allows only the configured Supabase origin, without its path', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://proj.supabase.co/rest/v1/')
    const csp = buildCsp('n')

    expect(directive(csp, 'connect-src')).toBe("connect-src 'self' https://proj.supabase.co")
    expect(csp).not.toContain('/rest')
  })

  it('omits Supabase sources when the URL is unset or malformed', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '')
    expect(directive(buildCsp('n'), 'connect-src')).toBe("connect-src 'self'")

    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'not a url')
    expect(directive(buildCsp('n'), 'connect-src')).toBe("connect-src 'self'")
  })
})

describe('cspResponseHeaderName', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reports only unless enforcement is explicitly enabled', () => {
    vi.stubEnv('FINTRACK_CSP_ENFORCE', '')
    expect(cspResponseHeaderName()).toBe('Content-Security-Policy-Report-Only')

    vi.stubEnv('FINTRACK_CSP_ENFORCE', 'true')
    expect(cspResponseHeaderName()).toBe('Content-Security-Policy')
  })
})
