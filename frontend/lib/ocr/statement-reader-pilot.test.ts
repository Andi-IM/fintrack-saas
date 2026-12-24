import { describe, expect, it } from 'vitest'
import {
  canTransitionJobStatus,
  checkStatementBalance,
  isPilotUser,
  parsePilotAllowlist,
  validateStatementReaderResult,
} from './statement-reader-pilot'

const USER_ID = '550e8400-e29b-41d4-a716-446655440000'
const OTHER_ID = '550e8400-e29b-41d4-a716-446655440001'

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
      type: 'expense' as const,
      category: 'Transfer',
      bank: 'BSI',
    },
  ],
}

describe('pilot allowlist', () => {
  it('is off when the env value is empty or unset (fail closed)', () => {
    expect(parsePilotAllowlist(undefined)).toEqual([])
    expect(parsePilotAllowlist('')).toEqual([])
    expect(isPilotUser(USER_ID, undefined)).toBe(false)
    expect(isPilotUser(USER_ID, '')).toBe(false)
  })

  it('matches only listed UUIDs, case-insensitively, ignoring junk entries', () => {
    const raw = `not-a-uuid, ${USER_ID.toUpperCase()} ,`
    expect(parsePilotAllowlist(raw)).toEqual([USER_ID])
    expect(isPilotUser(USER_ID, raw)).toBe(true)
    expect(isPilotUser(OTHER_ID, raw)).toBe(false)
  })
})

describe('job status transitions', () => {
  it('allows pending -> processing -> done/failed and lease re-claim', () => {
    expect(canTransitionJobStatus('pending', 'processing')).toBe(true)
    expect(canTransitionJobStatus('processing', 'done')).toBe(true)
    expect(canTransitionJobStatus('processing', 'failed')).toBe(true)
    expect(canTransitionJobStatus('processing', 'processing')).toBe(true)
  })

  it('keeps terminal states final', () => {
    expect(canTransitionJobStatus('done', 'processing')).toBe(false)
    expect(canTransitionJobStatus('failed', 'pending')).toBe(false)
    expect(canTransitionJobStatus('pending', 'done')).toBe(false)
  })
})

describe('statement reader result validation', () => {
  it('accepts a balanced result for the review form', () => {
    const validated = validateStatementReaderResult(validResult)
    expect(validated.ok).toBe(true)
    if (validated.ok) {
      expect(validated.result.bank).toBe('BSI')
      expect(validated.result.totalItems).toBe(1)
      expect(validated.warnings).toEqual([])
    }
  })

  it('rejects invalid shapes and rawText dumps', () => {
    expect(validateStatementReaderResult({ ...validResult, rawText: 'dump' }).ok).toBe(false)
    expect(validateStatementReaderResult(null).ok).toBe(false)
    expect(
      validateStatementReaderResult({
        ...validResult,
        items: [{ ...validResult.items[0], amount: 0 }],
      }).ok
    ).toBe(false)
  })

  it('surfaces a balance mismatch as a reviewer warning instead of dropping the result', () => {
    const validated = validateStatementReaderResult({ ...validResult, closingBalance: 123 })
    expect(validated.ok).toBe(true)
    if (validated.ok) {
      expect(validated.warnings).toHaveLength(1)
      expect(validated.warnings[0]).toContain('Balance mismatch')
    }
    expect(checkStatementBalance(validResult).ok).toBe(true)
  })
})
