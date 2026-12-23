import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkStatementBalance, validateResult } from '../src/result.js'

const validResult = {
  bank: 'Bank Jago',
  statementPeriod: '01/12/2026',
  openingBalance: 1_000_000,
  closingBalance: 1_250_000,
  items: [
    {
      date: '2026-12-01T09:00:00+07:00',
      name: 'Salary',
      amount: 500_000,
      type: 'income',
      category: 'Transfer',
      bank: 'Bank Jago',
    },
    {
      date: '2026-12-02T10:00:00+07:00',
      name: 'Groceries',
      amount: 250_000,
      type: 'expense',
      category: 'Payment',
      bank: 'Bank Jago',
    },
  ],
}

describe('checkStatementBalance', () => {
  it('accepts opening + income - expense = closing', () => {
    const check = checkStatementBalance(validResult)
    assert.equal(check.ok, true)
    assert.equal(check.computedClosingBalance, 1_250_000)
    assert.equal(check.difference, 0)
  })

  it('reports the difference on mismatch', () => {
    const check = checkStatementBalance({ ...validResult, closingBalance: 1_200_000 })
    assert.equal(check.ok, false)
    assert.equal(check.difference, 50_000)
  })
})

describe('validateResult', () => {
  it('accepts a valid result and fills totalItems', () => {
    const validated = validateResult(validResult)
    assert.equal(validated.ok, true)
    if (validated.ok) assert.equal(validated.result.totalItems, 2)
  })

  it('rejects schema violations, including rawText dumps', () => {
    assert.equal(validateResult({ ...validResult, rawText: 'full dump' }).ok, false)
    assert.equal(validateResult({ ...validResult, items: [{ name: 'x' }] }).ok, false)
    assert.equal(
      validateResult({
        ...validResult,
        items: [{ ...validResult.items[0], amount: -5 }],
      }).ok,
      false
    )
  })

  it('rejects a balance mismatch by default', () => {
    const validated = validateResult({ ...validResult, closingBalance: 999 })
    assert.equal(validated.ok, false)
  })

  it('records a balance mismatch as a warning when explicitly allowed', () => {
    const validated = validateResult(
      { ...validResult, closingBalance: 999 },
      { allowBalanceMismatch: true }
    )
    assert.equal(validated.ok, true)
    if (validated.ok) {
      assert.equal(validated.result.warnings?.length, 1)
      assert.match(validated.result.warnings?.[0] ?? '', /Balance mismatch/)
    }
  })
})
