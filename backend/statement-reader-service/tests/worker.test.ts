import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { WorkerConfig } from '../src/config.js'
import { jobDir, listMarkers, writeMarker, type JobMarker } from '../src/markers.js'
import type { ClaimedJob } from '../src/supabase.js'
import {
  claimNextJob,
  failJob,
  materializeJob,
  pollOnce,
  startWorker,
  sweepCleanup,
  type WorkerState,
} from '../src/worker.js'

const WORKER_ID = '550e8400-e29b-41d4-a716-446655440000'
const JOB_ID = '550e8400-e29b-41d4-a716-446655440002'

async function testConfig(): Promise<WorkerConfig> {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'test-key',
    workDir: await mkdtemp(join(tmpdir(), 'statement-reader-worker-')),
    pollIntervalMs: 60_000,
    leaseSeconds: 1_800,
    maxAttempts: 3,
    host: '127.0.0.1',
    port: 0,
    workerId: WORKER_ID,
    bucket: 'statement-reader-jobs',
  }
}

function claimedJob(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: JOB_ID,
    user_id: 'user-1',
    status: 'processing',
    file_path: `user-1/${JOB_ID}.pdf`,
    filename: 'statement.pdf',
    mime_type: 'application/pdf',
    file_size: 16,
    timezone_offset: '+07:00',
    attempts: 1,
    lease_owner: WORKER_ID,
    lease_expires_at: '2026-12-23T08:00:00.000Z',
    ...overrides,
  }
}

interface FakeClientOptions {
  claimRows?: ClaimedJob[]
  claimError?: boolean
  downloadBytes?: Uint8Array | null
  downloadError?: boolean
  removeError?: boolean
  rpcError?: boolean
}

function fakeClient(options: FakeClientOptions = {}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []
  const removed: string[][] = []
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      if (name === 'claim_statement_reader_job') {
        return options.claimError
          ? { data: null, error: { message: 'claim exploded' } }
          : { data: options.claimRows ?? [], error: null }
      }
      return options.rpcError
        ? { data: null, error: { message: 'rpc exploded' } }
        : { data: true, error: null }
    },
    storage: {
      from: () => ({
        download: async () =>
          options.downloadError || options.downloadBytes === null
            ? { data: null, error: { message: 'not found' } }
            : {
                data: new Blob([options.downloadBytes ?? new TextEncoder().encode('%PDF-1.7 body')]),
                error: null,
              },
        remove: async (paths: string[]) => {
          removed.push(paths)
          return options.removeError
            ? { data: null, error: { message: 'remove exploded' } }
            : { data: [], error: null }
        },
      }),
    },
  }
  return { client: client as never, rpcCalls, removed }
}

function cleanupMarker(config: WorkerConfig): JobMarker {
  return {
    jobId: JOB_ID,
    userId: 'user-1',
    workerId: WORKER_ID,
    filePath: `user-1/${JOB_ID}.pdf`,
    localFile: 'document.pdf',
    filename: 'statement.pdf',
    mimeType: 'application/pdf',
    timezoneOffset: null,
    claimedAt: '2026-12-23T01:00:00.000Z',
    leaseExpiresAt: null,
    status: 'cleanup_pending',
    terminalStatus: 'done',
  }
}

describe('worker claim and fail', () => {
  it('claims the next job with lease parameters, or returns null when idle', async () => {
    const config = await testConfig()
    const withJob = fakeClient({ claimRows: [claimedJob()] })
    const job = await claimNextJob(config, withJob.client)
    assert.equal(job?.id, JOB_ID)
    assert.deepEqual(withJob.rpcCalls, [
      {
        name: 'claim_statement_reader_job',
        args: { p_worker_id: WORKER_ID, p_lease_seconds: 1_800, p_max_attempts: 3 },
      },
    ])

    const idle = fakeClient({ claimRows: [] })
    assert.equal(await claimNextJob(config, idle.client), null)
  })

  it('throws a stable code when the claim RPC fails', async () => {
    const config = await testConfig()
    const failing = fakeClient({ claimError: true })
    await assert.rejects(() => claimNextJob(config, failing.client), /claim_failed/)
  })

  it('fails a job through the lease-checked RPC and tolerates RPC errors', async () => {
    const config = await testConfig()
    const ok = fakeClient()
    await failJob(ok.client, config, JOB_ID, 'download_failed')
    assert.deepEqual(ok.rpcCalls, [
      {
        name: 'fail_statement_reader_job',
        args: { p_job_id: JOB_ID, p_worker_id: WORKER_ID, p_error_code: 'download_failed' },
      },
    ])

    const failing = fakeClient({ rpcError: true })
    await failJob(failing.client, config, JOB_ID, 'download_failed') // must not throw
  })
})

