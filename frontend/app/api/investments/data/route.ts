import { z } from '@/lib/zod'
import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { isTrustedSessionMutation } from '@/lib/investments/same-origin'

const deleteRequestSchema = z.object({ confirmation: z.literal('DELETE') }).strict()

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  })
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isTrustedSessionMutation(request)) {
    return jsonResponse(403, { success: false, error: 'Forbidden' })
  }
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse(400, {
      success: false,
      error: 'Type DELETE to confirm deleting all investment data',
    })
  }

  const parsed = deleteRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonResponse(400, {
      success: false,
      error: 'Type DELETE to confirm deleting all investment data',
    })
  }

  const { data, error } = await auth.supabase.rpc('delete_investment_data')
  if (error) {
    const code = typeof error.code === 'string' ? error.code : 'unknown'
    if (code === '42501') {
      return jsonResponse(403, { success: false, error: 'Forbidden' })
    }
    console.error('Investment delete API error', code)
    return jsonResponse(500, { success: false, error: 'Failed to delete investment data' })
  }

  return jsonResponse(200, { success: true, data })
}
