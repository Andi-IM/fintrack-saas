import { authorizeInvestmentRequest } from '../../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { isBibitSymbol, valueHolding } from '@/lib/investments/valuation'
import { ActionResponse } from '@/lib/actions/types'
import type { HoldingWithValue, AccountWithHoldings } from '@/lib/repositories/types'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const { id } = await params
    const repo = auth.repo

    const result = await repo.findAccountById(id)
    if (!result) {
      const response: ActionResponse<null> = {
        success: false,
        error: 'Account not found',
      }
      return new Response(JSON.stringify(response), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const holdings = await repo.findHoldingsByAccount(id)

    const enrichedHoldings: HoldingWithValue[] = []
    for (const holding of holdings) {
      const sharedPrice = isBibitSymbol(holding.symbol)
        ? null
        : (await repo.findLatestPrice(holding.symbol, holding.asset_class))?.price ?? null
      const valuation = valueHolding(holding, sharedPrice)

      enrichedHoldings.push({
        id: holding.id,
        accountId: id,
        accountName: result.name,
        symbol: holding.symbol,
        name: holding.name,
        assetClass: holding.asset_class,
        quantity: holding.quantity,
        avgBuyPrice: holding.avg_buy_price,
        currentPrice: valuation.currentPrice,
        currency: holding.currency,
        marketValue: valuation.marketValue,
        costBasis: valuation.costBasis,
        gainLoss: valuation.gainLoss,
        gainLossPct: valuation.gainLossPct,
      })
    }

    const totalValue = enrichedHoldings.reduce((sum, h) => sum + h.marketValue, 0)
    const totalCost = enrichedHoldings.reduce((sum, h) => sum + h.costBasis, 0)
    const gainLoss = totalValue - totalCost
    const gainLossPct = totalCost > 0 ? (gainLoss / totalCost) * 100 : 0

    const data: AccountWithHoldings = {
      id: result.id,
      name: result.name,
      type: result.type,
      broker: result.broker,
      currency: result.currency,
      totalValue,
      totalCost,
      gainLoss,
      gainLossPct,
      holdingsCount: enrichedHoldings.length,
      holdings: enrichedHoldings,
    }

    const response: ActionResponse<AccountWithHoldings> = {
      success: true,
      data,
    }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Fetch account with holdings API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch account',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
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

    await auth.repo.updateAccount(id, body)

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Update account API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update account',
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

    await auth.repo.deleteAccount(id)

    const response: ActionResponse<void> = { success: true }
    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error: unknown) {
    console.error('Delete account API error')
    const response: ActionResponse<null> = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete account',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
