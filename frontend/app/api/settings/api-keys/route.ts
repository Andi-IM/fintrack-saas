import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { listApiKeys, generateApiKey } from '@/lib/auth/api-keys'
import { requireVaultSession, vaultGuardResponse } from '@/lib/auth/vault-guard'

export async function GET() {
  try {
    const supabase = await createClient()
    const guard = await requireVaultSession(supabase)
    if (!guard.ok) return vaultGuardResponse(guard)

    const keys = await listApiKeys(guard.userId, supabase)
    return NextResponse.json({ success: true, data: keys })
  } catch {
    console.error('Error fetching API keys')
    return NextResponse.json(
      { success: false, error: 'Failed to fetch API keys' },
      { status: 500 }
    )
  }
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const guard = await requireVaultSession(supabase)
    if (!guard.ok) return vaultGuardResponse(guard)

    let name = 'Browser Extension Sync'
    try {
      const body: unknown = await req.json()
      const requestedName =
        body && typeof body === 'object' && 'name' in body
          ? body.name
          : undefined
      if (typeof requestedName === 'string') {
        name = requestedName.slice(0, 100).trim() || name
      }
    } catch {
      // Body is optional
    }

    // Pass the user's session client so RLS policy (auth.uid() = user_id) is satisfied
    const newKey = await generateApiKey(guard.userId, name, undefined, supabase)

    return NextResponse.json({
      success: true,
      data: newKey,
      message: 'API Key berhasil dibuat. Salin sekarang karena kunci tidak akan ditampilkan lagi.',
    }, { status: 201 })
  } catch {
    console.error('Error creating API key')
    return NextResponse.json(
      { success: false, error: 'Failed to create API key' },
      { status: 500 }
    )
  }
}
