import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { canTransition, isClaimable, normalizeErrorCode } from '../src/jobs.js'

describe('canTransition', () => {
  it('allows pending -> processing -> done/failed', () => {
    assert.equal(canTransition('pending', 'processing'), true)
    assert.equal(canTransition('processing', 'done'), true)
    assert.equal(canTransition('processing', 'failed'), true)
  })

  it('allows processing -> processing only as a lease re-claim', () => {
    assert.equal(canTransition('processing', 'processing'), true)
    assert.equal(canTransition('pending', 'pending'), false)
  })

  it('keeps terminal states final and forbids skipping processing', () => {
    assert.equal(canTransition('done', 'processing'), false)
    assert.equal(canTransition('failed', 'pending'), false)
    assert.equal(canTransition('pending', 'done'), false)
    assert.equal(canTransition('pending', 'failed'), false)
  })
})

describe('isClaimable', () => {
  const now = new Date('2026-12-23T07:00:00Z')

  it('claims pending jobs under the attempt cap', () => {
    assert.equal(
      isClaimable({ status: 'pending', attempts: 0, leaseExpiresAt: null }, now, 3),
      true
    )
    assert.equal(
      isClaimable({ status: 'pending', attempts: 3, leaseExpiresAt: null }, now, 3),
      false
    )
  })

  it('re-claims processing jobs only after lease expiry', () => {
    assert.equal(
      isClaimable(
        { status: 'processing', attempts: 1, leaseExpiresAt: '2026-12-23T06:59:00Z' },
        now,
        3
      ),
      true
    )
    assert.equal(
      isClaimable(
        { status: 'processing', attempts: 1, leaseExpiresAt: '2026-12-23T07:30:00Z' },
        now,
        3
      ),
      false
    )
  })

  it('never claims terminal jobs', () => {
    assert.equal(isClaimable({ status: 'done', attempts: 1, leaseExpiresAt: null }, now, 3), false)
    assert.equal(
      isClaimable({ status: 'failed', attempts: 1, leaseExpiresAt: null }, now, 3),
      false
    )
  })
})

describe('normalizeErrorCode', () => {
  it('keeps short machine-readable tokens and strips anything else', () => {
    assert.equal(normalizeErrorCode('download_failed'), 'download_failed')
    assert.equal(normalizeErrorCode('Balance Mismatch!!'), 'balance_mismatch__')
    assert.equal(normalizeErrorCode(''), 'unknown')
    assert.equal(normalizeErrorCode(undefined), 'unknown')
  })
})
