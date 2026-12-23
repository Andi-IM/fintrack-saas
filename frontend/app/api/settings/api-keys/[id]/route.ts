import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { revokeApiKey } from '@/lib/auth/api-keys'
import { requireVaultSession, vaultGuardResponse } from '@/lib/auth/vault-guard'

export async function DELETE(
  _req: Request,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const params = await props.params
    const supabase = await createClient()
    const guard = await requireVaultSession(supabase)
    if (!guard.ok) return vaultGuardResponse(guard)

    if (!params.id) {
      return NextResponse.json({ success: false, error: 'Key ID is required' }, { status: 400 })
    }

    await revokeApiKey(guard.userId, params.id, supabase)

    return NextResponse.json({
      success: true,
      message: 'API Key berhasil dicabut.',
    })
  } catch {
    console.error('Error revoking API key')
    return NextResponse.json(
      { success: false, error: 'Failed to revoke API key' },
      { status: 500 }
    )
  }
}
