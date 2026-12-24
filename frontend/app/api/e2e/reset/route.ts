import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { resetDB } from '@/lib/repositories/fs-mock-db'
import { revalidatePath } from 'next/cache'
import { FAKE_SESSION_COOKIE_NAME, hasFakeSession, isE2EMode } from '@/lib/e2e-mode'
import { isValidResetSecret } from '@/lib/e2e-reset-auth'

export async function POST(request: Request) {
  // The endpoint does not exist outside E2E mode.
  if (!isE2EMode()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  if (!isValidResetSecret(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const cookieStore = await cookies()
  if (!hasFakeSession(cookieStore.get(FAKE_SESSION_COOKIE_NAME)?.value)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    resetDB()
    revalidatePath('/', 'layout')
    return NextResponse.json({ success: true, message: 'Mock database reset successfully' })
  } catch (error) {
    console.error('Failed to reset DB:', error instanceof Error ? error.name : 'unknown')
    return NextResponse.json({ error: 'Failed to reset database' }, { status: 500 })
  }
}
