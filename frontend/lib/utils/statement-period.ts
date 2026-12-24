import { STATEMENT_MONTH_MAP } from '@/lib/constants/ocr'
import type { StatementPeriodDate } from '@/lib/repositories/types'

const MONTH_LABELS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const

export interface StatementPeriodRange {
  startVal: number
  endVal: number
}

interface MonthYear {
  year: number
  month: number
}

function toPeriodValue({ year, month }: MonthYear): number {
  return year * 12 + month
}

function isForwardRange(start: MonthYear, end: MonthYear): boolean {
  return toPeriodValue(end) >= toPeriodValue(start)
}

function toPeriodDate({ year, month }: MonthYear): StatementPeriodDate {
  return `${year}-${String(month).padStart(2, '0')}-01` as StatementPeriodDate
}

function isValidCalendarDate({ day, month, year }: MonthYear & { day: number }): boolean {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
}

export function isStatementPeriodDate(period: string): period is StatementPeriodDate {
  return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(period)
}

export function assertStatementPeriodDate(period: string): asserts period is StatementPeriodDate {
  if (!isStatementPeriodDate(period)) {
    throw new Error('Statement period must be normalized to YYYY-MM-01')
  }
}

function parseDayMonthYear(period: string): MonthYear | null {
  const match = period.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (!match) return null

  const day = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const year = Number.parseInt(match[3], 10)

  if (day < 1 || day > 31 || month < 1 || month > 12 || !year) return null
  if (!isValidCalendarDate({ day, month, year })) return null
  return { month, year }
}

function parseMonthYear(monthStr: string, yearStr: string): MonthYear | null {
  const cleanMonth = monthStr.toLowerCase().substring(0, 3)
  const month = Number.parseInt(STATEMENT_MONTH_MAP[cleanMonth] || '', 10)
  const year = Number.parseInt(yearStr, 10)

  if (!month || month < 1 || month > 12 || !year) return null
  return { month, year }
}

export function getPeriodRange(period: string | null | undefined): StatementPeriodRange | null {
  if (!period) return null

  const dayMonthYear = parseDayMonthYear(period)
  if (dayMonthYear) {
    const val = toPeriodValue(dayMonthYear)
    return { startVal: val, endVal: val }
  }

  const isoDate = period.match(/^(\d{4})-(\d{2})-\d{2}$/)
  if (isoDate) {
    const year = Number.parseInt(isoDate[1], 10)
    const month = Number.parseInt(isoDate[2], 10)
    if (month >= 1 && month <= 12) {
      const val = toPeriodValue({ year, month })
      return { startVal: val, endVal: val }
    }
  }

  const rangeRegex = /\b([a-zA-Z]{3,9})\s+(\d{4})\s*-\s*([a-zA-Z]{3,9})\s+(\d{4})\b/i
  const matchRange = period.match(rangeRegex)
  if (matchRange) {
    const start = parseMonthYear(matchRange[1], matchRange[2])
    const end = parseMonthYear(matchRange[3], matchRange[4])
    if (!start || !end) return null
    if (!isForwardRange(start, end)) return null
    return {
      startVal: toPeriodValue(start),
      endVal: toPeriodValue(end),
    }
  }

  const singleRegex = /\b([a-zA-Z]{3,9})\s+(\d{4})\b/i
  const matchSingle = period.match(singleRegex)
  if (matchSingle) {
    const single = parseMonthYear(matchSingle[1], matchSingle[2])
    if (!single) return null
    const val = toPeriodValue(single)
    return { startVal: val, endVal: val }
  }

  return null
}

export function getStatementCoverage(
  period: string
): { start: StatementPeriodDate; end: StatementPeriodDate } | null {
  const range = getPeriodRange(period)
  if (!range) return null
  return {
    start: periodValueToDate(range.startVal),
    end: periodValueToDate(range.endVal),
  }
}

function periodValueToDate(value: number): StatementPeriodDate {
  const year = Math.floor((value - 1) / 12)
  return toPeriodDate({ year, month: value - year * 12 })
}

export function normalizeStatementPeriodToDate(period: string): StatementPeriodDate | null {
  const dayMonthYear = parseDayMonthYear(period)
  if (dayMonthYear) return toPeriodDate(dayMonthYear)

  const isoDate = period.match(/^(\d{4})-(\d{2})-\d{2}$/)
  if (isoDate) {
    const year = Number.parseInt(isoDate[1], 10)
    const month = Number.parseInt(isoDate[2], 10)
    if (month >= 1 && month <= 12) return toPeriodDate({ year, month })
    return null
  }

  const rangeRegex = /\b([a-zA-Z]{3,9})\s+(\d{4})\s*-\s*([a-zA-Z]{3,9})\s+(\d{4})\b/i
  const matchRange = period.match(rangeRegex)
  if (matchRange) {
    const start = parseMonthYear(matchRange[1], matchRange[2])
    const end = parseMonthYear(matchRange[3], matchRange[4])
    if (!start || !end) return null
    if (!isForwardRange(start, end)) return null
    return toPeriodDate(end)
  }

  const singleRegex = /\b([a-zA-Z]{3,9})\s+(\d{4})\b/i
  const matchSingle = period.match(singleRegex)
  if (matchSingle) {
    const single = parseMonthYear(matchSingle[1], matchSingle[2])
    return single ? toPeriodDate(single) : null
  }

  return null
}

export function formatStatementPeriodInputDate(period: string | null | undefined): string | null {
  if (!period) return null

  const normalized = normalizeStatementPeriodToDate(period)
  if (!normalized) return null

  const [year, month] = normalized.split('-')
  return `01/${month}/${year}`
}

export function getStatementPeriodYear(period: string | null | undefined): number | null {
  const range = getPeriodRange(period)
  return range ? Math.floor((range.endVal - 1) / 12) : null
}

export interface StatementYearGroup<T> {
  year: number | null
  statements: T[]
}

// Groups preserve input order within each year; years sort descending, unknown periods last.
export function groupStatementsByYear<T extends { statement_period: string | null }>(
  statements: T[],
): StatementYearGroup<T>[] {
  const byYear = new Map<number | null, T[]>()
  for (const statement of statements) {
    const year = getStatementPeriodYear(statement.statement_period)
    const bucket = byYear.get(year)
    if (bucket) bucket.push(statement)
    else byYear.set(year, [statement])
  }
  return [...byYear]
    .sort(([a], [b]) => {
      if (a === null) return b === null ? 0 : 1
      if (b === null) return -1
      return b - a
    })
    .map(([year, items]) => ({ year, statements: items }))
}

export function getStatementYearKey(bank: string, year: number | null): string {
  return `${bank}::${year ?? 'unknown'}`
}

export function formatStatementPeriodLabel(period: string | null | undefined): string {
  if (!period) return '-'

  const isoDate = period.match(/^(\d{4})-(\d{2})-\d{2}$/)
  if (isoDate) {
    const year = Number.parseInt(isoDate[1], 10)
    const month = Number.parseInt(isoDate[2], 10)
    if (month >= 1 && month <= 12) return `${MONTH_LABELS[month - 1]} ${year}`
  }

  return period
}
