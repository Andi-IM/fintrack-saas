import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { loadConfig, type WorkerConfig } from './config.js'
import {
  ensureWorkDir,
  jobDir,
  listMarkers,
  removeJobDir,
  writeMarker,
  type JobMarker,
} from './markers.js'
import { createWorkerClient, type ClaimedJob } from './supabase.js'

/**
 * ADR-094 statement-reader worker.
 *
 * Pull-based by necessity: the Muse VM has no public inbound path, so this
 * process polls Supabase outbound, claims at most one job per cycle, downloads
 * the statement into the persistent work dir and writes a "ready" marker.
 * A Muse hook watching for ready markers wakes the agent, which reads
 * the document and submits the result through the CLI (src/cli.ts).
 *
 * Logs carry job ids and status codes only — never statement content,
 * filenames or credentials.
 */

const EXTENSION_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export interface WorkerState {
  startedAt: string
  lastPollAt: string | null
  lastErrorCode: string | null
  readyJobs: number
}

function log(event: string, fields: Record<string, string | number | null>): void {
  console.log(JSON.stringify({ event, ...fields }))
}

export async function claimNextJob(
  config: WorkerConfig,
  client: ReturnType<typeof createWorkerClient>
): Promise<ClaimedJob | null> {
  const { data, error } = await client.rpc('claim_statement_reader_job', {
    p_worker_id: config.workerId,
    p_lease_seconds: config.leaseSeconds,
    p_max_attempts: config.maxAttempts,
  })
  if (error) throw new Error('claim_failed')
  const rows = (data ?? []) as ClaimedJob[]
  return rows[0] ?? null
}

export async function failJob(
  client: ReturnType<typeof createWorkerClient>,
  config: WorkerConfig,
  jobId: string,
  errorCode: string
): Promise<void> {
  const { error } = await client.rpc('fail_statement_reader_job', {
    p_job_id: jobId,
    p_worker_id: config.workerId,
    p_error_code: errorCode,
  })
  if (error) log('statement_reader_fail_rpc_failed', { jobId, code: 'fail_rpc_failed' })
}

export async function materializeJob(
  config: WorkerConfig,
  client: ReturnType<typeof createWorkerClient>,
  job: ClaimedJob
): Promise<void> {
  const { data, error } = await client.storage.from(config.bucket).download(job.file_path)
  if (error || !data) {
    log('statement_reader_download_failed', { jobId: job.id, code: 'download_failed' })
    await failJob(client, config, job.id, 'download_failed')
    return
  }

  const bytes = new Uint8Array(await data.arrayBuffer())
  if (bytes.byteLength === 0 || bytes.byteLength > 4 * 1024 * 1024) {
    log('statement_reader_invalid_file', { jobId: job.id, code: 'invalid_file_size' })
    await failJob(client, config, job.id, 'invalid_file_size')
    return
  }

  const extension = EXTENSION_BY_MIME[job.mime_type] ?? 'bin'
  const localFile = `document.${extension}`
  const dir = jobDir(config.workDir, job.id)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, localFile), bytes, { mode: 0o600 })

  const marker: JobMarker = {
    jobId: job.id,
    userId: job.user_id,
    workerId: config.workerId,
    filePath: job.file_path,
    localFile,
    filename: job.filename,
    mimeType: job.mime_type,
    timezoneOffset: job.timezone_offset,
    claimedAt: new Date().toISOString(),
    leaseExpiresAt: job.lease_expires_at,
    status: 'ready',
  }
  await writeMarker(config.workDir, marker)
  log('statement_reader_job_ready', { jobId: job.id, attempts: job.attempts })
}

/** Retry storage deletion for jobs whose terminal cleanup was interrupted. */
export async function sweepCleanup(
  config: WorkerConfig,
  client: ReturnType<typeof createWorkerClient>
): Promise<void> {
  const markers = await listMarkers(config.workDir)
  for (const marker of markers) {
    if (marker.status !== 'cleanup_pending') continue
    const { error } = await client.storage.from(config.bucket).remove([marker.filePath])
    if (error) {
      log('statement_reader_cleanup_retry_failed', { jobId: marker.jobId, code: 'cleanup_failed' })
      continue
    }
    await removeJobDir(config.workDir, marker.jobId)
    log('statement_reader_cleanup_done', { jobId: marker.jobId })
  }
}

export async function pollOnce(
  config: WorkerConfig,
  client: ReturnType<typeof createWorkerClient>,
  state: WorkerState
): Promise<void> {
  state.lastPollAt = new Date().toISOString()
  try {
    await sweepCleanup(config, client)
    const job = await claimNextJob(config, client)
    if (job) await materializeJob(config, client, job)
    state.lastErrorCode = null
  } catch {
    // Stable code only; provider error bodies may echo request details.
    state.lastErrorCode = 'poll_failed'
    log('statement_reader_poll_failed', { code: 'poll_failed' })
  }
  const markers = await listMarkers(config.workDir)
  state.readyJobs = markers.filter((marker) => marker.status === 'ready').length
}

export interface RunningWorker {
  close: () => Promise<void>
  port: number | null
}

export async function startWorker(
  config: WorkerConfig,
  client: ReturnType<typeof createWorkerClient> = createWorkerClient(config)
): Promise<RunningWorker> {
  await ensureWorkDir(config.workDir)
  const state: WorkerState = {
    startedAt: new Date().toISOString(),
    lastPollAt: null,
    lastErrorCode: null,
    readyJobs: 0,
  }

  const app = Fastify({ logger: false })
  app.get('/health', async () => ({
    status: state.lastErrorCode ? 'degraded' : 'ok',
    startedAt: state.startedAt,
    lastPollAt: state.lastPollAt,
    lastErrorCode: state.lastErrorCode,
    readyJobs: state.readyJobs,
  }))
  await app.listen({ host: config.host, port: config.port })
  log('statement_reader_worker_started', { port: config.port })

  let polling = false
  const tick = async () => {
    if (polling) return
    polling = true
    try {
      await pollOnce(config, client, state)
    } finally {
      polling = false
    }
  }
  const timer = setInterval(() => void tick(), config.pollIntervalMs)
  // Do not block startup (or the health endpoint) on the first poll: a hung
  // claim RPC must not prevent supervision from seeing the worker.
  void tick()

  const close = async () => {
    clearInterval(timer)
    await app.close()
  }
  const shutdown = async () => {
    await close()
    process.exit(0)
  }
  process.on('SIGTERM', () => void shutdown())
  process.on('SIGINT', () => void shutdown())
  const bound = app.server.address()
  return { close, port: bound && typeof bound === 'object' ? bound.port : null }
}

const isMain = process.argv[1]?.endsWith('worker.js') || process.argv[1]?.endsWith('worker.ts')
if (isMain) {
  startWorker(loadConfig()).catch(() => {
    console.error(JSON.stringify({ event: 'statement_reader_worker_start_failed', code: 'start_failed' }))
    process.exit(1)
  })
}