describe('materializeJob', () => {
  it('downloads the statement, writes it privately, and marks it ready', async () => {
    const config = await testConfig()
    const { client } = fakeClient()
    await materializeJob(config, client, claimedJob())

    const bytes = await readFile(join(jobDir(config.workDir, JOB_ID), 'document.pdf'))
    assert.match(bytes.toString(), /%PDF-1\.7/)
    const markers = await listMarkers(config.workDir)
    assert.equal(markers.length, 1)
    assert.equal(markers[0].status, 'ready')
    assert.equal(markers[0].localFile, 'document.pdf')
    assert.equal(markers[0].workerId, WORKER_ID)
  })

  it('uses a .bin extension for unknown mime types', async () => {
    const config = await testConfig()
    const { client } = fakeClient()
    await materializeJob(config, client, claimedJob({ mime_type: 'application/octet-stream' }))
    const markers = await listMarkers(config.workDir)
    assert.equal(markers[0].localFile, 'document.bin')
  })

  it('fails the job when the download fails', async () => {
    const config = await testConfig()
    const { client, rpcCalls } = fakeClient({ downloadError: true })
    await materializeJob(config, client, claimedJob())
    assert.equal(rpcCalls.at(-1)?.args.p_error_code, 'download_failed')
    assert.deepEqual(await listMarkers(config.workDir), [])
  })

  it('fails the job on empty or oversized downloads', async () => {
    const config = await testConfig()
    const empty = fakeClient({ downloadBytes: new Uint8Array(0) })
    await materializeJob(config, empty.client, claimedJob())
    assert.equal(empty.rpcCalls.at(-1)?.args.p_error_code, 'invalid_file_size')

    const oversized = fakeClient({ downloadBytes: new Uint8Array(4 * 1024 * 1024 + 1) })
    await materializeJob(config, oversized.client, claimedJob())
    assert.equal(oversized.rpcCalls.at(-1)?.args.p_error_code, 'invalid_file_size')
  })
})

describe('sweepCleanup and pollOnce', () => {
  it('retries pending cleanup and removes the local dir on success', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, cleanupMarker(config))
    const { client, removed } = fakeClient()
    await sweepCleanup(config, client)
    assert.deepEqual(removed, [[`user-1/${JOB_ID}.pdf`]])
    assert.deepEqual(await listMarkers(config.workDir), [])
  })

  it('keeps the marker when cleanup removal keeps failing', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, cleanupMarker(config))
    const { client } = fakeClient({ removeError: true })
    await sweepCleanup(config, client)
    const markers = await listMarkers(config.workDir)
    assert.equal(markers.length, 1)
    assert.equal(markers[0].status, 'cleanup_pending')
  })

  it('polls once: sweeps, claims, materializes, and reports ready jobs', async () => {
    const config = await testConfig()
    const { client } = fakeClient({ claimRows: [claimedJob()] })
    const state: WorkerState = {
      startedAt: '2026-12-23T00:00:00.000Z',
      lastPollAt: null,
      lastErrorCode: 'previous',
      readyJobs: 0,
    }
    await pollOnce(config, client, state)
    assert.ok(state.lastPollAt)
    assert.equal(state.lastErrorCode, null)
    assert.equal(state.readyJobs, 1)
  })

  it('records a stable error code when polling fails', async () => {
    const config = await testConfig()
    const { client } = fakeClient({ claimError: true })
    const state: WorkerState = {
      startedAt: '2026-12-23T00:00:00.000Z',
      lastPollAt: null,
      lastErrorCode: null,
      readyJobs: 0,
    }
    await pollOnce(config, client, state)
    assert.equal(state.lastErrorCode, 'poll_failed')
    assert.equal(state.readyJobs, 0)
  })
})

describe('startWorker', () => {
  it('does not overlap polls when a claim hangs past the interval', async () => {
    const config = await testConfig()
    config.pollIntervalMs = 10
    let claimCalls = 0
    const hangingClient = {
      rpc: async () => {
        claimCalls += 1
        return new Promise(() => {}) // never resolves
      },
      storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
    }
    const worker = await startWorker(config, hangingClient as never)
    try {
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(claimCalls, 1)
    } finally {
      await worker.close()
    }
  })

  it('serves localhost health and polls immediately', async () => {
    const config = await testConfig()
    const { client, rpcCalls } = fakeClient({ claimRows: [] })
    const worker = await startWorker(config, client)
    try {
      for (let i = 0; i < 50 && rpcCalls.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      assert.ok(rpcCalls.some((call) => call.name === 'claim_statement_reader_job'))
      assert.ok(worker.port && worker.port > 0)
      const response = await fetch(`http://127.0.0.1:${worker.port}/health`)
      assert.equal(response.status, 200)
      const health = (await response.json()) as Record<string, unknown>
      assert.equal(health.status, 'ok')
      assert.equal(health.readyJobs, 0)
      assert.ok(health.lastPollAt)
    } finally {
      await worker.close()
    }
  })
})
