import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { loadConfig } from '../src/config.js'
import { createWorkerClient } from '../src/supabase.js'

const baseEnv = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
} as NodeJS.ProcessEnv

describe('loadConfig', () => {
  it('fails closed without Supabase URL or credential', () => {
    assert.throws(() => loadConfig({} as NodeJS.ProcessEnv), /SUPABASE_URL/)
    assert.throws(
      () => loadConfig({ SUPABASE_URL: 'https://example.supabase.co' } as NodeJS.ProcessEnv),
      /SUPABASE_SERVICE_ROLE_KEY/
    )
    assert.throws(
      () => loadConfig({ ...baseEnv, SUPABASE_URL: '  ' }),
      /SUPABASE_URL/
    )
  })

  it('applies safe defaults and binds localhost only', () => {
    const config = loadConfig(baseEnv)
    assert.equal(config.host, '127.0.0.1')
    assert.equal(config.port, 8791)
    assert.equal(config.pollIntervalMs, 15_000)
    assert.equal(config.leaseSeconds, 1_800)
    assert.equal(config.maxAttempts, 3)
    assert.equal(config.bucket, 'statement-reader-jobs')
    assert.match(config.workDir, /statement-reader-jobs$/)
    assert.match(config.workerId, /^[0-9a-f-]{36}$/)
  })

  it('honours valid overrides, including a configured worker id', () => {
    const workerId = '550e8400-e29b-41d4-a716-446655440000'
    const config = loadConfig({
      ...baseEnv,
      STATEMENT_READER_WORK_DIR: '/tmp/custom-work',
      STATEMENT_READER_POLL_INTERVAL_MS: '5000',
      STATEMENT_READER_LEASE_SECONDS: '600',
      STATEMENT_READER_MAX_ATTEMPTS: '5',
      STATEMENT_READER_PORT: '9000',
      STATEMENT_READER_WORKER_ID: workerId,
    })
    assert.equal(config.workDir, '/tmp/custom-work')
    assert.equal(config.pollIntervalMs, 5_000)
    assert.equal(config.leaseSeconds, 600)
    assert.equal(config.maxAttempts, 5)
    assert.equal(config.port, 9_000)
    assert.equal(config.workerId, workerId)
  })

  it('falls back on out-of-range or non-numeric values and invalid worker ids', () => {
    const config = loadConfig({
      ...baseEnv,
      STATEMENT_READER_POLL_INTERVAL_MS: '10',
      STATEMENT_READER_LEASE_SECONDS: '999999',
      STATEMENT_READER_MAX_ATTEMPTS: 'nope',
      STATEMENT_READER_PORT: '80',
      STATEMENT_READER_WORKER_ID: 'not-a-uuid',
    })
    assert.equal(config.pollIntervalMs, 15_000)
    assert.equal(config.leaseSeconds, 1_800)
    assert.equal(config.maxAttempts, 3)
    assert.equal(config.port, 8791)
    assert.notEqual(config.workerId, 'not-a-uuid')
  })
})

describe('createWorkerClient', () => {
  it('builds a Supabase client from config without persisting a session', () => {
    const client = createWorkerClient(loadConfig(baseEnv))
    assert.equal(typeof client.rpc, 'function')
    assert.equal(typeof client.storage.from, 'function')
  })
})
