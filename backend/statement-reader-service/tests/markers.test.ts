import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  ensureWorkDir,
  jobDir,
  listMarkers,
  readMarker,
  removeJobDir,
  writeMarker,
  type JobMarker,
} from '../src/markers.js'

function marker(jobId: string, claimedAt: string): JobMarker {
  return {
    jobId,
    userId: 'user-1',
    workerId: 'worker-1',
    filePath: `user-1/${jobId}.pdf`,
    localFile: 'document.pdf',
    filename: 'statement.pdf',
    mimeType: 'application/pdf',
    timezoneOffset: '+07:00',
    claimedAt,
    leaseExpiresAt: null,
    status: 'ready',
  }
}

describe('job markers', () => {
  it('writes, reads, lists in claim order, and removes markers', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'statement-reader-markers-'))
    await ensureWorkDir(workDir)
    await writeMarker(workDir, marker('job-b', '2026-12-23T02:00:00.000Z'))
    await writeMarker(workDir, marker('job-a', '2026-12-23T01:00:00.000Z'))

    const read = await readMarker(workDir, 'job-a')
    assert.equal(read?.jobId, 'job-a')
    assert.equal(read?.status, 'ready')
    const raw = await readFile(join(jobDir(workDir, 'job-a'), 'marker.json'), 'utf8')
    assert.equal(JSON.parse(raw).workerId, 'worker-1')
    if (process.platform !== 'win32') {
      const mode = (await stat(join(jobDir(workDir, 'job-a'), 'marker.json'))).mode & 0o777
      assert.equal(mode, 0o600)
    }

    const listed = await listMarkers(workDir)
    assert.deepEqual(listed.map((entry) => entry.jobId), ['job-a', 'job-b'])

    await removeJobDir(workDir, 'job-a')
    assert.equal(await readMarker(workDir, 'job-a'), null)
    assert.deepEqual((await listMarkers(workDir)).map((entry) => entry.jobId), ['job-b'])
  })

  it('returns null for missing, corrupt, or mismatched markers', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'statement-reader-markers-'))
    assert.equal(await readMarker(workDir, 'missing'), null)
    assert.deepEqual(await listMarkers(join(workDir, 'does-not-exist')), [])

    await writeMarker(workDir, marker('job-x', '2026-12-23T01:00:00.000Z'))
    await writeFile(join(jobDir(workDir, 'job-x'), 'marker.json'), 'not json')
    assert.equal(await readMarker(workDir, 'job-x'), null)

    await writeFile(
      join(jobDir(workDir, 'job-x'), 'marker.json'),
      JSON.stringify({ jobId: 'someone-else', workerId: 'worker-1' })
    )
    assert.equal(await readMarker(workDir, 'job-x'), null)
    assert.deepEqual(await listMarkers(workDir), [])
  })
})
