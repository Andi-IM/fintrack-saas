import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MoneyInput, parseMoneyInput, formatMoneyInput, canonicalToNumber, multiplyCanonical } from '../money-input'

describe('parseMoneyInput', () => {
  it('parses id-ID grouping and decimal comma into a canonical string', () => {
    expect(parseMoneyInput('1.234,56')).toEqual({ canonical: '1234.56' })
    expect(parseMoneyInput('0')).toEqual({ canonical: '0' })
    expect(parseMoneyInput('2500000')).toEqual({ canonical: '2500000' })
  })

  it('keeps blank distinct from zero', () => {
    expect(parseMoneyInput('')).toEqual({ canonical: '' })
    expect(parseMoneyInput('   ')).toEqual({ canonical: '' })
  })

  it('rejects malformed, negative (when disallowed) and over-precise input', () => {
    expect(parseMoneyInput('12a').canonical).toBe('')
    expect(parseMoneyInput('12a').error).toBeTruthy()
    expect(parseMoneyInput('-5').error).toBeTruthy()
    expect(parseMoneyInput('1,234').error).toBeTruthy()
    expect(parseMoneyInput('1.234,567').error).toBeTruthy()
    expect(parseMoneyInput('1234567890123456').error).toBeTruthy()
  })

  it('allows negatives only when requested', () => {
    expect(parseMoneyInput('-1.000,50', { allowNegative: true })).toEqual({ canonical: '-1000.50' })
  })
})

describe('formatMoneyInput', () => {
  it('groups thousands with dots and uses a comma for decimals', () => {
    expect(formatMoneyInput('1234.56')).toBe('1.234,56')
    expect(formatMoneyInput('2500000')).toBe('2.500.000')
    expect(formatMoneyInput('')).toBe('')
  })
})

describe('canonicalToNumber', () => {
  it('converts only exact round-trips', () => {
    expect(canonicalToNumber('1234.56')).toBe(1234.56)
    expect(canonicalToNumber('')).toBe(0)
    // 16 significant digits cannot round-trip through a JS number.
    expect(canonicalToNumber('999999999999999.99')).toBeNull()
    // Trailing zeros are exact: "1.000,50" must not be rejected.
    expect(canonicalToNumber('1000.50')).toBe(1000.5)
  })
})

describe('multiplyCanonical', () => {
  it('multiplies exactly where binary floats would drift', () => {
    // 0.1 * 3 is 0.30000000000000004 in floating point.
    expect(multiplyCanonical('0.1', 3)).toBe('0.3')
    expect(multiplyCanonical('1234.56', 2)).toBe('2469.12')
    expect(multiplyCanonical('0.10', 1.5)).toBe('0.15')
  })

  it('returns null for non-plain decimals and non-positive quantities', () => {
    expect(multiplyCanonical('', 2)).toBeNull()
    expect(multiplyCanonical('1', 0)).toBeNull()
    expect(multiplyCanonical('1', 1e-7)).toBeNull()
  })
})

describe('MoneyInput', () => {
  it('shows the currency and emits canonical values while typing', () => {
    const onValueChange = vi.fn()
    render(<MoneyInput id="income" value="" onValueChange={onValueChange} currency="IDR" />)

    const input = screen.getByRole('textbox')
    expect(screen.getByText('IDR')).toBeInTheDocument()
    expect(input).toHaveAttribute('inputmode', 'decimal')

    fireEvent.change(input, { target: { value: '1.234,56' } })
    expect(onValueChange).toHaveBeenLastCalledWith('1234.56')
    fireEvent.blur(input)
    expect((input as HTMLInputElement).value).toBe('1.234,56')
  })

  it('flags invalid input per field and never emits a value', () => {
    const onValueChange = vi.fn()
    render(<MoneyInput id="income" value="" onValueChange={onValueChange} />)

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '12a' } })

    expect(onValueChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('reports no error to the parent once an invalid field unmounts', () => {
    const onErrorChange = vi.fn()
    const { unmount } = render(
      <MoneyInput id="total" value="" onValueChange={vi.fn()} onErrorChange={onErrorChange} />,
    )

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '1,234' } })
    expect(onErrorChange).toHaveBeenLastCalledWith(true)

    unmount()
    expect(onErrorChange).toHaveBeenLastCalledWith(false)
  })
})
