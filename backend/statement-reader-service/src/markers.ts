import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Local job markers (ADR-094). One directory per claimed job under the work
 * dir: `document.<ext>` (mode 0600) plus `marker.json`. A Muse hook
 * watches for markers with status "ready" to wake the agent; the CLI reads
 * the marker to complete/fail the job with the matching lease owner.
 * Markers never contain statement content.
 */

export type MarkerStatus = 'ready' | 'cleanup_pending'

export interface JobMarker {
  jobId: string
  userId: string
  workerId: string
  filePath: string
  localFile: string
  filename: string
  mimeType: string
  timezoneOffset: string | null
  claimedAt: string
  leaseExpiresAt: string | null
  status: MarkerStatus
  terminalStatus?: 'done' | 'failed'
}

export function jobDir(workDir: string, jobId: string): string {
  return join(workDir, jobId)
}

export async function ensureWorkDir(workDir: string): Promise<void> {
  await mkdir(workDir, { recursive: true, mode: 0o700 })
}

export async function writeMarker(workDir: string, marker: JobMarker): Promise<void> {
  const dir = jobDir(workDir, marker.jobId)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = join(dir, 'marker.json.tmp')
  const finalPath = join(dir, 'marker.json')
  await writeFile(tmpPath, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 })
  await rename(tmpPath, finalPath)
}

export async function readMarker(workDir: string, jobId: string): Promise<JobMarker | null> {
  try {
    const raw = await readFile(join(jobDir(workDir, jobId), 'marker.json'), 'utf8')
    const parsed = JSON.parse(raw) as JobMarker
    if (!parsed || parsed.jobId !== jobId || typeof parsed.workerId !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

export async function listMarkers(workDir: string): Promise<JobMarker[]> {
  let entries: string[]
  try {
    entries = await readdir(workDir)
  } catch {
    return []
  }
  const markers: JobMarker[] = []
  for (const entry of entries) {
    const marker = await readMarker(workDir, entry)
    if (marker) markers.push(marker)
  }
  return markers.sort((a, b) => a.claimedAt.localeCompare(b.claimedAt))
}

export async function removeJobDir(workDir: string, jobId: string): Promise<void> {
  await rm(jobDir(workDir, jobId), { recursive: true, force: true })
}
