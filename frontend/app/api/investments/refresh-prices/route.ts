import type { SupabaseClient } from '@supabase/supabase-js'
import { authorizePriceRefreshJob } from '../_auth'
import { createAdminClient } from '@/lib/supabase/admin'

const INGESTION_SECRET_ENV = 'PRICE_INGESTION_JOB_SECRET'
const MIN_SECRET_LENGTH = 32
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const RATE_LIMIT_SCOPE = 'investment-price-refresh'
const DEFAULT_RETRY_AFTER_SECONDS = 300
const FETCH_TIMEOUT_MS = 15_000
/** Matches the API max_rows cap in supabase/config.toml. */
const HOLDINGS_PAGE_SIZE = 1000

/** Holdings asset_class -> existing price-ingestion Edge Function. */
const ASSET_CLASS_FUNCTIONS: Record<string, string> = {
  crypto: 'price-ingestion-crypto',
  commodity: 'price-ingestion-gold',
  equity: 'price-ingestion-idx',
  fixed_income: 'price-ingestion-mutual-funds',
}

interface RateLimitRow {
  allowed: boolean
  retry_after_seconds: number
}

interface PriceRefreshResult {
  triggered: string[]
  failed: string[]
  snapshotsRefreshed: boolean
}

function jsonResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(headers ?? {}),
    },
  })
}

function resolveFunctionsUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!raw) return null
  try {
    const origin = new URL(raw).origin
    return `${origin}/functions/v1`
  } catch {
    return null
  }
}

function isUsableIngestionSecret(secret: string | undefined): secret is string {
  if (typeof secret !== 'string') return false
  if (Buffer.byteLength(secret) < MIN_SECRET_LENGTH) return false
  return !JWT_SHAPE.test(secret)
}

/**
 * An ingestion run counts only when it reports success and wrote at least one price.
 * The IDX function returns success even when it upserted no symbol.
 */
function isSuccessfulIngestion(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  const result = body as { success?: unknown; updated?: unknown; totalSymbols?: unknown }
  if (result.success !== true) return false
  if (typeof result.totalSymbols === 'number' && result.totalSymbols > 0 && result.updated === 0) return false
  return true
}

async function triggerFunction(
  functionsUrl: string,
  functionName: string,
  secret: string,
): Promise<boolean> {
  try {
    const response = await fetch(`${functionsUrl}/${functionName}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok || !isSuccessfulIngestion(body)) {
      console.error('Price ingestion function failed', functionName, response.status)
      return false
    }
    return true
  } catch {
    console.error('Price ingestion function failed', functionName)
    return false
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = authorizePriceRefreshJob(request)
  if (!auth.ok) {
    return jsonResponse(auth.status, { success: false, error: auth.error })
  }

  const ingestionSecret = process.env[INGESTION_SECRET_ENV]
  const functionsUrl = resolveFunctionsUrl()

  let admin: SupabaseClient
  try {
    admin = createAdminClient()
  } catch {
    return jsonResponse(503, { success: false, error: 'Price refresh service unavailable' })
  }

  const { data: limitData, error: limitError } = await admin.rpc('consume_price_refresh_attempt', {
    p_scope: RATE_LIMIT_SCOPE,
  })
  if (limitError) {
    console.error('Price refresh rate limit check failed')
    return jsonResponse(503, { success: false, error: 'Price refresh service unavailable' })
  }

  const attempt = (Array.isArray(limitData) ? limitData[0] : limitData) as
    | RateLimitRow
    | null
    | undefined
  if (!attempt || attempt.allowed !== true) {
    const retryAfter =
      typeof attempt?.retry_after_seconds === 'number'
        ? Math.max(1, Math.ceil(attempt.retry_after_seconds))
        : DEFAULT_RETRY_AFTER_SECONDS
    return jsonResponse(
      429,
      { success: false, error: 'Price refresh is rate limited' },
      { 'Retry-After': String(retryAfter) },
    )
  }

  if (!isUsableIngestionSecret(ingestionSecret) || !functionsUrl) {
    return jsonResponse(503, {
      success: false,
      error: 'Price refresh is not configured',
    })
  }

  // Page through every holding: an unpaged select stops at the API max_rows
  // cap, which could drop a whole asset class from ingestion while the route
  // still reports success. Ordered by id so offsets stay stable.
  const holdings: Array<{ asset_class?: unknown }> = []
  for (let from = 0; ; from += HOLDINGS_PAGE_SIZE) {
    const { data: page, error: holdingsError } = await admin
      .from('investment_holdings')
      .select('asset_class')
      .order('id', { ascending: true })
      .range(from, from + HOLDINGS_PAGE_SIZE - 1)
    if (holdingsError) {
      console.error('Price refresh holdings lookup failed')
      return jsonResponse(500, { success: false, error: 'Failed to load investment holdings' })
    }
    const rows = (page as Array<{ asset_class?: unknown }> | null) ?? []
    holdings.push(...rows)
    if (rows.length < HOLDINGS_PAGE_SIZE) break
  }

  const assetClasses = new Set(
    holdings
      .map((row) => row.asset_class)
      .filter((value): value is string => typeof value === 'string'),
  )
  const functionNames = Array.from(
    new Set(
      Array.from(assetClasses)
        .map((assetClass) => ASSET_CLASS_FUNCTIONS[assetClass])
        .filter((functionName): functionName is string => typeof functionName === 'string'),
    ),
  )

  const results = await Promise.all(
    functionNames.map(async (functionName) => ({
      functionName,
      ok: await triggerFunction(functionsUrl, functionName, ingestionSecret),
    })),
  )
  const failed = results.filter((result) => !result.ok).map((result) => result.functionName)

  let snapshotsRefreshed = false
  const { error: snapshotError } = await admin.rpc('refresh_all_portfolio_snapshots')
  if (snapshotError) {
    console.error('Investment portfolio snapshot refresh failed')
  } else {
    snapshotsRefreshed = true
  }

  const ok = failed.length === 0 && snapshotsRefreshed
  const data: PriceRefreshResult = {
    triggered: functionNames,
    failed,
    snapshotsRefreshed,
  }
  if (!ok) {
    return jsonResponse(502, {
      success: false,
      error:
        failed.length > 0
          ? 'Some price providers failed'
          : 'Failed to refresh portfolio snapshots',
      data,
    })
  }
  return jsonResponse(200, { success: true, data })
}
