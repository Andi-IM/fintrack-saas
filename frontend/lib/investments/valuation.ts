import type { InvestmentHolding } from '@/lib/repositories/types'

export const BIBIT_SYMBOL_PREFIX = 'BIBIT-'
export const BIBIT_RDN_SYMBOL = 'BIBIT-RDN'

export type ValuedHoldingInput = Pick<InvestmentHolding, 'symbol' | 'quantity' | 'avg_buy_price' | 'metadata'>

export interface HoldingValuation {
  currentPrice: number | null
  marketValue: number
  costBasis: number
  gainLoss: number
  gainLossPct: number
}

/** Bibit synthetic positions (BIBIT-*) carry owner-scoped private amounts in metadata. */
export function isBibitSymbol(symbol: string): boolean {
  return symbol.startsWith(BIBIT_SYMBOL_PREFIX)
}

/** Reads a valid nonnegative finite metadata.market_value; returns null otherwise. */
export function readPrivateMarketValue(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const value = (metadata as Record<string, unknown>).market_value
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

/**
 * Single valuation source for every investment reader.
 * - Bibit synthetic positions use their own metadata.market_value total (incl. 0)
 *   and never shared price snapshots; missing/invalid metadata falls back to cost.
 * - RDN (BIBIT-RDN) has quantity = rupiah balance and unit price 1.
 * - Non-Bibit assets keep shared-price semantics (quantity * (sharedPrice ?? avg)).
 */
export function valueHolding(holding: ValuedHoldingInput, sharedPrice: number | null): HoldingValuation {
  const quantity = Number.isFinite(holding.quantity) ? holding.quantity : 0
  const avgBuyPrice = holding.avg_buy_price ?? 0
  const costBasis = quantity * avgBuyPrice

  let marketValue: number
  let currentPrice: number | null

  if (isBibitSymbol(holding.symbol)) {
    const privateValue = readPrivateMarketValue(holding.metadata)
    marketValue = privateValue ?? costBasis
    currentPrice = holding.symbol === BIBIT_RDN_SYMBOL
      ? 1
      : quantity > 0
        ? marketValue / quantity
        : null
  } else {
    currentPrice = sharedPrice
    marketValue = quantity * (sharedPrice ?? avgBuyPrice)
  }

  const gainLoss = marketValue - costBasis
  const gainLossPct = costBasis > 0 ? (gainLoss / costBasis) * 100 : 0

  return { currentPrice, marketValue, costBasis, gainLoss, gainLossPct }
}
