import { describe, expect, it } from 'vitest'
import type { Account } from '@/lib/repositories/types'
import { splitBankLabel, suggestAccount } from '../utils/account-suggestion'

function makeAccount(overrides: Partial<Account>): Account {
  return {
    id: 'acc-1',
    user_id: 'user-1',
    type: 'bank',
    institution_name: 'BNI',
    display_name: 'BNI',
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 0,
    opening_balance_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('splitBankLabel', () => {
  it('splits a pocket label into institution and display', () => {
    expect(splitBankLabel('Bank JAGO - Kantong Utama')).toEqual({
      institution: 'Bank Jago',
      display: 'Bank JAGO - Kantong Utama',
    })
  })

  it('keeps known abbreviations canonical', () => {
    expect(splitBankLabel('BSI')).toEqual({ institution: 'BSI', display: 'BSI' })
    expect(splitBankLabel('Bank Syariah Indonesia')).toEqual({
      institution: 'BSI',
      display: 'Bank Syariah Indonesia',
    })
  })
})

describe('suggestAccount', () => {
  it('suggests the unique institution match', () => {
    const bni = makeAccount({ id: 'bni' })
    const result = suggestAccount({ bank: 'BNI' }, [bni])
    expect(result.suggested?.id).toBe('bni')
    expect(result.reason).toContain('BNI')
  })

  it('matches a pocket display name over other pockets at the institution', () => {
    const utama = makeAccount({
      id: 'utama',
      institution_name: 'Bank Jago',
      display_name: 'Bank JAGO - Kantong Utama',
    })
    const online = makeAccount({
      id: 'online',
      institution_name: 'Bank Jago',
      display_name: 'Bank JAGO - Kartu Bayar Online',
    })
    const result = suggestAccount({ bank: 'Bank JAGO - Kantong Utama' }, [utama, online])
    expect(result.suggested?.id).toBe('utama')
  })

  it('does not guess between pockets without a distinguishing signal', () => {
    const utama = makeAccount({
      id: 'utama',
      institution_name: 'Bank Jago',
      display_name: 'Bank JAGO - Kantong Utama',
    })
    const online = makeAccount({
      id: 'online',
      institution_name: 'Bank Jago',
      display_name: 'Bank JAGO - Kartu Bayar Online',
    })
    const result = suggestAccount({ bank: 'Bank JAGO' }, [utama, online])
    expect(result.suggested).toBeNull()
    expect(result.reason).toContain('tidak ada pembeda')
  })

  it('narrows ambiguous institution matches by last4', () => {
    const first = makeAccount({ id: 'first', account_last4: '1111' })
    const second = makeAccount({ id: 'second', account_last4: '2222' })
    const result = suggestAccount({ bank: 'BNI', accountLast4: '2222' }, [first, second])
    expect(result.suggested?.id).toBe('second')
    expect(result.reason).toContain('2222')
  })

  it('narrows ambiguous institution matches by currency', () => {
    const idr = makeAccount({ id: 'idr', currency: 'IDR' })
    const usd = makeAccount({ id: 'usd', currency: 'USD' })
    const result = suggestAccount({ bank: 'BNI', currency: 'USD' }, [idr, usd])
    expect(result.suggested?.id).toBe('usd')
  })

  it('returns null when last4 contradicts every known account', () => {
    const bni = makeAccount({ id: 'bni', account_last4: '1111' })
    const result = suggestAccount({ bank: 'BNI', accountLast4: '9999' }, [bni])
    expect(result.suggested).toBeNull()
    expect(result.reason).toContain('9999')
  })

  it('returns null when currency contradicts the only account', () => {
    const bni = makeAccount({ id: 'bni', currency: 'IDR' })
    const result = suggestAccount({ bank: 'BNI', currency: 'USD' }, [bni])
    expect(result.suggested).toBeNull()
    expect(result.reason).toContain('USD')
  })

  it('ignores archived and non-bank accounts', () => {
    const archived = makeAccount({ id: 'archived', status: 'closed' })
    const ewallet = makeAccount({ id: 'ewallet', type: 'ewallet' })
    const result = suggestAccount({ bank: 'BNI' }, [archived, ewallet])
    expect(result.suggested).toBeNull()
    expect(result.reason).toContain('Tidak ada akun bank aktif')
  })

  it('matches long-form institution names against abbreviations', () => {
    const bsi = makeAccount({
      id: 'bsi',
      institution_name: 'BSI',
      display_name: 'BSI Dana Amanah',
    })
    const result = suggestAccount({ bank: 'Bank Syariah Indonesia' }, [bsi])
    expect(result.suggested?.id).toBe('bsi')
  })

  it('returns null without a bank label', () => {
    expect(suggestAccount({}, [makeAccount({})]).suggested).toBeNull()
    expect(suggestAccount({ bank: '  ' }, []).suggested).toBeNull()
  })
})
