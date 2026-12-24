'use client'

import * as React from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Digits the DB numeric column can hold without losing precision in JS. */
const MAX_INTEGER_DIGITS = 15
const MAX_FRACTION_DIGITS = 2
const MAX_SIGNIFICANT_DIGITS = 15

export interface MoneyParseResult {
  canonical: string
  error?: string
}

/**
 * Parse an id-ID money string ("1.234,56") into a canonical decimal string
 * ("1234.56"). Blank stays blank, never zero. Any malformed, out-of-range or
 * (optionally) negative input returns an error and no value, so it is never
 * submitted silently rounded.
 */
export function parseMoneyInput(display: string, options: { allowNegative?: boolean } = {}): MoneyParseResult {
  const trimmed = display.trim()
  if (trimmed === '') return { canonical: '' }

  let negative = false
  let body = trimmed
  if (body.startsWith('-')) {
    if (!options.allowNegative) return { canonical: '', error: 'Nilai tidak boleh negatif.' }
    negative = true
    body = body.slice(1).trim()
  }

  if (!/^[0-9.,]+$/.test(body)) {
    return { canonical: '', error: 'Gunakan angka, titik ribuan, dan koma desimal.' }
  }

  const commaCount = (body.match(/,/g) ?? []).length
  if (commaCount > 1) {
    return { canonical: '', error: 'Hanya satu pemisah desimal (koma) yang diizinkan.' }
  }

  const [integerPartRaw, fractionRaw = ''] = body.split(',')
  const integerPart = integerPartRaw.replace(/\./g, '')

  if (integerPart === '' && fractionRaw === '') {
    return { canonical: '', error: 'Masukkan nominal.' }
  }
  if (!/^[0-9]*$/.test(integerPart) || !/^[0-9]*$/.test(fractionRaw)) {
    return { canonical: '', error: 'Gunakan angka, titik ribuan, dan koma desimal.' }
  }
  if (fractionRaw.length > MAX_FRACTION_DIGITS) {
    return { canonical: '', error: `Maksimal ${MAX_FRACTION_DIGITS} angka di belakang koma.` }
  }

  const normalizedInteger = integerPart.replace(/^0+(?=\d)/, '') || '0'
  if (normalizedInteger.length > MAX_INTEGER_DIGITS) {
    return { canonical: '', error: 'Nominal terlalu besar.' }
  }

  const canonical = `${negative ? '-' : ''}${normalizedInteger}${fractionRaw ? `.${fractionRaw}` : ''}`
  if (canonicalToNumber(canonical) === null) {
    return { canonical: '', error: `Nominal melebihi ${MAX_SIGNIFICANT_DIGITS} digit yang dapat disimpan tepat.` }
  }

  return { canonical }
}

/** Format a canonical decimal string back to id-ID display ("1.234,56"). */
export function formatMoneyInput(canonical: string): string {
  if (canonical === '') return ''
  const negative = canonical.startsWith('-')
  const [integerPart, fractionPart] = canonical.replace('-', '').split('.')
  const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const body = fractionPart ? `${grouped},${fractionPart}` : grouped
  return negative ? `-${body}` : body
}

/**
 * Convert a canonical decimal string to the number the existing server
 * contracts expect. Returns null when the round-trip would not be exact.
 */
export function canonicalToNumber(canonical: string): number | null {
  if (canonical === '') return 0
  const asNumber = Number(canonical)
  if (!Number.isFinite(asNumber)) return null
  // Decimal strings with at most 15 significant digits round-trip exactly through a double.
  const significant = canonical.replace('-', '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '')
  return significant.length <= MAX_SIGNIFICANT_DIGITS ? asNumber : null
}

/** Split a plain decimal string into an integer of digits and a count of fraction digits. */
function splitDecimal(value: string): { digits: bigint; scale: number } | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match) return null
  const fraction = match[2] ?? ''
  return { digits: BigInt(match[1] + fraction), scale: fraction.length }
}

