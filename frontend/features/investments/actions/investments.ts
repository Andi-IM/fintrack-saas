'use server'

import { z } from 'zod'
import { invalidateCache } from '@/lib/cache'
import { getInvestmentRepository } from '@/lib/repositories/investments'
import { requireVaultSession } from '@/lib/auth/vault-guard'
import { isBibitSymbol, valueHolding } from '@/lib/investments/valuation'
import { ActionResponse } from '@/lib/actions/types'
import type {
  InvestmentOverview,
  InvestmentAccountSummary,
  HoldingWithValue,
  InvestmentRepository,
} from '@/lib/repositories/types'
import type { Json } from '@/lib/database.types'

// ─── Types ───

export interface InvestmentOverviewResponse extends InvestmentOverview {}

export interface AccountWithHoldings extends InvestmentAccountSummary {
  holdings: HoldingWithValue[]
}

// ─── Validation Schemas ───

const investmentAccountSchema = z.object({
  name: z.string().min(1, 'Account name is required').max(100),
  type: z.enum(['stock', 'mutual_fund', 'crypto', 'gold', 'other']),
  broker: z.string().max(100).optional(),
  currency: z.string().length(3).default('IDR'),
})

const investmentHoldingSchema = z.object({
  accountId: z.string().uuid('Invalid account ID'),
  symbol: z.string().min(1, 'Symbol is required').max(20).toUpperCase(),
  name: z.string().min(1, 'Name is required').max(200),
  assetClass: z.enum(['equity', 'fixed_income', 'crypto', 'commodity', 'cash', 'other']),
  quantity: z.number().positive('Quantity must be positive'),
  avgBuyPrice: z.number().positive('Average buy price must be positive').optional(),
  currency: z.string().length(3).default('IDR'),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const investmentTransactionSchema = z.object({
  holdingId: z.string().uuid('Invalid holding ID'),
  type: z.enum([
    'buy', 'sell', 'dividend', 'split', 'merge',
    'transfer_in', 'transfer_out', 'fee', 'interest',
    'staking_reward', 'airdrop'
  ]),
  quantity: z.number().positive('Quantity must be positive'),
  price: z.number().positive('Price must be positive'),
  fees: z.number().min(0).default(0),
  taxes: z.number().min(0).default(0),
  transactionDate: z.string().datetime('Invalid transaction date'),
  settlementDate: z.string().datetime('Invalid settlement date').optional(),
  notes: z.string().max(1000).optional(),
  externalId: z.string().max(100).optional(),
})

// ─── Authorization helper ───

type AuthorizedRepo =
  | { ok: true; repo: InvestmentRepository; userId: string }
  | { ok: false; response: ActionResponse<never> }

async function authorizeRepo(): Promise<AuthorizedRepo> {
  const guard = await requireVaultSession()
  if (!guard.ok) {
    return { ok: false, response: { success: false, error: guard.error } }
  }
  return {
    ok: true,
    userId: guard.userId,
    repo: getInvestmentRepository({ userId: guard.userId }),
  }
}

function failure(error: unknown, fallback: string): ActionResponse<never> {
  return { success: false, error: error instanceof Error ? error.message : fallback }
}

// ─── Analytics ───

export async function getInvestmentOverview(): Promise<ActionResponse<InvestmentOverviewResponse>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  try {
    const overview = await auth.repo.getInvestmentOverview()
    return { success: true, data: overview }
  } catch (error: unknown) {
    console.error('Error fetching investment overview')
    return { success: false, error: 'Failed to fetch investment overview' }
  }
}

export async function getAccountWithHoldings(accountId: string): Promise<ActionResponse<AccountWithHoldings>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  const repo = auth.repo
  try {
    const [account, holdings] = await Promise.all([
      repo.findAccountById(accountId),
      repo.findHoldingsByAccount(accountId),
    ])

    if (!account) {
      return { success: false, error: 'Account not found' }
    }

    const enrichedHoldings: HoldingWithValue[] = []
    for (const holding of holdings) {
      const sharedPrice = isBibitSymbol(holding.symbol)
        ? null
        : (await repo.findLatestPrice(holding.symbol, holding.asset_class))?.price ?? null
      const valuation = valueHolding(holding, sharedPrice)

      enrichedHoldings.push({
        id: holding.id,
        accountId: account.id,
        accountName: account.name,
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

    return {
      success: true,
      data: {
        id: account.id,
        name: account.name,
        type: account.type,
        broker: account.broker,
        currency: account.currency,
        totalValue,
        totalCost,
        gainLoss,
        gainLossPct,
        holdingsCount: enrichedHoldings.length,
        holdings: enrichedHoldings,
      },
    }
  } catch (error: unknown) {
    console.error('Error fetching account with holdings')
    return { success: false, error: 'Failed to fetch account details' }
  }
}

// ─── Account CRUD ───

export async function createInvestmentAccount(
  input: z.input<typeof investmentAccountSchema>
): Promise<ActionResponse<{ accountId: string }>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentAccountSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  try {
    const account = await auth.repo.createAccount({
      ...parsed.data,
      broker: parsed.data.broker ?? null,
    })
    invalidateCache(['/investments'])
    return { success: true, data: { accountId: account.id } }
  } catch (error: unknown) {
    console.error('Error creating investment account')
    return failure(error, 'Failed to create investment account')
  }
}

export async function updateInvestmentAccount(
  id: string,
  input: z.input<typeof investmentAccountSchema>
): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentAccountSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  try {
    await auth.repo.updateAccount(id, {
      ...parsed.data,
      broker: parsed.data.broker ?? null,
    })
    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error updating investment account')
    return { success: false, error: 'Failed to update investment account' }
  }
}

export async function deleteInvestmentAccount(id: string): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  try {
    await auth.repo.deleteAccount(id)
    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error deleting investment account')
    return { success: false, error: 'Failed to delete investment account' }
  }
}

