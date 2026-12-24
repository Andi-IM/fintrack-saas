import type { SupabaseClient } from '@supabase/supabase-js'
import { authorizeInvestmentRequest } from '../../_auth'
import { vaultGuardResponse } from '@/lib/auth/vault-guard'
import { isTrustedSessionMutation } from '@/lib/investments/same-origin'
import { createAdminClient } from '@/lib/supabase/admin'

const INGESTION_SECRET_ENV = 'PRICE_INGESTION_JOB_SECRET'
const MIN_SECRET_LENGTH = 32
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const GLOBAL_RATE_SCOPE = 'investment-price-refresh:global'
const USER_RATE_SCOPE_PREFIX = 'investment-price-refresh:user:'
const DEFAULT_RETRY_AFTER_SECONDS = 300
const BUSY_RETRY_AFTER_SECONDS = 60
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

type TriggerOutcome = 'ok' | 'busy' | 'failed'

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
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
    return `${new URL(raw).origin}/functions/v1`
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
): Promise<TriggerOutcome> {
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
    // 409 is the ingestion lease reporting that a run is already in progress.
    if (response.status === 409) return 'busy'
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok || !isSuccessfulIngestion(body)) {
      console.error('Price ingestion function failed', functionName, response.status)
      return 'failed'
    }
    return 'ok'
  } catch {
    console.error('Price ingestion function failed', functionName)
    return 'failed'
  }
}

type AttemptResult =
  | { kind: 'allowed' }
  | { kind: 'limited'; retryAfter: number }
  | { kind: 'unavailable' }

async function consumeAttempt(admin: SupabaseClient, scope: string): Promise<AttemptResult> {
  const { data, error } = await admin.rpc('consume_price_refresh_attempt', { p_scope: scope })
  if (error) {
    console.error('Price refresh rate limit check failed')
    return { kind: 'unavailable' }
  }
  const attempt = (Array.isArray(data) ? data[0] : data) as RateLimitRow | null | undefined
  if (!attempt) return { kind: 'unavailable' }
  if (attempt.allowed === true) return { kind: 'allowed' }
  return {
    kind: 'limited',
    retryAfter:
      typeof attempt.retry_after_seconds === 'number'
        ? Math.max(1, Math.ceil(attempt.retry_after_seconds))
        : DEFAULT_RETRY_AFTER_SECONDS,
  }
}

/**
 * Session-authenticated manual refresh for the signed-in owner. Ingestion runs
 * for the asset classes the owner holds, then only the owner's snapshot is
 * recomputed. Shared price history is global and is not owned by the user.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isTrustedSessionMutation(request)) {
    return jsonResponse(403, { success: false, error: 'Forbidden' })
  }

  const auth = await authorizeInvestmentRequest(request)
  if (!auth.ok) return vaultGuardResponse(auth.failure)

  const ingestionSecret = process.env[INGESTION_SECRET_ENV]
  const functionsUrl = resolveFunctionsUrl()
  if (!isUsableIngestionSecret(ingestionSecret) || !functionsUrl) {
    return jsonResponse(503, { success: false, error: 'Price refresh is not configured' })
  }

  let admin: SupabaseClient
  try {
    admin = createAdminClient()
  } catch {
    return jsonResponse(503, { success: false, error: 'Price refresh service unavailable' })
  }

  // Per-user first, then global: a user denied by their own window does not
  // spend the shared global attempt.
  for (const scope of [`${USER_RATE_SCOPE_PREFIX}${auth.userId}`, GLOBAL_RATE_SCOPE]) {
    const attempt = await consumeAttempt(admin, scope)
    if (attempt.kind === 'unavailable') {
      return jsonResponse(503, { success: false, error: 'Price refresh service unavailable' })
    }
    if (attempt.kind === 'limited') {
      return jsonResponse(
        429,
        { success: false, error: 'Price refresh is rate limited' },
        { 'Retry-After': String(attempt.retryAfter) },
      )
    }
  }

  // Holdings are read through the owner's session, so RLS limits the asset
  // classes to the caller's own portfolio. Paged so no class is dropped at max_rows.
  const assetClasses = new Set<string>()
  for (let from = 0; ; from += HOLDINGS_PAGE_SIZE) {
    const { data: page, error: holdingsError } = await auth.supabase
      .from('investment_holdings')
      .select('asset_class')
      .order('id', { ascending: true })
      .range(from, from + HOLDINGS_PAGE_SIZE - 1)
    if (holdingsError) {
      console.error('Price refresh holdings lookup failed')
      return jsonResponse(500, { success: false, error: 'Failed to load investment holdings' })
    }
    const rows = (page as Array<{ asset_class?: unknown }> | null) ?? []
    for (const row of rows) {
      if (typeof row.asset_class === 'string') assetClasses.add(row.asset_class)
    }
    if (rows.length < HOLDINGS_PAGE_SIZE) break
  }

  const functionNames = Array.from(
    new Set(
      Array.from(assetClasses)
        .map((assetClass) => ASSET_CLASS_FUNCTIONS[assetClass])
        .filter((name): name is string => typeof name === 'string'),
    ),
  )

  const outcomes = await Promise.all(
    functionNames.map(async (functionName) => ({
      functionName,
      outcome: await triggerFunction(functionsUrl, functionName, ingestionSecret),
    })),
  )
  if (outcomes.some((result) => result.outcome === 'busy')) {
    return jsonResponse(
      429,
      { success: false, error: 'Price refresh is already running' },
      { 'Retry-After': String(BUSY_RETRY_AFTER_SECONDS) },
    )
  }
  const failed = outcomes.filter((result) => result.outcome === 'failed').map((result) => result.functionName)

  let snapshotsRefreshed = true
  try {
    await auth.repo.refreshPortfolioSnapshot(auth.userId)
  } catch {
    console.error('Investment portfolio snapshot refresh failed')
    snapshotsRefreshed = false
  }

  const data = { triggered: functionNames, failed, snapshotsRefreshed }
  if (failed.length > 0 || !snapshotsRefreshed) {
    return jsonResponse(502, {
      success: false,
      error: failed.length > 0 ? 'Some price providers failed' : 'Failed to refresh portfolio snapshots',
      data,
    })
  }
  return jsonResponse(200, { success: true, data })
}
