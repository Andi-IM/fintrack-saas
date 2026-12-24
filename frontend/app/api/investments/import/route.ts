import { z } from '@/lib/zod'
import { authorizeInvestmentRequest } from '../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'
import { isTrustedSessionMutation } from '@/lib/investments/same-origin'

const INVALID_FILE_ERROR = 'Invalid investment export file'
const NOT_EMPTY_ERROR =
  'Investment portfolio is not empty. Delete your investment data before importing a backup.'

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ])
)

function decimalPlaces(value: number): number {
  if (!Number.isFinite(value)) return Infinity
  const [mantissa, exponentPart] = value.toString().toLowerCase().split('e')
  const exponent = exponentPart ? Number(exponentPart) : 0
  const fraction = mantissa.includes('.') ? mantissa.split('.')[1].length : 0
  return Math.max(0, fraction - exponent)
}

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/

/**
 * Whether a decimal fits NUMERIC(integerDigits + scale, scale). Strings are checked
 * as text so no digit is lost to float rounding. JSON numbers are still accepted
 * because version 1 backups written before decimal strings store them as numbers.
 */
function fitsNumeric(value: string | number, integerDigits: number, scale: number): boolean {
  if (typeof value === 'number') {
    return (
      Number.isFinite(value) && Math.abs(value) < 10 ** integerDigits && decimalPlaces(value) <= scale
    )
  }
  if (!DECIMAL_STRING.test(value)) return false
  const [whole, fraction = ''] = value.replace('-', '').split('.')
  return whole.replace(/^0+(?=\d)/, '').length <= integerDigits && fraction.length <= scale
}

/** Matches the NUMERIC(precision, scale) columns in the investment schema. */
function boundedNumeric(integerDigits: number, scale: number) {
  return z
    .union([z.string(), z.number()])
    .refine((value) => fitsNumeric(value, integerDigits, scale), {
      message: 'Invalid numeric value or precision',
    })
}

const timestampSchema = z.string().datetime({ offset: true })

const exportAccountSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(500),
    type: z.enum(['stock', 'mutual_fund', 'crypto', 'gold', 'other']),
    broker: z.string().max(500).nullable(),
    currency: z.string().min(1).max(16),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict()

