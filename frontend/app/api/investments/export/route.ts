import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { ActionResponse } from '@/lib/actions/types'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'
import type {
  InvestmentAccount,
  InvestmentHolding,
  InvestmentRepository,
  InvestmentTransaction,
  PortfolioSnapshot,
} from '@/lib/repositories/types'

const EXPORT_FORMAT_VERSION = 1
const PAGE_SIZE = 1000

type ExportAccount = Pick<InvestmentAccount, 'id' | 'name' | 'type' | 'broker' | 'currency' | 'created_at' | 'updated_at'>
type ExportHolding = Pick<
  InvestmentHolding,
  | 'id'
  | 'account_id'
  | 'symbol'
  | 'name'
  | 'asset_class'
  | 'quantity'
  | 'avg_buy_price'
  | 'currency'
  | 'metadata'
  | 'created_at'
  | 'updated_at'
>
type ExportTransaction = Pick<
  InvestmentTransaction,
  | 'id'
  | 'holding_id'
  | 'type'
  | 'quantity'
  | 'price'
  | 'fees'
  | 'taxes'
  | 'transaction_date'
  | 'settlement_date'
  | 'notes'
  | 'external_id'
  | 'created_at'
  | 'updated_at'
>
type ExportPortfolioSnapshot = Pick<
  PortfolioSnapshot,
  'snapshot_date' | 'total_value' | 'total_cost' | 'day_change' | 'day_change_pct' | 'created_at'
>

interface InvestmentExportDocument {
  version: typeof EXPORT_FORMAT_VERSION
  exportedAt: string
  accounts: ExportAccount[]
  holdings: ExportHolding[]
  transactions: ExportTransaction[]
  portfolioSnapshots: ExportPortfolioSnapshot[]
}

/**
 * Reads every page of a repository query. Stops on the first short page, so a
 * repository default limit cannot silently truncate the backup.
 */
async function readAllPages<T>(readPage: (offset: number) => Promise<T[]>): Promise<T[]> {
  const all: T[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await readPage(offset)
    all.push(...page)
    if (page.length < PAGE_SIZE) return all
  }
}

function toExportAccount(account: InvestmentAccount): ExportAccount {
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

function toExportHolding(holding: InvestmentHolding): ExportHolding {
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

function toExportTransaction(transaction: InvestmentTransaction): ExportTransaction {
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

function toExportPortfolioSnapshot(snapshot: PortfolioSnapshot): ExportPortfolioSnapshot {
  return {
    snapshot_date: snapshot.snapshot_date,
    total_value: snapshot.total_value,
    total_cost: snapshot.total_cost,
    day_change: snapshot.day_change,
    day_change_pct: snapshot.day_change_pct,
    created_at: snapshot.created_at,
  }
}

async function buildExportDocument(repo: InvestmentRepository, userId: string): Promise<InvestmentExportDocument> {
  const accounts = await readAllPages((offset) => repo.findAccounts(PAGE_SIZE, offset))
  const holdings: InvestmentHolding[] = []
  const transactions: InvestmentTransaction[] = []

  for (const account of accounts) {
    const accountHoldings = await readAllPages((offset) =>
      repo.findHoldingsByAccount(account.id, PAGE_SIZE, offset),
    )
    holdings.push(...accountHoldings)
    for (const holding of accountHoldings) {
      transactions.push(
        ...(await readAllPages((offset) => repo.findTransactionsByHolding(holding.id, PAGE_SIZE, offset))),
      )
    }
  }

  const snapshots = await readAllPages((offset) => repo.findPortfolioSnapshots(userId, PAGE_SIZE, offset))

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
    const document = await buildExportDocument(auth.repo, auth.userId)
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
