import { describe, expect, it } from 'vitest'
import { extractAccountIdentity } from './account-identity'

describe('extractAccountIdentity', () => {
  it('reduces a labelled full account number to its last 4 digits only', () => {
    const result = extractAccountIdentity(
      'Bank Jago\nNo. Rekening: 123456789012\nPeriode: Juni 2026'
    )
    expect(result.accountLast4).toBe('9012')
    expect(JSON.stringify(result)).not.toContain('12345678')
  })

  it.each([
    ['Nomor Rekening 1234 5678 9012', '9012'],
    ['Account Number: 123-456-7890', '7890'],
    ['Account No. ****6789', '6789'],
    ['No Rek: 9876543210', '3210'],
    ['Rekening No: 111122223333', '3333'],
  ])('extracts last4 from %s', (text, expected) => {
    expect(extractAccountIdentity(text).accountLast4).toBe(expected)
  })

  it('ignores unlabelled numbers such as references and amounts', () => {
    const result = extractAccountIdentity(
      'Referensi: 123456789012\nSaldo akhir 5.000.000\nTanggal 12/06/2026'
    )
    expect(result.accountLast4).toBeNull()
  })

  it('returns null when two different account numbers are labelled', () => {
    const result = extractAccountIdentity(
      'No. Rekening: 111111111111\nAccount Number: 222222222222'
    )
    expect(result.accountLast4).toBeNull()
  })

  it('accepts the same account number repeated across pages', () => {
    const result = extractAccountIdentity(
      'No. Rekening: 123456789012\n---PAGE_BREAK---\nNo. Rekening: 123456789012'
    )
    expect(result.accountLast4).toBe('9012')
  })

  it.each([
    ['Currency: IDR', 'IDR'],
    ['Mata Uang : USD', 'USD'],
    ['CCY - idr', 'IDR'],
    ['Currency: Rupiah (IDR)', 'IDR'],
  ])('extracts explicit currency from %s', (text, expected) => {
    expect(extractAccountIdentity(text).currency).toBe(expected)
  })

  it('does not infer currency without an explicit label', () => {
    expect(extractAccountIdentity('Saldo USD 1,000.00').currency).toBeNull()
    expect(extractAccountIdentity('Mata Uang: Rupiah').currency).toBeNull()
    expect(extractAccountIdentity('Currency: IDR/USD').currency).toBeNull()
  })

  it('handles empty input', () => {
    expect(extractAccountIdentity('')).toEqual({ accountLast4: null, currency: null })
    expect(extractAccountIdentity(null)).toEqual({ accountLast4: null, currency: null })
    expect(extractAccountIdentity(undefined)).toEqual({ accountLast4: null, currency: null })
  })
})
