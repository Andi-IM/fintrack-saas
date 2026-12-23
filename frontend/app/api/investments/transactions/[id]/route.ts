import { authorizeInvestmentRequest } from '../../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'

function notFound(): Response {
  const response: ActionResponse<null> = {
    success: false,
    error: 'Transaction not found',
  }
  return new Response(JSON.stringify(response), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  })
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const { id } = await params
    const body = await request.json()
    const repo = auth.repo

    const existing = await repo.findTransactionById(id)
    if (!existing) return notFound()

    const destination = await repo.findHoldingById(body.holdingId)
    if (!destination) {
      const response: ActionResponse<null> = {
        success: false,
        error: 'Holding not found',
      }
      return new Response(JSON.stringify(response), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const updated = await repo.updateTransaction(id, {
      holding_id: body.holdingId,
      type: body.type,
      quantity: body.quantity,
      price: body.price,
      fees: body.fees ?? 0,
      taxes: body.taxes ?? 0,
      transaction_date: body.transactionDate,
      settlement_date: body.settlementDate ?? null,
      notes: body.notes ?? null,
      external_id: body.externalId ?? null,
    })
    if (!updated) return notFound()

    await repo.recalculateHoldingAvgPrice(existing.holding_id)
    if (updated.holding_id !== existing.holding_id) {
      await repo.recalculateHoldingAvgPrice(updated.holding_id)
    }

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Update transaction API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update transaction',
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
    const repo = auth.repo

    const existing = await repo.findTransactionById(id)
    if (!existing) return notFound()

    const deleted = await repo.deleteTransaction(id)
    if (!deleted) return notFound()

    await repo.recalculateHoldingAvgPrice(existing.holding_id)

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Delete transaction API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete transaction',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
