import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { main } from '../src/cli.js'
import type { WorkerConfig } from '../src/config.js'
import { listMarkers, writeMarker, type JobMarker } from '../src/markers.js'

const WORKER_ID = '550e8400-e29b-41d4-a716-446655440000'
const JOB_ID = '550e8400-e29b-41d4-a716-446655440002'

async function testConfig(): Promise<WorkerConfig> {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'test-key',
    workDir: await mkdtemp(join(tmpdir(), 'statement-reader-cli-')),
    pollIntervalMs: 15_000,
    leaseSeconds: 1_800,
    maxAttempts: 3,
    host: '127.0.0.1',
    port: 8791,
    workerId: WORKER_ID,
    bucket: 'statement-reader-jobs',
  }
}

function readyMarker(): JobMarker {
  return {
    jobId: JOB_ID,
    userId: 'user-1',
    workerId: WORKER_ID,
    filePath: `user-1/${JOB_ID}.pdf`,
    localFile: 'document.pdf',
    filename: 'statement.pdf',
    mimeType: 'application/pdf',
    timezoneOffset: '+07:00',
    claimedAt: '2026-12-23T01:00:00.000Z',
    leaseExpiresAt: null,
    status: 'ready',
  }
}

const validResult = {
  bank: 'BSI',
  statementPeriod: '01/12/2026',
  openingBalance: 2_000_000,
  closingBalance: 1_750_000,
  items: [
    {
      date: '2026-12-03T08:00:00+07:00',
      name: 'Transfer keluar',
      amount: 250_000,
      type: 'expense',
      category: 'Transfer',
      bank: 'BSI',
    },
  ],
}

interface FakeOptions {
  rpcData?: unknown
  rpcError?: boolean
  removeError?: boolean
}

function harness(config: WorkerConfig, options: FakeOptions = {}) {
  const printed: unknown[] = []
  const errors: string[] = []
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []
  const removed: string[][] = []
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      return options.rpcError
        ? { data: null, error: { message: 'rpc exploded' } }
        : { data: options.rpcData ?? true, error: null }
    },
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          removed.push(paths)
          return options.removeError
            ? { data: null, error: { message: 'remove exploded' } }
            : { data: [], error: null }
        },
      }),
    },
  }
  return {
    printed,
    errors,
    rpcCalls,
    removed,
    deps: {
      config,
      createClient: () => client as never,
      print: (value: unknown) => printed.push(value),
      printError: (message: string) => errors.push(message),
    },
  }
}

async function writeResult(config: WorkerConfig, value: unknown): Promise<string> {
  const path = join(config.workDir, 'result.json')
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
  return path
}

