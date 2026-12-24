import { describe, it, expect, beforeEach } from 'vitest'
import {
  sanitizeAnalyticsEvent,
  sanitizePathname,
  sanitizeSpeedInsightEvent,
  sanitizeUrl,
} from '../sanitize'

const ORIGIN = 'https://fintrack.example'

beforeEach(() => {
  Object.defineProperty(window, 'location', {
    value: { origin: ORIGIN },
    writable: true,
  })
})

describe('sanitizePathname', () => {
  it('keeps known routes and collapses dynamic ids', () => {
    expect(sanitizePathname('/')).toBe('/')
    expect(sanitizePathname('/investments/holdings')).toBe('/investments/holdings')
    expect(sanitizePathname('/investments/accounts/123')).toBe('/investments/accounts/:id')
    expect(sanitizePathname('/investments/accounts/8b1f0c4e-2a3d-4f5a-9b6c-7d8e9f0a1b2c')).toBe('/investments/accounts/:id')
  })

  it('rejects unknown routes', () => {
    expect(sanitizePathname('/PRIVATE_FINANCE_MARKER')).toBeNull()
    expect(sanitizePathname('/receipts/abc/statement')).toBeNull()
    expect(sanitizePathname('relative/path')).toBeNull()
  })
})

describe('sanitizeUrl', () => {
  it('drops search, hash and foreign origins', () => {
    expect(sanitizeUrl(`${ORIGIN}/transactions?search=PRIVATE_FINANCE_MARKER#secret`, ORIGIN))
      .toBe(`${ORIGIN}/transactions`)
    expect(sanitizeUrl('https://evil.example/transactions', ORIGIN)).toBeNull()
  })

  it('rejects unknown paths instead of forwarding them', () => {
    expect(sanitizeUrl(`${ORIGIN}/PRIVATE_FINANCE_MARKER`, ORIGIN)).toBeNull()
  })
})

describe('sanitizeAnalyticsEvent', () => {
  it('returns a pageview with only origin and route', () => {
    const result = sanitizeAnalyticsEvent({
      type: 'pageview',
      url: `${ORIGIN}/receipts?search=PRIVATE_FINANCE_MARKER#secret`,
      referrer: 'https://evil.example/?token=abc',
    })
    expect(result).toEqual({ type: 'pageview', url: `${ORIGIN}/receipts` })
  })

  it('drops custom events and unknown paths', () => {
    expect(sanitizeAnalyticsEvent({ type: 'event', url: `${ORIGIN}/receipts` })).toBeNull()
    expect(sanitizeAnalyticsEvent({ type: 'pageview', url: `${ORIGIN}/unknown-route` })).toBeNull()
  })
})

describe('sanitizeSpeedInsightEvent', () => {
  it('keeps vital metrics with a sanitized url and route', () => {
    const result = sanitizeSpeedInsightEvent({
      type: 'vital',
      url: `${ORIGIN}/transactions?search=PRIVATE_FINANCE_MARKER#secret`,
      route: '/transactions',
      name: 'LCP',
      value: 1200,
      rating: 'good',
      id: 'v3-1',
      navigationType: 'navigate',
      referrer: 'https://evil.example/?token=abc',
      email: 'user@example.com',
    })
    expect(result).toEqual({
      type: 'vital',
      url: `${ORIGIN}/transactions`,
      name: 'LCP',
      value: 1200,
      rating: 'good',
      id: 'v3-1',
      navigationType: 'navigate',
      route: '/transactions',
    })
  })

  it('drops non-vital events and foreign urls', () => {
    expect(sanitizeSpeedInsightEvent({ type: 'pageview', url: `${ORIGIN}/` })).toBeNull()
    expect(sanitizeSpeedInsightEvent({ type: 'vital', url: 'https://evil.example/' })).toBeNull()
  })
})
