export interface OriginResolver {
  resolve(): Promise<string>
}

function parseHttpOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

export class DefaultOriginResolver implements OriginResolver {
  async resolve(): Promise<string> {
    const appUrl = process.env.APP_URL?.trim()
    if (appUrl) {
      const origin = parseHttpOrigin(appUrl)
      if (origin) return origin
    }

    const vercelUrl = process.env.NEXT_PUBLIC_VERCEL_URL?.trim()
    if (vercelUrl) {
      const candidate = vercelUrl.includes('://') ? vercelUrl : `https://${vercelUrl}`
      const origin = parseHttpOrigin(candidate)
      if (origin?.startsWith('https://')) return origin
    }

    if (process.env.NODE_ENV === 'production') {
      throw new Error('APP_URL or NEXT_PUBLIC_VERCEL_URL must be configured for OAuth')
    }
    return 'http://localhost:3000'
  }
}

export async function resolveAuthOrigin(): Promise<string> {
  return new DefaultOriginResolver().resolve()
}