describe('statement-reader CLI', () => {
  it('lists ready jobs with their local paths', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config)
    assert.equal(await main(['list'], h.deps), 0)
    const listed = h.printed[0] as Array<Record<string, unknown>>
    assert.equal(listed.length, 1)
    assert.equal(listed[0].jobId, JOB_ID)
    assert.match(String(listed[0].localPath), /document\.pdf$/)
  })

  it('rejects unknown commands and missing arguments with usage', async () => {
    const config = await testConfig()
    const h = harness(config)
    assert.equal(await main([], h.deps), 2)
    assert.equal(await main(['complete'], h.deps), 2)
    assert.equal(await main(['fail'], h.deps), 2)
    assert.ok(h.errors.some((line) => line.includes('usage: statement-reader')))
  })

  it('refuses to complete or fail a job that is not ready', async () => {
    const config = await testConfig()
    const h = harness(config)
    const resultPath = await writeResult(config, validResult)
    assert.equal(await main(['complete', JOB_ID, resultPath], h.deps), 1)
    assert.equal(await main(['fail', JOB_ID, 'download_failed'], h.deps), 1)
    assert.ok(h.errors.every((line) => line.includes('job_not_ready')))
    assert.deepEqual(h.rpcCalls, [])
  })

  it('rejects unreadable result JSON and schema/balance validation failures', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config)

    const badJson = await writeResult(config, '{not json')
    assert.equal(await main(['complete', JOB_ID, badJson], h.deps), 1)
    assert.ok(h.errors.at(-1)?.includes('invalid_result_json'))

    const invalid = await writeResult(config, { ...validResult, rawText: 'dump' })
    assert.equal(await main(['complete', JOB_ID, invalid], h.deps), 1)
    assert.ok(h.errors.at(-1)?.includes('result_validation_failed'))

    const mismatched = await writeResult(config, { ...validResult, closingBalance: 123 })
    assert.equal(await main(['complete', JOB_ID, mismatched], h.deps), 1)
    assert.ok(h.errors.at(-1)?.includes('result_validation_failed'))
    assert.deepEqual(h.rpcCalls, [])
  })

  it('completes a job, deletes storage and local copies, and prints warnings', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config)
    const resultPath = await writeResult(config, { ...validResult, closingBalance: 123 })

    const code = await main(
      ['complete', JOB_ID, resultPath, '--allow-balance-mismatch'],
      h.deps
    )
    assert.equal(code, 0)
    assert.equal(h.rpcCalls[0].name, 'complete_statement_reader_job')
    assert.equal(h.rpcCalls[0].args.p_worker_id, WORKER_ID)
    const submitted = h.rpcCalls[0].args.p_result as { warnings?: string[]; totalItems?: number }
    assert.equal(submitted.totalItems, 1)
    assert.match(submitted.warnings?.[0] ?? '', /Balance mismatch/)
    assert.deepEqual(h.removed, [[`user-1/${JOB_ID}.pdf`]])
    assert.deepEqual(await listMarkers(config.workDir), [])
    const printed = h.printed[0] as { status: string; cleanup: string; warnings: string[] }
    assert.equal(printed.status, 'done')
    assert.equal(printed.cleanup, 'done')
    assert.equal(printed.warnings.length, 1)
  })

  it('keeps a cleanup_pending marker when storage deletion fails after complete', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config, { removeError: true })
    const resultPath = await writeResult(config, validResult)

    assert.equal(await main(['complete', JOB_ID, resultPath], h.deps), 0)
    const markers = await listMarkers(config.workDir)
    assert.equal(markers[0].status, 'cleanup_pending')
    assert.equal(markers[0].terminalStatus, 'done')
    assert.deepEqual(h.printed[0], { jobId: JOB_ID, status: 'done', cleanup: 'pending' })
  })

  it('reports a rejected complete write-back', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config, { rpcData: false })
    const resultPath = await writeResult(config, validResult)
    assert.equal(await main(['complete', JOB_ID, resultPath], h.deps), 1)
    assert.ok(h.errors.at(-1)?.includes('complete_rejected'))
    assert.deepEqual(h.removed, [])
  })

  it('fails a job with a normalized error code and cleans up', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config)
    assert.equal(await main(['fail', JOB_ID, 'Download FAILED!!'], h.deps), 0)
    assert.equal(h.rpcCalls[0].name, 'fail_statement_reader_job')
    assert.equal(h.rpcCalls[0].args.p_error_code, 'download_failed__')
    assert.deepEqual(h.removed, [[`user-1/${JOB_ID}.pdf`]])
    assert.deepEqual(await listMarkers(config.workDir), [])
    assert.deepEqual(h.printed[0], {
      jobId: JOB_ID,
      status: 'failed',
      errorCode: 'download_failed__',
      cleanup: 'done',
    })
  })

  it('keeps a cleanup_pending marker when storage deletion fails after fail', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config, { removeError: true })
    assert.equal(await main(['fail', JOB_ID], h.deps), 0)
    const markers = await listMarkers(config.workDir)
    assert.equal(markers[0].status, 'cleanup_pending')
    assert.equal(markers[0].terminalStatus, 'failed')
    assert.deepEqual(h.printed[0], {
      jobId: JOB_ID,
      status: 'failed',
      errorCode: 'unknown',
      cleanup: 'pending',
    })
  })

  it('reports a rejected fail write-back', async () => {
    const config = await testConfig()
    await writeMarker(config.workDir, readyMarker())
    const h = harness(config, { rpcError: true })
    assert.equal(await main(['fail', JOB_ID, 'download_failed'], h.deps), 1)
    assert.ok(h.errors.at(-1)?.includes('fail_rejected'))
  })
})