/**
 * Exact decimal product of a canonical money string and a positive quantity,
 * computed on integers so no binary rounding enters the subtotal. Returns null
 * when either operand is not a plain decimal.
 */
export function multiplyCanonical(canonical: string, quantity: number): string | null {
  const price = splitDecimal(canonical)
  const quantityText = String(quantity)
  if (!Number.isFinite(quantity) || quantity <= 0 || /e/i.test(quantityText)) return null
  const qty = splitDecimal(quantityText)
  if (!price || !qty) return null

  const scale = price.scale + qty.scale
  const product = (price.digits * qty.digits).toString().padStart(scale + 1, '0')
  const integer = product.slice(0, product.length - scale)
  const fraction = product.slice(product.length - scale).replace(/0+$/, '')
  return fraction ? `${integer}.${fraction}` : integer
}

interface MoneyInputProps {
  id?: string
  value: string
  onValueChange: (canonical: string) => void
  currency?: string
  error?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  allowNegative?: boolean
  className?: string
  placeholder?: string
  disabled?: boolean
  name?: string
  onBlur?: () => void
  onErrorChange?: (hasError: boolean) => void
}

/**
 * Money field that keeps an exact decimal string. Displays id-ID grouping
 * (thousands '.', decimal ',') and emits a canonical string without grouping.
 * Blank is a distinct value from zero; invalid input stays visible with a
 * per-field error and is never coerced.
 */
export function MoneyInput({
  id,
  value,
  onValueChange,
  currency = 'IDR',
  error,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  allowNegative = false,
  className,
  placeholder,
  disabled,
  name,
  onBlur,
  onErrorChange,
}: MoneyInputProps) {
  const generatedId = React.useId()
  const [display, setDisplay] = React.useState(() => formatMoneyInput(value))
  const [localError, setLocalError] = React.useState<string | null>(null)
  // Last canonical value emitted by this field, so blur reformats what the
  // user typed even before the parent re-renders with the new value.
  const lastCanonical = React.useRef(value)

  const [syncedValue, setSyncedValue] = React.useState(value)
  if (value !== syncedValue) {
    setSyncedValue(value)
    setDisplay(formatMoneyInput(value))
    setLocalError(null)
  }

  React.useEffect(() => {
    lastCanonical.current = value
  }, [value])

  // Reported from localError, not from the change handler, so a reset that
  // clears the error during render also clears the parent's invalid flag.
  // Inline callers pass a new function each render; the effect event keeps
  // the latest callback without re-running the effect on every render.
  const reportError = React.useEffectEvent((hasError: boolean) => onErrorChange?.(hasError))
  React.useEffect(() => {
    reportError(localError !== null)
  }, [localError])

  // An unmounted field must not keep the parent's invalid flag set: the
  // parent may still submit with it hidden (e.g. a type switch that removes it).
  React.useEffect(() => () => reportError(false), [])

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value
    const parsed = parseMoneyInput(raw, { allowNegative })
    setDisplay(raw)
    if (parsed.error) {
      setLocalError(parsed.error)
      return
    }
    setLocalError(null)
    lastCanonical.current = parsed.canonical
    onValueChange(parsed.canonical)
  }

  const handleBlur = () => {
    if (!localError) setDisplay(formatMoneyInput(lastCanonical.current))
    onBlur?.()
  }

  const message = localError ?? error
  const inputId = id ?? generatedId
  const errorId = `${inputId}-error`

  return (
    <div className={cn('space-y-1', className)}>
      <div className="relative">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground"
        >
          {currency}
        </span>
        <Input
          id={inputId}
          name={name}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={display}
          onChange={handleChange}
          onBlur={handleBlur}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={!!message || ariaInvalid}
          aria-describedby={message ? errorId : ariaDescribedBy}
          className="pl-12 font-mono tabular-nums"
        />
      </div>
      {message && (
        <p id={errorId} role="alert" className="text-[11px] font-semibold text-rose-700 dark:text-rose-400">
          {message}
        </p>
      )}
    </div>
  )
}
