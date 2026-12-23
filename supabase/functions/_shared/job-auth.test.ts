import assert from 'node:assert/strict'
import {
  authorizeJobRequest,
  JOB_SECRET_ENV,
  type HoldingRow,
  type JobAuthResult,
  type JobClient,
  type QueryBuilder,
} from './job-auth.ts'
import { handler as cryptoHandler } from '../price-ingestion-crypto/index.ts'
import { handler as goldHandler } from '../price-ingestion-gold/index.ts'
import { handler as idxHandler } from '../price-ingestion-idx/index.ts'
import { handler as mutualFundsHandler } from '../price-ingestion-mutual-funds/index.ts'
import { handler as refreshHandler } from '../refresh-portfolio-snapshots/index.ts'

function failureStatus(result: JobAuthResult): number | null {
  return result.ok ? null : result.status
}

const SECRET = 's'.repeat(48)
const SERVICE_ROLE_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.not-the-secret'
const USER_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEifQ.not-the-secret'

type Handler = (
  req: Request,
  getClient?: () => JobClient | Promise<JobClient>,
) => Promise<Response>

const handlers: Array<[string, Handler]> = [
  ['price-ingestion-crypto', cryptoHandler],
  ['price-ingestion-gold', goldHandler],
  ['price-ingestion-idx', idxHandler],
  ['price-ingestion-mutual-funds', mutualFundsHandler],
  ['refresh-portfolio-snapshots', refreshHandler],
]

interface RpcCall {
  fn: string
  args: Record<string, unknown>
}

function makeClient(options: {
  acquireData?: unknown
  acquireError?: unknown
  holdings?: HoldingRow[]
} = {}) {
  const rpcCalls: RpcCall[] = []
  const fromCalls: string[] = []
  const rows = options.holdings ?? []
  const query: QueryBuilder = {
    select: () => query,
    eq: () => query,
    in: () => query,
    upsert: () => Promise.resolve({ data: null, error: null }),
    then: (onfulfilled, onrejected) =>
      Promise.resolve({ data: rows, error: null }).then(onfulfilled, onrejected),
  }
  const client: JobClient = {
    from(table) {
      fromCalls.push(table)
      return query
    },
    rpc(fn, args) {
      rpcCalls.push({ fn, args })
      if (fn === 'acquire_job_lease') {
        return Promise.resolve({
          data: options.acquireData ?? true,
          error: options.acquireError ?? null,
        })
      }
      return Promise.resolve({ data: true, error: null })
    },
  }
  return { client, rpcCalls, fromCalls }
}

function jobRequest(token?: string | null, method = 'POST'): Request {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (token !== undefined && token !== null) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  return new Request('https://functions.test/job', { method, headers })
}

function withSecret<T>(secret: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (secret === undefined) Deno.env.delete(JOB_SECRET_ENV)
  else Deno.env.set(JOB_SECRET_ENV, secret)
  return fn()
}

Deno.test('authorizeJobRequest enforces method, secret config and constant-time bearer match', () => {
  assert.deepEqual(authorizeJobRequest(jobRequest(SECRET, 'GET'), SECRET), {
    ok: false,
    status: 405,
    error: 'Method not allowed',
  })
  assert.deepEqual(authorizeJobRequest(jobRequest(SECRET), undefined), {
    ok: false,
    status: 503,
    error: 'Job authorization not configured',
  })
  assert.equal(failureStatus(authorizeJobRequest(jobRequest(SECRET), 'short')), 503)
  assert.equal(failureStatus(authorizeJobRequest(jobRequest(SERVICE_ROLE_JWT), SERVICE_ROLE_JWT)), 503)
  assert.equal(failureStatus(authorizeJobRequest(jobRequest(), SECRET)), 401)
  assert.equal(failureStatus(authorizeJobRequest(jobRequest('wrong-secret'), SECRET)), 401)
  assert.equal(authorizeJobRequest(jobRequest(SECRET), SECRET).ok, true)
})

for (const [jobName, handler] of handlers) {
  Deno.test(`${jobName}: rejects missing, wrong, user and service-role tokens before client work`, async () => {
    await withSecret(SECRET, async () => {
      for (const token of [undefined, 'wrong-token', USER_JWT, SERVICE_ROLE_JWT]) {
        let clientCreated = 0
        const { client, rpcCalls, fromCalls } = makeClient()
        const res = await handler(jobRequest(token), () => {
          clientCreated++
          return client
        })
        assert.equal(res.status, 401)
        assert.equal(clientCreated, 0)
        assert.equal(rpcCalls.length, 0)
        assert.equal(fromCalls.length, 0)
      }
    })
  })

  Deno.test(`${jobName}: fails closed with 503 when secret is missing or too short`, async () => {
    for (const secret of [undefined, 'x'.repeat(31)]) {
      await withSecret(secret, async () => {
        let clientCreated = 0
        const { client } = makeClient()
        const res = await handler(jobRequest(SECRET), () => {
          clientCreated++
          return client
        })
        assert.equal(res.status, 503)
        assert.equal(clientCreated, 0)
      })
    }
  })

  Deno.test(`${jobName}: valid secret runs work under lease and releases matching run id`, async () => {
    await withSecret(SECRET, async () => {
      const { client, rpcCalls, fromCalls } = makeClient()
      const res = await handler(jobRequest(SECRET), () => client)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.success, true)
      assert.ok(fromCalls.includes('investment_holdings'))

      const acquire = rpcCalls.filter((c) => c.fn === 'acquire_job_lease')
      const release = rpcCalls.filter((c) => c.fn === 'release_job_lease')
      assert.equal(acquire.length, 1)
      assert.equal(release.length, 1)
      assert.equal(acquire[0].args.p_job_name, jobName)
      assert.equal(acquire[0].args.p_ttl_seconds, 600)
      assert.match(String(acquire[0].args.p_run_id), /^[0-9a-f-]{36}$/i)
      assert.equal(release[0].args.p_job_name, jobName)
      assert.equal(release[0].args.p_run_id, acquire[0].args.p_run_id)
    })
  })

  Deno.test(`${jobName}: held lease returns 409 without provider work`, async () => {
    await withSecret(SECRET, async () => {
      const { client, rpcCalls, fromCalls } = makeClient({ acquireData: false })
      const res = await handler(jobRequest(SECRET), () => client)
      assert.equal(res.status, 409)
      assert.deepEqual(await res.json(), { error: 'Job already running' })
      assert.equal(fromCalls.length, 0)
      assert.equal(rpcCalls.filter((c) => c.fn === 'release_job_lease').length, 0)
    })
  })

  Deno.test(`${jobName}: lease acquiry error fails closed without work`, async () => {
    await withSecret(SECRET, async () => {
      const { client, fromCalls } = makeClient({ acquireError: new Error('db down') })
      const res = await handler(jobRequest(SECRET), () => client)
      assert.equal(res.status, 503)
      assert.equal(fromCalls.length, 0)
    })
  })
}