// ─── Holding CRUD ───

export async function createHolding(
  input: z.input<typeof investmentHoldingSchema>
): Promise<ActionResponse<{ holdingId: string }>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentHoldingSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const account = await auth.repo.findAccountById(parsed.data.accountId)
  if (!account) {
    return { success: false, error: 'Account not found' }
  }

  try {
    const holding = await auth.repo.createHolding({
      account_id: parsed.data.accountId,
      symbol: parsed.data.symbol,
      name: parsed.data.name,
      asset_class: parsed.data.assetClass,
      quantity: parsed.data.quantity,
      avg_buy_price: parsed.data.avgBuyPrice ?? null,
      currency: parsed.data.currency,
      metadata: (parsed.data.metadata ?? {}) as Json,
    })
    invalidateCache(['/investments'])
    return { success: true, data: { holdingId: holding.id } }
  } catch (error: unknown) {
    console.error('Error creating holding')
    return failure(error, 'Failed to create holding')
  }
}

export async function updateHolding(
  id: string,
  input: z.input<typeof investmentHoldingSchema>
): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentHoldingSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const [existing, account] = await Promise.all([
    auth.repo.findHoldingById(id),
    auth.repo.findAccountById(parsed.data.accountId),
  ])
  if (!existing) return { success: false, error: 'Holding not found' }
  if (!account) return { success: false, error: 'Account not found' }

  try {
    await auth.repo.updateHolding(id, {
      account_id: parsed.data.accountId,
      symbol: parsed.data.symbol,
      name: parsed.data.name,
      asset_class: parsed.data.assetClass,
      quantity: parsed.data.quantity,
      avg_buy_price: parsed.data.avgBuyPrice ?? null,
      currency: parsed.data.currency,
      metadata: (parsed.data.metadata ?? {}) as Json,
    })
    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error updating holding')
    return { success: false, error: 'Failed to update holding' }
  }
}

export async function deleteHolding(id: string): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  try {
    await auth.repo.deleteHolding(id)
    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error deleting holding')
    return { success: false, error: 'Failed to delete holding' }
  }
}

export async function recalculateHoldingAvgPrice(holdingId: string): Promise<ActionResponse<number>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  const holding = await auth.repo.findHoldingById(holdingId)
  if (!holding) {
    return { success: false, error: 'Holding not found' }
  }
  try {
    const avgPrice = await auth.repo.recalculateHoldingAvgPrice(holdingId)
    invalidateCache(['/investments'])
    return { success: true, data: avgPrice }
  } catch (error: unknown) {
    console.error('Error recalculating avg price')
    return { success: false, error: 'Failed to recalculate average price' }
  }
}

// ─── Transaction CRUD ───

