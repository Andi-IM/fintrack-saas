import { NextRequest } from 'next/server'
import { getAuthService } from '@/lib/auth'
import { buildCsp, cspResponseHeaderName, generateNonce } from '@/lib/csp'

export async function proxy(request: NextRequest) {
  const authService = getAuthService()

  // Production only: per-request nonce so Next can stamp its inline scripts.
  if (process.env.NODE_ENV === 'production') {
    const nonce = generateNonce()
    const csp = buildCsp(nonce)

    const requestHeaders = new Headers(request.headers)
    requestHeaders.set('x-nonce', nonce)
    requestHeaders.set('content-security-policy', csp)

    const patched = new NextRequest(request.nextUrl.clone(), {
      method: request.method,
      headers: requestHeaders,
    })
    const response = await authService.updateSession(patched)
    response.headers.set(cspResponseHeaderName(), csp)
    return response
  }

  return await authService.updateSession(request)
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * Feel free to modify this pattern to include more paths.
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js|woff|woff2|ttf|eot|otf|mp4|webm|ogg|mp3|wav)$).*)',
  ],
}
