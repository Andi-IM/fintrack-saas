import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'

export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const { searchParams } = new URL(request.url)
    const holdingId = searchParams.get('holdingId')
    const repo = auth.repo

    if (holdingId) {
      const transactions = await repo.findTransactionsByHolding(holdingId)
      const response: ActionResponse<typeof transactions> = {
        success: true,
        data: transactions,
      }
      return new Response(JSON.stringify(response), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // If no holdingId, return empty - the frontend filters by holdingId
    const response: ActionResponse<never[]> = {
      success: true,
      data: [],
    }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Fetch transactions API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch transactions',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const body = await request.json()
    const repo = auth.repo

    const holding = await repo.findHoldingById(body.holdingId)
    if (!holding) {
      const response: ActionResponse<null> = {
        success: false,
        error: 'Holding not found',
      }
      return new Response(JSON.stringify(response), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const transaction = await repo.createTransaction({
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

    // Recalculate holding avg price after buy/transfer_in
    if (body.type === 'buy' || body.type === 'transfer_in') {
      await repo.recalculateHoldingAvgPrice(body.holdingId)
    }

    const response: ActionResponse<{ transactionId: string }> = {
      success: true,
      data: { transactionId: transaction.id },
    }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Create transaction API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create transaction',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