export async function createTransaction(
  input: z.input<typeof investmentTransactionSchema>
): Promise<ActionResponse<{ transactionId: string }>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentTransactionSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const holding = await auth.repo.findHoldingById(parsed.data.holdingId)
  if (!holding) {
    return { success: false, error: 'Holding not found' }
  }

  try {
    const transaction = await auth.repo.createTransaction({
      holding_id: parsed.data.holdingId,
      type: parsed.data.type,
      quantity: parsed.data.quantity,
      price: parsed.data.price,
      fees: parsed.data.fees,
      taxes: parsed.data.taxes,
      transaction_date: parsed.data.transactionDate,
      settlement_date: parsed.data.settlementDate ?? null,
      notes: parsed.data.notes ?? null,
      external_id: parsed.data.externalId ?? null,
    })

    // Recalculate holding avg price after buy/transfer_in
    if (parsed.data.type === 'buy' || parsed.data.type === 'transfer_in') {
      await auth.repo.recalculateHoldingAvgPrice(parsed.data.holdingId)
    }

    invalidateCache(['/investments'])
    return { success: true, data: { transactionId: transaction.id } }
  } catch (error: unknown) {
    console.error('Error creating transaction')
    return failure(error, 'Failed to create transaction')
  }
}

export async function updateTransaction(
  id: string,
  input: z.input<typeof investmentTransactionSchema>
): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const parsed = investmentTransactionSchema.safeParse(input)
  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const existing = await auth.repo.findTransactionById(id)
  if (!existing) {
    return { success: false, error: 'Transaction not found' }
  }

  const destination = await auth.repo.findHoldingById(parsed.data.holdingId)
  if (!destination) {
    return { success: false, error: 'Holding not found' }
  }

  try {
    const updated = await auth.repo.updateTransaction(id, {
      holding_id: parsed.data.holdingId,
      type: parsed.data.type,
      quantity: parsed.data.quantity,
      price: parsed.data.price,
      fees: parsed.data.fees,
      taxes: parsed.data.taxes,
      transaction_date: parsed.data.transactionDate,
      settlement_date: parsed.data.settlementDate ?? null,
      notes: parsed.data.notes ?? null,
      external_id: parsed.data.externalId ?? null,
    })
    if (!updated) {
      return { success: false, error: 'Transaction not found' }
    }

    await auth.repo.recalculateHoldingAvgPrice(existing.holding_id)
    if (updated.holding_id !== existing.holding_id) {
      await auth.repo.recalculateHoldingAvgPrice(updated.holding_id)
    }

    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error updating transaction')
    return { success: false, error: 'Failed to update transaction' }
  }
}

export async function deleteTransaction(
  id: string
): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response

  const existing = await auth.repo.findTransactionById(id)
  if (!existing) {
    return { success: false, error: 'Transaction not found' }
  }

  try {
    const deleted = await auth.repo.deleteTransaction(id)
    if (!deleted) {
      return { success: false, error: 'Transaction not found' }
    }
    await auth.repo.recalculateHoldingAvgPrice(existing.holding_id)
    invalidateCache(['/investments'])
    return { success: true }
  } catch (error: unknown) {
    console.error('Error deleting transaction')
    return { success: false, error: 'Failed to delete transaction' }
  }
}

// ─── Portfolio Snapshot ───

export async function refreshPortfolioSnapshot(): Promise<ActionResponse<{ snapshotDate: string }>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  try {
    const snapshot = await auth.repo.refreshPortfolioSnapshot(auth.userId)
    invalidateCache(['/investments'])
    return { success: true, data: { snapshotDate: snapshot.snapshot_date } }
  } catch (error: unknown) {
    console.error('Error refreshing portfolio snapshot')
    return { success: false, error: 'Failed to refresh portfolio snapshot' }
  }
}

// ─── Price Snapshots (for cron/service role) ───

export async function upsertPriceSnapshot(
  input: {
    symbol: string
    assetClass: string
    price: number
    currency: string
    source: string
    timestamp?: string
  }
): Promise<ActionResponse<void>> {
  const auth = await authorizeRepo()
  if (!auth.ok) return auth.response
  if (isBibitSymbol(input.symbol) || input.source.toLowerCase() === 'bibit') {
    return { success: false, error: 'Bibit positions are valued from owner-scoped metadata, not shared price snapshots' }
  }
  try {
    await auth.repo.upsertPriceSnapshot({
      symbol: input.symbol,
      asset_class: input.assetClass,
      price: input.price,
      currency: input.currency,
      source: input.source,
      timestamp: input.timestamp ?? new Date().toISOString(),
    })
    return { success: true }
  } catch (error: unknown) {
    console.error('Error upserting price snapshot')
    return { success: false, error: 'Failed to save price snapshot' }
  }
}
