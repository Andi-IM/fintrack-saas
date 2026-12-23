import { authorizeInvestmentRequest } from '../../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'
import type { HoldingWithValue } from '@/lib/repositories/types'

export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const overview = await auth.repo.getInvestmentOverview()

    const data: HoldingWithValue[] = overview.topHoldings

    const response: ActionResponse<HoldingWithValue[]> = {
      success: true,
      data,
    }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Fetch all holdings API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch holdings',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
