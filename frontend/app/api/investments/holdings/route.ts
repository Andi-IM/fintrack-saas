import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'
import type { Json } from '@/lib/database.types'

export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const body = await request.json()

    const holding = await auth.repo.createHolding({
      account_id: body.accountId,
      symbol: body.symbol,
      name: body.name,
      asset_class: body.assetClass,
      quantity: body.quantity,
      avg_buy_price: body.avgBuyPrice ?? null,
      currency: body.currency,
      metadata: (body.metadata ?? {}) as Json,
    })

    const response: ActionResponse<{ holdingId: string }> = {
      success: true,
      data: { holdingId: holding.id },
    }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Create holding API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create holding',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
