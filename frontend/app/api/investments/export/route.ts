import type { SupabaseClient } from '@supabase/supabase-js'
import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'
import type { InvestmentAccount } from '@/lib/repositories/types'

const EXPORT_FORMAT_VERSION = 1
const PAGE_SIZE = 1000

// PostgREST sends NUMERIC as a bare JSON number, and JavaScript cannot hold every
// NUMERIC(24, 8) value exactly. Casting to text makes Postgres write every digit.
const ACCOUNT_COLUMNS = 'id, name, type, broker, currency, created_at, updated_at'
const HOLDING_COLUMNS =
  'id, account_id, symbol, name, asset_class, quantity::text, avg_buy_price::text, currency, metadata, created_at, updated_at'
const TRANSACTION_COLUMNS =
  'id, holding_id, type, quantity::text, price::text, fees::text, taxes::text, transaction_date, settlement_date, notes, external_id, created_at, updated_at'
const SNAPSHOT_COLUMNS =
  'snapshot_date, total_value::text, total_cost::text, day_change::text, day_change_pct::text, created_at'

type ExportAccount = Pick<InvestmentAccount, 'id' | 'name' | 'type' | 'broker' | 'currency' | 'created_at' | 'updated_at'>

/** Decimal columns are exported as exact decimal strings, never as JSON numbers. */
interface ExportHolding {
  id: string
  account_id: string
  symbol: string
  name: string
  asset_class: string
  quantity: string
  avg_buy_price: string | null
  currency: string
  metadata: unknown
  created_at: string
  updated_at: string
}

interface ExportTransaction {
  id: string
  holding_id: string
  type: string
  quantity: string
  price: string
  fees: string
  taxes: string
  transaction_date: string
  settlement_date: string | null
  notes: string | null
  external_id: string | null
  created_at: string
  updated_at: string
}

interface ExportPortfolioSnapshot {
  snapshot_date: string
  total_value: string
  total_cost: string
  day_change: string | null
  day_change_pct: string | null
  created_at: string
}

interface InvestmentExportDocument {
  version: typeof EXPORT_FORMAT_VERSION
  exportedAt: string
  accounts: ExportAccount[]
  holdings: ExportHolding[]
  transactions: ExportTransaction[]
  portfolioSnapshots: ExportPortfolioSnapshot[]
}

type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>

/**
 * Reads every page of an owner-scoped query. Stops on the first short page, so a
 * default row limit cannot silently truncate the backup. Pages are ordered by a
 * unique key, so offsets stay stable.
 */
async function readAllPages<T>(readPage: (from: number, to: number) => PageResult<T>): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await readPage(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const page = data ?? []
    all.push(...page)
    if (page.length < PAGE_SIZE) return all
  }
}

function toExportAccount(account: ExportAccount): ExportAccount {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    broker: account.broker,
    currency: account.currency,
    created_at: account.created_at,
    updated_at: account.updated_at,
  }
}

function toExportHolding(holding: ExportHolding): ExportHolding {
  return {
    id: holding.id,
    account_id: holding.account_id,
    symbol: holding.symbol,
    name: holding.name,
    asset_class: holding.asset_class,
    quantity: holding.quantity,
    avg_buy_price: holding.avg_buy_price,
    currency: holding.currency,
    metadata: holding.metadata,
    created_at: holding.created_at,
    updated_at: holding.updated_at,
  }
}

function toExportTransaction(transaction: ExportTransaction): ExportTransaction {
  return {
    id: transaction.id,
    holding_id: transaction.holding_id,
    type: transaction.type,
    quantity: transaction.quantity,
    price: transaction.price,
    fees: transaction.fees,
    taxes: transaction.taxes,
    transaction_date: transaction.transaction_date,
    settlement_date: transaction.settlement_date,
    notes: transaction.notes,
    external_id: transaction.external_id,
    created_at: transaction.created_at,
    updated_at: transaction.updated_at,
  }
}

function toExportPortfolioSnapshot(snapshot: ExportPortfolioSnapshot): ExportPortfolioSnapshot {
  return {
    snapshot_date: snapshot.snapshot_date,
    total_value: snapshot.total_value,
    total_cost: snapshot.total_cost,
    day_change: snapshot.day_change,
    day_change_pct: snapshot.day_change_pct,
    created_at: snapshot.created_at,
  }
}

async function buildExportDocument(supabase: SupabaseClient, userId: string): Promise<InvestmentExportDocument> {
  const accounts = await readAllPages<ExportAccount>((from, to) =>
    supabase
      .from('investment_accounts')
      .select(ACCOUNT_COLUMNS)
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const holdings = await readAllPages<ExportHolding>((from, to) =>
    supabase
      .from('investment_holdings')
      .select(HOLDING_COLUMNS)
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const transactions = await readAllPages<ExportTransaction>((from, to) =>
    supabase
      .from('investment_transactions')
      .select(TRANSACTION_COLUMNS)
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const snapshots = await readAllPages<ExportPortfolioSnapshot>((from, to) =>
    supabase
      .from('portfolio_snapshots')
      .select(SNAPSHOT_COLUMNS)
      .eq('user_id', userId)
      .order('snapshot_date', { ascending: true })
      .range(from, to),
  )

  return {
    version: EXPORT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: accounts.map(toExportAccount),
    holdings: holdings.map(toExportHolding),
    transactions: transactions.map(toExportTransaction),
    portfolioSnapshots: snapshots.map(toExportPortfolioSnapshot),
  }
}

export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  try {
    const document = await buildExportDocument(auth.supabase, auth.userId)
    const body = JSON.stringify(document)
    // Import rejects files over the limit, so a larger backup would download but never restore.
    if (Buffer.byteLength(body, 'utf8') > MAX_INVESTMENT_BACKUP_BYTES) {
      const response: ActionResponse<null> = {
        success: false,
        error: 'Investment backup is too large to export (maximum 4 MiB).',
      }
      return new Response(JSON.stringify(response), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const filename = `fintrack-investments-${document.exportedAt.slice(0, 10)}.json`

    return new Response(body, {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch {
    console.error('Investment export API error')
    const response: ActionResponse<null> = {
      success: false,
      error: 'Failed to export investments',
    }
    return new Response(JSON.stringify(response), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
