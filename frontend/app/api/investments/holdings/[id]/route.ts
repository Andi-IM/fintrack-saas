import { authorizeInvestmentRequest } from '../../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'
import type { Json } from '@/lib/database.types'

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const { id } = await params
    const body = await request.json()

    await auth.repo.updateHolding(id, {
      account_id: body.accountId,
      symbol: body.symbol,
      name: body.name,
      asset_class: body.assetClass,
      quantity: body.quantity,
      avg_buy_price: body.avgBuyPrice ?? null,
      currency: body.currency,
      metadata: (body.metadata ?? {}) as Json,
    })

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Update holding API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update holding',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const { id } = await params

    await auth.repo.deleteHolding(id)

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Delete holding API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete holding',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
