import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadConfig, type WorkerConfig } from './config.js'
import { normalizeErrorCode } from './jobs.js'
import { jobDir, listMarkers, readMarker, removeJobDir, writeMarker } from './markers.js'
import { validateResult } from './result.js'
import { createWorkerClient } from './supabase.js'

/**
 * Agent-facing CLI for the statement-reader pilot (ADR-094).
 *
 *   statement-reader list
 *   statement-reader complete <jobId> <result.json> [--allow-balance-mismatch]
 *   statement-reader fail <jobId> <error_code>
 *
 * `complete` validates the result schema and balance identity before the
 * lease-owner-checked write-back, then deletes the storage object and the
 * local copy. If storage deletion fails, the marker flips to
 * cleanup_pending and the worker sweep retries it.
 */

export interface CliDeps {
  config?: WorkerConfig
  createClient?: typeof createWorkerClient
  print?: (value: unknown) => void
  printError?: (message: string) => void
}

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const [command, ...args] = argv
  const config = deps.config ?? loadConfig()
  const print =
    deps.print ?? ((value: unknown) => console.log(JSON.stringify(value, null, 2)))
  const printError = deps.printError ?? ((message: string) => console.error(message))
  const makeClient = deps.createClient ?? createWorkerClient

  if (command === 'list') {
    const markers = await listMarkers(config.workDir)
    print(
      markers.map((marker) => ({
        jobId: marker.jobId,
        status: marker.status,
        mimeType: marker.mimeType,
        timezoneOffset: marker.timezoneOffset,
        claimedAt: marker.claimedAt,
        leaseExpiresAt: marker.leaseExpiresAt,
        localPath: join(jobDir(config.workDir, marker.jobId), marker.localFile),
      }))
    )
    return 0
  }

  if (command === 'complete') {
    const [jobId, resultPath, ...flags] = args
    if (!jobId || !resultPath) {
      printError('usage: statement-reader complete <jobId> <result.json> [--allow-balance-mismatch]')
      return 2
    }
    const marker = await readMarker(config.workDir, jobId)
    if (!marker || marker.status !== 'ready') {
      printError(JSON.stringify({ error: 'job_not_ready', jobId }))
      return 1
    }

    let raw: unknown
    try {
      raw = JSON.parse(await readFile(resultPath, 'utf8'))
    } catch {
      printError(JSON.stringify({ error: 'invalid_result_json', jobId }))
      return 1
    }

    const validated = validateResult(raw, {
      allowBalanceMismatch: flags.includes('--allow-balance-mismatch'),
    })
    if (!validated.ok) {
      printError(JSON.stringify({ error: 'result_validation_failed', jobId, details: validated.errors }))
      return 1
    }

    const client = makeClient(config)
    const { data, error } = await client.rpc('complete_statement_reader_job', {
      p_job_id: jobId,
      p_worker_id: marker.workerId,
      p_result: validated.result,
    })
    if (error || data !== true) {
      printError(JSON.stringify({ error: 'complete_rejected', jobId }))
      return 1
    }

    const { error: removeError } = await client.storage.from(config.bucket).remove([marker.filePath])
    if (removeError) {
      await writeMarker(config.workDir, { ...marker, status: 'cleanup_pending', terminalStatus: 'done' })
      print({ jobId, status: 'done', cleanup: 'pending' })
      return 0
    }
    await removeJobDir(config.workDir, jobId)
    print({ jobId, status: 'done', cleanup: 'done', warnings: validated.result.warnings ?? [] })
    return 0
  }

  if (command === 'fail') {
    const [jobId, rawErrorCode] = args
    if (!jobId) {
      printError('usage: statement-reader fail <jobId> <error_code>')
      return 2
    }
    const marker = await readMarker(config.workDir, jobId)
    if (!marker || marker.status !== 'ready') {
      printError(JSON.stringify({ error: 'job_not_ready', jobId }))
      return 1
    }
    const errorCode = normalizeErrorCode(rawErrorCode)
    const client = makeClient(config)
    const { data, error } = await client.rpc('fail_statement_reader_job', {
      p_job_id: jobId,
      p_worker_id: marker.workerId,
      p_error_code: errorCode,
    })
    if (error || data !== true) {
      printError(JSON.stringify({ error: 'fail_rejected', jobId }))
      return 1
    }

    const { error: removeError } = await client.storage.from(config.bucket).remove([marker.filePath])
    if (removeError) {
      await writeMarker(config.workDir, { ...marker, status: 'cleanup_pending', terminalStatus: 'failed' })
      print({ jobId, status: 'failed', errorCode, cleanup: 'pending' })
      return 0
    }
    await removeJobDir(config.workDir, jobId)
    print({ jobId, status: 'failed', errorCode, cleanup: 'done' })
    return 0
  }

  printError('usage: statement-reader <list|complete|fail> ...')
  return 2
}

const isMain = process.argv[1]?.endsWith('cli.js') || process.argv[1]?.endsWith('cli.ts')
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch(() => {
      console.error(JSON.stringify({ error: 'cli_failed' }))
      process.exit(1)
    })
}
