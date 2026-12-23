import { NextRequest, NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { AuthService } from './types'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'

type CookieStore = Awaited<ReturnType<typeof cookies>>

function setFakeSessionCookie(cookieStore: CookieStore) {
  cookieStore.set('fintrack_fake_session', 'valid_test_session', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24, // 1 day
    path: '/',
  })
}

export class FakeAuthService implements AuthService {
  async login(_origin: string): Promise<void> {
    // In E2E tests, login simply creates a mock session cookie and redirects to the dashboard
    const cookieStore = await cookies()
    setFakeSessionCookie(cookieStore)
    redirect('/')
  }

  async loginWithPassword(email: string, _password: string): Promise<{ error: unknown; user: User | null }> {
    const cookieStore = await cookies()
    setFakeSessionCookie(cookieStore)
    return {
      error: null,
      user: {
        id: 'mock-user-id',
        email,
        email_confirmed_at: new Date().toISOString(),
        role: 'authenticated',
        aud: 'authenticated',
        app_metadata: {},
        user_metadata: {},
        created_at: new Date().toISOString(),
      } as User,
    }
  }

  async signOut(): Promise<void> {
    const cookieStore = await cookies()
    cookieStore.delete('fintrack_fake_session')
  }

  async isVaultMember(): Promise<{ data: boolean | null; error: unknown }> {
    return { data: true, error: null }
  }

  async logout(): Promise<void> {
    await this.signOut()
    redirect('/login')
  }

  async updateSession(request: NextRequest): Promise<NextResponse> {
    const { pathname } = request.nextUrl

    // Safeguard for static and API routes
    if (
      pathname.startsWith('/_next') ||
      pathname.startsWith('/api') ||
      pathname.startsWith('/favicon.ico') ||
      pathname.includes('.')
    ) {
      return NextResponse.next({ request })
    }

    const fakeSession = request.cookies.get('fintrack_fake_session')
    const isPublicRoute = pathname.startsWith('/login') || pathname.startsWith('/auth')

    if (!fakeSession && !isPublicRoute) {
      // Unauthenticated access to protected route
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      return NextResponse.redirect(url)
    }

    return NextResponse.next({ request })
  }

  async getUser() {
    const cookieStore = await cookies()
    const isLoggedIn = cookieStore.has('fintrack_fake_session')

    if (isLoggedIn) {
      const mockUser = {
        id: 'mock-user-id',
        email: process.env.AUTHORIZED_EMAIL || '',
        email_confirmed_at: new Date().toISOString(),
        role: 'authenticated',
        aud: 'authenticated',
        app_metadata: {},
        user_metadata: {},
        created_at: new Date().toISOString(),
      }
      return { data: { user: mockUser as User }, error: null }
    }

    return { data: { user: null }, error: { message: 'Auth session missing!' } }
  }
}