const exportHoldingSchema = z
  .object({
    id: z.string().uuid(),
    account_id: z.string().uuid(),
    symbol: z.string().min(1).max(200),
    name: z.string().min(1).max(1000),
    asset_class: z.enum(['equity', 'fixed_income', 'crypto', 'commodity', 'cash', 'other']),
    quantity: boundedNumeric(16, 8),
    avg_buy_price: boundedNumeric(16, 8).nullable(),
    currency: z.string().min(1).max(16),
    metadata: jsonValueSchema,
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict()

const exportTransactionSchema = z
  .object({
    id: z.string().uuid(),
    holding_id: z.string().uuid(),
    type: z.enum([
      'buy',
      'sell',
      'dividend',
      'split',
      'merge',
      'transfer_in',
      'transfer_out',
      'fee',
      'interest',
      'staking_reward',
      'airdrop',
    ]),
    quantity: boundedNumeric(16, 8),
    price: boundedNumeric(16, 8),
    fees: boundedNumeric(16, 8),
    taxes: boundedNumeric(16, 8),
    transaction_date: timestampSchema,
    settlement_date: timestampSchema.nullable(),
    notes: z.string().max(10000).nullable(),
    external_id: z.string().max(1000).nullable(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict()

const exportPortfolioSnapshotSchema = z
  .object({
    snapshot_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    total_value: boundedNumeric(22, 2),
    total_cost: boundedNumeric(22, 2),
    day_change: boundedNumeric(22, 2).nullable(),
    day_change_pct: boundedNumeric(6, 4).nullable(),
    created_at: timestampSchema,
  })
  .strict()

const investmentExportSchema = z
  .object({
    version: z.literal(1),
    exportedAt: timestampSchema,
    accounts: z.array(exportAccountSchema),
    holdings: z.array(exportHoldingSchema),
    transactions: z.array(exportTransactionSchema),
    portfolioSnapshots: z.array(exportPortfolioSnapshotSchema),
  })
  .strict()

type InvestmentExport = z.infer<typeof investmentExportSchema>

interface ImportCounts {
  accounts: number
  holdings: number
  transactions: number
  portfolioSnapshots: number
}

function countsOf(document: InvestmentExport): ImportCounts {
  return {
    accounts: document.accounts.length,
    holdings: document.holdings.length,
    transactions: document.transactions.length,
    portfolioSnapshots: document.portfolioSnapshots.length,
  }
}

function hasValidReferences(document: InvestmentExport): boolean {
  const accountIds = new Set<string>()
  for (const account of document.accounts) {
    if (accountIds.has(account.id)) return false
    accountIds.add(account.id)
  }

  const holdingIds = new Set<string>()
  const holdingSymbols = new Set<string>()
  for (const holding of document.holdings) {
    if (holdingIds.has(holding.id) || !accountIds.has(holding.account_id)) return false
    const symbolKey = `${holding.account_id}:${holding.symbol}`
    if (holdingSymbols.has(symbolKey)) return false
    holdingIds.add(holding.id)
    holdingSymbols.add(symbolKey)
  }

  const transactionIds = new Set<string>()
  for (const transaction of document.transactions) {
    if (transactionIds.has(transaction.id) || !holdingIds.has(transaction.holding_id)) return false
    transactionIds.add(transaction.id)
  }

  const snapshotDates = new Set<string>()
  for (const snapshot of document.portfolioSnapshots) {
    if (snapshotDates.has(snapshot.snapshot_date)) return false
    snapshotDates.add(snapshot.snapshot_date)
  }

  return true
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
      ...(headers ?? {}),
    },
  })
}

type ReadPayloadResult =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: string }

async function readImportPayload(request: Request): Promise<ReadPayloadResult> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  try {
    if (contentType.startsWith('multipart/form-data')) {
      const form = await request.formData()
      const file = form.get('file')
      if (!file || typeof file === 'string' || typeof (file as Blob).text !== 'function') {
        return { ok: false, status: 400, error: 'Import file is required' }
      }
      const blob = file as Blob
      if (blob.size > MAX_INVESTMENT_BACKUP_BYTES) {
        return { ok: false, status: 413, error: 'Import file is too large (maximum 4 MiB)' }
      }
      return { ok: true, text: await blob.text() }
    }

    const text = await request.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_INVESTMENT_BACKUP_BYTES) {
      return { ok: false, status: 413, error: 'Import file is too large (maximum 4 MiB)' }
    }
    return { ok: true, text }
  } catch {
    return { ok: false, status: 400, error: 'Import file is required' }
  }
}

function parseImportDocument(text: string): InvestmentExport | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  const result = investmentExportSchema.safeParse(parsed)
  if (!result.success) return null
  if (!hasValidReferences(result.data)) return null
  return result.data
}

export async function POST(request: Request): Promise<Response> {
  if (!isTrustedSessionMutation(request)) {
    return jsonResponse(403, { success: false, error: 'Forbidden' })
  }
  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  const payload = await readImportPayload(request)
  if (!payload.ok) return jsonResponse(payload.status, { success: false, error: payload.error })

  const document = parseImportDocument(payload.text)
  if (!document) return jsonResponse(400, { success: false, error: INVALID_FILE_ERROR })

  const { data, error } = await auth.supabase.rpc('import_investment_data', {
    p_payload: document,
  })

  if (error) {
    const code = typeof error.code === 'string' ? error.code : 'unknown'
    const message = typeof error.message === 'string' ? error.message : ''
    if (message.includes('investment_portfolio_not_empty')) {
      return jsonResponse(409, { success: false, error: NOT_EMPTY_ERROR })
    }
    if (code === '42501') {
      return jsonResponse(403, { success: false, error: 'Forbidden' })
    }
    if (['22023', '22P02', '22003', '22007', '22008', '23502', '23503', '23505', '23514'].includes(code)) {
      return jsonResponse(400, { success: false, error: INVALID_FILE_ERROR })
    }
    console.error('Investment import API error', code)
    return jsonResponse(500, { success: false, error: 'Failed to import investment data' })
  }

  return jsonResponse(200, {
    success: true,
    data: (data as ImportCounts | null) ?? countsOf(document),
  })
}
