import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  assertNoE2EFlagsInProduction,
  hasE2EFlags,
  isE2EMode,
} from '../e2e-mode'
import { isValidResetSecret } from '../e2e-reset-auth'

const ENV_KEYS = ['NODE_ENV', 'FINTRACK_E2E', 'BYPASS_AUTH', 'NEXT_PUBLIC_IS_TESTING', 'FINTRACK_E2E_RESET_SECRET'] as const
const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe('isE2EMode', () => {
  it('is true only on a non-production runtime with FINTRACK_E2E=true', () => {
    process.env.NODE_ENV = 'development'
    process.env.FINTRACK_E2E = 'true'
    expect(isE2EMode()).toBe(true)
  })

  it('is false in production even when the flag is set', () => {
    process.env.NODE_ENV = 'production'
    process.env.FINTRACK_E2E = 'true'
    expect(isE2EMode()).toBe(false)
  })

  it('is false when the flag is absent or not exactly "true"', () => {
    process.env.NODE_ENV = 'development'
    expect(isE2EMode()).toBe(false)
    process.env.FINTRACK_E2E = '1'
    expect(isE2EMode()).toBe(false)
  })

  it('ignores the legacy public flags', () => {
    process.env.NODE_ENV = 'development'
    process.env.BYPASS_AUTH = 'true'
    process.env.NEXT_PUBLIC_IS_TESTING = 'true'
    expect(isE2EMode()).toBe(false)
  })
})

describe('hasE2EFlags', () => {
  it('detects the new and both legacy flags', () => {
    process.env.FINTRACK_E2E = 'true'
    expect(hasE2EFlags()).toBe(true)
    delete process.env.FINTRACK_E2E
    process.env.BYPASS_AUTH = 'true'
    expect(hasE2EFlags()).toBe(true)
    delete process.env.BYPASS_AUTH
    process.env.NEXT_PUBLIC_IS_TESTING = 'true'
    expect(hasE2EFlags()).toBe(true)
  })

  it('rejects a production build or server carrying any E2E flag', () => {
    process.env.BYPASS_AUTH = 'true'
    expect(() => assertNoE2EFlagsInProduction('test')).toThrow(/forbidden in production/)
  })

  it('allows a production build without flags', () => {
    expect(() => assertNoE2EFlagsInProduction('test')).not.toThrow()
  })
})

describe('isValidResetSecret', () => {
  it('accepts the exact bearer secret', () => {
    process.env.FINTRACK_E2E_RESET_SECRET = 'secret-value'
    expect(isValidResetSecret('Bearer secret-value')).toBe(true)
  })

  it('rejects missing, malformed, wrong-length and wrong-value credentials', () => {
    process.env.FINTRACK_E2E_RESET_SECRET = 'secret-value'
    expect(isValidResetSecret(null)).toBe(false)
    expect(isValidResetSecret('secret-value')).toBe(false)
    expect(isValidResetSecret('Bearer secret-valuX')).toBe(false)
    expect(isValidResetSecret('Bearer short')).toBe(false)
  })

  it('rejects everything when the server secret is unconfigured', () => {
    expect(isValidResetSecret('Bearer anything')).toBe(false)
  })
})
