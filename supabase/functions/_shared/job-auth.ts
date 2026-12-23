import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export const JOB_SECRET_ENV = 'PRICE_INGESTION_JOB_SECRET'
const MIN_SECRET_LENGTH = 32
export const JOB_LEASE_TTL_SECONDS = 600

export type JobAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 405 | 503; error: string }

export interface HoldingRow {
  symbol: string
  user_id: string
  asset_class?: string
}

export interface RowResult<T = unknown> {
  data: T | null
  error: unknown
}

export interface QueryBuilder extends PromiseLike<RowResult<HoldingRow[]>> {
  select(columns?: string): QueryBuilder
  eq(column: string, value: unknown): QueryBuilder
  in(column: string, values: unknown[]): QueryBuilder
  upsert(
    values: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): PromiseLike<{ data?: unknown; error: unknown }>
}

export interface JobClient {
  from(table: string): QueryBuilder
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data?: unknown; error: unknown }>
}

export interface JobHandlerDeps {
  getClient?: () => JobClient | Promise<JobClient>
}

// Supabase-issued JWTs (user or service_role) are never a scheduler credential.
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

function isUsableJobSecret(secret: string | undefined): secret is string {
  if (typeof secret !== 'string') return false
  if (new TextEncoder().encode(secret).length < MIN_SECRET_LENGTH) return false
  if (JWT_SHAPE.test(secret)) return false
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (serviceRoleKey && constantTimeEqual(secret, serviceRoleKey)) return false
  return true
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  if (ab.length !== bb.length) return false
  let diff = 0
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i]
  return diff === 0
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export function authorizeJobRequest(
  req: Request,
  secret: string | undefined = Deno.env.get(JOB_SECRET_ENV),
): JobAuthResult {
  if (req.method !== 'POST') {
    return { ok: false, status: 405, error: 'Method not allowed' }
  }
  if (!isUsableJobSecret(secret)) {
    return { ok: false, status: 503, error: 'Job authorization not configured' }
  }
  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header)
  if (!match || JWT_SHAPE.test(match[1]) || !constantTimeEqual(match[1], secret)) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }
  return { ok: true }
}

export async function createServiceClient(): Promise<JobClient> {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  ) as unknown as JobClient
}

export async function runWithJobLease(
  jobName: string,
  client: JobClient,
  run: () => Promise<Response>,
): Promise<Response> {
  const runId = crypto.randomUUID()
  let acquired
  try {
    acquired = await client.rpc('acquire_job_lease', {
      p_job_name: jobName,
      p_run_id: runId,
      p_ttl_seconds: JOB_LEASE_TTL_SECONDS,
    })
  } catch {
    return jsonResponse({ error: 'Job lease unavailable' }, 503)
  }
  if (acquired.error) return jsonResponse({ error: 'Job lease unavailable' }, 503)
  if (acquired.data !== true) {
    return jsonResponse({ error: 'Job already running' }, 409)
  }

  try {
    return await run()
  } finally {
    try {
      const released = await client.rpc('release_job_lease', {
        p_job_name: jobName,
        p_run_id: runId,
      })
      if (released.error) console.error('Job lease release failed', jobName)
    } catch {
      console.error('Job lease release failed', jobName)
    }
  }
}

export async function handleAuthorizedJob(
  req: Request,
  jobName: string,
  getClient: () => JobClient | Promise<JobClient>,
  work: (client: JobClient) => Promise<Response>,
): Promise<Response> {
  const auth = authorizeJobRequest(req)
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status)

  let client: JobClient
  try {
    client = await getClient()
  } catch {
    return jsonResponse({ error: 'Job service unavailable' }, 503)
  }

  return runWithJobLease(jobName, client, () => work(client))
}
